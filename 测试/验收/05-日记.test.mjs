/**
 * 验收五 · 日记
 *
 * 需求第六节第 5 条。格式、时间与会话名、补记、搜索、月末归档五块。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { diaryDir, dirExists, exists, readText, skipUnless, dataDir } from './工具.mjs'

/** 条目行正则，与产品同一套格式。 */
const ENTRY_RE = /^-\s+(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})\s+·\s*(.+?)\s+·\s*(.*)$/

/** 扫某个人设目录的全部正文文件。 */
function scanPersona(persona) {
  const dir = path.join(diaryDir(), persona)
  if (!dirExists(dir)) return { ok: false, dir }
  const files = fs.readdirSync(dir).filter(name => /^\d{4}-\d{2}\.md$/.test(name))
  const rows = []
  const bad = []
  for (const name of files) {
    const text = readText(path.join(dir, name)) ?? ''
    text.split(/\r?\n/).forEach((line, index) => {
      if (line.trim().length === 0 || /^#/.test(line)) return
      const match = ENTRY_RE.exec(line)
      if (match === null) { bad.push({ file: name, line: index + 1, raw: line }); return }
      rows.push({ file: name, date: match[1], time: match[2], session: match[3].trim(), text: match[4].trim() })
    })
  }
  return { ok: true, dir, files, rows, bad }
}

/** 取日记根目录下第一个不是「梦」的人设目录。发布版不写死人设名。 */
function firstPersona() {
  const dir = diaryDir()
  if (!dirExists(dir)) return ''
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name !== '梦') return entry.name
  }
  return ''
}

test('5.1 目录结构与规则文件在位', (t) => {
  if (skipUnless(t, dirExists(diaryDir()), diaryDir())) return
  assert.ok(exists(path.join(diaryDir(), '日记规则.md')), '总目录里没有日记规则.md')
  assert.ok(firstPersona() !== '', '没有任一人设目录')
})

test('5.2 两条旧格式条目已补齐', (t) => {
  if (skipUnless(t, dirExists(dataDir()), '新数据目录（迁移完成后再验）')) return
  const who = firstPersona()
  if (skipUnless(t, who !== '', '日记目录')) return
  const scanned = scanPersona(who)
  assert.ok(scanned.ok, `${who} 目录不存在`)
  assert.deepEqual(scanned.bad, [], `还有 ${scanned.bad.length} 条格式不合规`)
})

test('5.3 追加一条格式正确', (t) => {
  if (skipUnless(t, dirExists(diaryDir()), diaryDir())) return
  t.skip('人工步骤：调 diary_write 写一条，检查行首短横、日期到分钟、两个间隔号、正文')
})

test('5.4 时间与会话名自动生成', (t) => {
  if (skipUnless(t, dirExists(diaryDir()), diaryDir())) return
  t.skip('人工步骤：调 diary_write 只传正文与人设名，检查时间与当前时刻相差一分钟内，会话名非空')
})

test('5.5 补记标记正确', (t) => {
  if (skipUnless(t, dirExists(diaryDir()), diaryDir())) return
  t.skip('人工步骤：传补记布尔为真写一条，检查正文或行内标注了补记')
})

test('5.6 搜索两字命中', (t) => {
  if (skipUnless(t, dirExists(diaryDir()), diaryDir())) return
  const who = firstPersona()
  if (skipUnless(t, who !== '', '日记目录')) return
  const scanned = scanPersona(who)
  if (!scanned.ok || scanned.rows.length === 0) { t.skip(`${who} 目录里没有条目`); return }
  const text = scanned.rows.map(row => row.text).join('\n')
  const probe = '今天'
  assert.ok(text.includes(probe), `示例两字「${probe}」在日记里找不到，搜索用例需换词`)
})

test('5.7 月末归档生成 summary 并保留原件', (t) => {
  if (skipUnless(t, dirExists(diaryDir()), diaryDir())) return
  t.skip('人工步骤：手动触发月末归档，检查 summary.md 生成、旧 summary 改名、月正文仍在')
})
