// 日记。一人一个目录，按月一份文件，一行一条。
//
// 目录 .dsh\diary\人设名\YYYY-MM.md，规则文件留在总目录这一层。
// 写入只追加，格式由代码兜住，时间与会话名不让模型手写。

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { dshHome } from './persona-store.js'

export const RULES_FILE = '日记规则.md'
export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/
const LINE_RE = /^-\s+(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})\s+·\s*([^·]*?)\s*·\s*(.*)$/

export function diaryRoot() {
  return join(dshHome(), 'diary')
}

/** 人设名只能是纯名字，带分隔符的拒绝，防止越出日记目录。 */
export function safeName(who) {
  const name = String(who ?? '').trim()
  if (name === '' || name === '.' || name === '..') {
    throw Object.assign(new Error('人设名不能为空'), { code: 'INVALID_ARG' })
  }
  if (/[\\/:*?"<>|]/.test(name)) {
    throw Object.assign(new Error('人设名里有非法字符'), { code: 'INVALID_ARG' })
  }
  return name
}

export function personaDir(who) {
  return join(diaryRoot(), safeName(who))
}

export function monthPath(who, ym) {
  const key = String(ym ?? '').trim()
  if (!MONTH_RE.test(key)) throw Object.assign(new Error('月份格式要是 YYYY-MM'), { code: 'INVALID_ARG' })
  return join(personaDir(who), `${key}.md`)
}

/** 落笔时刻格式化到分钟。 */
export function stampOf(at) {
  const d = at === undefined || at === null ? new Date() : new Date(Number(at))
  const pad = (n) => String(n).padStart(2, '0')
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
    ym: `${d.getFullYear()}-${pad(d.getMonth() + 1)}`,
  }
}

export function ensurePersonaDir(who) {
  mkdirSync(personaDir(who), { recursive: true })
}

function cleanSession(session) {
  const value = String(session ?? '').trim()
  if (value === '') return ''
  return value.replace(/[·\n\r]/g, ' ').slice(0, 40)
}

function cleanText(text) {
  return String(text ?? '').replace(/\r\n/g, '\n').trim()
}

/**
 * 追加一条。返回这一行的解析结果。
 * backfill 为真时正文前加「补记」两字，提示这是隔天补的。
 */
export function appendEntry(who, text, options = {}) {
  const body = cleanText(text)
  if (body === '') throw Object.assign(new Error('正文不能为空'), { code: 'INVALID_ARG' })
  const at = options.at === undefined || options.at === null ? Date.now() : Number(options.at)
  const stamp = stampOf(at)
  const session = cleanSession(options.session)
  ensurePersonaDir(who)
  const path = monthPath(who, stamp.ym)
  const head = session === '' ? `- ${stamp.date} ${stamp.time} · · ` : `- ${stamp.date} ${stamp.time} · ${session} · `
  const bodyText = options.backfill === true ? `补记。${body}` : body
  if (!existsSync(path)) writeFileSync(path, `# ${stamp.ym}\n\n`, 'utf8')
  const current = readFileSync(path, 'utf8')
  const joiner = current.endsWith('\n') ? '' : '\n'
  writeFileSync(path, `${current}${joiner}${head}${bodyText}\n`, 'utf8')
  return { date: stamp.date, time: stamp.time, session, text: bodyText, backfill: options.backfill === true }
}

/** 解析一个月。旧格式行原样保留，标记 parsed 为假。 */
export function readMonth(who, ym) {
  const path = monthPath(who, ym)
  if (!existsSync(path)) return []
  const raw = readFileSync(path, 'utf8')
  const list = []
  raw.split('\n').forEach((line, index) => {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) return
    const hit = LINE_RE.exec(trimmed)
    if (hit === null) {
      list.push({ line: index + 1, parsed: false, date: '', time: '', session: '', text: trimmed, backfill: false })
      return
    }
    const text = hit[4].trim()
    list.push({
      line: index + 1,
      parsed: true,
      date: hit[1],
      time: hit[2],
      session: hit[3].trim(),
      text,
      backfill: text.startsWith('补记'),
    })
  })
  return list
}

/** 目录树。按人设分组，月份倒序。 */
export function diaryTree() {
  const root = diaryRoot()
  if (!existsSync(root)) return []
  const names = readdirSync(root, { withFileTypes: true })
    .filter((item) => item.isDirectory())
    .map((item) => item.name)
    .sort((a, b) => a.localeCompare(b, 'zh'))
  const result = []
  for (const name of names) {
    const dir = join(root, name)
    let files = []
    try {
      files = readdirSync(dir).filter((file) => file.endsWith('.md'))
    } catch {
      files = []
    }
    const months = files
      .filter((file) => MONTH_RE.test(file.slice(0, 7)))
      .map((file) => ({
        ym: file.slice(0, 7),
        count: readMonth(name, file.slice(0, 7)).length,
      }))
      .sort((a, b) => (a.ym < b.ym ? 1 : -1))
    const hasSummary = files.includes('summary.md')
    const archives = files.filter((file) => file.startsWith('summary-') && file.endsWith('.md')).sort().reverse()
    result.push({ who: name, months, hasSummary, archives })
  }
  return result
}

