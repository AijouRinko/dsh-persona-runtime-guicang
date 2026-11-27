// 事件台账：时间窗解析、修正留痕、关闭分流、相位判断。
// 只依赖 db.js 契约函数与 cards.js 契约函数。

import { appendSystemTag, logOperation, parseTags, readSetting } from './db.js'
import { addRevision, setStatus } from './cards.js'

const CONFIDENCES = ['estimated', 'confirmed', 'inferred']
const WINDOW_STATUSES = ['open', 'closed', 'cancelled']
const PHASES = ['past', 'active', 'upcoming']

// confidence 的档位，用于「提升一档」。confirmed 最高。
const CONFIDENCE_RANK = { inferred: 0, estimated: 1, confirmed: 2 }
const RANK_CONFIDENCE = ['inferred', 'estimated', 'confirmed']

const HOUR = 3600
const DAY = 86400

const DEFAULT_STATE_TTL_HOURS = 72

function nowSec() {
  return Math.floor(Date.now() / 1000)
}

function num(value, fallback) {
  // null 与空串走 fallback。Number(null) 是 0，不拦就会把缺省参数吃成 0。
  if (value === null || value === undefined || value === '') return fallback
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function fail(code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

function stateTtlHours(db) {
  return num(readSetting(db, 'defaultStateTtlHours', null), DEFAULT_STATE_TTL_HOURS)
}

// 经历类宽限天数。三到七天，按整窗复习过的天数在这区间里往右走：
// 复习得多的窗口说明这件事还在用，处理之前多给几天。一天复习多次只算一天。
function graceDays(db, windowId, beforeAt) {
  const upper = num(readSetting(db, 'graceDays', null), 7)
  const floor = Math.min(3, upper)
  const row = db
    .prepare(`select count(distinct date(r.at, 'unixepoch', 'localtime')) as days
      from reviews r join cards c on c.id = r.card_id
      where c.window_id = ? and r.at < ?`)
    .get(Number(windowId), Number(beforeAt))
  return Math.min(upper, Math.max(floor, floor + num(row?.days, 0)))
}

/**
 * 整窗宽限天数，三到上界之间。复习延期时也用它重算。
 * 判据是这张窗口上所有卡复习过的不同日期数，一天多次只算一天。
 */
export function windowGraceDays(db, windowId, beforeAt) {
  return graceDays(db, windowId, beforeAt)
}

/**
 * 把窗口的宽限截止重置到「此刻加天数」。宽限期内显式复习时调。
 * 整窗一起延，不是每张卡各推各的。
 * 返回新的截止时间，窗口不在宽限期里时返回 null。
 */
export function extendWindowGrace(db, windowId, now) {
  const at = now == null ? nowSec() : Number(now)
  const row = db.prepare('select id, status, grace_until from event_windows where id = ?').get(Number(windowId))
  if (!row) return null
  if (row.status !== 'closed' || row.grace_until == null) return null
  if (Number(row.grace_until) <= at) return null
  const next = at + Math.round(graceDays(db, row.id, at) * 86400)
  db.prepare('update event_windows set grace_until = ?, updated_at = ? where id = ?').run(next, at, row.id)
  return next
}

// 时间统一转 Unix 秒。接受 ISO 8601 字符串、秒、毫秒。
function toUnix(value) {
  if (value == null || value === '') return null
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1e12 ? Math.floor(value / 1000) : Math.floor(value)
  }
  const ms = Date.parse(String(value))
  if (!Number.isFinite(ms)) return null
  return Math.floor(ms / 1000)
}

function raiseConfidence(level) {
  const rank = CONFIDENCE_RANK[level] ?? 1
  return RANK_CONFIDENCE[Math.min(RANK_CONFIDENCE.length - 1, rank + 1)]
}

function overlapRatio(aStart, aEnd, bStart, bEnd) {
  const overlap = Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart))
  const shortest = Math.max(1, Math.min(aEnd - aStart, bEnd - bStart))
  return overlap / shortest
}

function mapWindow(row, at) {
  return {
    id: Number(row.id),
    label: row.label,
    starts_at: num(row.starts_at, 0),
    ends_at: num(row.ends_at, 0),
    timezone: row.timezone ?? 'Asia/Shanghai',
    place: row.place ?? '',
    confidence: row.confidence ?? 'estimated',
    status: row.status ?? 'open',
    note: row.note ?? '',
    created_at: num(row.created_at, 0),
    updated_at: num(row.updated_at, 0),
    phase: windowPhase(row, at),
  }
}

/**
 * 解析要挂的窗口。window_id 优先于 window。
 * 返回 { id, created }，没有窗口时 id 为 null。
 */
