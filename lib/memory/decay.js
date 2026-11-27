// 衰减与压缩：可提取度、复习更新、宽限期清扫、每月扫描（合并 + 归档）。
// 只依赖 db.js 契约函数与 cards.js 契约函数。
//
// 分层规则。归藏版与潮信版有两处不同，改动点都标在对应函数上方。
//   工作线不参与衰减，不因时间流逝归档、永不压缩，提取度恒为 1。内容重复时仍会被合并。
//   情感线走曲线。挂窗的经历卡在窗口宽限期满时直接褪色，等模型压缩成一句。
//   没挂窗的日常卡提取度掉到阈值以下进宽限，期满归档并扣一分。
//   压缩过的卡不冻结，照常走曲线，期满直接归档，没有第二道压缩。

import { appendSystemTag, logOperation, parseTags, pruneOperationLog, readSetting, tx } from './db.js'
import { addRevision, initialStabilityFor, setStatus } from './cards.js'
import { extendWindowGrace } from './window.js'
import { applyAffection } from '../affection.js'

const DAY = 86400
const SCAN_MIN_AGE_SEC = DAY

// 升进永久层加的好感度。这是系统自己给的奖励，不走模型通道。
const SYSTEM_PROMOTE_BONUS = 3

// 卡片被时间冲掉、沉进归档时扣的分，固定 -1。
const SYSTEM_DECAY_PENALTY = 1

// 检索折算写进 reviews 的固定备注。首次复习判据靠它区分「检索折合」与「真复习」。
export const RECALL_FOLD_NOTE = '取正文折合'

// 参数缺省值。settings 表里没有对应裸键时用这份。
const DEFAULT_CONFIG = {
  emotionInitialStability: 30,
  reviewGain: 1.5,
  recallReviewShare: 1 / 30,
  graceDays: 7,
  dailyGraceDays: 3,
  scanIntervalDays: 30,
  archiveThreshold: 0.21,
  stabilityMin: 0.5,
  stabilityMax: 365,
}

// 压缩与提炼都由模型在对话里做，扫描这一层只打标记或改层，不动正文。
const TO_COMPRESS_TAG = 'to_compress'
const TO_EXTRACT_TAG = 'to_extract'
const FADED_TAG = 'faded'

const REVIEW_KINDS = ['recall', 'useful', 'wrong', 'fix']
// 说错被指出算一次复习，错误纠正本来就是再巩固。没有「忘了」这一类，人不会主动说忘了。
const GROW_KINDS = ['recall', 'useful', 'wrong']
const DECAY_KINDS = []

// 判情绪峰值用的词表，够用就行，不做情感分析。
const EMOTION_WORDS = [
  '开心', '高兴', '喜欢', '爱', '讨厌', '生气', '难过', '失望', '害怕', '紧张',
  '累', '疲惫', '感动', '心疼', '委屈', '焦虑', '放心', '安心', '兴奋', '激动',
  '难受', '孤独', '想念', '舍不得', '痛', '笑', '哭', '慌',
]

function nowSec() {
  return Math.floor(Date.now() / 1000)
}

