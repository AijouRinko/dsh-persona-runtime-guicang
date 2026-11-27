// 人设库。落盘 <DSH_HOME>/storages/dsh-guizang/人设.json 与会话选择.json。
//
// 三层结构。代码默认层只在文件不存在时用一次，磁盘层是事实来源，目录层给注入与界面读。
// 写盘一律先写临时文件再改名，损坏时退回空库，不让插件挂掉。

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'

export const STORE_VERSION = 1
export const MODES = ['global', 'workspace', 'session']
export const NO_PERSONA = '\u0000none'
export const MAX_PERSONA_CHARS = 64_000
export const MAX_PERSONA_NAME = 60
export const MAX_WORKSPACE_PICKS = 200
export const MAX_SESSION_PICKS = 200

/** DSH 家目录。环境变量优先，缺了退回用户目录下的 .dsh。 */
export function dshHome() {
  const env = process.env.DSH_HOME
  return typeof env === 'string' && env.trim() !== '' ? env.trim() : join(homedir(), '.dsh')
}

/** 插件数据目录。 */
export function dataDir() {
  return join(dshHome(), 'storages', 'dsh-guizang')
}

export function storePath() {
  return join(dataDir(), '人设.json')
}

export function picksPath() {
  return join(dataDir(), '会话选择.json')
}

/** 出厂空库。不带任何写死的预设人设。 */
export function emptyStore() {
  return {
    version: STORE_VERSION,
    mode: 'global',
    current: null,
    enabled: true,
    suffix: '',
    personas: [],
    workspaces: [],
  }
}

export function emptyPicks() {
  return { version: STORE_VERSION, picks: {} }
}

function ensureDir() {
  mkdirSync(dataDir(), { recursive: true })
}