export function resolveWindow(db, input, windowId, kind) {
  const at = nowSec()

  if (windowId != null && windowId !== '') {
    const id = Number(windowId)
    const row = db.prepare('select id from event_windows where id = ?').get(id)
    if (!row) throw fail('NOT_FOUND', `窗口 #${id} 不存在`)
    return { id, created: false }
  }

  if (!input) return { id: null, created: false }

  const label = String(input.label ?? '').trim()
  if (!label) throw fail('INVALID_ARG', 'window.label 不能为空')

  let startsAt = toUnix(input.starts_at)
  let endsAt = toUnix(input.ends_at)
  if (startsAt == null && endsAt == null) {
    throw fail('INVALID_ARG', 'window 至少要给 starts_at 或 ends_at')
  }

  let note = String(input.note ?? '').trim()
  if (startsAt != null && endsAt == null) {
    // 只给一个时间点时按 kind 推区间。
    if (kind === 'state') {
      endsAt = startsAt + stateTtlHours(db) * HOUR
    } else {
      const point = startsAt
      startsAt = point - 12 * HOUR
      endsAt = point + 12 * HOUR
    }
    note = note ? `${note} 区间为推定` : '区间为推定'
  } else if (startsAt == null && endsAt != null) {
    const point = endsAt
    startsAt = kind === 'state' ? point - stateTtlHours(db) * HOUR : point - DAY
    note = note ? `${note} 区间为推定` : '区间为推定'
  }

  if (startsAt > endsAt) throw fail('INVALID_ARG', 'starts_at 不能晚于 ends_at')

  const place = String(input.place ?? '').trim()
  const confidence = CONFIDENCES.includes(input.confidence) ? input.confidence : 'estimated'

  // 按 label 与时间重叠查已有窗口，重叠度 ≥ 50% 视为同一件事。
  const candidates = db
    .prepare("select * from event_windows where status = 'open' and label = ?")
    .all(label)
  for (const candidate of candidates) {
    const ratio = overlapRatio(startsAt, endsAt, num(candidate.starts_at, 0), num(candidate.ends_at, 0))
    if (ratio < 0.5) continue
    const nextConfidence = raiseConfidence(candidate.confidence)
    db.prepare('update event_windows set confidence = ?, updated_at = ? where id = ?')
      .run(nextConfidence, at, Number(candidate.id))
    return { id: Number(candidate.id), created: false }
  }

  const info = db
    .prepare(`insert into event_windows (label, starts_at, ends_at, timezone, place, confidence, status, note, created_at, updated_at)
      values (?,?,?,?,?,?,?,?,?,?)`)
    .run(
      label,
      startsAt,
      endsAt,
      String(input.timezone ?? 'Asia/Shanghai'),
      place,
      confidence,
      'open',
      note,
      at,
      at,
    )

  const newId = Number(info.lastInsertRowid)
  logOperation(db, {
    action: 'window_open',
    target: `window:${newId}`,
    result: 'ok',
    detail: `新建窗口｜${label}｜${confidence}`,
    session: 'tool',
  })
  return { id: newId, created: true }
}

/**
 * 修正窗口。只改给出的字段，逐字段留痕；改完 confidence 提到 confirmed，
 * 除非这次修正本身就是推断。
 */