function num(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

// 参数优先级：显式 config > settings 表 > 默认值。
function resolveConfig(db, config) {
  const given = config ?? {}
  const pick = (field) => {
    const fromGiven = num(given[field], NaN)
    if (Number.isFinite(fromGiven)) return fromGiven
    return num(readSetting(db, field, null), DEFAULT_CONFIG[field])
  }
  return {
    emotionInitialStability: pick('emotionInitialStability'),
    reviewGain: pick('reviewGain'),
    recallReviewShare: pick('recallReviewShare'),
    graceDays: clamp(Math.round(pick('graceDays')), 3, 7),
    dailyGraceDays: clamp(Math.round(pick('dailyGraceDays')), 1, 30),
    scanIntervalDays: pick('scanIntervalDays'),
    archiveThreshold: pick('archiveThreshold'),
    stabilityMin: pick('stabilityMin'),
    stabilityMax: pick('stabilityMax'),
  }
}

/**
 * 可提取度 R = exp(-Δt / S)。
 * 永久层与工作线两者恒为 1，不参与衰减。
 * 压缩过的卡照常走曲线，从压缩那一刻重新计时。
 *
 * @param {{stability?:number, last_review_at?:number, layer?:string, line?:string}} card
 */
export function retrievability(card, now) {
  if (!card) return 0
  if (card.layer === 'permanent') return 1
  if (card.line === 'work') return 1
  const stability = num(card.stability, 0)
  if (!(stability > 0)) return 0
  const at = now == null ? nowSec() : Number(now)
  const elapsedDays = Math.max(0, (at - num(card.last_review_at, 0)) / DAY)
  return clamp(Math.exp(-elapsedDays / stability), 0, 1)
}

/**
 * 当天收益的基线稳定度。
 *
 * 「同一张卡同一天只吃一次收益，取检索折算与真复习里高的那个」这条规则的落点。
 * 当天第一条正向收益记录的 stability_before 就是当天基线，后面无论再来几次收益，
 * 一律拿基线重算，再与库里现有的稳定度取高。
 *
 * @returns {number|null} 当天还没有正向收益时返回 null
 */
export function dailyGainBase(db, cardId, at) {
  const row = db
    .prepare(`select stability_before from reviews
      where card_id = ? and kind in ('recall','useful')
        and date(at, 'unixepoch', 'localtime') = date(?, 'unixepoch', 'localtime')
      order by at asc, id asc limit 1`)
    .get(Number(cardId), Number(at))
  return row == null ? null : Number(row.stability_before)
}

/**
 * 这张卡有没有过显式复习。
 *
 * 检索折合写的 kind 也是 recall，靠固定备注排除。首次复习不吃间隔折扣，
 * 判据要能区分「只被检索折合过一次」与「真的复习过一次」，否则检索先发生一次，
 * 接下来的第一次真复习就拿不到满额增益。
 */
export function hasExplicitReview(db, cardId) {
  const row = db
    .prepare(`select count(*) as n from reviews
      where card_id = ?
        and (kind in ('useful','forgot','wrong','fix')
             or (kind = 'recall' and note <> ?))`)
    .get(Number(cardId), RECALL_FOLD_NOTE)
  return Number(row?.n ?? 0) > 0
}

/**
 * 算一次正向收益后的稳定度，带当天取高。
 *
 * @returns {{before:number, after:number, base:number, first:boolean}}
 */
export function gainStability(db, row, at, cfg) {
  const current = num(row.stability, 0)
  const base = dailyGainBase(db, row.id, at) ?? current
  const first = row.line === 'emotion' && !hasExplicitReview(db, row.id)
  const elapsedDays = Math.max(0, (at - num(row.last_review_at, 0)) / DAY)
  const ratio = first ? 1 : (base > 0 ? clamp(elapsedDays / base, 0, 1) : 1)
  const gain = 1 + (cfg.reviewGain - 1) * ratio
  const candidate = clamp(base * gain, cfg.stabilityMin, cfg.stabilityMax)
  // 一天只吃一次收益，取高的那个。检索折算先发生、真复习后发生时，
  // 真复习按基线重算，结果更高就顶上去。
  const after = Math.max(current, candidate)
  return { before: current, after, base, first }
}

/**
 * 复习。完整复习让稳定度翻倍，检索折合按 1/30 次复习算。
 * 情感线在宽限期内复习会把宽限截止往后推一个 graceDays。
 * 返回的 retrievability 是复习发生前那一刻的值。
 */
export function onReview(db, card, kind, note = '', now) {
  const cardId = Number(card?.id)
  const target = `card:${Number.isFinite(cardId) ? cardId : ''}`
  try {
    const result = doOnReview(db, card, kind, note, now)
    logOperation(db, {
      action: 'review',
      target,
      result: 'ok',
      detail: `${String(kind)}｜R=${Number(result.retrievability).toFixed(3)}｜S ${result.stability_before}→${result.stability_after}${note ? `｜${String(note).slice(0, 60)}` : ''}`,
      session: 'tool',
    })
    return result
  } catch (error) {
    logOperation(db, {
      action: 'review',
      target,
      result: 'fail',
      detail: `${String(kind)}失败｜${String(error?.message ?? error).slice(0, 200)}`,
      session: 'tool',
    })
    throw error
  }
}

function doOnReview(db, card, kind, note = '', now) {
  const reviewKind = String(kind ?? '')
  if (!REVIEW_KINDS.includes(reviewKind)) {
    const err = new Error('kind 必须是 recall/useful/wrong/fix')
    err.code = 'INVALID_ARG'
    throw err
  }

  const cardId = Number(card?.id)
  if (!Number.isFinite(cardId)) {
    const err = new Error('card 必须带 id')
    err.code = 'INVALID_ARG'
    throw err
  }

  const row = db.prepare('select * from cards where id = ?').get(cardId) ?? card
  const cfg = resolveConfig(db, null)
  const at = now == null ? nowSec() : Number(now)

  // 冻结的两种：永久层与工作线。压缩过的卡不再冻结，照常复习、照常衰减。
  const isFrozen = row.line === 'work' || row.layer === 'permanent'
  const stabilityBefore = num(row.stability, 0)
  const retrievableNow = retrievability(
    { stability: stabilityBefore, last_review_at: row.last_review_at, layer: row.layer, line: row.line },
    at,
  )

  let stabilityAfter = stabilityBefore
  let difficulty = num(row.difficulty, 5)
  let lapseCount = num(row.lapse_count, 0)
  let reviewCount = num(row.review_count, 0)
  let layer = row.layer

  if (GROW_KINDS.includes(reviewKind)) {
    if (isFrozen) {
      // 工作线与永久层不走增益，稳定度本来就不参与衰减。
    } else {
      const gained = gainStability(db, row, at, cfg)
      stabilityAfter = gained.after
    }
    reviewCount += 1
  } else if (DECAY_KINDS.includes(reviewKind)) {
    if (!isFrozen) stabilityAfter = Math.max(cfg.stabilityMin, stabilityBefore * 0.5)
    difficulty = Math.min(10, difficulty + 0.5)
    lapseCount += 1
  } else if (reviewKind === 'fix') {
    // 内容改对了，当一条新卡重新计时，难度不加。
    if (!isFrozen) {
      stabilityAfter = Math.max(cfg.stabilityMin, num(cfg.emotionInitialStability, 30))
    }
    reviewCount += 1
  }

  const refreshReviewAt = true

  const result = {
    stability_before: stabilityBefore,
    stability_after: stabilityAfter,
    retrievability: retrievableNow,
  }

  // 自动升永久层要两个条件，且顺序算数。
  //   一、稳定度先顶到上限，那一刻写进 topped_at 之后再不改。
  //   二、触顶之后再有三次显式 useful。触顶前攒的不算，触顶那一次自己也不算。
  // 检索会让 review_count 加一，所以判据查 reviews 表里 kind='useful' 的条数，不看总数。
  const existingTop = row.topped_at == null ? null : Number(row.topped_at)
  const willTop = existingTop === null && stabilityAfter >= cfg.stabilityMax
  const toppedAt = existingTop ?? (willTop ? at : null)

  let usefulAfterTop = 0
  if (toppedAt !== null) {
    usefulAfterTop = Number(
      db.prepare("select count(*) as n from reviews where card_id = ? and kind = 'useful' and at > ?")
        .get(cardId, toppedAt)?.n ?? 0,
    )
    if (reviewKind === 'useful' && at > toppedAt) usefulAfterTop += 1
  }

  const promoted = row.kind === 'preference' && layer !== 'permanent' && toppedAt !== null && usefulAfterTop >= 3
  if (promoted) layer = 'permanent'

  const sets = ['stability = ?', 'difficulty = ?', 'review_count = ?', 'lapse_count = ?', 'updated_at = ?']
  const values = [stabilityAfter, difficulty, reviewCount, lapseCount, at]
  if (refreshReviewAt) {
    sets.push('last_review_at = ?')
    values.push(at)
  }
  if (willTop) {
    // 首次触顶，记下时刻。之后不再改，判据要用它数「之后」的认可。
    sets.push('topped_at = ?')
    values.push(at)
  }
  if (promoted) {
    sets.push('layer = ?', 'permanence_reason = ?')
    values.push('permanent', '稳定度触顶后再获三次显式认可')
  }

  values.push(cardId)

  tx(db, () => {
    db.prepare('insert into reviews(card_id, kind, retrievability, stability_before, stability_after, note, at) values (?,?,?,?,?,?,?)')
      .run(cardId, reviewKind, retrievableNow, stabilityBefore, stabilityAfter, String(note ?? ''), at)
    db.prepare(`update cards set ${sets.join(', ')} where id = ?`).run(...values)
    if (promoted) {
      addRevision(db, cardId, 'layer', row.layer, 'permanent', '稳定度触顶后再获三次显式认可，自动升永久层', 'system')
      // 升永久是「反复确认过、值得永久留」的奖励，加三分。走 system 通道。
      try {
        applyAffection(db, {
          delta: SYSTEM_PROMOTE_BONUS,
          source: 'system',
          reason: `#${cardId} 升进永久层`,
        })
      } catch {
        // 好感度是附带动作，账记不上也得把复习办完。
      }
    }
  })

  // 宽限期内显式复习，等于说这件事还没结束，整窗往后延。
  // 只认 useful。检索折合不算，检索可能只是偶然翻到；wrong 与 fix 更不算。
  if (reviewKind === 'useful' && row.window_id != null) {
    try {
      extendWindowGrace(db, row.window_id, at)
    } catch {
      // 延期失败不该把复习这条业务拖下水。
    }
  }

  return result
}

/**
 * 压缩完成时重置衰减时钟。
 *
 * 归藏规则与潮信不同。潮信是稳定度乘一次复习增益，归藏直接重置回初始值三十。
 * 卡片压成一句之后已经重新记下，拿旧稳定度继续走会立刻再次掉到线下。
 *
 * 同时清掉窗口。压完的经历卡变成没窗口的日常情感卡，此后按日常那条路走，
 * 掉到阈值以下进宽限，期满归档。
 *
 * 只认图层转成 faded 的那一下，普通 fix 不重置时钟。
 * @returns {{stability_before:number, stability_after:number, retrievability:number}|null}
 */
export function onCompress(db, cardId, config) {
  const at = nowSec()
  const cfg = resolveConfig(db, config)
  const row = db.prepare('select * from cards where id = ?').get(Number(cardId))
  if (!row) return null
  const before = num(row.stability, 0)
  const reset = clamp(num(cfg.emotionInitialStability, 30), cfg.stabilityMin, cfg.stabilityMax)
  const was = retrievability(row, at)

  db.prepare('update cards set stability = ?, last_review_at = ?, grace_until = NULL, window_id = NULL, updated_at = ? where id = ?')
    .run(reset, at, at, Number(cardId))
  db.prepare('insert into reviews(card_id, kind, retrievability, stability_before, stability_after, note, at) values (?,?,?,?,?,?,?)')
    .run(Number(cardId), 'fix', was, before, reset, '压缩完成后稳定度重置回初始值', at)

  const after = { ...row, stability: reset, last_review_at: at, window_id: null }
  return {
    stability_before: before,
    stability_after: reset,
    retrievability: retrievability(after, at),
  }
}

// 归一化后比较用，去掉空白与常见标点。
function normalizeText(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[\s，。！？、；：""''（）()[\]{}【】…—\-·,.!?;:]/g, '')
    .trim()
}

