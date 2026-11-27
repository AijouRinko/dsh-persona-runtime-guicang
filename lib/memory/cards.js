// 记忆卡：建卡、改卡、详情、列表、状态变更、修订留痕、导入导出。
// 只依赖 db.js 契约函数与 tokenize.js 契约函数，不引用其它业务模块。

import { logOperation, normalizeTags, parseTags, readSetting, readUnigramScope, toUnixSeconds, tx } from './db.js'
import { cardTokensOf, summaryOf } from './tokenize.js'

const LINES = ['emotion', 'work']
const KINDS = ['fact', 'state', 'preference', 'decision', 'lesson']
const LAYERS = ['normal', 'faded', 'permanent']
const STATUSES = ['pending', 'active', 'archived', 'trashed']

// 偏好分三层。只对 kind='preference' 的卡有效，别的类型一律存空串。
//   instruction 怎么回应的要求
//   constraint  硬限制
//   implicit    隐性倾向
export const PREF_KINDS = ['instruction', 'constraint', 'implicit']

/**
 * 偏好分层的取值折算。
 * 非偏好卡一律空串，传什么都不报错。偏好卡只收三个值，其余报 INVALID_ARG。
 */
export function preferKindOf(raw, kind) {
  if (String(kind ?? '') !== 'preference') return ''
  const value = String(raw ?? '').trim().toLowerCase()
  if (value === '') return ''
  if (!PREF_KINDS.includes(value)) {
    throw fail('INVALID_ARG', 'pref_kind 只能是 instruction、constraint 或 implicit')
  }
  return value
}

const SUMMARY_MAX = 160

// 归档原因枚举。compressed 只给历史数据用，新代码任何路径都不许再写。
// setStatus 与 archiveReasonOf 认可的六个可写值。压缩现在走层改造，不产生归档。
const ARCHIVE_REASONS_WRITABLE = ['decay', 'window_closed', 'state_expired', 'manual', 'merged', 'extracted']

// 列表排序口径。游标必须按同一组键做复合比较。
const SORT_SPECS = {
  recent: { column: 'c.created_at desc, c.id desc', keys: ['created_at', 'id'] },
  stability: { column: 'c.stability desc, c.id desc', keys: ['stability', 'id'] },
  score: { column: 'c.review_count desc, c.last_review_at desc, c.id desc', keys: ['review_count', 'last_review_at', 'id'] },
}

/**
 * 把调用方传进来的 reason 折算成归档原因枚举。
 * 传的就是枚举值就照用，传的是人话就落 manual。
 */
function archiveReasonOf(reason) {
  const text = String(reason ?? '').trim()
  return ARCHIVE_REASONS_WRITABLE.includes(text) ? text : 'manual'
}

// 状态词表与事实词表，建卡时做一次分类提示。
const STATE_WORDS = [
  '这些天', '这几天', '最近', '今天', '今晚', '明天', '这周', '本周', '目前', '现在', '暂时',
  '一会儿', '等我', '月底前',
  '没带', '不方便', '在忙', '开会中', '在路上', '出差', '休假', '生病', '住院', '考试周', '赶稿', '加班', '请假',
  '没法', '回不了', '上不了网', '手机没电', '没信号', '电脑不在身边',
]

const FACT_WORDS = [
  '去过', '看过', '参加过', '考完了', '交了', '做完了', '定了', '买了', '决定了', '已经',
  '我是', '我在读', '我住', '我学过', '我的专业', '我的习惯',
  '那晚', '那次', '当时',
]

const FLAG_STATE = '[state_hint]'
const FLAG_MIXED = '[mixed_class]'

// 系统标记。只有四条写入路径：宽限清扫给工作卡打 to_extract、窗口关窗打 event:past、
// 压缩时写 faded、历史数据里残留的 to_compress。建卡不许手写。
const SYSTEM_TAGS = ['to_compress', 'to_extract', 'faded', 'event:past']

// 置信度三档。模型与面板只传档位名，落库是 0 到 1 的数。
const CONFIDENCE_LEVELS = { confirmed: 0.95, inferred: 0.7, uncertain: 0.4 }
const CONFIDENCE_DEFAULT = 0.7

/** 档位名折算成数值。名字不认识返回 null，调用方据此报错。空值给默认。 */
function confidenceValue(level) {
  const text = String(level ?? '').trim().toLowerCase()
  if (!text) return CONFIDENCE_DEFAULT
  return Object.prototype.hasOwnProperty.call(CONFIDENCE_LEVELS, text) ? CONFIDENCE_LEVELS[text] : null
}

/** 数值折回档位名，给界面显示文字用，不暴露数字。 */
function confidenceLevel(value) {
  const score = num(value, CONFIDENCE_DEFAULT)
  if (score >= 0.9) return 'confirmed'
  if (score >= 0.55) return 'inferred'
  return 'uncertain'
}

/**
 * 改卡时的系统标记门槛。模型不能凭空把一张卡拉成「已压」或「事件已过去」，
 * 但压缩与关窗这两条合法路径要放行。
 *   faded      要求原卡已带 to_compress，或本来就是 faded，或原卡挂着窗口
 *   event:past 要求原卡挂着窗口
 *   to_compress 模型一律不许
 * 面板与系统不受这条限制。
 */
function guardSystemTagWrite(nextTags, row, oldTags, actor) {
  if (actor !== 'model') return
  for (const tag of nextTags) {
    if (!SYSTEM_TAGS.includes(tag)) continue
    if (oldTags.includes(tag)) continue
    if (tag === 'faded') {
      if (oldTags.includes('to_compress') || row.layer === 'faded' || row.window_id != null) continue
      throw fail('INVALID_ARG', 'faded 只能写给排队待压的卡或挂了窗口的经历卡')
    }
    if (tag === 'event:past') {
      if (row.window_id != null) continue
      throw fail('INVALID_ARG', 'event:past 只能写给挂了窗口的卡')
    }
    throw fail('INVALID_ARG', `${tag} 是系统标记，由系统维护，不能手写`)
  }
}

function nowSec() {
  return Math.floor(Date.now() / 1000)
}