export function reviseWindow(db, id, patch, source = '') {
  const windowId = Number(id)
  if (!Number.isFinite(windowId)) throw fail('INVALID_ARG', 'id 必须是整数')

  const row = db.prepare('select * from event_windows where id = ?').get(windowId)
  if (!row) throw fail('NOT_FOUND', `窗口 #${windowId} 不存在`)

  const input = patch ?? {}
  const at = nowSec()
  const next = {
    label: row.label,
    starts_at: num(row.starts_at, 0),
    ends_at: num(row.ends_at, 0),
    place: row.place ?? '',
    confidence: row.confidence ?? 'estimated',
    status: row.status ?? 'open',
    note: row.note ?? '',
  }

  const revisions = []

  if (input.label !== undefined) {
    const value = String(input.label).trim()
    if (!value) throw fail('INVALID_ARG', 'label 不能为空')
    if (value !== next.label) {
      revisions.push({ field: 'label', old_value: String(next.label), new_value: value })
      next.label = value
    }
  }

  for (const field of ['starts_at', 'ends_at']) {
    if (input[field] === undefined) continue
    const value = toUnix(input[field])
    if (value == null) throw fail('INVALID_ARG', `${field} 不是合法时间`)
    if (value !== next[field]) {
      revisions.push({ field, old_value: String(next[field]), new_value: String(value) })
      next[field] = value
    }
  }

  if (next.starts_at > next.ends_at) {
    throw fail('INVALID_ARG', 'starts_at 不能晚于 ends_at')
  }

  if (input.place !== undefined) {
    const value = String(input.place).trim()
    if (value !== next.place) {
      revisions.push({ field: 'place', old_value: String(next.place), new_value: value })
      next.place = value
    }
  }

  if (input.note !== undefined) {
    const value = String(input.note).trim()
    if (value !== next.note) {
      revisions.push({ field: 'note', old_value: String(next.note), new_value: value })
      next.note = value
    }
  }

  if (input.status !== undefined) {
    const value = String(input.status)
    if (!WINDOW_STATUSES.includes(value)) throw fail('INVALID_ARG', 'status 必须是 open/closed/cancelled')
    if (value !== next.status) {
      revisions.push({ field: 'status', old_value: String(next.status), new_value: value })
      next.status = value
    }
  }

  if (input.confidence !== undefined) {
    const value = String(input.confidence)
    if (!CONFIDENCES.includes(value)) {
      throw fail('INVALID_ARG', 'confidence 必须是 estimated/confirmed/inferred')
    }
    if (value !== next.confidence) {
      revisions.push({ field: 'confidence', old_value: String(next.confidence), new_value: value })
      next.confidence = value
    }
  }

  // 改完提到 confirmed，除非这次修正本身就是推断。
  const timeOrPlaceTouched = revisions.some(rev =>
    rev.field === 'starts_at' || rev.field === 'ends_at' || rev.field === 'label' || rev.field === 'place')
  const speculative = input.confidence === 'inferred'
  if (!speculative && timeOrPlaceTouched && next.confidence !== 'confirmed') {
    next.confidence = 'confirmed'
  }

  db.prepare(`update event_windows set
    label = ?, starts_at = ?, ends_at = ?, place = ?, confidence = ?, status = ?, note = ?, updated_at = ?
    where id = ?`)
    .run(next.label, next.starts_at, next.ends_at, next.place, next.confidence, next.status, next.note, at, windowId)

  for (const rev of revisions) {
    db.prepare('insert into window_revisions(window_id, field, old_value, new_value, source, at) values (?,?,?,?,?,?)')
      .run(windowId, rev.field, rev.old_value, rev.new_value, String(source ?? ''), at)
  }

  const updated = db.prepare('select * from event_windows where id = ?').get(windowId)
  if (revisions.length) {
    logOperation(db, {
      action: 'window_revise',
      target: `window:${windowId}`,
      result: 'ok',
      detail: `改窗｜${revisions.map(rev => rev.field).join('、')}｜${String(source ?? '').slice(0, 60)}`,
      session: 'tool',
    })
  }
  return { window: mapWindow(updated, at), revisions }
}

/**
 * 关窗并分流。
 *   永久层 → 不动。
 *   其余 → 整窗一起进宽限，截止时间记在窗口上，卡片自己不再记。
 *         宽限天数按整窗复习过的不同日期数算，三天打底往上走。
 *   fact 额外补 event:past 标签，标识这件事已经过去了。
 *
 * 这一层只记宽限，不进归档。宽限期满之后的分流在 decay.sweepGrace 里做。
 */
export function closeWindow(db, id) {
  const windowId = Number(id)
  if (!Number.isFinite(windowId)) throw fail('INVALID_ARG', 'id 必须是整数')

  const win = db.prepare('select * from event_windows where id = ?').get(windowId)
  if (!win) throw fail('NOT_FOUND', `窗口 #${windowId} 不存在`)
  if (win.status === 'closed') return { archived: 0, demoted: 0, untouched: 0, grace_until: win.grace_until ?? null }
  if (win.status === 'cancelled') throw fail('CONFLICT', '窗口已取消，不能关闭分流')

  const at = nowSec()
  const graceUntil = at + Math.round(graceDays(db, windowId, at) * 86400)

  const cards = db
    .prepare("select * from cards where window_id = ? and status in ('active','pending')")
    .all(windowId)

  let archived = 0
  let demoted = 0
  let untouched = 0

  for (const card of cards) {
    if (card.layer === 'permanent') {
      untouched += 1
      continue
    }

    const oldTags = parseTags(card.tags)
    const wantsPast = card.kind === 'fact' && !oldTags.includes('event:past')
    // 只追加不归一，关窗不能顺手改动用户原有的标签。
    const nextTags = wantsPast ? appendSystemTag(oldTags, 'event:past') : oldTags

    // 截止时间记在窗口上，卡片这一列留空，扫的时候按窗口查。
    db.prepare('update cards set tags = ?, updated_at = ? where id = ?')
      .run(JSON.stringify(nextTags), at, Number(card.id))
    if (wantsPast) {
      addRevision(db, Number(card.id), 'tags', oldTags, nextTags, '窗口结束，标记事件已过去', 'system')
    }
    demoted += 1
  }

  db.prepare("update event_windows set status = 'closed', grace_until = ?, updated_at = ? where id = ?")
    .run(graceUntil, at, windowId)

  logOperation(db, {
    action: 'window_close',
    target: `window:${windowId}`,
    result: 'ok',
    detail: `关窗分流｜进宽限 ${demoted} 张，不动 ${untouched} 张｜整窗截止 ${graceUntil}`,
    session: 'system',
  })

  return { archived, demoted, untouched, grace_until: graceUntil }
}