function bigrams(text) {
  const chars = [...normalizeText(text)]
  const out = new Set()
  if (chars.length === 1) out.add(chars[0])
  for (let i = 0; i + 1 < chars.length; i += 1) out.add(chars[i] + chars[i + 1])
  return out
}

function jaccard(a, b) {
  if (a.size === 0 || b.size === 0) return 0
  let shared = 0
  for (const item of a) if (b.has(item)) shared += 1
  return shared / (a.size + b.size - shared)
}

const SIMILAR_TITLE = 0.8

// 层级分。差一个数量级，保证层级永远高于其它三项之和（最多 1730）。
const LAYER_SCORE = { permanent: 100000, normal: 10000, faded: 1000 }

/**
 * 合并时选谁存活。四个维度加总。
 *   层级权重最大，永久层不会被并掉。
 *   稳定度高、更新时间新、复习次数多都加分。
 * 同分才退回编号小的。
 */
function survivalScore(row, at) {
  const layer = LAYER_SCORE[row.layer] ?? 0
  const stability = Math.min(365, Math.max(0, num(row.stability, 0)))
  const days = Math.max(0, (at - num(row.updated_at, 0)) / 86400)
  const recency = Math.max(0, 365 - days)
  const reviews = Math.min(100, Math.max(0, num(row.review_count, 0))) * 10
  return {
    total: layer + stability + recency + reviews,
    layer,
    stability,
    recency,
    reviews,
  }
}