function fail(code, message) {
  const err = new Error(message)
  err.code = code
  return err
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

function jsonText(value) {
  if (value === undefined) return null
  return JSON.stringify(value)
}

// 情感线基准稳定度 S0，默认 30 天。工作线不参与衰减，这个值只是占位。
export const EMOTION_INITIAL_STABILITY = 30

/** 建卡与恢复时的初始稳定度。两条线统一读配置，缺省三十。 */
export function initialStabilityFor(db, line) {
  if (line === 'work') return EMOTION_INITIAL_STABILITY
  return num(readSetting(db, 'emotionInitialStability', null), EMOTION_INITIAL_STABILITY)
}

function readAuditMode(db) {
  return readSetting(db, 'auditMode', 'none') === 'all' ? 'all' : 'none'
}

// 工作线与永久层 R 恒为 1，其余走 exp(-Δt/S)，压过的卡照常走曲线。
export function localRetrievability(row, at) {
  if (row.line === 'work') return 1
  if (row.layer === 'permanent') return 1
  const stability = num(row.stability, 0)
  if (!(stability > 0)) return 0
  const elapsedDays = Math.max(0, (at - num(row.last_review_at, 0)) / 86400)
  return clamp(Math.exp(-elapsedDays / stability), 0, 1)
}

function classifyFlags(kind, title, body) {
  if (kind !== 'fact') return []
  const text = `${title}\n${body}`
  const hasState = STATE_WORDS.some(word => text.includes(word))
  if (!hasState) return []
  const hasFact = FACT_WORDS.some(word => text.includes(word))
  return hasFact ? ['state_hint', 'mixed_class'] : ['state_hint']
}

function mergeSourceNote(note, flags) {
  const base = String(note ?? '').trim()
  if (!flags.length) return base
  const marks = flags.map(flag => (flag === 'mixed_class' ? FLAG_MIXED : FLAG_STATE))
  return [base, ...marks].filter(Boolean).join(' ')
}

function classifyFlagOf(row) {
  return String(row.source_note ?? '').includes(FLAG_MIXED) ? 'mixed_class' : null
}

function writeFts(db, id, tokens) {
  db.prepare('delete from cards_fts where rowid = ?').run(id)
  db.prepare('insert into cards_fts(rowid, tokens) values (?, ?)').run(id, tokens)
}

// 关联阈值。低于合并阈值，因为到 0.8 的卡下次扫描会被合并掉，写链接没意义。
const SIMILAR_LINK = 0.5
const LINK_POOL = 400

/** 归一化后取 bigram 集合，与合并那套同一口径。 */
function textGrams(text) {
  const chars = [...String(text ?? '')
    .toLowerCase()
    .replace(/[\s，。！？、；：""''（）()[\]{}【】…—\-·,.!?;:]/g, '')]
  const out = new Set()
  if (chars.length === 1) out.add(chars[0])
  for (let i = 0; i + 1 < chars.length; i += 1) out.add(chars[i] + chars[i + 1])
  return out
}

function gramOverlap(a, b) {
  if (a.size === 0 || b.size === 0) return 0
  let shared = 0
  for (const item of a) if (b.has(item)) shared += 1
  return shared / (a.size + b.size - shared)
}

/**
 * 两张卡的相似度。标题占六成、正文占四成，都是 bigram 重合率。
 * 与合并用同一套算法，只是阈值不同。
 */
export function cardSimilarity(a, b) {
  const titleScore = gramOverlap(textGrams(a?.title), textGrams(b?.title))
  const bodyScore = gramOverlap(textGrams(a?.body), textGrams(b?.body))
  return 0.6 * titleScore + 0.4 * bodyScore
}

/**
 * 给新卡找关联，写 card_links。
 * 单向写一条（from 是新卡），读的时候按 from 或 to 都能查到。
 */
function linkSimilarCards(db, card, at) {
  try {
    db.prepare('delete from card_links where from_id = ? and rel = ?').run(Number(card.id), 'related')
    const rows = db
      .prepare("select id, title, body from cards where id <> ? and status = 'active' order by updated_at desc limit ?")
      .all(Number(card.id), LINK_POOL)
    if (!rows.length) return 0
    const insert = db.prepare('insert or ignore into card_links(from_id, to_id, rel, weight, at) values (?,?,?,?,?)')
    let linked = 0
    for (const row of rows) {
      const score = cardSimilarity(card, row)
      if (score < SIMILAR_LINK) continue
      insert.run(Number(card.id), Number(row.id), 'related', Math.round(score * 1e4) / 1e4, at)
      linked += 1
    }
    return linked
  } catch {
    return 0
  }
}

/**
 * 复合游标条件。排序是 (k1, k2, …, id) 降序，对外游标只带最后一条的 id，
 * 这里按 id 取出那一行的排序键，再拼成「严格排在它后面」的条件。
 */
function cursorCondition(db, keys, cursorId) {
  const anchor = db
    .prepare(`select ${keys.map(key => `c.${key}`).join(', ')} from cards c where c.id = ?`)
    .get(cursorId)

  if (!anchor) {
    return { sql: 'c.id < ?', params: [cursorId] }
  }

  const parts = []
  const params = []
  for (let i = 0; i < keys.length; i += 1) {
    const equalities = []
    for (let j = 0; j < i; j += 1) {
      equalities.push(`c.${keys[j]} = ?`)
      params.push(anchor[keys[j]])
    }
    equalities.push(`c.${keys[i]} < ?`)
    params.push(anchor[keys[i]])
    parts.push(`(${equalities.join(' and ')})`)
  }
  return { sql: `(${parts.join(' or ')})`, params }
}

function loadWindows(db, ids, at) {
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
      in_window: at >= num(row.starts_at, 0) && at <= num(row.ends_at, 0),
    })
  }
  return map
}

function baseRow(row, at, windowMap) {
  const windowId = row.window_id == null ? null : Number(row.window_id)
  return {
    id: Number(row.id),
    line: row.line,
    kind: row.kind,
    layer: row.layer,
    status: row.status,
    title: row.title,
    summary: row.summary,
    tags: parseTags(row.tags),
    stability: num(row.stability, 0),
    difficulty: num(row.difficulty, 5),
    retrievability: localRetrievability(row, at),
    review_count: num(row.review_count, 0),
    lapse_count: num(row.lapse_count, 0),
    window_id: windowId,
    window: windowId == null ? null : (windowMap?.get(windowId) ?? null),
    created_at: num(row.created_at, 0),
    updated_at: num(row.updated_at, 0),
    last_review_at: num(row.last_review_at, 0),
    archived_at: row.archived_at == null ? null : Number(row.archived_at),
    archive_reason: row.archive_reason ?? '',
    confidence: confidenceLevel(row.confidence),
    pref_kind: row.pref_kind ?? '',
    classify_flag: classifyFlagOf(row),
  }
}

/**
 * 建卡。去重合并分支在这里收口。
 * @returns {{ok:true, card_id:number, merged:boolean, line:string, kind:string, layer:string,
 *   status:string, stability:number, window_id:number|null, window_created:boolean,
 *   classify_flag:string|null, changed_fields:string[]}}
 */