/** 全库检索，两字就能命中，按日期倒序。 */
export function searchDiary(query, options = {}) {
  const keyword = String(query ?? '').trim()
  if (keyword === '') return []
  const who = options.who === undefined || options.who === null ? null : safeName(options.who)
  const names = who === null ? diaryTree().map((item) => item.who) : [who]
  const hits = []
  for (const name of names) {
    for (const month of diaryTree().find((item) => item.who === name)?.months ?? []) {
      for (const entry of readMonth(name, month.ym)) {
        if (entry.text.includes(keyword)) {
          hits.push({ who: name, ym: month.ym, ...entry })
        }
      }
    }
  }
  return hits.sort((a, b) => (`${b.date} ${b.time}`).localeCompare(`${a.date} ${a.time}`))
}

/** 按行改正文，行首时间与会话名不动。 */
export function editEntry(who, ym, line, text) {
  const path = monthPath(who, ym)
  if (!existsSync(path)) throw Object.assign(new Error('没有这个月的日记'), { code: 'NOT_FOUND' })
  const lines = readFileSync(path, 'utf8').split('\n')
  const index = Number(line) - 1
  if (!Number.isInteger(index) || index < 0 || index >= lines.length) {
    throw Object.assign(new Error('行号越界'), { code: 'INVALID_ARG' })
  }
  const hit = LINE_RE.exec(lines[index].trim())
  if (hit === null) throw Object.assign(new Error('这一行不是标准条目'), { code: 'INVALID_ARG' })
  const body = cleanText(text)
  if (body === '') throw Object.assign(new Error('正文不能为空'), { code: 'INVALID_ARG' })
  lines[index] = `- ${hit[1]} ${hit[2]} · ${hit[3].trim()} · ${body}`
  writeFileSync(path, lines.join('\n'), 'utf8')
  return { line: Number(line), text: body }
}

/** 规则文件不存在时给的通用说明，不含任何具体人设与路径。 */
const DEFAULT_RULES = `# 日记规则

这本日记收情绪，不收工作台账。写下来的是当天心里起的动静，不是干了多少活、解决了多少问题。

## 目录

一人一个目录，按月一份文件，文件名形如 \`2026-11.md\`。目录名与人设同名。

## 一条的格式

\`- 日期 时间 · 会话名 · 正文\`

时间与会话名由插件生成，写入时只传正文。

## 补记

隔天才补的，标明补记。

## 月末

上月正文总结成 \`summary.md\`，归档时改名为 \`summary-YYYY-MM.md\` 保留，月正文不动。
`

/** 读规则文件。文件不存在时给通用说明。 */
export function readRules() {
  const path = join(diaryRoot(), RULES_FILE)
  if (!existsSync(path)) return DEFAULT_RULES
  return readFileSync(path, 'utf8')
}

/** 写规则文件，写前留一份 .bak。 */
export function writeRules(text) {
  const path = join(diaryRoot(), RULES_FILE)
  mkdirSync(diaryRoot(), { recursive: true })
  if (existsSync(path)) {
    try {
      writeFileSync(`${path}.bak`, readFileSync(path, 'utf8'), 'utf8')
    } catch {
      // 备份失败不挡主写入。
    }
  }
  writeFileSync(path, String(text ?? ''), 'utf8')
  return path
}

/** 月末归档。把旧的 summary.md 改名成 summary-YYYY-MM.md，月份取上一个月。 */
export function archiveSummary(who, at = Date.now()) {
  const dir = personaDir(who)
  const path = join(dir, 'summary.md')
  if (!existsSync(path)) return null
  const d = new Date(Number(at))
  d.setMonth(d.getMonth() - 1)
  const pad = (n) => String(n).padStart(2, '0')
  const ym = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`
  const target = join(dir, `summary-${ym}.md`)
  renameSync(path, target)
  return target
}

/** 所有需要归档的人设。 */
export function personasWithDiary() {
  const root = diaryRoot()
  if (!existsSync(root)) return []
  return readdirSync(root, { withFileTypes: true })
    .filter((item) => item.isDirectory())
    .map((item) => item.name)
}

/** 日记文件大小，给概览用。 */
export function diaryStats() {
  const tree = diaryTree()
  let count = 0
  let latest = ''
  for (const item of tree) {
    for (const month of item.months) {
      count += month.count
      for (const entry of readMonth(item.who, month.ym)) {
        const stamp = `${entry.date} ${entry.time}`
        if (stamp > latest) latest = stamp
      }
    }
  }
  return { count, latest, personas: tree.length }
}