// 把保留理由写成一句话，方便倒查为什么是这张活下来。
function survivalReason(keeper, loser) {
  const k = keeper.score
  const l = loser.score
  if (k.layer !== l.layer) return `层级 ${keeper.row.layer} 高于 ${loser.row.layer}`
  if (k.stability !== l.stability) return `同层，稳定度 ${k.stability} 高于 ${l.stability}`
  if (k.recency !== l.recency) return '同层同稳定度，更新时间更近'
  if (k.reviews !== l.reviews) return '同层同稳定度，复习次数更多'
  return `分数相同，退回编号较小（#${keeper.id} 对 #${loser.id}）`
}

/**
 * 合并重复。完全重复与近似重复都直接合，不问人。
 * 存活方按综合评分选，不单看编号。
 *
 * 两条线都扫，因为重复是内容问题，跟衰不衰减是两件事。
 * 工作卡只有这一条归档路径，落库原因记 merged。
 */
function mergeDuplicates(db, at) {
  const rows = db
    .prepare("select * from cards where status = 'active' order by id")
    .all()
  const merged = []
  if (rows.length < 2) return merged

  const alive = new Set(rows.map(row => Number(row.id)))
  const index = rows.map(row => ({
    id: Number(row.id),
    title: normalizeText(row.title),
    body: normalizeText(row.body),
    grams: bigrams(row.title),
    row,
    score: survivalScore(row, at),
  }))

  const snapshot = entry => ({
    id: entry.id,
    title: entry.row.title,
    layer: entry.row.layer,
    stability: num(entry.row.stability, 0),
    review_count: num(entry.row.review_count, 0),
    score: Math.round(entry.score.total * 100) / 100,
  })

  for (let i = 0; i < index.length; i += 1) {
    const left = index[i]
    if (!alive.has(left.id)) continue
    for (let j = i + 1; j < index.length; j += 1) {
      const right = index[j]
      if (!alive.has(right.id)) continue
      // 两线逻辑分离，同标题也不跨线合并。
      if (left.row.line !== right.row.line) continue

      const sameTitle = left.title !== '' && left.title === right.title
      const sameBody = left.body !== '' && left.body === right.body
      const similar = jaccard(left.grams, right.grams) >= SIMILAR_TITLE
      if (!sameTitle && !sameBody && !similar) continue

      // 综合评分选存活方。严格大于才易主，同分保留编号小的那张。
      let keeper = left
      let loser = right
      if (right.score.total > left.score.total) {
        keeper = right
        loser = left
      }

      const why = sameTitle ? '标题完全重复' : sameBody ? '正文完全重复' : '标题近似'
      alive.delete(loser.id)
      setStatus(db, loser.id, 'archived', 'merged')
      addRevision(
        db,
        loser.id,
        'merge',
        snapshot(loser),
        snapshot(keeper),
        `${why}，合并｜保留理由：${survivalReason(keeper, loser)}`,
        'system',
      )
      merged.push({ from: loser.id, to: keeper.id })

      // 合并补一次真复习，按两张卡里最早那次复习的时刻算。
      // 同一天取高，不叠加；工作线与永久层不参与衰减，跳过。
      try {
        const fresh = db.prepare('select * from cards where id = ?').get(Number(keeper.id))
        if (fresh && fresh.line !== 'work' && fresh.layer !== 'permanent') {
          const earliest = Math.min(
            num(keeper.row.last_review_at, at),
            num(loser.row.last_review_at, at),
          )
          onReview(db, fresh, 'recall', `合并 #${loser.id}，按最早那张补一次复习`, earliest)
        }
      } catch {
        // 复习补记失败不影响合并本身。
      }

      if (loser === left) break
    }
  }
  return merged
}

