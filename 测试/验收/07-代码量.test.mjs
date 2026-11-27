/**
 * 验收七 · 代码量
 *
 * 需求第六节第 7 条。只统计插件源码，不含 node_modules、dist 与测试夹具。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { GUIZANG_DIR, WORKSPACE_ROOT, countSourceLines, dirExists, skipUnless, dshHome, profileDir } from './工具.mjs'

/** 目标线，来自需求 4.2 第 7 条。 */
const TARGET = { backend: 6500, frontend: 2100 }

test('7.1 后端源码行数（照实记，不阻塞）', (t) => {
  const stats = countSourceLines(GUIZANG_DIR)
  if (skipUnless(t, stats.files > 0, '归藏/ 下的产品源码')) return
  const server = stats.byFile
    .filter(item => !/client|web\//.test(item.file))
    .reduce((sum, item) => sum + item.lines, 0)
  const over = server - TARGET.backend
  t.diagnostic(over > 0
    ? `后端超目标，实际 ${server} 行，目标 ${TARGET.backend}，超 ${over} 行`
    : `后端口标内，实际 ${server} 行，目标 ${TARGET.backend}，余 ${-over} 行`)
  assert.ok(server > 0, '后端源码为空')
})

test('7.2 前端源码行数（照实记，不阻塞）', (t) => {
  const stats = countSourceLines(GUIZANG_DIR)
  if (skipUnless(t, stats.files > 0, '归藏/ 下的产品源码')) return
  const client = stats.byFile
    .filter(item => /client|web\//.test(item.file))
    .reduce((sum, item) => sum + item.lines, 0)
  const over = client - TARGET.frontend
  t.diagnostic(over > 0
    ? `前端超目标，实际 ${client} 行，目标 ${TARGET.frontend}，超 ${over} 行`
    : `前端在目标内，实际 ${client} 行，目标 ${TARGET.frontend}，余 ${-over} 行`)
  assert.ok(client > 0, '前端源码为空')
})

test('7.3 前后统计可出具', (t) => {
  const stats = countSourceLines(GUIZANG_DIR)
  if (skipUnless(t, stats.files > 0, '归藏/ 下的产品源码')) return
  t.diagnostic(`新插件源码 ${stats.files} 个文件、${stats.lines} 行`)
  for (const item of stats.byFile.slice(0, 40)) t.diagnostic(`  ${item.file} ${item.lines}`)
  assert.ok(stats.lines > 0)
})

test('7.4 旧三套行数留档', (t) => {
  const modules = path.join(profileDir(), 'node_modules')
  const old = countSourceLines(path.join(modules, 'dsh-persona-dafeiyu', 'lib'))
  if (skipUnless(t, old.files > 0, '旧人设插件源码')) return
  t.diagnostic(`旧人设插件 ${old.files} 文件 ${old.lines} 行`)
  assert.ok(old.lines > 0)
})
