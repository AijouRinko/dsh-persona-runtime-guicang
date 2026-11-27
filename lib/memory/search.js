// 检索：两段式（词法召回 → 混合打分）、跨线合并、遮掩、召回日志。
// 依赖 db.js / tokenize.js 契约函数与 decay.js 契约函数。

import { logOperation, parseTags, readSetting } from './db.js'
import { dailyGainBase, hasExplicitReview, retrievability, RECALL_FOLD_NOTE } from './decay.js'
import { blendScore, blobToVector, cosineSimilarity, embedText, isEmbeddingEnabled } from './embedding.js'
import { applyRerank, isRerankEnabled, rerankConfigOf, rerankDocuments } from './rerank.js'
import { maskSegments, matchExpression, queryTerms } from './tokenize.js'

const LINES = ['emotion', 'work', 'all']

// 打分权重，settings 里的 weights 可以覆盖。
const DEFAULT_WEIGHTS = {
  retrievability: 0.5,
  relevance: 0.32,
  line: 0.1,
  permanence: 0.05,
  link: 0.03,
}

// 事件窗提权。正在发生的才是主角，即将发生的是预热，两个倍数分得开。
export const ACTIVE_WINDOW_BOOST = 1.3
export const UPCOMING_WINDOW_BOOST = 1.1
export const UPCOMING_WINDOW_SEC = 72 * 3600

// 关联传播的折价。邻卡分数按来源卡乘这个，且严格低于来源。
const PROPAGATE_FACTOR = 0.6

// 压缩过的卡 layer='faded'，检索分乘 0.6，不占权重位。
const FADED_LAYER = 'faded'
export const FADED_PENALTY = 0.6

// 硬限制的偏好卡（pref_kind='constraint'）在打分里加一项固定提权。
// 写死 0.06，不占权重位，也不进 settings，改它要动代码。
export const PREF_CONSTRAINT_BOOST = 0.06

// 低置信折价。confidence 小于 0.5 时乘这个。
export const LOW_CONFIDENCE_THRESHOLD = 0.5
export const LOW_CONFIDENCE_FACTOR = 0.6

// 模糊线。R 到这条线以下，检索结果里的分词按概率遮掩。
export const FUZZY_LINE = 0.37
// 遮掩概率的两个端点。R 到或低于阈值取 10%，R 到模糊线取 1%，中间线性。
export const MASK_PROB_MAX = 0.1
export const MASK_PROB_MIN = 0.01

// 检索折合的缺省参数，与 decay.js 的 DEFAULT_CONFIG 保持一致。
const DEFAULT_REVIEW_GAIN = 1.5
const DEFAULT_RECALL_SHARE = 1 / 30

function nowSec() {
  return Math.floor(Date.now() / 1000)
}