function splitSentences(text) {
  return String(text ?? '')
    .split(/[。！？!?；;\n]+/)
    .map(item => item.trim())
    .filter(Boolean)
}

/**
 * 峰终压缩：留情绪峰值那一句和结束那一句，过程全丢。
 * 两句不同时用分号接成一条，正文只剩这一条。
 */
export function compressBody(body) {
  const sentences = splitSentences(body)
  if (sentences.length <= 1) return String(body ?? '').trim()

  let peakIndex = 0
  let peakScore = -1
  for (let i = 0; i < sentences.length; i += 1) {
    const hits = EMOTION_WORDS.reduce((sum, word) => sum + (sentences[i].includes(word) ? 1 : 0), 0)
    const score = hits * 1000 + sentences[i].length
    if (score > peakScore) {
      peakScore = score
      peakIndex = i
    }
  }

  const lastIndex = sentences.length - 1
  if (peakIndex === lastIndex) return sentences[lastIndex]
  return `${sentences[peakIndex]}；${sentences[lastIndex]}`
}

/**
 * 宽限期满的分流。归藏版分两趟，与潮信的差别在两处。
 *
 * 第一趟，挂窗的经历卡。窗口宽限到期后，工作卡打 to_extract 等模型提炼，
 * 普通层的情感卡直接褪成 faded 等模型压缩成一句。这一趟不归档、不扣好感。
 * 已经 faded 的卡跳过，等模型来压缩。
 *
 * 第二趟，没挂窗的日常情感卡。宽限到期后，提取度低于阈值的直接归档，
 * 归档原因记 decay，并扣好感一分。这一趟不压缩。
 *
 * 两趟都是平铺的，不 join。经历类的 cards.grace_until 恒为空，第二趟不会重复命中。
 */
