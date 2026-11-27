/**
 * 归藏记忆与好感度服务。
 *
 * 对外一个工厂，装配层调一次。返回对象上带提示词文本、统计、状态与路由处理器。
 * 记忆与好感度的业务逻辑都在 lib/memory 与 lib/affection.js，这里只做串接。
 *
 * 路由前缀 /guizang/api，handleRoute 收到的 path 是去掉前缀之后的部分。
 */

import { listOperationLogs, openSharedDb, readSetting, writeSetting } from './db.js'
import * as cards from './cards.js'
import * as decay from './decay.js'
import * as win from './window.js'
import * as search from './search.js'
import * as recall from './recall.js'
import * as prompts from './prompts.js'
import * as embedding from './embedding.js'
import { buildToolDefinitions, executeAffection, executeReview, executeWrite, validateCardPatch } from './tools.js'
import { AFFECTION_DEFAULT, affectionSection as renderAffectionSection, getState as affectionState, applyAffection, migrateLegacyHistory } from '../affection.js'

/** 面板可改的十六个参数，顺序即接口返回顺序。 */
export const SETTINGS_FIELDS = [
  'archiveThreshold',
  'reviewGain',
  'emotionInitialStability',
  'recallReviewShare',
  'graceDays',
  'dailyGraceDays',
  'scanIntervalDays',
  'stabilityMax',
  'defaultStateTtlHours',
  'candidates',
  'topK',
  'lineDefault',
  'auditMode',
  'unigramScope',
  'backupRetentionDays',
  'injectPersona',
  'embeddingProvider',
  'embeddingModel',
  'embeddingBaseURL',
  'embeddingWeight',
  'embeddingMinScore',
  'rerankProvider',
  'rerankModel',
  'rerankBaseURL',
  'rerankTopN',
  'rerankMinScore',
]

/** 参数范围。面板回显与 PATCH 校验共用。 */
export const SETTINGS_RULES = {
  archiveThreshold: { min: 0, max: 0.8, default: 0.21 },
  reviewGain: { min: 0.5, max: 4, default: 1.5 },
  emotionInitialStability: { min: 1, max: 365, default: 30 },
  recallReviewShare: { min: 0, max: 1, default: 1 / 30 },
  graceDays: { min: 3, max: 7, integer: true, default: 7 },
  dailyGraceDays: { min: 1, max: 30, integer: true, default: 3 },
  scanIntervalDays: { min: 1, max: 365, integer: true, default: 30 },
  stabilityMax: { min: 30, max: 3650, default: 365 },
  defaultStateTtlHours: { min: 6, max: 720, default: 72 },
  candidates: { min: 10, max: 200, integer: true, default: 50 },
  topK: { min: 1, max: 20, integer: true, default: 8 },
  lineDefault: { values: ['emotion', 'work', 'all'], default: 'all' },
  auditMode: { values: ['none', 'all'], default: 'none' },
  unigramScope: { values: ['all', 'title'], default: 'all' },
  backupRetentionDays: { min: 1, max: 365, integer: true, default: 14 },
  injectPersona: { boolean: true, default: false },
  // 向量检索五项。默认关闭，关着的时候整条链路与纯词法一模一样。
  embeddingProvider: { values: ['none', 'ollama'], default: 'none' },
  embeddingModel: { string: true, default: '', maxLength: 200 },
  embeddingBaseURL: { string: true, default: 'http://127.0.0.1:11434', maxLength: 500 },
  embeddingWeight: { min: 0, max: 1, default: 0.4 },
  embeddingMinScore: { min: 0, max: 1, default: 0.35 },
  // 重排五项。默认关闭，关着时一次请求都不发。
  rerankProvider: { values: ['none', 'http'], default: 'none' },
  rerankModel: { string: true, default: '', maxLength: 200 },
  rerankBaseURL: { string: true, default: '', maxLength: 500 },
  rerankTopN: { min: 1, max: 50, integer: true, default: 10 },
  rerankMinScore: { min: 0, max: 1, default: 0.5 },
}

/** 固定值，不上面板。 */
export const FIXED_SETTINGS = { stabilityMin: 0.5, emotionInitialStabilityNote: '建卡统一读 30，按类型的表不再使用' }

