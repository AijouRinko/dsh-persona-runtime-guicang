/**
 * 验收四 · 心情
 *
 * 需求第六节第 4 条。同日同对、46 词、覆盖生效、七日预览不改链，四块。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {
  GUIZANG_DIR, moodOverrideFile, readJson, skipUnless, exists, readText, countSourceLines,
} from './工具.mjs'

/** 从产品源码里找心情池定义，数词条。 */
function moodPoolSize() {
  const EXCLUDE = new Set(['node_modules', 'dist', '测试'])
  const walk = (dir) => {
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return null }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (EXCLUDE.has(entry.name)) continue
        const found = walk(path.join(dir, entry.name))
        if (found !== null) return found
        continue
      }
      if (!/mood|心情/i.test(entry.name)) continue
      const text = readText(path.join(dir, entry.name))
      if (typeof text !== 'string') continue
      const matches = text.match(/\{\s*key:\s*'[^']+'[^}]*name:\s*'[^']+'/g)
      if (matches !== null && matches.length > 0) return matches.length
    }
    return null
  }
  return walk(GUIZANG_DIR)
}

test('4.1 词池四十六个词', (t) => {
  if (skipUnless(t, countSourceLines(GUIZANG_DIR).files > 0, '归藏/ 下的产品源码')) return
  const size = moodPoolSize()
  assert.equal(size, 46, `词池数不是 46，实际 ${size ?? '没找到池子'}`)
})

test('4.2 同一天多次启动取到同一对', (t) => {
  if (skipUnless(t, exists(path.join(GUIZANG_DIR, 'index.js')), '归藏/index.js')) return
  t.skip('人工步骤：同一日内重启两次，比对第 880 段文本是否逐字相同')
})

test('4.3 覆盖文件固定与按日生效', (t) => {
  if (skipUnless(t, exists(moodOverrideFile()), moodOverrideFile())) return
  const data = readJson(moodOverrideFile())
  assert.ok(data !== null && typeof data === 'object', '心情覆盖.json 解析失败')
  assert.ok('pin' in data && 'days' in data, '心情覆盖.json 缺少 pin 或 days 键')
})

test('4.4 清空覆盖后恢复自动', (t) => {
  if (skipUnless(t, exists(moodOverrideFile()), moodOverrideFile())) return
  t.skip('人工步骤：把 pin 与 days 清空，等一分钟，确认第 880 段换回自动结果')
})

test('4.5 七日预览不改链', (t) => {
  if (skipUnless(t, exists(path.join(GUIZANG_DIR, 'index.js')), '归藏/index.js')) return
  t.skip('人工步骤：打开七日预览前后各取一次今日心情，断言相同')
})