export function sweepGrace(db, config, now) {
  const at = now == null ? nowSec() : Number(now)
  const cfg = resolveConfig(db, config)

  const marked = []
  const faded = []
  const archived = []
  let held = 0

  /** 给一张卡打系统标记。已经打过就跳过，不重复写修订。 */
  const stamp = (row, tag, label) => {
    const tags = parseTags(row.tags)
    if (tags.includes(tag)) {
      held += 1
      return false
    }
    const nextTags = appendSystemTag(row.tags, tag)
    try {
      db.prepare('update cards set tags = ?, updated_at = ? where id = ?')
        .run(JSON.stringify(nextTags), at, Number(row.id))
      addRevision(db, Number(row.id), 'tags', tags, nextTags, `宽限期满，${label}`, 'system')
      logOperation(db, {
        action: 'archive',
        target: `card:${row.id}`,
        result: 'ok',
        detail: `${label}｜正文不动`,
        session: 'system',
      })
      marked.push(Number(row.id))
      return true
    } catch (error) {
      logOperation(db, {
        action: 'archive',
        target: `card:${row.id}`,
        result: 'fail',
        detail: `标记失败｜${String(error?.message ?? error).slice(0, 160)}`,
        session: 'system',
      })
      held += 1
      return false
    }
  }

  /** 把一张卡沉进归档。压过的卡与日常卡都走这里。 */
  const archive = (row, detail) => {
    try {
      setStatus(db, Number(row.id), 'archived', 'decay', 'system')
      db.prepare('update cards set grace_until = NULL where id = ?').run(Number(row.id))
      logOperation(db, {
        action: 'archive',
        target: `card:${row.id}`,
        result: 'ok',
        detail,
        session: 'system',
      })
      archived.push(Number(row.id))
      return true
    } catch (error) {
      logOperation(db, {
        action: 'archive',
        target: `card:${row.id}`,
        result: 'fail',
        detail: `归档失败｜${String(error?.message ?? error).slice(0, 160)}`,
        session: 'system',
      })
      held += 1
      return false
    }
  }

  /**
   * 经历卡直接褪色。归藏新规则。
   * 只改层与标签，正文一个字不动，等模型压成一句。
   */
  const fade = (row) => {
    const tags = parseTags(row.tags)
    const nextTags = tags.includes(FADED_TAG) ? tags : appendSystemTag(tags, FADED_TAG)
    try {
      db.prepare("update cards set layer = 'faded', tags = ?, updated_at = ? where id = ?")
        .run(JSON.stringify(nextTags), at, Number(row.id))
      if (row.layer !== 'faded') {
        addRevision(db, Number(row.id), 'layer', row.layer, 'faded', '窗口宽限期满，经历卡褪色待压缩', 'system')
      }
      if (!tags.includes(FADED_TAG)) {
        addRevision(db, Number(row.id), 'tags', tags, nextTags, '窗口宽限期满，经历卡褪色待压缩', 'system')
      }
      logOperation(db, {
        action: 'archive',
        target: `card:${row.id}`,
        result: 'ok',
        detail: '褪色待压缩｜正文不动',
        session: 'system',
      })
      faded.push(Number(row.id))
      return true
    } catch (error) {
      logOperation(db, {
        action: 'archive',
        target: `card:${row.id}`,
        result: 'fail',
        detail: `褪色失败｜${String(error?.message ?? error).slice(0, 160)}`,
        session: 'system',
      })
      held += 1
      return false
    }
  }

  // 第一趟，挂窗的经历卡。窗口到期，挂在它上面的卡整批处理。
  const dueWindows = db
    .prepare(`select * from event_windows
      where status = 'closed' and grace_until is not null and grace_until <= ?`)
    .all(at)

  for (const windowRow of dueWindows) {
    const windowCards = db
      .prepare(`select * from cards
        where window_id = ? and layer in ('normal','faded') and status = 'active'`)
      .all(Number(windowRow.id))

    for (const row of windowCards) {
      // 工作线不参与衰减，提取度恒为一。到期是「这件事结束了，内容该收一收」，
      // 判据与情感卡不同，只打标记等模型提炼。
      if (row.line === 'work') {
        stamp(row, TO_EXTRACT_TAG, '标记待提炼')
        continue
      }

      // 压过的卡已经是一句了，没有可再压的内容，跳过等它走第二趟的日常路径。
      if (row.layer === 'faded') {
        held += 1
        continue
      }

      fade(row)
    }
  }

  // 第二趟，没挂窗的日常情感卡。截止时间记在卡片自己身上。
  const dueCards = db
    .prepare(`select * from cards
      where line = 'emotion' and layer in ('normal', 'faded') and status = 'active'
        and window_id is null and grace_until is not null and grace_until <= ?`)
    .all(at)

  for (const row of dueCards) {
    const r = retrievability(
      {
        stability: row.stability,
        last_review_at: row.last_review_at,
        layer: row.layer,
        line: row.line,
      },
      at,
    )
    if (r >= cfg.archiveThreshold) {
      held += 1
      continue
    }

    const ok = archive(row, row.layer === 'faded'
      ? `压过的卡期满归档｜提取度 ${r.toFixed(3)}｜不压缩`
      : `日常类期满归档｜提取度 ${r.toFixed(3)}｜不压缩`)
    if (!ok) continue
    // 一张卡被时间冲掉，扣一分。压缩过的也扣，压缩过不代表这段对现在还有份量。
    try {
      applyAffection(db, {
        delta: -SYSTEM_DECAY_PENALTY,
        source: 'system',
        reason: row.layer === 'faded'
          ? '一张压缩过的卡被时间冲掉，沉进归档'
          : '一张日常卡被时间冲掉，沉进归档',
      })
    } catch {
      // 账记不上也得把卡沉下去。
    }
  }

  return { marked, faded, archived, held }
}