function num(value, fallback) {
  // null 与空串走 fallback。Number(null) 是 0，不拦就会把缺省参数吃成 0。
  if (value === null || value === undefined || value === '') return fallback
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function resolveWeights(db) {
  const stored = readSetting(db, 'weights', null)
  if (!stored || typeof stored !== 'object') return { ...DEFAULT_WEIGHTS }
  const merged = { ...DEFAULT_WEIGHTS }
  for (const key of Object.keys(DEFAULT_WEIGHTS)) {
    const value = num(stored[key], NaN)
    if (Number.isFinite(value) && value >= 0) merged[key] = value
  }
  return merged
}

function normalizeHitsLimit(value, fallback) {
  // 上限放到五十，是因为重排要先取到 TopN 条候选再往下截。
  return clamp(num(value, fallback), 1, 50)
}

// bm25 越小越相关，用本批候选的最大最小值做保序线性归一。
function relevanceOf(bm, bmBest, bmWorst) {
  if (!Number.isFinite(bm)) return 0
  if (bmWorst === bmBest) return 1
  return clamp((bmWorst - bm) / (bmWorst - bmBest), 0, 1)
}

/**
 * 遮掩概率。归藏新规则。
 *
 * R 到模糊线 0.37 及以上不遮掩。R 到归档阈值 0.21 及以下取 10%。
 * 中间按线性过渡，到模糊线时取 1%。
 *
 * @param {number} r 可提取度
 * @param {number} [threshold] 归档阈值，缺省 0.21
 * @returns {number} 0 到 0.1 之间的概率
 */
export function maskingProbability(r, threshold = 0.21) {
  const value = Number(r)
  if (!Number.isFinite(value)) return 0
  if (value >= FUZZY_LINE) return 0
  const floor = Number.isFinite(Number(threshold)) && Number(threshold) > 0 ? Number(threshold) : 0.21
  if (value <= floor) return MASK_PROB_MAX
  const span = Math.max(0.01, FUZZY_LINE - floor)
  const ratio = (value - floor) / span
  return clamp(MASK_PROB_MAX - (MASK_PROB_MAX - MASK_PROB_MIN) * ratio, MASK_PROB_MIN, MASK_PROB_MAX)
}

/**
 * 按概率遮掩一段文本里的分词。
 *
 * 中文两字一组，ASCII 整词一组，标点与空白不遮。命中的片段整体换成等长星号。
 * random 可注入，测试里给固定序列就能断言结果。
 *
 * @param {string} text
 * @param {number} prob 每个分词的遮掩概率
 * @param {() => number} [random]
 * @returns {string}
 */
export function maskText(text, prob, random = Math.random) {
  const source = String(text ?? '')
  if (!(prob > 0) || source === '') return source
  const out = []
  for (const segment of maskSegments(source)) {
    if (!segment.word) {
      out.push(segment.piece)
      continue
    }
    if (random() < prob) {
      out.push('*'.repeat([...segment.piece].length))
    } else {
      out.push(segment.piece)
    }
  }
  return out.join('')
}

function loadWindows(db, ids) {
  const map = new Map()
  const unique = [...new Set(ids.filter(id => id != null).map(Number))]
  if (!unique.length) return map
  const holes = unique.map(() => '?').join(',')
  const rows = db
    .prepare(`select id, label, starts_at, ends_at, status from event_windows where id in (${holes})`)
    .all(...unique)
  for (const row of rows) {
    map.set(Number(row.id), {
      id: Number(row.id),
      label: row.label,
      starts_at: num(row.starts_at, 0),
      ends_at: num(row.ends_at, 0),
      status: row.status ?? 'open',
    })
  }
  return map
}

// 命中集合内的互链，用于 linkBoost。
function linkedIds(db, ids) {
  const set = new Set()
  const unique = [...new Set(ids.map(Number))]
  if (unique.length < 2) return set
  const holes = unique.map(() => '?').join(',')
  const rows = db
    .prepare(`select from_id, to_id from card_links where from_id in (${holes}) and to_id in (${holes})`)
    .all(...unique, ...unique)
  for (const row of rows) {
    set.add(Number(row.from_id))
    set.add(Number(row.to_id))
  }
  return set
}

// 空查询这类「连词项都没有」的情况也归到兜底层，别让调用方拿到光秃秃的空数组。
function emptyResult(db, query, line, hint) {
  return {
    ok: true,
    query,
    line,
    tier: 'fallback',
    hits: [],
    degraded: null,
    hint,
    fallback: fallbackContext(db),
  }
}

function writeSearchLog(db, entry) {
  try {
    logOperation(db, { action: 'search', at: nowSec(), ...entry })
  } catch {
    // 日志写失败不影响检索本身。
  }
}

function briefError(error) {
  const message = String(error?.message ?? error ?? '未知错误')
  return message.length > 200 ? `${message.slice(0, 200)}…` : message
}

// 系统标记不进兜底提示，那些对换词没有帮助。
const SYSTEM_MARKERS = ['to_compress', 'to_extract', 'faded', 'event:past']

/**
 * 第二层的 MATCH 串。与 matchExpression 同一套转义，只把连接符从 AND 换成 OR，
 * 变成「任一词命中就算」。降级召回靠它。
 */
function looseExpression(terms) {
  const list = (Array.isArray(terms) ? terms : []).filter(term => typeof term === 'string' && term.trim() !== '')
  if (!list.length) return ''
  return list.map((term) => {
    const raw = String(term)
    const prefix = raw.endsWith('*')
    const stem = (prefix ? raw.slice(0, -1) : raw).replace(/"/g, '""')
    if (stem === '') return ''
    return prefix ? `"${stem}"*` : `"${stem}"`
  }).filter(Boolean).join(' OR ')
}

/**
 * 第三层的兜底上下文。空手而归时给调用方一点线索。
 * 返回库里活卡总数与最近的高频标签，系统标记不算。
 */
function fallbackContext(db) {
  try {
    const total = Number(db.prepare("select count(*) as n from cards where status = 'active'").get()?.n ?? 0)
    const rows = db
      .prepare("select tags from cards where status = 'active' order by updated_at desc limit 300")
      .all()
    const counter = new Map()
    for (const row of rows) {
      for (const tag of parseTags(row.tags)) {
        if (SYSTEM_MARKERS.includes(tag)) continue
        counter.set(tag, (counter.get(tag) ?? 0) + 1)
      }
    }
    const popularTags = [...counter.entries()]
      .sort((left, right) => right[1] - left[1] || String(left[0]).localeCompare(String(right[0])))
      .slice(0, 8)
      .map(([tag, count]) => ({ tag, count }))
    return { total, popularTags }
  } catch {
    return { total: 0, popularTags: [] }
  }
}

/**
 * 两段式检索。
 * 第一段走 cards_fts 取候选，第二段按权重打分排序截断。
 * 命中即写 recall_log。检索本身不折算稳定度。
 *
 * @param {any} db
 * @param {any} args
 * @param {any} config
 * @param {number} [now]
 * @param {{ random?: () => number }} [options] 遮掩用的随机源，测试可注入
 */
export function searchCards(db, args, config, now, options = {}) {
  const session = ['tool', 'panel', 'auto'].includes(args?.source) ? args.source : 'tool'
  const label = `query:${String(args?.query ?? '').slice(0, 40)}`
  try {
    const result = doSearchCards(db, args, config, now, options)
    writeSearchLog(db, {
      target: label,
      result: 'ok',
      detail: `命中 ${result.hits.length} 条${result.hint ? `｜${result.hint}` : ''}`,
      session,
    })
    return result
  } catch (error) {
    writeSearchLog(db, { target: label, result: 'fail', detail: briefError(error), session })
    throw error
  }
}

/**
 * 对一批命中做重排。没开启时原样返回前 limit 条。
 *
 * 开了就取前 TopN 条送去重排，按外部分数降序，低于 minScore 的丢掉，再截到 limit。
 * 服务不通或响应格式不对时退回原顺序，只在操作日志里记一条，不往外抛错。
 *
 * @param {any} db
 * @param {any} config
 * @param {string} query
 * @param {Array} hits
 * @param {number} limit 最终返回条数
 * @param {{ fetcher?: Function, signal?: AbortSignal }} [options]
 * @returns {Promise<Array>}
 */
export async function rerankHits(db, config, query, hits, limit, options = {}) {
  const list = Array.isArray(hits) ? hits : []
  const finalLimit = clamp(Math.round(num(limit, list.length)), 1, 50)
  if (!isRerankEnabled(config) || list.length === 0) return list.slice(0, finalLimit)

  const cfg = rerankConfigOf(config)
  const pool = list.slice(0, cfg.topN)
  const documents = pool.map(hit => [hit.title, hit.summary].filter(Boolean).join('\n'))
  const results = await rerankDocuments(config, query, documents, options)

  if (results === null) {
    // 服务不通或格式不对。退回混合分，记一条日志，调用方照常拿到结果。
    try {
      logOperation(db, {
        action: 'search',
        target: 'rerank',
        result: 'fail',
        detail: '重排服务不可用，本轮回退混合分',
        session: 'system',
      })
    } catch {
      // 日志写不进去也不影响检索本身。
    }
    return list.slice(0, finalLimit)
  }

  return applyRerank(pool, results, { limit: finalLimit, minScore: cfg.minScore })
}

/**
 * 完整检索链路。向量混合之后按需重排。
 *
 * 没开向量也没开重排时，结果与 searchCards 完全等价。
 * 开了重排会先向底层多要 TopN 条候选，重排完再截回 limit。
 */
export async function searchCardsWithEmbedding(db, args, config, now, options = {}) {
  const cfg = config ?? {}
  const finalLimit = normalizeHitsLimit(args?.limit ?? cfg.topK, 8)
  const rerankOn = isRerankEnabled(cfg)
  const topN = rerankOn ? rerankConfigOf(cfg).topN : 0

  let queryVector = null
  if (isEmbeddingEnabled(cfg)) {
    queryVector = await embedText(cfg, String(args?.query ?? ''), {
      fetcher: options.fetcher,
      signal: options.signal,
    })
  }

  // 开重排时多要一些候选，重排池才够深。
  const candidateArgs = rerankOn
    ? { ...args, limit: Math.max(finalLimit, topN) }
    : args
  const base = searchCards(db, candidateArgs, cfg, now, { ...options, queryVector })

  if (!rerankOn || !Array.isArray(base.hits) || base.hits.length === 0) {
    return { ...base, hits: (base.hits ?? []).slice(0, finalLimit) }
  }

  const hits = await rerankHits(db, cfg, String(args?.query ?? ''), base.hits, finalLimit, options)
  return { ...base, hits }
}

function doSearchCards(db, args, config, now, options = {}) {
  const startedAt = Date.now()
  const at = now == null ? nowSec() : Number(now)
  const cfg = config ?? {}
  const random = typeof options?.random === 'function' ? options.random : Math.random

  const query = String(args?.query ?? '').trim()
  const line = LINES.includes(args?.line) ? args.line : (LINES.includes(cfg.lineDefault) ? cfg.lineDefault : 'all')
  const status = ['active', 'archived', 'all'].includes(args?.status) ? args.status : 'active'
  const limit = normalizeHitsLimit(args?.limit ?? cfg.topK, 8)
  const candidates = clamp(num(cfg.candidates, 50), 10, 200)
  const includeBody = args?.include_body === true
  const source = ['tool', 'panel', 'auto'].includes(args?.source) ? args.source : 'tool'
  const threshold = num(cfg.archiveThreshold, 0.21)
  // 查询向量由 searchCardsWithEmbedding 先算好传进来，没有就是纯词法。
  const queryVector = Array.isArray(options?.queryVector) && options.queryVector.length > 0
    ? options.queryVector
    : null

  if (!query) {
    logRecall(db, { query, line, hits: 0, top_ids: [], ms: Date.now() - startedAt, source })
    return emptyResult(db, query, line, 'empty_tokens')
  }

  let terms = []
  try {
    terms = queryTerms(query)
  } catch {
    terms = []
  }
  if (!terms.length) {
    logRecall(db, { query, line, hits: 0, top_ids: [], ms: Date.now() - startedAt, source })
    return emptyResult(db, query, line, 'empty_tokens')
  }

  let matchExpr = ''
  try {
    matchExpr = matchExpression(terms)
  } catch {
    matchExpr = ''
  }
  if (!matchExpr) {
    logRecall(db, { query, line, hits: 0, top_ids: [], ms: Date.now() - startedAt, source })
    return emptyResult(db, query, line, 'empty_tokens')
  }

  const where = []
  const params = [matchExpr, candidates]

  if (status !== 'all') {
    where.push('c.status = ?')
    params.push(status)
  }
  if (line !== 'all') {
    where.push('c.line = ?')
    params.push(line)
  }
  if (args?.layer) {
    where.push('c.layer = ?')
    params.push(String(args.layer))
  }
  const kinds = Array.isArray(args?.kind)
    ? args.kind.filter(Boolean).map(String)
    : String(args?.kind ?? '').split(',').map(s => s.trim()).filter(Boolean)
  if (kinds.length) {
    where.push(`c.kind in (${kinds.map(() => '?').join(',')})`)
    params.push(...kinds)
  }

  const tail = where.length ? `and ${where.join(' and ')}` : ''

  // FTS 命中先取再关联，不写成 join 后再 order by bm25。
  const runMatch = expression => db
    .prepare(`with hit as (
      select rowid as rid, bm25(cards_fts, 1.0) as bm
      from cards_fts where cards_fts match ?
      order by bm limit ?
    )
    select c.*, hit.bm as bm from hit join cards c on c.id = hit.rid
    where 1 = 1 ${tail}
    order by hit.bm`)

  let rows = []
  let queryError = null
  let tier = 'exact'

  try {
    rows = runMatch(matchExpr).all(...params)
  } catch (error) {
    queryError = error?.message ?? String(error)
  }

  if (queryError !== null) {
    // 查询执行出错不能装成「没搜到」，记一条 hits=-1 的日志便于排查。
    logRecall(db, { query, line, hits: -1, top_ids: [], ms: Date.now() - startedAt, source })
    return { ok: true, query, line, tier: 'exact', hits: [], degraded: null, hint: 'query_failed', error: queryError }
  }

  // 第二层。精确的「全部词都要中」没命中，放成「任一命中」再试一次。
  if (!rows.length && terms.length > 1) {
    const looseExpr = looseExpression(terms)
    if (looseExpr) {
      try {
        const looseRows = runMatch(looseExpr).all(looseExpr, candidates, ...params.slice(2))
        if (looseRows.length) {
          rows = looseRows
          tier = 'fuzzy'
        }
      } catch {
        // 降级也失败就继续走兜底。
      }
    }
  }

  // 第三层。还是没有命中就返回库里概况让调用方换词。
  if (!rows.length) {
    const fallback = fallbackContext(db)
    logRecall(db, { query, line, hits: 0, top_ids: [], ms: Date.now() - startedAt, source })
    return { ok: true, query, line, tier: 'fallback', hits: [], degraded: null, hint: 'no_match', fallback }
  }

  const weights = resolveWeights(db)

  let bmBest = Infinity
  let bmWorst = -Infinity
  for (const row of rows) {
    const bm = num(row.bm, 0)
    if (bm < bmBest) bmBest = bm
    if (bm > bmWorst) bmWorst = bm
  }

  const windowMap = loadWindows(db, rows.map(row => row.window_id))
  const linkSet = linkedIds(db, rows.map(row => row.id))

  // 跨线均衡：line='all' 且两线都有候选时给 1；只有一线时轻微抑权。
  const linesPresent = new Set(rows.map(row => row.line))
  const crossLine = line === 'all' && linesPresent.size > 1
  const lineBoostOf = () => {
    if (line !== 'all') return 1
    if (!crossLine) return 0.6
    return 1
  }

  // 当前正开着的窗口。窗口关了立刻失效。
  const liveWindows = db
    .prepare("select id, starts_at, ends_at from event_windows where status = 'open' and starts_at <= ? and ends_at >= ?")
    .all(at, at)
  const activeWindowIds = new Set(liveWindows.map(row => Number(row.id)))
  // 还没开始但在 72 小时内的窗口，给一档弱的预热提权。
  const upcomingWindowIds = new Set(
    db.prepare("select id from event_windows where status = 'open' and starts_at > ? and starts_at <= ?")
      .all(at, at + UPCOMING_WINDOW_SEC)
      .map(row => Number(row.id)),
  )

  const makeHit = (row, score, extra = {}) => {
    const r = retrievability(
      { stability: row.stability, last_review_at: row.last_review_at, layer: row.layer, line: row.line },
      at,
    )
    const windowId = row.window_id == null ? null : Number(row.window_id)
    const win = windowId == null ? null : windowMap.get(windowId)
    const tags = parseTags(row.tags)
    const isFaded = row.layer === FADED_LAYER
    const confScore = num(row.confidence, 0.7)
    const prob = maskingProbability(r, threshold)
    const title = String(row.title ?? '')
    const summary = String(row.summary ?? '')
    return {
      id: Number(row.id),
      line: row.line,
      kind: row.kind,
      layer: row.layer,
      status: row.status,
      // 模型看到的标题与摘要可能带星号，原值另存两个字段供面板与调试。
      title: maskText(title, prob, random),
      summary: maskText(summary, prob, random),
      title_plain: title,
      summary_plain: summary,
      ...(includeBody ? { body: row.body } : {}),
      tags,
      faded: isFaded,
      fuzzy: prob > 0,
      mask_probability: Math.round(prob * 1e4) / 1e4,
      confidence: confScore >= 0.9 ? 'confirmed' : confScore >= 0.55 ? 'inferred' : 'uncertain',
      score: Math.round(score * 1e4) / 1e4,
      retrievability: Math.round(r * 1e4) / 1e4,
      window: win
        ? { id: win.id, label: win.label, in_window: at >= win.starts_at && at <= win.ends_at }
        : null,
      archived: row.status === 'archived',
      propagated: extra.propagated === true,
      ...(extra.parentId == null ? {} : { propagated_from: extra.parentId }),
    }
  }

  const scored = rows.map((row) => {
    const r = retrievability(
      { stability: row.stability, last_review_at: row.last_review_at, layer: row.layer, line: row.line },
      at,
    )
    const rel = relevanceOf(num(row.bm, 0), bmBest, bmWorst)
    const lineBoost = lineBoostOf(row)
    const permanenceBoost = row.layer === 'permanent' ? 1 : 0
    const linkBoost = linkSet.has(Number(row.id)) ? 1 : 0
    const isFaded = row.layer === FADED_LAYER
    const fadedFactor = isFaded ? FADED_PENALTY : 1
    const confScore = num(row.confidence, 0.7)
    const confidenceFactor = confScore < LOW_CONFIDENCE_THRESHOLD ? LOW_CONFIDENCE_FACTOR : 1
    // 硬限制类的偏好卡提权，与其它提权同一层，走加法。
    const constraintBoost = row.pref_kind === 'constraint' ? PREF_CONSTRAINT_BOOST : 0
    const windowFactor = (() => {
      if (row.window_id == null) return 1
      const windowId = Number(row.window_id)
      if (activeWindowIds.has(windowId)) return ACTIVE_WINDOW_BOOST
      if (upcomingWindowIds.has(windowId)) return UPCOMING_WINDOW_BOOST
      return 1
    })()

    const lexical = (
      weights.retrievability * r
      + weights.relevance * rel
      + weights.line * lineBoost
      + weights.permanence * permanenceBoost
      + weights.link * linkBoost
      + constraintBoost
    ) * fadedFactor * confidenceFactor * windowFactor

    // 向量检索开了才混，没开时打分与加这一层之前一模一样。
    let score = lexical
    if (queryVector !== null && row.embedding != null) {
      const vectorScore = cosineSimilarity(queryVector, blobToVector(row.embedding))
      score = blendScore(lexical, vectorScore, cfg)
    }

    return makeHit(row, score)
  })

  scored.sort((a, b) => b.score - a.score || a.id - b.id)
  const primaryHits = scored.slice(0, limit)

  // 关联传播：主命中顺着 card_links 走一跳，把邻卡按折价捞进来。
  // 只走一跳不递归，只同线，同一张卡被多次传进来取最高分。
  const propagatedHits = []
  if (primaryHits.length) {
    const primaryById = new Map(primaryHits.map(hit => [hit.id, hit]))
    const primaryIds = [...primaryById.keys()]
    const holes = primaryIds.map(() => '?').join(',')
    const links = db
      .prepare(`select from_id, to_id from card_links where from_id in (${holes}) or to_id in (${holes})`)
      .all(...primaryIds, ...primaryIds)

    const best = new Map()
    for (const link of links) {
      const from = Number(link.from_id)
      const to = Number(link.to_id)
      const parent = primaryById.get(from) ?? primaryById.get(to)
      if (!parent) continue
      const childId = parent.id === from ? to : from
      if (primaryById.has(childId)) continue
      const candidate = Math.min(parent.score * PROPAGATE_FACTOR, parent.score - 0.0001)
      const previous = best.get(childId)
      if (!previous || candidate > previous.score) {
        best.set(childId, { score: candidate, parentId: parent.id })
      }
    }

    for (const [childId, info] of best) {
      const row = db.prepare('select * from cards where id = ?').get(childId)
      if (!row || row.status !== 'active') continue
      // 两线各自传播，跨线不传。
      if (row.line !== primaryById.get(info.parentId)?.line) continue
      if (line !== 'all' && row.line !== line) continue
      propagatedHits.push(makeHit(row, info.score, { propagated: true, parentId: info.parentId }))
    }
  }

  const combined = [...primaryHits, ...propagatedHits]
  combined.sort((a, b) => b.score - a.score || a.id - b.id)
  const hits = combined.slice(0, limit)

  logRecall(db, {
    query,
    line,
    hits: hits.length,
    top_ids: hits.map(hit => hit.id),
    ms: Date.now() - startedAt,
    source,
  })

  return {
    ok: true,
    query,
    line,
    tier,
    hits,
    degraded: null,
    hint: null,
  }
}

/**
 * 取一条卡的正文与标签，同时算一次检索折合。
 *
 * 归藏规则。同一张卡同一天只吃一次收益，取检索折合与真复习里高的那个。
 * 当天真复习已经吃过更高的一次，这里就返回 false，不重复写入。
 * 检索之后又真复习由 decay.onReview 处理，那边同样按当天基线与库值取高。
 *
 * @param {any} db
 * @param {number} id
 * @param {any} config
 * @param {number} [now]
 */
export function openCard(db, id, config, now) {
  const cardId = Number(id)
  const at = now == null ? nowSec() : Number(now)

  if (!Number.isFinite(cardId)) {
    const error = new Error('id 必须是整数')
    error.code = 'INVALID_ARG'
    throw error
  }

  const row = db.prepare('select * from cards where id = ?').get(cardId)
  if (!row) {
    const error = new Error(`归藏里没有 #${cardId} 这张卡`)
    error.code = 'NOT_FOUND'
    throw error
  }

  const card = {
    id: Number(row.id),
    title: String(row.title ?? ''),
    body: String(row.body ?? ''),
    tags: parseTags(row.tags),
    line: String(row.line ?? ''),
    layer: String(row.layer ?? ''),
    kind: String(row.kind ?? ''),
    status: String(row.status ?? ''),
    window_id: row.window_id == null ? null : Number(row.window_id),
  }

  const eligible = card.line === 'emotion' && card.layer !== 'permanent' && card.status === 'active'
  if (!eligible) return { ...card, reviewed: false, reason: 'not_eligible' }

  const before = Number(row.stability) || 0
  if (!(before > 0)) return { ...card, reviewed: false, reason: 'no_stability' }

  const share = Number(config?.recallReviewShare)
  const gainBase = Number(config?.reviewGain)
  const base = Number.isFinite(gainBase) && gainBase > 1 ? gainBase : DEFAULT_REVIEW_GAIN
  const portion = Number.isFinite(share) && share > 0 && share < 1 ? share : DEFAULT_RECALL_SHARE
  const baseline = dailyGainBase(db, cardId, at) ?? before
  const candidate = Math.min(365, baseline * Math.pow(base, portion))
  const after = Math.max(before, candidate)

  if (after === before) {
    // 当天已经吃过一次更高或相等的收益，这一次不写。
    return { ...card, reviewed: false, reason: 'same_day', stability_before: before, stability_after: before }
  }

  try {
    db.prepare('update cards set stability = ?, review_count = review_count + 1, updated_at = ? where id = ?')
      .run(after, at, cardId)
    db.prepare('insert into reviews(card_id, kind, retrievability, stability_before, stability_after, note, at) values (?,?,?,?,?,?,?)')
      .run(cardId, 'recall', 0, before, after, RECALL_FOLD_NOTE, at)
  } catch {
    return { ...card, reviewed: false, reason: 'write_failed' }
  }

  return { ...card, reviewed: true, reason: null, stability_before: before, stability_after: after }
}

/** 召回日志。 */
export function logRecall(db, entry) {
  const at = nowSec()
  try {
    db.prepare('insert into recall_log(query, line, hits, top_ids, ms, source, at) values (?,?,?,?,?,?,?)')
      .run(
        String(entry?.query ?? ''),
        String(entry?.line ?? 'all'),
        num(entry?.hits, 0),
        JSON.stringify(Array.isArray(entry?.top_ids) ? entry.top_ids : []),
        num(entry?.ms, 0),
        String(entry?.source ?? 'tool'),
        at,
      )
  } catch {
    // 日志写失败不影响检索本身。
  }
}

/** 供测试与工具层复用的权重读取。 */
export { DEFAULT_WEIGHTS, resolveWeights }