/** 十六个参数的默认值快照。 */
export function defaultSettings() {
  const out = {}
  for (const key of SETTINGS_FIELDS) out[key] = SETTINGS_RULES[key].default
  return out
}

/** 把外部配置收进合法范围，坏值回落默认。 */
export function normalizeSettings(input) {
  const raw = input && typeof input === 'object' ? input : {}
  const out = defaultSettings()
  for (const key of SETTINGS_FIELDS) {
    const value = raw[key]
    if (value === undefined || value === null) continue
    const rule = SETTINGS_RULES[key]
    if (rule.boolean) {
      if (typeof value === 'boolean') out[key] = value
      continue
    }
    if (rule.string) {
      if (typeof value === 'string') {
        const trimmed = value.trim()
        out[key] = rule.maxLength ? trimmed.slice(0, rule.maxLength) : trimmed
      }
      continue
    }
    if (rule.values) {
      if (rule.values.includes(value)) out[key] = value
      continue
    }
    const n = Number(value)
    if (!Number.isFinite(n)) continue
    let next = Math.min(rule.max, Math.max(rule.min, n))
    if (rule.integer) next = Math.round(next)
    out[key] = next
  }
  out.enabled = raw.enabled !== false
  out.dataDir = typeof raw.dataDir === 'string' ? raw.dataDir : ''
  return out
}

/** PATCH 校验。返回 { ok, value } 或 { ok:false, message }。 */
export function validateSettingsPatch(patch) {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, message: '参数必须是对象。' }
  }
  const out = {}
  for (const [key, value] of Object.entries(patch)) {
    const rule = SETTINGS_RULES[key]
    if (rule === undefined) {
      return { ok: false, message: `不认识的参数 ${key}。可改的有 ${SETTINGS_FIELDS.join('、')}。` }
    }
    if (rule.boolean) {
      if (typeof value !== 'boolean') return { ok: false, message: `${key} 必须是 true 或 false。` }
      out[key] = value
      continue
    }
    if (rule.string) {
      if (typeof value !== 'string') return { ok: false, message: `${key} 必须是字符串。` }
      const trimmed = value.trim()
      if (rule.maxLength && trimmed.length > rule.maxLength) {
        return { ok: false, message: `${key} 最长 ${rule.maxLength} 字。` }
      }
      out[key] = trimmed
      continue
    }
    if (rule.values) {
      if (!rule.values.includes(value)) {
        return { ok: false, message: `${key} 必须是 ${rule.values.join(' 或 ')}。` }
      }
      out[key] = value
      continue
    }
    if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) {
      return { ok: false, message: `${key} 不能为空，必须是 ${rule.min} 到 ${rule.max} 之间的数字。` }
    }
    const n = Number(value)
    if (!Number.isFinite(n)) {
      return { ok: false, message: `${key} 必须是数字，范围 ${rule.min} 到 ${rule.max}。` }
    }
    if (n < rule.min || n > rule.max) {
      return { ok: false, message: `${key} 必须在 ${rule.min} 到 ${rule.max} 之间。` }
    }
    out[key] = rule.integer ? Math.round(n) : n
  }
  if (Object.keys(out).length === 0) return { ok: false, message: '没有要改的参数。' }
  return { ok: true, value: out }
}

// ---------- HTTP 小工具 ----------

const ERROR_STATUS = {
  INVALID_ARG: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
  DISABLED: 403,
  DB_ERROR: 500,
  INTERNAL: 500,
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

function ok(res, data) {
  sendJson(res, 200, { ok: true, data })
}

function fail(res, code, message) {
  const status = ERROR_STATUS[code] ?? 500
  sendJson(res, status, { ok: false, error: { code, message: String(message ?? '') } })
}

function apiError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function readJson(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let settled = false
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      fn(value)
    }
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        finish(reject, apiError('INVALID_ARG', '请求体超过 1 MiB'))
        try {
          req.destroy()
        } catch {
          // 连接已经关了。
        }
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      if (raw.trim() === '') {
        finish(resolve, {})
        return
      }
      let parsed
      try {
        parsed = JSON.parse(raw)
      } catch {
        finish(reject, apiError('INVALID_ARG', '请求体不是合法 JSON'))
        return
      }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        finish(reject, apiError('INVALID_ARG', '请求体必须是 JSON 对象'))
        return
      }
      finish(resolve, parsed)
    })
    req.on('error', error => finish(reject, error))
  })
}