/**
 * 每月扫描。
 *   一、合并同线重复，完全重复与近似的都直接合。
 *   二、提取度掉到阈值线、没挂事件窗的情感卡送进宽限期，固定三天。
 *   三、宽限期满分流。挂窗那趟褪色或打提炼标记，没挂窗那趟归档扣分。
 *   四、顺手清掉三十天前的操作日志。
 * 工作线与永久层在第一趟里跳过，工作卡只在合并时归档。
 */
export function scanArchive(db, config, now) {
  const at = now == null ? nowSec() : Number(now)
  const cfg = resolveConfig(db, config)

  const merged = mergeDuplicates(db, at)

  // 日常类，没挂过事件窗的。提取度掉到阈值线就进宽限，固定三天，期满归档。
  // 稳定度为零的不进，那是坏数据，提不出可提取度。
  const dailyGraceSec = Math.round(num(cfg.dailyGraceDays, DEFAULT_CONFIG.dailyGraceDays) * DAY)
  const drifted = db
    .prepare(`select * from cards
      where line = 'emotion' and layer in ('normal', 'faded') and status = 'active'
        and window_id is null and grace_until is null and stability > 0 and last_review_at < ?`)
    .all(at - SCAN_MIN_AGE_SEC)
  const entered = []
  for (const row of drifted) {
    const r = retrievability(
      { stability: row.stability, last_review_at: row.last_review_at, layer: row.layer, line: row.line },
      at,
    )
    if (r >= cfg.archiveThreshold) continue
    const graceUntil = at + dailyGraceSec
    try {
      db.prepare('update cards set grace_until = ?, updated_at = ? where id = ?')
        .run(graceUntil, at, Number(row.id))
      addRevision(db, Number(row.id), 'grace_until', null, graceUntil, '提取度掉到阈值线，进宽限期', 'system')
      entered.push(Number(row.id))
    } catch {
      // 单张进不去宽限不影响整轮扫描。
    }
  }

  const grace = sweepGrace(db, cfg, at)

  pruneOperationLog(db)

  const archived = [
    ...merged.map(item => ({ id: item.from, reason: 'merged' })),
    ...grace.archived.map(id => ({ id, reason: 'decay' })),
  ]

  return {
    archived,
    merged,
    marked: grace.marked,
    faded: grace.faded,
    enteredGrace: entered,
    held: grace.held,
  }
}

/** 供装配层与测试用的配置解析出口。 */
export { resolveConfig }