function readJson(path, fallback) {
  try {
    const raw = readFileSync(path, 'utf8')
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

function writeJson(path, value) {
  ensureDir()
  const temp = `${path}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`
  writeFileSync(temp, JSON.stringify(value, null, 2), 'utf8')
  try {
    renameSync(temp, path)
  } catch {
    try {
      rmSync(temp, { force: true })
    } catch {
      // 临时文件残留不影响主文件。
    }
    throw new Error(`写不进 ${path}`)
  }
}

function textOf(value) {
  return typeof value === 'string' ? value : ''
}

function clampInt(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

/** 单条人设规整。名字与正文都收紧，空名字丢回默认。 */
export function normalizePersona(raw) {
  if (raw === null || typeof raw !== 'object') return null
  const name = textOf(raw.name).trim().slice(0, MAX_PERSONA_NAME)
  const text = textOf(raw.text).trim().slice(0, MAX_PERSONA_CHARS)
  if (name === '' || text === '') return null
  return {
    id: textOf(raw.id).trim() || nextId(),
    name,
    text,
    createdAt: textOf(raw.createdAt) || new Date().toISOString(),
    enabled: raw.enabled === false || raw.enabled === 0 ? false : true,
  }
}

/** 整库规整。版本对不上、字段缺失、类型不对都往安全值收。 */
export function normalizeStore(raw) {
  if (raw === null || typeof raw !== 'object') return emptyStore()
  const base = emptyStore()
  const mode = MODES.includes(raw.mode) ? raw.mode : base.mode
  const list = Array.isArray(raw.personas) ? raw.personas : []
  const seen = new Set()
  const personas = []
  for (const item of list) {
    const persona = normalizePersona(item)
    if (persona === null || seen.has(persona.id)) continue
    seen.add(persona.id)
    personas.push(persona)
  }
  const current = typeof raw.current === 'string' && seen.has(raw.current) ? raw.current : null
  const workspaces = []
  if (Array.isArray(raw.workspaces)) {
    for (const item of raw.workspaces) {
      if (item === null || typeof item !== 'object') continue
      const cwd = textOf(item.cwd).trim()
      if (cwd === '') continue
      const personaId = typeof item.personaId === 'string' && seen.has(item.personaId) ? item.personaId : null
      workspaces.push({ cwd, personaId })
      if (workspaces.length >= MAX_WORKSPACE_PICKS) break
    }
  }
  return {
    version: STORE_VERSION,
    mode,
    current,
    enabled: raw.enabled === false ? false : true,
    suffix: textOf(raw.suffix),
    personas,
    workspaces,
  }
}

export function loadStore() {
  if (!existsSync(storePath())) return emptyStore()
  return normalizeStore(readJson(storePath(), null))
}

export function saveStore(store) {
  writeJson(storePath(), normalizeStore(store))
}

export function loadPicks() {
  const raw = readJson(picksPath(), null)
  if (raw === null || typeof raw !== 'object' || raw.picks === null || typeof raw.picks !== 'object') {
    return emptyPicks()
  }
  const picks = {}
  for (const [key, value] of Object.entries(raw.picks)) {
    if (typeof value === 'string' && value !== '') picks[key] = value
  }
  return { version: STORE_VERSION, picks }
}

/**
 * 会话选择写盘。
 *
 * 以传入的 next 为准整份写，不做磁盘合并。合并会让刚删掉的条目从盘里复活，
 * 清除选择这条语义就失效了。单机多窗口同时改的概率低，以最后一次为准。
 */
export function savePicks(next) {
  const entries = Object.entries(next.picks).slice(-MAX_SESSION_PICKS)
  writeJson(picksPath(), { version: STORE_VERSION, picks: Object.fromEntries(entries) })
}

/** 目录层。界面与注入都读它，内容稳定，正文单独取。 */
export function buildCatalog(store) {
  return store.personas.map((item) => ({
    id: item.id,
    name: item.name,
    text: item.text,
    createdAt: item.createdAt,
    enabled: item.enabled,
    chars: item.text.length,
    current: store.current === item.id,
  }))
}

/** 某条是否可选。停用的不参与解析。 */
function pickable(store, id) {
  const persona = store.personas.find((item) => item.id === id)
  return persona !== undefined && persona.enabled ? persona : null
}

/**
 * 解析当前该注入谁。三档阶梯，越细越优先。
 *
 * 会话档：会话选择 → 工作区选择 → 全局当前
 * 工作区档：工作区选择 → 全局当前
 * 全局档：全局当前
 *
 * 「本会话不启用」是终止符，命中就返回空，不再回落。
 */
export function resolvePersona(store, picks, context = {}) {
  const nothing = { id: null, name: '', text: '', off: false, source: 'none' }
  if (store.enabled === false) return nothing
  const sessionId = typeof context.sessionId === 'string' ? context.sessionId : ''
  const cwd = typeof context.cwd === 'string' ? context.cwd : ''

  const sessionPick = sessionId === '' ? undefined : picks.picks[sessionId]
  if (sessionPick === NO_PERSONA) return { ...nothing, off: true, source: 'session' }
  if (store.mode === 'session' && sessionPick !== undefined && sessionPick !== NO_PERSONA) {
    const hit = pickable(store, sessionPick)
    if (hit !== null) return { id: hit.id, name: hit.name, text: hit.text, off: false, source: 'session' }
  }

  const workspacePick = cwd === '' ? undefined : store.workspaces.find((item) => item.cwd === cwd)?.personaId
  if (store.mode === 'session' || store.mode === 'workspace') {
    if (workspacePick !== undefined && workspacePick !== null) {
      const hit = pickable(store, workspacePick)
      if (hit !== null) return { id: hit.id, name: hit.name, text: hit.text, off: false, source: 'workspace' }
    }
  }

  if (store.current !== null) {
    const hit = pickable(store, store.current)
    if (hit !== null) return { id: hit.id, name: hit.name, text: hit.text, off: false, source: 'global' }
  }
  return nothing
}

function nextId() {
  return `p-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
}

function requireText(value, field) {
  const text = textOf(value).trim()
  if (text === '') throw Object.assign(new Error(`${field} 不能为空`), { code: 'INVALID_ARG' })
  return text
}

function findPersona(store, id) {
  const persona = store.personas.find((item) => item.id === id)
  if (persona === undefined) throw Object.assign(new Error('没有这条人设'), { code: 'NOT_FOUND' })
  return persona
}

/**
 * 改库。只认白名单动作，别的直接拒绝。
 * 返回新的整库，调用方负责落盘与界面刷新。
 */
export function mutateStore(store, body = {}) {
  const action = textOf(body.action).trim()
  const next = normalizeStore(store)

  switch (action) {
    case 'set-current': {
      const id = body.id === null || body.id === undefined ? null : textOf(body.id)
      if (id === null) {
        next.current = null
        return next
      }
      findPersona(next, id)
      next.current = id
      const hit = next.personas.find((item) => item.id === id)
      if (hit !== undefined) hit.enabled = true
      return next
    }
    case 'create': {
      const name = requireText(body.name, '名字').slice(0, MAX_PERSONA_NAME)
      const text = requireText(body.text, '正文')
      if (text.length > MAX_PERSONA_CHARS) throw Object.assign(new Error('正文太长'), { code: 'INVALID_ARG' })
      if (next.personas.some((item) => item.name === name)) {
        throw Object.assign(new Error('名字重复'), { code: 'INVALID_ARG' })
      }
      const persona = {
        id: nextId(),
        name,
        text,
        createdAt: new Date().toISOString(),
        enabled: true,
      }
      next.personas.push(persona)
      return next
    }
    case 'import': {
      const name = requireText(body.name, '名字').slice(0, MAX_PERSONA_NAME)
      const text = requireText(body.text, '正文')
      if (text.length > MAX_PERSONA_CHARS) throw Object.assign(new Error('正文太长'), { code: 'INVALID_ARG' })
      if (next.personas.some((item) => item.name === name)) {
        throw Object.assign(new Error('名字重复'), { code: 'INVALID_ARG' })
      }
      next.personas.push({ id: nextId(), name, text, createdAt: new Date().toISOString(), enabled: true })
      return next
    }
    case 'rename': {
      const persona = findPersona(next, requireText(body.id, 'id'))
      const name = requireText(body.name, '名字').slice(0, MAX_PERSONA_NAME)
      if (next.personas.some((item) => item.name === name && item.id !== persona.id)) {
        throw Object.assign(new Error('名字重复'), { code: 'INVALID_ARG' })
      }
      persona.name = name
      return next
    }
    case 'remove': {
      const id = requireText(body.id, 'id')
      const index = next.personas.findIndex((item) => item.id === id)
      if (index < 0) throw Object.assign(new Error('没有这条人设'), { code: 'NOT_FOUND' })
      next.personas.splice(index, 1)
      next.workspaces = next.workspaces.map((item) => (item.personaId === id ? { ...item, personaId: null } : item))
      if (next.current === id) next.current = null
      return next
    }
    case 'set-enabled': {
      const persona = findPersona(next, requireText(body.id, 'id'))
      persona.enabled = body.enabled === false ? false : true
      return next
    }
    case 'set-suffix': {
      next.suffix = textOf(body.suffix ?? body.text)
      return next
    }
    case 'set-enabled-global': {
      next.enabled = body.enabled === false ? false : true
      return next
    }
    case 'set-mode': {
      const mode = textOf(body.mode)
      if (!MODES.includes(mode)) throw Object.assign(new Error('范围只能是 global、workspace、session'), { code: 'INVALID_ARG' })
      next.mode = mode
      return next
    }
    case 'set-workspace-persona': {
      const cwd = requireText(body.cwd, 'cwd')
      const personaId = body.personaId === null || body.personaId === undefined ? null : textOf(body.personaId)
      if (personaId !== null) findPersona(next, personaId)
      const hit = next.workspaces.find((item) => item.cwd === cwd)
      if (hit !== undefined) hit.personaId = personaId
      else if (next.workspaces.length < MAX_WORKSPACE_PICKS) next.workspaces.push({ cwd, personaId })
      else throw Object.assign(new Error('工作区名单满了'), { code: 'LIMIT' })
      return next
    }
    default:
      throw Object.assign(new Error(`不认识的动作 ${action}`), { code: 'INVALID_ARG' })
  }
}

export function setSessionPersona(picks, sessionId, personaId) {
  const next = { ...picks, picks: { ...picks.picks } }
  const key = textOf(sessionId).trim()
  if (key === '') throw Object.assign(new Error('缺 sessionId'), { code: 'INVALID_ARG' })
  if (personaId === null || personaId === undefined) {
    delete next.picks[key]
  } else {
    const value = textOf(personaId)
    next.picks[key] = value === 'none' ? NO_PERSONA : value
  }
  const entries = Object.entries(next.picks).slice(-MAX_SESSION_PICKS)
  next.picks = Object.fromEntries(entries)
  return next
}

export function removeWorkspace(store, cwd) {
  const next = normalizeStore(store)
  next.workspaces = next.workspaces.filter((item) => item.cwd !== cwd)
  return next
}

export function clampInteger(value, min, max, fallback) {
  return clampInt(value, min, max, fallback)
}