function intQuery(url, name, fallback, min, max) {
  const raw = url.searchParams.get(name)
  if (raw === null || raw === '') return fallback
  const n = Number(raw)
  if (!Number.isFinite(n) || !Number.isInteger(n)) throw apiError('INVALID_ARG', `${name} 必须是整数`)
  if (min !== undefined && n < min) throw apiError('INVALID_ARG', `${name} 不能小于 ${min}`)
  if (max !== undefined && n > max) throw apiError('INVALID_ARG', `${name} 不能大于 ${max}`)
  return n
}

function oneOf(value, allowed, fallback, label) {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (raw === '') return fallback
  if (!allowed.includes(raw)) throw apiError('INVALID_ARG', `${label} 必须是 ${allowed.join('、')}`)
  return raw
}

function countMap(rows, key, fallbackKeys) {
  const out = {}
  for (const name of fallbackKeys) out[name] = 0
  for (const row of rows) out[String(row[key])] = Number(row.n ?? 0)
  return out
}

function nowSec() {
  return Math.floor(Date.now() / 1000)
}

/**
 * 创建记忆与好感度服务。
 *
 * @param {{ settings?: any, ctx?: any }} input
 *   settings 需要 get()，可选 update(patch)。
 *   ctx 是 cordis 上下文，用来挂 agent/pre-step 与取服务。
 */
