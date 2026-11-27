/**
 * 验收八 · 工程体检
 *
 * 需求第六节第 8 条。UTF-8 无 BOM、无乱码字符、客户端注册 id 用完整包名。
 * 与 workspace 的 tools/preflight.mjs 同规则，独立实现一份，产品目录不必依赖工作区工具。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { GUIZANG_DIR, countSourceLines, dirExists, skipUnless, readText } from './工具.mjs'

/** 遍历 归藏 下的文本文件。 */
function textFiles(dir) {
  const out = []
  const EXCLUDE = new Set(['node_modules', 'dist', 'build', '.git'])
  const walk = (current) => {
    let entries
    try { entries = fs.readdirSync(current, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (entry.isDirectory()) { if (!EXCLUDE.has(entry.name)) walk(path.join(current, entry.name)); continue }
      if (!/\.(js|mjs|cjs|ts|json|md|yml|yaml)$/.test(entry.name)) continue
      out.push(path.join(current, entry.name))
    }
  }
  walk(dir)
  return out
}

test('8.1 无 BOM', (t) => {
  if (skipUnless(t, dirExists(GUIZANG_DIR), GUIZANG_DIR)) return
  const bad = []
  for (const file of textFiles(GUIZANG_DIR)) {
    const bytes = fs.readFileSync(file)
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) bad.push(file)
  }
  assert.deepEqual(bad, [], `${bad.length} 个文件带 BOM`)
})

test('8.2 无乱码字符', (t) => {
  if (skipUnless(t, dirExists(GUIZANG_DIR), GUIZANG_DIR)) return
  const bad = []
  for (const file of textFiles(GUIZANG_DIR)) {
    const text = readText(file)
    if (typeof text === 'string' && text.includes('\uFFFD')) bad.push(file)
  }
  assert.deepEqual(bad, [], `${bad.length} 个文件含 U+FFFD`)
})

test('8.3 客户端注册 id 用完整包名', (t) => {
  if (skipUnless(t, countSourceLines(GUIZANG_DIR).files > 0, '归藏/ 下的产品源码')) return
  const hits = []
  for (const file of textFiles(GUIZANG_DIR)) {
    if (!/\.(js|mjs|cjs|ts)$/.test(file)) continue
    const text = readText(file) ?? ''
    const match = /__ModuleLoader__\.load\(\s*\{[^}]*id\s*:\s*['"]([^'"]+)['"]/.exec(text)
    if (match !== null) hits.push({ file, id: match[1] })
  }
  assert.ok(hits.length > 0, '没有找到客户端注册调用')
  for (const hit of hits) {
    assert.match(hit.id, /^(@[\w.-]+\/)?dsh-guizang$/, `${hit.file} 的注册 id「${hit.id}」不是完整包名`)
  }
})

test('8.4 preflight 由运行器统一跑', (t) => {
  t.skip('人工步骤：在 default-workspace 下跑 node tools/preflight.mjs，本组只覆盖归藏目录内的三项')
})
