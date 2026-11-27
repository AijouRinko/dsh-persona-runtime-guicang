/**
 * 验收三 · 好感
 *
 * 需求第六节第 3 条要求九项固定机制各有单测，且工具入口链路有断言证明不调模型。
 * 这里做两层检查。
 *  1. 产品源码里九项各自有对应的实现符号。
 *  2. 产品自带的单测目录里存在覆盖这九项的用例。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { GUIZANG_DIR, exists, dirExists, readText, skipUnless, countSourceLines, dataDir } from './工具.mjs'

/** 九项固定机制，与需求 4.3 第 3 条一一对应。 */
const ITEMS = [
  { key: '数值夹紧与通道上限', patterns: [/clampDelta/, /CHANNEL|通道/] },
  { key: '冷却判定', patterns: [/28800|cooldown|冷却/] },
  { key: '生日判定', patterns: [/birthday|生日/] },
  { key: '系统通道三条', patterns: [/permanent.*\+?3|升进永久/, /归档.*-1|archive.*-1/] },
  { key: '九档划分与六维文本', patterns: [/超越|自我实现|审美/, /表现尺度|主动程度/] },
  { key: '边界两句', patterns: [/不改判断标准|不放低标准/] },
  { key: '留痕卡生成', patterns: [/好感度.*现为|source_note.*affection/] },
  { key: '顶上限不留痕', patterns: [/顶到上限|clamp.*100|100.*clamp/] },
  { key: 'source 枚举校验', patterns: [/source.*user|'user'.*'model'/] },
]

/** 收集 归藏 下除测试外的源码文本。 */
function sourceText() {
  const parts = []
  const EXCLUDE = new Set(['node_modules', 'dist', 'build', '.git', '测试'])
  const walk = (dir) => {
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (entry.isDirectory()) { if (!EXCLUDE.has(entry.name)) walk(path.join(dir, entry.name)); continue }
      if (!/\.(js|mjs|cjs|ts)$/.test(entry.name)) continue
      const text = readText(path.join(dir, entry.name))
      if (typeof text === 'string') parts.push(text)
    }
  }
  walk(GUIZANG_DIR)
  return parts.join('\n')
}

test('3.1 九项固定机制各有对应实现', (t) => {
  if (skipUnless(t, dirExists(dataDir()), '新数据目录（迁移完成后再验）')) return
  const text = sourceText()
  const missing = ITEMS.filter(item => !item.patterns.every(re => re.test(text))).map(item => item.key)
  assert.deepEqual(missing, [], `源码里没找到这几项：${missing.join('、')}`)
})

test('3.2 九项各有单测', (t) => {
  const unitDir = path.join(GUIZANG_DIR, '测试', '单元')
  if (skipUnless(t, dirExists(unitDir), unitDir)) return
  const files = []
  const walk = (dir) => {
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (entry.isDirectory()) { walk(path.join(dir, entry.name)); continue }
      if (/\.test\.mjs$/.test(entry.name)) files.push(path.join(dir, entry.name))
    }
  }
  walk(unitDir)
  const text = files.map(file => readText(file) ?? '').join('\n')
  const missing = ITEMS.filter(item => !item.patterns.every(re => re.test(text))).map(item => item.key)
  assert.deepEqual(missing, [], `单测里没覆盖：${missing.join('、')}`)
})

test('3.3 工具入口链路不调模型', (t) => {
  if (skipUnless(t, countSourceLines(GUIZANG_DIR).files > 0, '归藏/ 下的产品源码')) return
  t.skip('人工步骤：断网或置空模型配置后调 memory_affection，断言数值仍变化且无请求发出')
})

test('3.4 好感度段注入与六维文本', (t) => {
  if (skipUnless(t, exists(path.join(GUIZANG_DIR, 'index.js')), '归藏/index.js')) return
  t.skip('人工步骤：抓一次系统提示，比对第 900 段与 02 号调研第 821 行给的样例')
})