export function create(input = {}) {
  const settingsHandle = input.settings ?? { get: () => ({}) }
  const ctx = input.ctx ?? null

  let dbHandle = null
  let turnStore = recall.createTurnStore()
  const disposers = []

  const config = () => normalizeSettings(typeof settingsHandle.get === 'function' ? settingsHandle.get() : {})

  const getDb = () => {
    if (dbHandle === null) {
      const cfg = config()
      const raw = typeof settingsHandle.get === 'function' ? settingsHandle.get() : {}
      dbHandle = openSharedDb(cfg.dataDir || ':memory:', { allowCreate: raw?.allowCreate === true })
      // 旧留痕卡一次性补进流水表。幂等，跑过就不再动。
      try {
        migrateLegacyHistory(dbHandle)
      } catch {
        // 迁移失败不挡开库，下次再补。
      }
    }
    return dbHandle
  }

  const safeDb = () => {
    try {
      return getDb()
    } catch {
      return null
    }
  }

  const deps = {
    config: { get: config },
    db: getDb,
    cards,
    decay,
    win,
    search,
    recall,
    embedding,
    affection: {
      state: limit => affectionState(getDb(), limit),
      section: () => renderAffectionSection(getDb()),
      apply: input => applyAffection(getDb(), input),
    },
    refreshActiveEvents: null,
    refreshAffection: null,
    turnContext: (exec) => turnContextFor(exec),
  }

  /** 工具调用时按执行上下文取轮次键。 */
  function turnContextFor(exec) {
    const agent = exec?.agent
    const key = String(agent?.sessionId ?? agent?.id ?? 'default')
    // 工具执行体拿不到 turn 号，靠 pre-step 记下的当前轮。
    const turnId = turnStore.current(key)
    return { store: turnStore, key, turnId }
  }

  /** pre-step 里的轮次键。 */
  function turnKeyOf(agent) {
    return String(agent?.sessionId ?? agent?.id ?? 'default')
  }

  // ---------- 提示词文本 ----------

  function memoryRuleText() {
    const db = safeDb()
    if (db === null) return ''
    try {
      return prompts.buildSlotText(db, 'memory_rule')
    } catch {
      return ''
    }
  }

  function activeEventsText() {
    const db = safeDb()
    if (db === null) return ''
    try {
      return win.activeEventsLine(db)
    } catch {
      return ''
    }
  }

  function affectionSection() {
    const db = safeDb()
    if (db === null) return ''
    try {
      return renderAffectionSection(db)
    } catch {
      return ''
    }
  }

  function getState(limit = 20) {
    const db = safeDb()
    if (db === null) {
      return { value: AFFECTION_DEFAULT, level: '审美', history: [] }
    }
    try {
      return affectionState(db, limit)
    } catch {
      return { value: AFFECTION_DEFAULT, level: '审美', history: [] }
    }
  }

  function stats() {
    const db = safeDb()
    if (db === null) {
      return {
        total: 0,
        permanent: 0,
        by_line: { emotion: 0, work: 0 },
        by_status: { active: 0, archived: 0, trashed: 0, pending: 0 },
        today: 0,
        today_archived: 0,
        windows: 0,
      }
    }
    const total = Number(db.prepare('select count(*) as n from cards').get()?.n ?? 0)
    const byLine = countMap(db.prepare('select line, count(*) as n from cards group by line').all(), 'line', ['emotion', 'work'])
    const byStatus = countMap(
      db.prepare('select status, count(*) as n from cards group by status').all(),
      'status',
      ['active', 'archived', 'trashed', 'pending'],
    )
    const permanent = Number(db.prepare("select count(*) as n from cards where layer = 'permanent'").get()?.n ?? 0)
    const dayStart = Math.floor(new Date(new Date().setHours(0, 0, 0, 0)).getTime() / 1000)
    const today = Number(db.prepare('select count(*) as n from cards where created_at >= ?').get(dayStart)?.n ?? 0)
    const todayArchived = Number(db.prepare('select count(*) as n from cards where archived_at >= ?').get(dayStart)?.n ?? 0)
    const windows = Number(db.prepare("select count(*) as n from event_windows where status = 'open'").get()?.n ?? 0)
    return {
      total,
      permanent,
      by_line: byLine,
      by_status: byStatus,
      today,
      today_archived: todayArchived,
      windows,
    }
  }

  // ---------- 路由 ----------

  function settingsSnapshot() {
    const cfg = config()
    const out = {}
    for (const key of SETTINGS_FIELDS) out[key] = cfg[key]
    out.stabilityMin = FIXED_SETTINGS.stabilityMin
    return out
  }

  function windowItem(item) {
    return {
      id: Number(item.id),
      label: item.label ?? '',
      starts_at: Number(item.starts_at ?? 0),
      ends_at: Number(item.ends_at ?? 0),
      place: item.place ?? '',
      confidence: item.confidence ?? 'estimated',
      status: item.status ?? 'open',
      phase: item.phase ?? 'active',
      note: item.note ?? '',
      card_count: Number(item.card_count ?? 0),
      grace_until: item.grace_until ?? null,
    }
  }

  async function handleRoute(path, method, req, res) {
    try {
      const url = new URL(req?.url ?? '/', 'http://127.0.0.1')
      const clean = String(path ?? '').split('?')[0].replace(/^\/+/, '')
      const parts = clean.split('/').filter(Boolean)
      const verb = String(method ?? 'GET').toUpperCase()
      if (parts.length === 0) return false

      if (parts[0] === 'memory') {
        if (parts[1] === 'stats' && parts.length === 2) {
          if (verb !== 'GET') return false
          return ok(res, stats()), true
        }
        if (parts[1] === 'settings' && parts.length === 2) {
          if (verb === 'GET') return ok(res, settingsSnapshot()), true
          if (verb === 'PATCH') {
            const body = await readJson(req)
            const checked = validateSettingsPatch(body)
            if (!checked.ok) throw apiError('INVALID_ARG', checked.message)
            if (typeof settingsHandle.update === 'function') {
              await settingsHandle.update(checked.value)
            }
            const db = safeDb()
            if (db !== null) {
              for (const [key, value] of Object.entries(checked.value)) writeSetting(db, key, value)
            }
            return ok(res, settingsSnapshot()), true
          }
          return false
        }
        if (parts[1] === 'search' && parts.length === 2) {
          if (verb !== 'GET') return false
          const db = getDb()
          const q = String(url.searchParams.get('q') ?? '').trim()
          if (q === '') throw apiError('INVALID_ARG', 'q 不能为空')
          const line = oneOf(url.searchParams.get('line'), ['emotion', 'work', 'all'], 'all', 'line')
          const limit = intQuery(url, 'limit', 20, 1, 20)
          const cfg = config()
          // 面板检索走完整链路，向量与重排都在里面按配置决定要不要跑。
          const result = await search.searchCardsWithEmbedding(db, {
            query: q,
            line,
            status: oneOf(url.searchParams.get('status'), ['active', 'archived', 'all'], 'active', 'status'),
            limit,
            include_body: false,
            source: 'panel',
          }, cfg)
          return ok(res, result), true
        }
        if (parts[1] === 'timeline' && parts.length === 2) {
          if (verb !== 'GET') return false
          const filter = {
            limit: intQuery(url, 'limit', 50, 1, 200),
            status: oneOf(url.searchParams.get('status'), ['active', 'archived', 'all'], 'active', 'status'),
            line: oneOf(url.searchParams.get('line'), ['emotion', 'work', 'all'], 'all', 'line'),
            cursor: String(url.searchParams.get('cursor') ?? ''),
          }
          return ok(res, cards.listTimeline(getDb(), filter)), true
        }
        if (parts[1] === 'conflicts' && parts.length === 2) {
          if (verb !== 'GET') return false
          const out = cards.findConflictPairs(getDb(), {
            limit: intQuery(url, 'limit', 30, 1, 100),
            pool: intQuery(url, 'pool', 300, 10, 800),
          })
          return ok(res, out), true
        }
        if (parts[1] === 'logs' && parts.length === 2) {
          if (verb !== 'GET') return false
          const filter = {
            limit: intQuery(url, 'limit', 50, 1, 200),
            action: String(url.searchParams.get('action') ?? ''),
            cursor: String(url.searchParams.get('cursor') ?? ''),
          }
          return ok(res, listOperationLogs(getDb(), filter)), true
        }
        if (parts[1] === 'export' && parts.length === 2) {
          if (verb !== 'GET') return false
          const withRevisions = url.searchParams.get('revisions') === '1'
          return ok(res, cards.exportLibrary(getDb(), { revisions: withRevisions })), true
        }
        if (parts[1] === 'import' && parts.length === 2) {
          if (verb !== 'POST') return false
          const body = await readJson(req, 64 * 1024 * 1024)
          return ok(res, cards.importLibrary(getDb(), body)), true
        }
        return false
      }

      if (parts[0] === 'affection' && parts.length === 1) {
        if (verb === 'GET') {
          const limit = intQuery(url, 'limit', 20, 1, 100)
          const state = getState(limit)
          return ok(res, { value: state.value, level: state.level, history: state.history }), true
        }
        // 手动调整。面板上要有，发布版缺这个入口等于只能靠模型自己改。
        if (verb === 'POST') {
          const body = await readJson(req)
          const delta = Number(body?.delta)
          const reason = String(body?.reason ?? '').trim()
          if (!Number.isFinite(delta) || delta === 0) throw apiError('INVALID_ARG', 'delta 必须是不为零的数字')
          if (reason === '') throw apiError('INVALID_ARG', 'reason 不能为空')
          const result = applyAffection(getDb(), { delta, source: 'user', reason })
          return ok(res, {
            before: result.before,
            after: result.after,
            applied: result.applied,
            level: result.level,
            changed: result.changed,
            card_id: result.card_id,
          }), true
        }
        return false
      }

      if (parts[0] === 'cards') {
        const db = getDb()
        if (parts.length === 1) {
          if (verb === 'GET') {
            const filter = {
              q: String(url.searchParams.get('q') ?? '').trim(),
              line: oneOf(url.searchParams.get('line'), ['emotion', 'work', 'all'], 'all', 'line'),
              status: oneOf(url.searchParams.get('status'), ['active', 'archived', 'trashed', 'pending', 'all'], 'active', 'status'),
              sort: oneOf(url.searchParams.get('sort'), ['recent', 'score', 'stability'], 'recent', 'sort'),
              limit: intQuery(url, 'limit', 20, 1, 100),
            }
            const layer = oneOf(url.searchParams.get('layer'), ['normal', 'faded', 'permanent'], '', 'layer')
            if (layer !== '') filter.layer = layer
            const kindRaw = String(url.searchParams.get('kind') ?? '').trim()
            if (kindRaw !== '') filter.kind = kindRaw.split(',').map(item => item.trim()).filter(Boolean)
            const cursor = intQuery(url, 'cursor', undefined, 1)
            if (cursor !== undefined) filter.cursor = cursor
            const page = cards.listCards(db, filter)
            return ok(res, { items: page.items, next_cursor: page.next_cursor, total: page.total }), true
          }
          if (verb === 'POST') {
            const body = await readJson(req)
            const result = executeWrite(deps, body)
            if (!result.ok) throw apiError(result.code || 'INTERNAL', result.message)
            return ok(res, result.data), true
          }
          return false
        }
        const id = Number(parts[1])
        if (!Number.isFinite(id) || id <= 0) throw apiError('INVALID_ARG', '卡片 id 必须是正整数')
        if (parts.length === 2) {
          if (verb === 'GET') {
            const detail = cards.getCard(db, id)
            if (detail === null) throw apiError('NOT_FOUND', `卡 #${id} 不存在`)
            return ok(res, detail), true
          }
          if (verb === 'PATCH') {
            const body = await readJson(req)
            const picked = {}
            for (const key of ['line', 'title', 'body', 'kind', 'tags', 'layer', 'window_id', 'summary', 'permanence_reason']) {
              if (body[key] !== undefined) picked[key] = body[key]
            }
            if (Object.keys(picked).length === 0) throw apiError('INVALID_ARG', '没有可改的字段')
            const checked = validateCardPatch(picked)
            if (!checked.ok) throw apiError('INVALID_ARG', checked.message)
            const updated = cards.updateCard(db, id, checked.value, 'panel', String(body.reason ?? ''))
            return ok(res, { card_id: id, changed_fields: updated.changed_fields, status: updated.status }), true
          }
          if (verb === 'DELETE') {
            if (url.searchParams.get('confirm') !== '1') throw apiError('INVALID_ARG', '彻底删除需要 confirm=1')
            cards.deleteCard(db, id)
            return ok(res, { card_id: id, deleted: true }), true
          }
          return false
        }
        if (parts.length === 3) {
          const action = parts[2]
          if (verb !== 'POST') return false
          if (action === 'review') {
            const body = await readJson(req)
            const result = executeReview(deps, { card_id: id, kind: body.kind, note: body.note, patch: body.patch })
            if (!result.ok) throw apiError(result.code || 'INTERNAL', result.message)
            return ok(res, result.data), true
          }
          if (action === 'archive') {
            cards.setStatus(db, id, 'archived', 'manual', 'panel')
            return ok(res, { card_id: id, status: 'archived' }), true
          }
          if (action === 'restore') {
            cards.setStatus(db, id, 'active', '从归档或回收站恢复', 'panel')
            return ok(res, { card_id: id, status: 'active' }), true
          }
          if (action === 'trash') {
            cards.setStatus(db, id, 'trashed', '面板移入回收站', 'panel')
            return ok(res, { card_id: id, status: 'trashed' }), true
          }
          return false
        }
        return false
      }

      if (parts[0] === 'windows') {
        const db = getDb()
        if (parts.length === 1) {
          if (verb === 'GET') {
            const status = oneOf(url.searchParams.get('status'), ['open', 'closed', 'cancelled', 'all'], '', 'status')
            const filter = { limit: intQuery(url, 'limit', 20, 1, 200) }
            if (status !== '' && status !== 'all') filter.status = status
            const list = win.listWindows(db, filter)
            return ok(res, { items: list.map(windowItem) }), true
          }
          if (verb === 'POST') {
            const body = await readJson(req)
            const resolved = win.resolveWindow(db, body, null, body.kind ?? 'state')
            const list = win.listWindows(db, { limit: 200 })
            const found = list.find(item => Number(item.id) === resolved.id)
            return ok(res, { window: found ? windowItem(found) : { id: resolved.id }, created: resolved.created }), true
          }
          return false
        }
        const id = Number(parts[1])
        if (!Number.isFinite(id) || id <= 0) throw apiError('INVALID_ARG', '窗口 id 必须是正整数')
        if (parts.length === 2 && verb === 'PATCH') {
          const body = await readJson(req)
          const source = String(body.source ?? '').trim()
          if (source === '') throw apiError('INVALID_ARG', 'source 必填，写清修正依据')
          const out = win.reviseWindow(db, id, body, source)
          return ok(res, { window: windowItem(out.window), revisions: out.revisions }), true
        }
        if (parts.length === 3 && verb === 'POST') {
          if (parts[2] === 'close') {
            const out = win.closeWindow(db, id)
            return ok(res, out), true
          }
          if (parts[2] === 'cancel') {
            const body = await readJson(req)
            const out = win.cancelWindow(db, id, String(body.reason ?? ''))
            return ok(res, { window: windowItem(out.window), affected: out.affected }), true
          }
        }
        return false
      }

      return false
    } catch (error) {
      const code = typeof error?.code === 'string' && ERROR_STATUS[error.code] ? error.code : 'INTERNAL'
      fail(res, code, error?.message ?? error)
      return true
    }
  }

  // ---------- 每轮自动召回 ----------

  function attachPreStep() {
    if (!ctx || typeof ctx.on !== 'function') return
    const listener = async (payload, next) => {
      const decision = await next()
      try {
        const key = turnKeyOf(payload.agent)
        const turnId = payload.turn
        // 先记下当前轮，工具执行体后面靠它找回轮次键。
        turnStore.setCurrent(key, turnId)
        if (payload?.step !== 0) return decision
        if (decision?.kind !== 'enter') return decision
        if (turnStore.autoDone(key, turnId)) return decision
        const query = recall.queryFromMessages(decision.messages)
        if (query === '') return decision
        const db = safeDb()
        if (db === null) return decision
        const cfg = config()
        // 开了向量就给自动召回算一份查询向量，没开就纯词法。
        let queryVector = null
        if (embedding.isEmbeddingEnabled(cfg)) {
          queryVector = await embedding.embedText(cfg, query)
        }
        const auto = recall.autoRecall(db, cfg, { query, queryVector })
        turnStore.markAuto(key, turnId, auto.hits.length)
        if (auto.text === '') return decision

        // 构造一条用户角色消息接在本步消息之后。宿主模块拿不到时退化成不注入。
        let createUserMessage = null
        try {
          const mod = await import('@deepseek-ai/dsh-llm')
          createUserMessage = typeof mod.createUserMessage === 'function' ? mod.createUserMessage : null
        } catch {
          createUserMessage = null
        }
        if (createUserMessage === null) return decision
        const message = createUserMessage({
          content: [{ type: 'text', text: auto.text }],
          source: { kind: 'guizang:recall' },
        })
        return { kind: 'enter', messages: [...decision.messages, message] }
      } catch {
        // 自动召回失败不该拦住这一步。
        return decision
      }
    }
    if (typeof ctx.effect === 'function') {
      ctx.effect(() => ctx.on('agent/pre-step', listener), 'guizang: recall')
    } else {
      const off = ctx.on('agent/pre-step', listener)
      if (typeof off === 'function') disposers.push(off)
    }
  }

  attachPreStep()

  const service = {
    // 提示词文本
    memoryRuleText,
    activeEventsText,
    affectionSection,
    // 状态
    stats,
    getState,
    // 路由
    handleRoute,
    // 装配层与测试用的内部出口
    db: getDb,
    deps,
    config,
    turnStore,
    dispose() {
      for (const off of disposers) {
        try {
          off()
        } catch {
          // 单个卸载失败不影响其余。
        }
      }
      disposers.length = 0
      turnStore = recall.createTurnStore()
      try {
        dbHandle?.close?.()
      } catch {
        // 已关闭的句柄不用再收。
      }
      dbHandle = null
    },
  }

  // 让 deps 里的两个重建钩子指回本服务，工具层调得到。
  deps.refreshActiveEvents = () => {}
  deps.refreshAffection = () => {}

  return service
}

export { buildToolDefinitions }
