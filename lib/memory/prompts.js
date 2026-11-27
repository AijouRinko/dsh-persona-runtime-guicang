// 提示词条目：四个槽的存取、单槽拼装、整份预览。
// 只依赖 db.js 契约函数。

import { readSetting } from './db.js'

export const PROMPT_SLOTS = ['persona', 'memory_rule', 'preference', 'custom']
export const INJECTED_SLOTS = ['persona', 'memory_rule', 'preference']

/** 段头写槽的中文名，让注入文本对模型可读。 */
export const SLOT_HEADING = { persona: '人设', memory_rule: '记忆规则', preference: '偏好', custom: '自定义' }

function nowSec() {
  return Math.floor(Date.now() / 1000)
}

function num(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function enabledOf(row) {
  if (row.enabled === undefined || row.enabled === null) return 1
  return Number(row.enabled) ? 1 : 0
}

function mapItem(row) {
  return {
    id: Number(row.id),
    slot: row.slot,
    title: row.title,
    body: row.body,
    sort: num(row.sort, 100),
    enabled: enabledOf(row),
    updated_at: num(row.updated_at, 0),
  }
}

/**
 * 条目列表，按槽与 sort 升序。
 */
export function listPrompts(db) {
  const rows = db
    .prepare('select id, slot, title, body, sort, enabled, updated_at from prompts order by slot, sort, id')
    .all()
  return rows.map(mapItem)
}

/**
 * 单槽拼装。段头写槽名，条目之间空一行，跳过空正文与停用条目。
 * 没有可用条目时返回空串，调用方据此不挂这一段。
 *
 * @param {any} db
 * @param {string} slot
 * @returns {string}
 */
export function buildSlotText(db, slot) {
  if (!PROMPT_SLOTS.includes(slot)) return ''
  let rows = []
  try {
    rows = db
      .prepare('select id, slot, title, body, sort, enabled, updated_at from prompts where slot = ? order by sort, id')
      .all(slot)
  } catch {
    return ''
  }
  const entries = rows
    .map(mapItem)
    .filter(item => item.enabled === 1)
    .filter(item => String(item.body ?? '').trim() !== '')
  if (!entries.length) return ''
  const heading = SLOT_HEADING[slot] ?? slot
  const chunks = entries.map(item => String(item.body).trim())
  return `${heading}\n${chunks.join('\n\n')}`
}

/**
 * 整份预览。只拼三个注入槽，custom 槽只存不挂。
 * @returns {{ persona:string, memory_rule:string, preference:string }}
 */
export function buildPreview(db) {
  const result = { persona: '', memory_rule: '', preference: '' }
  for (const slot of INJECTED_SLOTS) {
    result[slot] = buildSlotText(db, slot)
  }
  return result
}

/**
 * 保存条目。带 id 的更新，不带 id 的新建。
 * 删除走显式标记（removed: true），没有标记的行一律不动，避免空请求清库。
 */
export function savePrompts(db, items) {
  const list = Array.isArray(items) ? items : []
  if (!list.length) return listPrompts(db)

  const at = nowSec()
  const update = db.prepare('update prompts set slot = ?, title = ?, body = ?, sort = ?, enabled = ?, updated_at = ? where id = ?')
  const insert = db.prepare('insert into prompts(slot, title, body, sort, enabled, updated_at) values (?,?,?,?,?,?)')
  const remove = db.prepare('delete from prompts where id = ?')

  for (const raw of list) {
    if (raw?.removed === true && raw?.id != null) {
      remove.run(Number(raw.id))
      continue
    }
    const slot = PROMPT_SLOTS.includes(raw?.slot) ? raw.slot : 'custom'
    const title = String(raw?.title ?? '').trim() || '未命名'
    const body = String(raw?.body ?? '')
    const sort = num(raw?.sort, 100)
    const enabled = raw?.enabled === false || raw?.enabled === 0 ? 0 : 1
    const id = raw?.id == null || raw?.id === '' ? null : Number(raw.id)
    if (id != null && Number.isFinite(id)) {
      update.run(slot, title, body, sort, enabled, at, id)
    } else {
      insert.run(slot, title, body, sort, enabled, at)
    }
  }

  return listPrompts(db)
}

/** 注入开关。injectPersona 为 false 时人设槽不挂。 */
export function personaEnabled(db) {
  const value = readSetting(db, 'injectPersona', true)
  return value !== false
}
