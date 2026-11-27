// 旧库读取。只给迁移脚本用，运行时不依赖。
//
// 三处来源。dafeiyu 的人设库与会话选择、潮信的提示词表、节气的心情覆盖文件。

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { dshHome } from './persona-store.js'

export function legacyPersonaDir() {
  return join(dshHome(), 'storages', 'dsh-persona-dafeiyu')
}

export function legacyPersonaPath() {
  return join(legacyPersonaDir(), 'personas.json')
}

export function legacyPicksPath() {
  return join(legacyPersonaDir(), 'session-picks.json')
}

export function legacyPromptPath() {
  return join(dshHome(), 'prompts.yml')
}

export function legacyOverridePath() {
  return join(process.cwd(), '节气', 'dsh-jieqi', 'override.json')
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

/** 旧人设库。原样返回 personas 数组与启停名单。 */
export function readLegacyPersonas() {
  const raw = readJson(legacyPersonaPath())
  if (raw === null || typeof raw !== 'object') return { personas: [], disabled: [], current: null, mode: 'global' }
  return {
    personas: Array.isArray(raw.personas) ? raw.personas : [],
    disabled: Array.isArray(raw.disabled) ? raw.disabled : [],
    current: typeof raw.current === 'string' ? raw.current : null,
    mode: typeof raw.mode === 'string' ? raw.mode : 'global',
    workspaces: Array.isArray(raw.workspaces) ? raw.workspaces : [],
  }
}

/** 旧会话选择。 */
export function readLegacyPicks() {
  const raw = readJson(legacyPicksPath())
  if (raw === null || typeof raw !== 'object' || raw.picks === null || typeof raw.picks !== 'object') {
    return { picks: {} }
  }
  return { picks: raw.picks }
}

/**
 * 从 prompts.yml 里取一条 Prompt 的正文。只认托管区块里的单行 id 与 `content: |` 块。
 * 拿不到就给 null，不猜。
 */
export function readLegacyPromptBody(id) {
  if (!existsSync(legacyPromptPath())) return null
  let text = ''
  try {
    text = readFileSync(legacyPromptPath(), 'utf8')
  } catch {
    return null
  }
  const lines = text.split(/\r?\n/)
  let start = -1
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].trim() === `- id: ${id}`) {
      start = index
      break
    }
  }
  if (start < 0) return null
  let contentStart = -1
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^\s+content:\s*\|/.test(lines[index])) {
      contentStart = index + 1
      break
    }
  }
  if (contentStart < 0) return null
  const baseIndent = lines[contentStart].match(/^\s*/)?.[0].length ?? 0
  const body = []
  for (let index = contentStart; index < lines.length; index += 1) {
    const line = lines[index]
    if (line.trim() === '') {
      body.push('')
      continue
    }
    const indent = line.match(/^\s*/)?.[0].length ?? 0
    if (indent < baseIndent) break
    body.push(line.slice(baseIndent))
  }
  return body.join('\n').replace(/\n+$/, '')
}

/**
 * 迁人设。只认 dafeiyu 现库里生效的那两条，正文原样搬，不取任何草稿。
 * 用户定过来源，工作区的刻谱清单与 prompts.yml 里的未启用版本都不迁。
 */
export function buildMigratedStore({ suffix = '' } = {}) {
  const legacy = readLegacyPersonas()
  const disabled = new Set(legacy.disabled)
  const personas = []
  for (const item of legacy.personas) {
    if (item === null || typeof item !== 'object') continue
    const name = String(item.name ?? '').trim()
    const text = String(item.text ?? '').trim()
    if (name === '' || text === '') continue
    personas.push({
      id: String(item.id ?? `p-${Date.now().toString(36)}`),
      name,
      text,
      createdAt: String(item.createdAt ?? new Date().toISOString()),
      enabled: !disabled.has(item.id),
    })
  }
  return {
    version: 1,
    mode: ['global', 'workspace', 'session'].includes(legacy.mode) ? legacy.mode : 'global',
    current: personas.some((item) => item.id === legacy.current) ? legacy.current : null,
    enabled: true,
    suffix,
    personas,
    workspaces: legacy.workspaces
      .filter((item) => item !== null && typeof item === 'object' && typeof item.cwd === 'string')
      .map((item) => ({
        cwd: item.cwd,
        personaId: personas.some((persona) => persona.id === item.personaId) ? item.personaId : null,
      })),
  }
}

/** 迁会话选择。丢掉指向已删人设的条目。 */
export function buildMigratedPicks(store) {
  const known = new Set(store.personas.map((item) => item.id))
  const raw = readLegacyPicks()
  const picks = {}
  for (const [key, value] of Object.entries(raw.picks)) {
    if (typeof value !== 'string' || value === '') continue
    if (value === '\u0000none' || value === 'none') {
      picks[key] = '\u0000none'
      continue
    }
    if (known.has(value)) picks[key] = value
  }
  return { version: 1, picks }
}

/** 旧心情覆盖。 */
export function readLegacyOverride() {
  const raw = readJson(legacyOverridePath())
  if (raw === null || typeof raw !== 'object') return { pin: '', days: {} }
  return {
    pin: typeof raw.pin === 'string' ? raw.pin : '',
    days: raw.days !== null && typeof raw.days === 'object' ? raw.days : {},
  }
}
