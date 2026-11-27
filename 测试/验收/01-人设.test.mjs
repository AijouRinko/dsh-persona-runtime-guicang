/**
 * 验收一 · 人设
 *
 * 对应需求清单第六节第 1 条。子项拆成五块，数据层能自动验的写断言，
 * 需要跑插件才有结论的标 skip 并写明人工步骤。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  personaFile, sessionPicksFile, loadSnapshot, readJson, skipUnless, fileReady,
  countLines, readText, profileDir,
} from './工具.mjs'

const snapshot = loadSnapshot()

test('1.1 人设库有两条，正文与旧库逐字一致', (t) => {
  if (skipUnless(t, snapshot !== undefined, 'persona-module/验收/旧库快照.json，先跑一次导出旧库快照.mjs')) return
  if (skipUnless(t, fileReady(personaFile()), personaFile())) return
  const store = readJson(personaFile())
  const personas = Array.isArray(store?.personas) ? store.personas : []
  for (const old of snapshot.persona.personas) {
    const found = personas.find(item => item.name === old.name)
    assert.ok(found !== undefined, `缺少人设「${old.name}」`)
    assert.equal(found.text, old.text, `「${old.name}」正文与旧库不一致`)
  }
  assert.ok(personas.length >= 2, '人设条数少于两条')
})

test('1.2 后缀与旧补丁层逐字一致', (t) => {
  if (skipUnless(t, snapshot?.suffix?.ok === true, '旧库快照里的后缀块')) return
  if (skipUnless(t, fileReady(personaFile()), personaFile())) return
  const store = readJson(personaFile())
  const suffix = typeof store?.suffix === 'string' ? store.suffix : ''
  assert.ok(suffix.trim().length > 0, '人设.json 顶层没有 suffix')
  const oldLines = snapshot.suffix.lines
  const newLines = suffix.split(/\r?\n/)
  assert.equal(countLines(suffix), oldLines.length, '后缀行数与旧补丁层不同')
  assert.deepEqual(newLines, oldLines, '后缀正文与旧补丁层不一致')
})

test('1.3 导入导出往返正文不变', (t) => {
  if (skipUnless(t, fileReady(personaFile()), personaFile())) return
  t.skip('需要跑产品导出接口再导入，人工步骤：导出示例甲 → 改名导入 → 比对正文')
})

test('1.4 三档各自生效，会话档不启用命中后不回落', (t) => {
  if (skipUnless(t, fileReady(sessionPicksFile()), sessionPicksFile())) return
  t.skip('需要起插件后逐档切换，人工步骤见需求 4.1 第 4 条')
})

test('1.5 幽灵会话选择已清', (t) => {
  if (skipUnless(t, fileReady(sessionPicksFile()), sessionPicksFile())) return
  const store = readJson(personaFile())
  if (skipUnless(t, Array.isArray(store?.personas), '产品人设库结构')) return
  const valid = new Set(store.personas.map(item => item.id))
  const picks = readJson(sessionPicksFile())?.picks ?? {}
  const ghosts = Object.entries(picks).filter(([, personaId]) => personaId !== '\u0000none' && !valid.has(personaId))
  assert.deepEqual(ghosts, [], `还有 ${ghosts.length} 条指向已删人设的会话选择`)
})

test('1.6 旧补丁层文件仍可作为对照', (t) => {
  const patch = readText(`${profileDir()}/cordis.patch.yml`)
  if (skipUnless(t, typeof patch === 'string', 'profile 补丁层')) return
  assert.match(patch, /persona-dafeiyu/, '补丁层里没有旧人设插件行，迁移后应保留为对照')
})