export function createCard(db, input) {
  const session = String(input?.session ?? 'tool')
  const titleForLog = String(input?.title ?? '').slice(0, 40)
  try {
    const result = doCreateCard(db, input)
    logOperation(db, {
      action: 'write',
      target: `card:${result.card_id}`,
      result: 'ok',
      detail: `${result.merged ? '合并到已有卡' : '新建'}｜${result.line === 'emotion' ? '情感线' : '工作线'}${result.kind}｜${titleForLog}`,
      session,
    })
    return result
  } catch (error) {
    logOperation(db, {
      action: 'write',
      target: 'card:',
      result: 'fail',
      detail: `${titleForLog}｜${briefError(error)}`,
      session,
    })
    throw error
  }
}

function doCreateCard(db, input) {
  const line = String(input?.line ?? '').trim()
  if (!LINES.includes(line)) throw fail('INVALID_ARG', 'line 必须是 emotion 或 work')

  const kind = String(input?.kind ?? '').trim()
  if (!KINDS.includes(kind)) {
    throw fail('INVALID_ARG', 'kind 必须是 fact/state/preference/decision/lesson')
  }

  const title = String(input?.title ?? '').trim()
  if (!title) throw fail('INVALID_ARG', 'title 不能为空')

  const body = String(input?.body ?? '').trim()
  if (!body) throw fail('INVALID_ARG', 'body 不能为空')

  const layer = String(input?.layer ?? 'normal').trim()
  if (!LAYERS.includes(layer)) throw fail('INVALID_ARG', 'layer 必须是 normal、faded 或 permanent')

  const permanenceReason = String(input?.permanence_reason ?? '').trim()
  if (layer === 'permanent' && !permanenceReason) {
    throw fail('INVALID_ARG', 'layer=permanent 时必须给 permanence_reason')
  }

  const tags = normalizeTags(input?.tags)
  // 偏好分层只认偏好卡，普通事实卡带上这一层也按空串存。
  const prefKind = preferKindOf(input?.pref_kind, kind)
  // 系统标记不收手写的。模型能自己写 faded，就能伪造「已经压过」的状态。
  const forged = tags.find(tag => SYSTEM_TAGS.includes(tag))
  if (forged) {
    throw fail('INVALID_ARG', `${forged} 是系统标记，由系统维护，不能手写`)
  }
  const summary = String(input?.summary ?? '').trim() || summaryOf(body, SUMMARY_MAX)
  const windowId = input?.window_id == null ? null : Number(input.window_id)
  const sourceNoteRaw = String(input?.source_note ?? '').trim()
  const sourceSession = String(input?.source_session ?? '').trim()
  const flags = classifyFlags(kind, title, body)
  const sourceNote = mergeSourceNote(sourceNoteRaw, flags)
  const at = nowSec()

  // 迁移老卡要按原日期落库。给了 created_at 就用它，没给用当前时间，不能是未来。
  let createdAt = at
  if (input?.created_at !== undefined && input?.created_at !== null && input?.created_at !== '') {
    const parsed = toUnixSeconds(input.created_at)
    if (parsed === null) throw fail('INVALID_ARG', 'created_at 不是合法时间，给 Unix 秒或 ISO 8601')
    if (parsed > at) throw fail('INVALID_ARG', 'created_at 不能是未来时间')
    createdAt = parsed
  }

  // 置信度只收档位名，模型不直接填数字。
  const confidence = confidenceValue(input?.confidence)
  if (confidence === null) {
    throw fail('INVALID_ARG', 'confidence 只收 confirmed、inferred、uncertain 三档')
  }

  return tx(db, () => {
    // 去重必须分线。情感线写一张「加班」，工作线再写一张「加班」是两件事。
    const dup = db
      .prepare("select * from cards where title = ? and line = ? and status in ('active','pending') order by id limit 1")
      .get(title, line)

    if (dup) {
      // 合并分支：正文为空不覆盖，追加一条修订，复习计数加一。
      const oldBody = String(dup.body ?? '')
      const nextBody = body || oldBody
      const bodyChanged = nextBody !== oldBody
      const nextCount = num(dup.review_count, 0) + 1
      db.prepare('update cards set body = ?, summary = ?, review_count = ?, updated_at = ? where id = ?')
        .run(nextBody, bodyChanged ? (String(input?.summary ?? '').trim() || summaryOf(nextBody, SUMMARY_MAX)) : dup.summary, nextCount, at, Number(dup.id))
      if (bodyChanged) {
        const tokens = cardTokensOf({ title: dup.title, body: nextBody, tags: parseTags(dup.tags) }, readUnigramScope(db))
        writeFts(db, Number(dup.id), tokens)
      }
      addRevision(
        db,
        Number(dup.id),
        'merge',
        { review_count: num(dup.review_count, 0), body: bodyChanged ? oldBody : null },
        { review_count: nextCount, body: bodyChanged ? nextBody : null },
        '标题重复，合并到已有卡',
        'system',
      )
      return {
        ok: true,
        card_id: Number(dup.id),
        merged: true,
        line: dup.line,
        kind: dup.kind,
        layer: dup.layer,
        status: dup.status,
        stability: num(dup.stability, 0),
        window_id: dup.window_id == null ? null : Number(dup.window_id),
        window_created: false,
        classify_flag: classifyFlagOf(dup),
        changed_fields: bodyChanged ? ['body', 'review_count'] : ['review_count'],
      }
    }

    const status = readAuditMode(db) === 'all' ? 'pending' : 'active'
    const stability = initialStabilityFor(db, line)
    const tagsJson = JSON.stringify(tags)

    const info = db
      .prepare(`insert into cards (
        line, kind, title, body, summary, tags, layer, status, stability, difficulty,
        last_review_at, review_count, lapse_count, window_id, permanence_reason,
        source_session, source_note, created_at, updated_at, archived_at, archive_reason, trashed_at, confidence,
        pref_kind
      ) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(
        line, kind, title, body, summary, tagsJson, layer, status, stability, 5,
        at, 0, 0, windowId, permanenceReason,
        sourceSession, sourceNote, createdAt, at, null, '', null, confidence,
        prefKind,
      )
    const id = Number(info.lastInsertRowid)

    writeFts(db, id, cardTokensOf({ title, body, tags }, readUnigramScope(db)))
    addRevision(db, id, 'create', null, { title, body, kind, layer, line, tags, window_id: windowId, status }, '建卡', 'model')
    linkSimilarCards(db, { id, title, body }, at)

    return {
      ok: true,
      card_id: id,
      merged: false,
      line,
      kind,
      layer,
      status,
      stability,
      window_id: windowId,
      window_created: input?.window_created === true,
      classify_flag: flags.includes('mixed_class') ? 'mixed_class' : null,
      changed_fields: ['create'],
    }
  })
}

/**
 * 改卡。只改给出的字段，逐字段比旧值，变了就写修订。
 * @returns {{ok:true, card_id:number, changed_fields:string[], status:string}}
 */
export function updateCard(db, id, patch, actor = 'model', reason = '') {
  const session = String(actor ?? 'model')
  try {
    const result = doUpdateCard(db, id, patch, actor, reason)
    if (result.changed_fields.length) {
      logOperation(db, {
        action: 'write',
        target: `card:${result.card_id}`,
        result: 'ok',
        detail: `改卡｜${result.changed_fields.join('、')}${reason ? `｜${String(reason).slice(0, 60)}` : ''}`,
        session,
      })
    }
    return result
  } catch (error) {
    logOperation(db, {
      action: 'write',
      target: `card:${Number(id) || ''}`,
      result: 'fail',
      detail: `改卡失败｜${briefError(error)}`,
      session,
    })
    throw error
  }
}

function doUpdateCard(db, id, patch, actor = 'model', reason = '') {
  const cardId = Number(id)
  if (!Number.isFinite(cardId)) throw fail('INVALID_ARG', 'id 必须是整数')

  const row = db.prepare('select * from cards where id = ?').get(cardId)
  if (!row) throw fail('NOT_FOUND', `卡 #${cardId} 不存在`)

  const input = patch ?? {}
  const at = nowSec()
  const changed = []
  const sets = []
  const values = []
  const pendingRevs = []
  let touchedFulltext = false
  let nextTitle = row.title
  let nextBody = row.body
  let nextTags = parseTags(row.tags)

  const push = (column, value, field) => {
    sets.push(`${column} = ?`)
    values.push(value)
    changed.push(field)
  }

  // 修订先攒起来，等字段全部校验通过再在事务里落，避免抛错后留半截记录。
  const note = (field, oldValue, newValue) => {
    pendingRevs.push({ field, oldValue, newValue })
  }

  // 分线可以改（分错了要能挪回来），改线留痕，field 记 line。
  if (input.line !== undefined) {
    const next = String(input.line).trim()
    if (!LINES.includes(next)) throw fail('INVALID_ARG', 'line 必须是 emotion 或 work')
    if (next !== row.line) {
      note('line', row.line, next)
      push('line', next, 'line')
    }
  }

  if (input.title !== undefined) {
    const next = String(input.title).trim()
    if (!next) throw fail('INVALID_ARG', 'title 不能为空')
    if (next !== row.title) {
      note('title', row.title, next)
      push('title', next, 'title')
      nextTitle = next
      touchedFulltext = true
    }
  }

  if (input.body !== undefined) {
    const next = String(input.body).trim()
    if (!next) throw fail('INVALID_ARG', 'body 不能为空')
    if (next !== row.body) {
      note('body', row.body, next)
      push('body', next, 'body')
      nextBody = next
      touchedFulltext = true
    }
  }

  if (input.tags !== undefined) {
    const next = normalizeTags(input.tags)
    const old = parseTags(row.tags)
    guardSystemTagWrite(next, row, normalizeTags(row.tags), actor)
    if (JSON.stringify(next) !== JSON.stringify(old)) {
      note('tags', old, next)
      push('tags', JSON.stringify(next), 'tags')
      nextTags = next
      touchedFulltext = true
    }
  }

  if (input.kind !== undefined) {
    const next = String(input.kind)
    if (!KINDS.includes(next)) {
      throw fail('INVALID_ARG', 'kind 必须是 fact/state/preference/decision/lesson')
    }
    if (next !== row.kind) {
      note('kind', row.kind, next)
      push('kind', next, 'kind')
    }
  }

  // 偏好分层跟 kind 联动。改 type 时按新类型折算，非偏好卡一律清空。
  if (input.kind !== undefined || input.pref_kind !== undefined) {
    const nextKind = input.kind !== undefined ? String(input.kind) : row.kind
    const oldPref = String(row.pref_kind ?? '')
    const nextPref = input.pref_kind !== undefined
      ? preferKindOf(input.pref_kind, nextKind)
      : (nextKind === 'preference' ? oldPref : '')
    if (nextPref !== oldPref) {
      note('pref_kind', oldPref, nextPref)
      push('pref_kind', nextPref, 'pref_kind')
    }
  }

  if (input.layer !== undefined) {
    const next = String(input.layer)
    if (!LAYERS.includes(next)) throw fail('INVALID_ARG', 'layer 必须是 normal、faded 或 permanent')
    const reasonText = String(input.permanence_reason ?? row.permanence_reason ?? '').trim()
    if (next === 'permanent' && !reasonText) {
      throw fail('INVALID_ARG', 'layer=permanent 时必须给 permanence_reason')
    }
    if (next !== row.layer) {
      note('layer', row.layer, next)
      push('layer', next, 'layer')
    }
    if (reasonText && reasonText !== row.permanence_reason) push('permanence_reason', reasonText, 'permanence_reason')
  }

  if (input.window_id !== undefined) {
    const next = input.window_id == null ? null : Number(input.window_id)
    const old = row.window_id == null ? null : Number(row.window_id)
    if (next !== old) {
      note('window_id', old, next)
      push('window_id', next, 'window_id')
    }
  }

  if (input.confidence !== undefined) {
    const next = confidenceValue(input.confidence)
    if (next === null) throw fail('INVALID_ARG', 'confidence 只收 confirmed、inferred、uncertain 三档')
    if (next !== num(row.confidence, CONFIDENCE_DEFAULT)) push('confidence', next, 'confidence')
  }

  if (input.status !== undefined) {
    const next = String(input.status)
    if (!STATUSES.includes(next)) throw fail('INVALID_ARG', 'status 取值不合法')
    if (next !== row.status) {
      note('status', row.status, next)
      push('status', next, 'status')
      if (next === 'archived') {
        push('archived_at', at, 'archived_at')
        push('archive_reason', archiveReasonOf(reason), 'archive_reason')
      } else if (next === 'active') {
        sets.push('archived_at = NULL')
        sets.push("archive_reason = ''")
        if (row.status === 'archived' || row.status === 'trashed') {
          push('stability', initialStabilityFor(db, row.line), 'stability')
          push('last_review_at', at, 'last_review_at')
        }
      } else if (next === 'trashed') {
        push('trashed_at', at, 'trashed_at')
      }
    }
  }

  if (input.summary !== undefined) {
    const next = String(input.summary).trim() || summaryOf(nextBody, SUMMARY_MAX)
    if (next !== row.summary) push('summary', next, 'summary')
  } else if (touchedFulltext) {
    // 正文或标题变了而没显式给摘要，重算成新正文的前 160 字。
    const next = summaryOf(nextBody, SUMMARY_MAX)
    if (next !== row.summary) push('summary', next, 'summary')
  }

  const nextStatus = input.status !== undefined ? String(input.status) : row.status

  if (!sets.length) {
    return { ok: true, card_id: cardId, changed_fields: [], status: nextStatus }
  }

  sets.push('updated_at = ?')
  values.push(at)
  values.push(cardId)

  tx(db, () => {
    db.prepare(`update cards set ${sets.join(', ')} where id = ?`).run(...values)
    for (const rev of pendingRevs) {
      addRevision(db, cardId, rev.field, rev.oldValue, rev.newValue, reason, actor)
    }
    if (touchedFulltext) {
      writeFts(db, cardId, cardTokensOf({ title: nextTitle, body: nextBody, tags: nextTags }, readUnigramScope(db)))
      linkSimilarCards(db, { id: cardId, title: nextTitle, body: nextBody }, at)
    }
  })

  return { ok: true, card_id: cardId, changed_fields: changed, status: nextStatus }
}

/**
 * 单卡详情。返回卡对象本身，并附带 revisions / reviews / links。
 */
export function getCard(db, id) {
  const cardId = Number(id)
  if (!Number.isFinite(cardId)) return null
  const row = db.prepare('select * from cards where id = ?').get(cardId)
  if (!row) return null

  const at = nowSec()
  const detail = baseRow(row, at, loadWindows(db, [row.window_id], at))
  detail.body = row.body
  detail.permanence_reason = row.permanence_reason ?? ''
  detail.source_session = row.source_session ?? ''
  detail.source_note = row.source_note ?? ''
  detail.trashed_at = row.trashed_at == null ? null : Number(row.trashed_at)

  detail.revisions = db
    .prepare('select id, field, old_value, new_value, reason, actor, at from card_revisions where card_id = ? order by at desc, id desc limit 100')
    .all(cardId)
    .map(rev => ({
      id: Number(rev.id),
      field: rev.field,
      old_value: rev.old_value,
      new_value: rev.new_value,
      reason: rev.reason ?? '',
      actor: rev.actor ?? 'model',
      at: Number(rev.at),
    }))

  detail.reviews = db
    .prepare('select id, kind, retrievability, stability_before, stability_after, note, at from reviews where card_id = ? order by at desc, id desc limit 50')
    .all(cardId)
    .map(rev => ({
      id: Number(rev.id),
      kind: rev.kind,
      retrievability: num(rev.retrievability, 0),
      stability_before: num(rev.stability_before, 0),
      stability_after: num(rev.stability_after, 0),
      note: rev.note ?? '',
      at: Number(rev.at),
    }))

  detail.links = db
    .prepare('select from_id, to_id, rel, weight, at from card_links where from_id = ? or to_id = ? order by at desc limit 50')
    .all(cardId, cardId)
    .map(link => ({
      from_id: Number(link.from_id),
      to_id: Number(link.to_id),
      rel: link.rel,
      weight: num(link.weight, 1),
      at: Number(link.at),
    }))

  return detail
}

/**
 * 列表。filter 形状见接口契约。
 * @returns {{items:Array, next_cursor:string, total:number}}
 */
export function listCards(db, filter = {}) {
  const at = nowSec()
  const limit = clamp(num(filter.limit, 20), 1, 100)
  const cursor = filter.cursor == null || filter.cursor === '' ? null : Number(filter.cursor)

  const sortKey = Object.prototype.hasOwnProperty.call(SORT_SPECS, String(filter.sort)) ? String(filter.sort) : 'recent'
  const spec = SORT_SPECS[sortKey]

  const where = []
  const params = []

  const status = filter.status ?? 'active'
  if (status && status !== 'all') {
    where.push('c.status = ?')
    params.push(String(status))
  }

  const line = filter.line
  if (line && line !== 'all') {
    where.push('c.line = ?')
    params.push(String(line))
  }

  const layer = filter.layer
  if (layer) {
    where.push('c.layer = ?')
    params.push(String(layer))
  }

  const kinds = Array.isArray(filter.kind)
    ? filter.kind.filter(Boolean).map(String)
    : String(filter.kind ?? '').split(',').map(s => s.trim()).filter(Boolean)
  if (kinds.length) {
    where.push(`c.kind in (${kinds.map(() => '?').join(',')})`)
    params.push(...kinds)
  }

  if (filter.window_id != null) {
    where.push('c.window_id = ?')
    params.push(Number(filter.window_id))
  }

  if (filter.from != null) {
    where.push('c.created_at >= ?')
    params.push(Number(filter.from))
  }

  if (filter.to != null) {
    where.push('c.created_at <= ?')
    params.push(Number(filter.to))
  }

  const q = String(filter.q ?? '').trim()
  if (q) {
    where.push('(c.title like ? or c.body like ? or c.tags like ?)')
    const like = `%${q}%`
    params.push(like, like, like)
  }

  const filterSql = where.length ? `where ${where.join(' and ')}` : ''
  const filterParams = params.slice()

  const pageWhere = where.slice()
  const pageParams = params.slice()
  if (cursor != null && Number.isFinite(cursor)) {
    const condition = cursorCondition(db, spec.keys, cursor)
    pageWhere.push(condition.sql)
    pageParams.push(...condition.params)
  }
  const pageSql = pageWhere.length ? `where ${pageWhere.join(' and ')}` : ''

  const rows = db
    .prepare(`select c.* from cards c ${pageSql} order by ${spec.column} limit ?`)
    .all(...pageParams, limit + 1)

  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  const windowMap = loadWindows(db, page.map(row => row.window_id), at)
  const items = page.map(row => baseRow(row, at, windowMap))

  const totalRow = db.prepare(`select count(*) as n from cards c ${filterSql}`).get(...filterParams)

  return {
    items,
    next_cursor: hasMore && items.length ? String(items[items.length - 1].id) : '',
    total: num(totalRow?.n, 0),
  }
}

/**
 * 状态变更。archived / trashed 不删行，恢复时重置稳定度与复习时间。
 * actor 记谁动的（model / panel / system）。
 */
export function setStatus(db, id, status, reason = '', actor = 'system') {
  const session = String(actor ?? 'system')
  const actionOf = { archived: 'archive', active: 'restore', trashed: 'trash', pending: 'write' }
  const action = actionOf[String(status)] ?? 'write'
  try {
    doSetStatus(db, id, status, reason, actor)
    logOperation(db, {
      action,
      target: `card:${Number(id) || ''}`,
      result: 'ok',
      detail: `${String(status)}${reason ? `｜${String(reason).slice(0, 80)}` : ''}`,
      session,
    })
  } catch (error) {
    logOperation(db, {
      action,
      target: `card:${Number(id) || ''}`,
      result: 'fail',
      detail: `${String(status)}失败｜${briefError(error)}`,
      session,
    })
    throw error
  }
}

function doSetStatus(db, id, status, reason = '', actor = 'system') {
  const cardId = Number(id)
  const target = String(status)
  if (!STATUSES.includes(target)) throw fail('INVALID_ARG', 'status 取值不合法')

  const row = db.prepare('select * from cards where id = ?').get(cardId)
  if (!row) throw fail('NOT_FOUND', `卡 #${cardId} 不存在`)
  if (row.status === target) return

  const at = nowSec()
  const sets = ['status = ?', 'updated_at = ?']
  const values = [target, at]

  if (target === 'archived') {
    // archive_reason 落枚举，reason 原样进 card_revisions.reason。
    sets.push('archived_at = ?', 'archive_reason = ?')
    values.push(at, archiveReasonOf(reason))
  } else if (target === 'active') {
    sets.push('archived_at = NULL')
    sets.push("archive_reason = ''")
    sets.push('trashed_at = NULL')
    if (row.status === 'archived' || row.status === 'trashed') {
      sets.push('stability = ?', 'last_review_at = ?')
      values.push(initialStabilityFor(db, row.line), at)
    }
  } else if (target === 'trashed') {
    sets.push('trashed_at = ?')
    values.push(at)
  } else if (target === 'pending') {
    sets.push('archived_at = NULL')
    sets.push("archive_reason = ''")
  }

  values.push(cardId)
  tx(db, () => {
    db.prepare(`update cards set ${sets.join(', ')} where id = ?`).run(...values)
    addRevision(db, cardId, 'status', row.status, target, reason, actor)
  })
}

/**
 * 物理删除。卡片、FTS 索引一起清，card_revisions / reviews / card_links 靠外键级联。
 * 只在面板勾了「彻底删除」并二次确认后调。
 */
export function deleteCard(db, id) {
  const cardId = Number(id)
  try {
    if (!Number.isFinite(cardId)) throw fail('INVALID_ARG', 'id 必须是整数')
    const row = db.prepare('select id from cards where id = ?').get(cardId)
    if (!row) throw fail('NOT_FOUND', `卡 #${cardId} 不存在`)

    tx(db, () => {
      // cards_fts 不绑外键，必须手动删。
      db.prepare('delete from cards_fts where rowid = ?').run(cardId)
      db.prepare('delete from cards where id = ?').run(cardId)
    })
    logOperation(db, { action: 'delete', target: `card:${cardId}`, result: 'ok', detail: '彻底删除', session: 'panel' })
  } catch (error) {
    logOperation(db, { action: 'delete', target: `card:${cardId || ''}`, result: 'fail', detail: briefError(error), session: 'panel' })
    throw error
  }
}

/** 统一的失败说明，避免把整段堆栈写进日志。 */
function briefError(error) {
  const message = String(error?.message ?? error ?? '未知错误')
  return message.length > 200 ? `${message.slice(0, 200)}…` : message
}

/**
 * 修订留痕。old_value 与 new_value 一律存 JSON 文本。
 */
export function addRevision(db, id, field, oldValue, newValue, reason = '', actor = 'model') {
  const cardId = Number(id)
  const at = nowSec()
  db.prepare('insert into card_revisions(card_id, field, old_value, new_value, reason, actor, at) values (?,?,?,?,?,?,?)')
    .run(cardId, String(field), jsonText(oldValue), jsonText(newValue), String(reason ?? ''), String(actor ?? 'model'), at)
  db.prepare('update cards set updated_at = ? where id = ?').run(at, cardId)
}

// ---------- 时间轴与矛盾对 ----------

/** 本地日期键，形如 2026-11-23。 */
function dateKey(seconds) {
  const d = new Date(Number(seconds) * 1000)
  const pad = value => String(value).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** 游标是「时间戳-编号」，解析不出返回 null。 */
function parseTimeCursor(raw) {
  if (raw === null || raw === undefined || raw === '') return null
  const text = String(raw)
  const cut = text.indexOf('-')
  if (cut <= 0) return null
  const at = Number(text.slice(0, cut))
  const id = Number(text.slice(cut + 1))
  if (!Number.isFinite(at) || !Number.isFinite(id)) return null
  return { at: Math.floor(at), id: Math.floor(id) }
}

/**
 * 时间轴。按卡片创建日期分组，日期倒序，组内按创建时间倒序。
 * 游标原样回传即可翻页，取「创建时间戳-编号」的复合键，
 * 同一秒建的多张卡也不会翻页错位。
 *
 * @returns {{ groups: Array<{date:string, items:Array}>, next_cursor: string }}
 */
export function listTimeline(db, filter = {}) {
  const limit = clamp(num(filter.limit, 50), 1, 200)
  const status = filter.status && filter.status !== 'all' ? String(filter.status) : 'active'
  const line = filter.line && filter.line !== 'all' ? String(filter.line) : null
  const cursor = parseTimeCursor(filter.cursor)

  const where = []
  const params = []
  if (status !== 'all') {
    where.push('status = ?')
    params.push(status)
  }
  if (line) {
    where.push('line = ?')
    params.push(line)
  }
  if (cursor) {
    where.push('(created_at < ? or (created_at = ? and id < ?))')
    params.push(cursor.at, cursor.at, cursor.id)
  }
  const whereSql = where.length ? `where ${where.join(' and ')}` : ''

  const rows = db
    .prepare(`select id, created_at, line, kind, layer, status, title, summary, tags from cards ${whereSql} order by created_at desc, id desc limit ?`)
    .all(...params, limit + 1)

  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  const groups = []
  const index = new Map()
  for (const row of page) {
    const date = dateKey(row.created_at)
    let group = index.get(date)
    if (!group) {
      group = { date, items: [] }
      index.set(date, group)
      groups.push(group)
    }
    group.items.push({
      id: Number(row.id),
      title: row.title,
      summary: row.summary,
      line: row.line,
      kind: row.kind,
      layer: row.layer,
      status: row.status,
      tags: parseTags(row.tags),
      created_at: Number(row.created_at),
    })
  }

  const last = page[page.length - 1]
  return {
    groups,
    next_cursor: hasMore && last ? `${Number(last.created_at)}-${Number(last.id)}` : '',
  }
}

/**
 * 矛盾候选。两两比较相似度，只取 0.3 到 0.7 这一段。
 * 要的是「结论打架」，不是「措辞不同」。0.7 到 0.8 那批说法有差但内容一致，
 * 塞进来会把近似配对全倒出来，真冲突反而被埋掉。0.8 以上归合并处理。
 * 不落库，按需算给面板看。矛盾判定需要模型，这里只出候选。
 */
export function findConflictPairs(db, options = {}) {
  const limit = clamp(num(options.limit, 30), 1, 100)
  const pool = clamp(num(options.pool, 300), 10, 800)
  const rows = db
    .prepare("select id, line, kind, title, body from cards where status = 'active' order by updated_at desc limit ?")
    .all(pool)

  const items = rows.map(row => ({
    id: Number(row.id),
    line: row.line,
    kind: row.kind,
    title: row.title,
    titleGrams: textGrams(row.title),
    bodyGrams: textGrams(row.body),
  }))

  const pairs = []
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const a = items[i]
      const b = items[j]
      const titleScore = gramOverlap(a.titleGrams, b.titleGrams)
      // 标题都不沾边，正文再像也到不了 0.3，先筛掉。
      if (titleScore < 0.1) continue
      const score = 0.6 * titleScore + 0.4 * gramOverlap(a.bodyGrams, b.bodyGrams)
      if (score < 0.3 || score >= 0.7) continue
      pairs.push({
        a: { id: a.id, title: a.title },
        b: { id: b.id, title: b.title },
        similarity: Math.round(score * 1e4) / 1e4,
      })
    }
  }

  pairs.sort((x, y) => y.similarity - x.similarity || x.a.id - y.a.id)
  return { pairs: pairs.slice(0, limit), pool: items.length, total: pairs.length }
}

// ---------- 导入导出 ----------

/** 导出格式标识与版本。以后加字段靠它兼容，旧版本导入要能认。 */
export const EXPORT_FORMAT = 'guizang-export'
export const EXPORT_VERSION = 1

const PROMPT_SLOTS = ['persona', 'memory_rule', 'preference', 'custom']
const WINDOW_CONFIDENCES = ['estimated', 'confirmed', 'inferred']
const WINDOW_STATUSES = ['open', 'closed', 'cancelled']
const LINK_RELS = ['related', 'merged', 'supersedes', 'same_event']
const MERGE_THRESHOLD = 0.8

/**
 * 整库导出。默认不带修订历史，带上文件会肥很多。
 * tags 导出成数组，其它列原样。
 */
export function exportLibrary(db, options = {}) {
  const includeRevisions = options?.revisions === true
  const at = nowSec()

  const cardsOut = db.prepare('select * from cards order by id').all().map((row) => {
    // 向量可以重算，导出不带，免得文件膨胀成几倍。导入后按需重建。
    const { embedding, ...rest } = row
    return { ...rest, tags: parseTags(row.tags) }
  })
  const windowsOut = db.prepare('select * from event_windows order by id').all()
  const promptsOut = db
    .prepare('select id, slot, title, body, sort, enabled, updated_at from prompts order by slot, sort, id')
    .all()
  const linksOut = db
    .prepare('select from_id, to_id, rel, weight, at from card_links order by from_id, to_id')
    .all()
  const revisionsOut = includeRevisions
    ? db.prepare('select card_id, field, old_value, new_value, reason, actor, at from card_revisions order by id').all()
    : []
  // 好感度流水单独一张表，整库导出要带上，不然换了库历史就断了。
  const affectionLogOut = db
    .prepare('select id, at, delta, before, after, level_before, level_after, source, reason from affection_log order by at asc, id asc')
    .all()

  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exported_at: at,
    counts: {
      cards: cardsOut.length,
      windows: windowsOut.length,
      prompts: promptsOut.length,
      links: linksOut.length,
      revisions: revisionsOut.length,
      affection_logs: affectionLogOut.length,
    },
    cards: cardsOut,
    windows: windowsOut,
    prompts: promptsOut,
    links: linksOut,
    revisions: revisionsOut,
    affection_log: affectionLogOut,
  }
}

/**
 * 导入。读同一份格式，落到当前库。
 *   id 全部重新发号，事件窗的引用跟着映射。
 *   相似度达到合并阈值的卡视为重复，跳过并计数，不硬塞。
 *   提示词按「同槽同标题」去重。
 */
export function importLibrary(db, payload, options = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw fail('INVALID_ARG', '导入内容必须是对象')
  }
  if (payload.format !== EXPORT_FORMAT) {
    throw fail('INVALID_ARG', `不是归藏的导出文件，format 应为 ${EXPORT_FORMAT}`)
  }
  const version = Number(payload.version)
  if (!Number.isFinite(version) || version < 1) {
    throw fail('INVALID_ARG', '导出文件缺少版本号')
  }
  if (version > EXPORT_VERSION) {
    throw fail('INVALID_ARG', `导出文件版本 ${version} 比当前支持的 ${EXPORT_VERSION} 新，先升级插件`)
  }

  const at = nowSec()
  const stats = { cards: 0, skipped: 0, windows: 0, prompts: 0, links: 0, revisions: 0, affection_logs: 0 }

  return tx(db, () => {
    // 一、事件窗。卡片要引用新 id，先落它。
    const windowMap = new Map()
    for (const win of Array.isArray(payload.windows) ? payload.windows : []) {
      if (!win || typeof win.label !== 'string' || win.label.trim() === '') continue
      const startsAt = num(win.starts_at, at)
      const endsAt = Math.max(startsAt, num(win.ends_at, at))
      const label = win.label.trim()
      const existingWin = db
        .prepare('select id from event_windows where label = ? and starts_at = ? limit 1')
        .get(label, startsAt)
      if (existingWin) {
        windowMap.set(Number(win.id), Number(existingWin.id))
        stats.skipped += 1
        continue
      }
      const info = db
        .prepare(`insert into event_windows
          (label, starts_at, ends_at, timezone, place, confidence, status, note, created_at, updated_at, grace_until)
          values (?,?,?,?,?,?,?,?,?,?,?)`)
        .run(
          label,
          startsAt,
          endsAt,
          String(win.timezone ?? 'Asia/Shanghai'),
          String(win.place ?? ''),
          WINDOW_CONFIDENCES.includes(win.confidence) ? win.confidence : 'estimated',
          WINDOW_STATUSES.includes(win.status) ? win.status : 'open',
          String(win.note ?? ''),
          num(win.created_at, at),
          num(win.updated_at, at),
          win.grace_until == null ? null : num(win.grace_until, at),
        )
      windowMap.set(Number(win.id), Number(info.lastInsertRowid))
      stats.windows += 1
    }

    // 二、卡片。id 重发，window_id 跟映射；重复的跳过。
    const cardMap = new Map()
    const existingRows = db
      .prepare("select id, line, title, body from cards where status = 'active'")
      .all()
    const unigramScope = readUnigramScope(db)

    for (const card of Array.isArray(payload.cards) ? payload.cards : []) {
      if (!card || typeof card.title !== 'string' || card.title.trim() === '') continue
      const line = card.line === 'work' ? 'work' : 'emotion'
      const kind = KINDS.includes(card.kind) ? card.kind : 'fact'
      // 导入也守同一条规则，非偏好卡的分层一律空串。
      const prefKind = preferKindOf(card.pref_kind, kind)
      const body = String(card.body ?? '')
      const incoming = { title: card.title.trim(), body }

      const duplicate = existingRows.find(row => row.line === line && cardSimilarity(incoming, row) >= MERGE_THRESHOLD)
      if (duplicate) {
        stats.skipped += 1
        continue
      }

      const tags = normalizeTags(card.tags)
      const layer = LAYERS.includes(card.layer) ? card.layer : 'normal'
      const status = STATUSES.includes(card.status) ? card.status : 'active'
      const windowId = card.window_id == null ? null : (windowMap.get(Number(card.window_id)) ?? null)
      const rawConfidence = card.confidence
      const confidence = typeof rawConfidence === 'number' && rawConfidence >= 0 && rawConfidence <= 1
        ? rawConfidence
        : confidenceValue(rawConfidence)
      const createdAt = Math.min(num(card.created_at, at), at)

      const info = db
        .prepare(`insert into cards (
          line, kind, title, body, summary, tags, layer, status, stability, difficulty,
          last_review_at, review_count, lapse_count, window_id, permanence_reason,
          source_session, source_note, created_at, updated_at, archived_at, archive_reason, trashed_at,
          grace_until, confidence, topped_at, pref_kind
        ) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(
          line,
          kind,
          incoming.title,
          body,
          String(card.summary ?? '') || summaryOf(body, SUMMARY_MAX),
          JSON.stringify(tags),
          layer,
          status,
          num(card.stability, EMOTION_INITIAL_STABILITY),
          num(card.difficulty, 5),
          num(card.last_review_at, at),
          num(card.review_count, 0),
          num(card.lapse_count, 0),
          windowId,
          String(card.permanence_reason ?? ''),
          String(card.source_session ?? ''),
          String(card.source_note ?? ''),
          createdAt,
          Math.max(createdAt, num(card.updated_at, at)),
          card.archived_at == null ? null : num(card.archived_at, at),
          String(card.archive_reason ?? ''),
          card.trashed_at == null ? null : num(card.trashed_at, at),
          card.grace_until == null ? null : num(card.grace_until, at),
          confidence === null ? CONFIDENCE_DEFAULT : confidence,
          card.topped_at == null ? null : num(card.topped_at, at),
          prefKind,
        )
      const newId = Number(info.lastInsertRowid)

      writeFts(db, newId, cardTokensOf({ title: incoming.title, body, tags }, unigramScope))
      cardMap.set(Number(card.id), newId)
      existingRows.push({ id: newId, line, title: incoming.title, body })
      stats.cards += 1
    }

    // 三、关联。两边都映射得到才写。
    for (const link of Array.isArray(payload.links) ? payload.links : []) {
      const from = cardMap.get(Number(link?.from_id))
      const to = cardMap.get(Number(link?.to_id))
      if (!from || !to || from === to) continue
      const rel = LINK_RELS.includes(link.rel) ? link.rel : 'related'
      db.prepare('insert or ignore into card_links(from_id, to_id, rel, weight, at) values (?,?,?,?,?)')
        .run(from, to, rel, num(link.weight, 1), num(link.at, at))
      stats.links += 1
    }

    // 四、提示词。同槽同标题已存在就跳过。
    for (const item of Array.isArray(payload.prompts) ? payload.prompts : []) {
      if (!item || !PROMPT_SLOTS.includes(item.slot)) continue
      const title = String(item.title ?? '').trim()
      if (title === '') continue
      const exists = db
        .prepare('select id from prompts where slot = ? and title = ? limit 1')
        .get(item.slot, title)
      if (exists) continue
      db.prepare('insert into prompts(slot, title, body, sort, enabled, updated_at) values (?,?,?,?,?,?)')
        .run(item.slot, title, String(item.body ?? ''), num(item.sort, 100), item.enabled === 0 ? 0 : 1, num(item.updated_at, at))
      stats.prompts += 1
    }

    // 五、修订。只有导出时带上了才会进来。
    for (const rev of Array.isArray(payload.revisions) ? payload.revisions : []) {
      const cardId = cardMap.get(Number(rev?.card_id))
      if (!cardId) continue
      db.prepare('insert into card_revisions(card_id, field, old_value, new_value, reason, actor, at) values (?,?,?,?,?,?,?)')
        .run(
          cardId,
          String(rev.field ?? ''),
          rev.old_value ?? null,
          rev.new_value ?? null,
          String(rev.reason ?? ''),
          String(rev.actor ?? 'model'),
          num(rev.at, at),
        )
      stats.revisions += 1
    }

    // 六、好感度流水。按「时间加增量加原因」去重，同一份导两次不会翻倍。
    for (const item of Array.isArray(payload.affection_log) ? payload.affection_log : []) {
      const atSec = num(item?.at, 0)
      const delta = Math.round(num(item?.delta, 0))
      const reason = String(item?.reason ?? '')
      const exists = db
        .prepare('select 1 as hit from affection_log where at = ? and delta = ? and reason = ? limit 1')
        .get(atSec, delta, reason)
      if (exists) continue
      db.prepare('insert into affection_log(at, delta, before, after, level_before, level_after, source, reason) values (?,?,?,?,?,?,?,?)')
        .run(
          atSec,
          delta,
          Math.round(num(item?.before, 0)),
          Math.round(num(item?.after, 0)),
          String(item?.level_before ?? ''),
          String(item?.level_after ?? ''),
          String(item?.source ?? ''),
          reason,
        )
      stats.affection_logs += 1
    }

    return stats
  })
}