/**
 * 取消窗口。事情没发生，卡不该再挂在已取消的窗上。
 * 挂在这个窗上的卡 window_id 置空，status 与正文都不动。
 */
export function cancelWindow(db, id, reason = '') {
  const windowId = Number(id)
  if (!Number.isFinite(windowId)) throw fail('INVALID_ARG', 'id 必须是整数')

  const win = db.prepare('select * from event_windows where id = ?').get(windowId)
  if (!win) throw fail('NOT_FOUND', `窗口 #${windowId} 不存在`)

  const at = nowSec()
  const source = String(reason ?? '')

  if (win.status === 'cancelled') {
    return { window: mapWindow(win, at), affected: 0 }
  }
  if (win.status === 'closed') throw fail('CONFLICT', '窗口已关闭，不能取消')

  const cards = db.prepare('select id from cards where window_id = ?').all(windowId)

  db.prepare('update cards set window_id = null, updated_at = ? where window_id = ?').run(at, windowId)
  for (const card of cards) {
    addRevision(db, Number(card.id), 'window_id', windowId, null, `窗口取消｜${source.slice(0, 80)}`, 'panel')
  }

  db.prepare("update event_windows set status = 'cancelled', updated_at = ? where id = ?").run(at, windowId)
  db.prepare('insert into window_revisions(window_id, field, old_value, new_value, source, at) values (?,?,?,?,?,?)')
    .run(windowId, 'status', 'open', 'cancelled', source, at)

  logOperation(db, {
    action: 'window_cancel',
    target: `window:${windowId}`,
    result: 'ok',
    detail: `取消窗口｜解挂 ${cards.length} 张｜${source.slice(0, 60)}`,
    session: 'panel',
  })

  const updated = db.prepare('select * from event_windows where id = ?').get(windowId)
  return { window: mapWindow(updated, at), affected: cards.length }
}

/**
 * 当前正在进行的事件，拼成一行给提示词用。没有就返回空串。
 * 形如「当前正在进行的事件：挑战杯院赛，到 11 月 21 日」。
 */
export function activeEventsLine(db, now) {
  const at = now == null ? nowSec() : Number(now)
  let rows = []
  try {
    rows = db
      .prepare("select label, ends_at from event_windows where status = 'open' and starts_at <= ? and ends_at >= ? order by ends_at")
      .all(at, at)
  } catch {
    return ''
  }
  if (!rows.length) return ''

  const parts = rows.slice(0, 5).map((row) => {
    const end = new Date(Number(row.ends_at) * 1000)
    return `${row.label}，到 ${end.getMonth() + 1} 月 ${end.getDate()} 日`
  })
  return `当前正在进行的事件：${parts.join('；')}`
}

/**
 * 相位判断。时间决定 past / active / upcoming。
 */
export function windowPhase(win, now) {
  const at = now == null ? nowSec() : Number(now)
  const startsAt = num(win?.starts_at, 0)
  const endsAt = num(win?.ends_at, 0)
  if (endsAt < at) return 'past'
  if (startsAt > at) return 'upcoming'
  return 'active'
}

/**
 * 窗口列表。filter.status 缺省取全部；limit 默认 20。
 */
export function listWindows(db, filter = {}) {
  const at = nowSec()
  const limit = Math.min(200, Math.max(1, num(filter.limit, 20)))
  const status = filter.status && filter.status !== 'all' ? String(filter.status) : null

  const rows = status
    ? db.prepare('select * from event_windows where status = ? order by starts_at desc, id desc limit ?').all(status, limit)
    : db.prepare('select * from event_windows order by starts_at desc, id desc limit ?').all(limit)

  if (!rows.length) return []

  const ids = rows.map(row => Number(row.id))
  const holes = ids.map(() => '?').join(',')
  const counts = new Map()
  const countRows = db
    .prepare(`select window_id, count(*) as n from cards where window_id in (${holes}) group by window_id`)
    .all(...ids)
  for (const row of countRows) counts.set(Number(row.window_id), num(row.n, 0))

  return rows.map(row => ({
    ...mapWindow(row, at),
    card_count: counts.get(Number(row.id)) ?? 0,
  }))
}

export { PHASES, WINDOW_STATUSES, CONFIDENCES }
