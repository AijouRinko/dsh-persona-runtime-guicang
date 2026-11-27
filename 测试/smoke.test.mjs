// 归藏自检。不依赖 DSH 运行时，只测 lib 里的纯逻辑。
// 跑：node --test 归藏/测试/smoke.test.mjs

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'guizang-test-'))

const store = await import('../lib/persona-store.js')
const mood = await import('../lib/mood.js')
const diary = await import('../lib/diary.js')
const config = await import('../lib/config.js')
const sections = await import('../lib/sections.js')

test('心情：同一天取到同一对', () => {
  const at = new Date(2026, 10, 23, 15, 0).getTime()
  const first = mood.moodOf(at, {}, 4)
  const second = mood.moodOf(at + 3600_000, {}, 4)
  assert.equal(first.first.key, second.first.key)
  assert.equal(first.second.key, second.second.key)
  assert.equal(first.date, second.date)
})

test('心情：日界按凌晨四点', () => {
  const before = new Date(2026, 10, 23, 3, 59).getTime()
  const after = new Date(2026, 10, 23, 4, 0).getTime()
  assert.equal(mood.dateKeyOf(before, 4), '2026-11-22')
  assert.equal(mood.dateKeyOf(after, 4), '2026-11-23')
})

test('心情：比率落在零到一，词池四十六个', () => {
  const at = new Date(2026, 10, 23, 15, 0).getTime()
  const item = mood.moodOf(at, {}, 4)
  assert.ok(item.ratio >= 0 && item.ratio <= 1)
  assert.equal(mood.moodPool().length, 46)
})

test('心情：七日预览不改当天结果', () => {
  const at = new Date(2026, 10, 23, 15, 0).getTime()
  const before = mood.moodOf(at, {}, 4)
  const list = mood.forecastOf(at, 7, {}, 4)
  const after = mood.moodOf(at, {}, 4)
  assert.equal(list.length, 7)
  assert.equal(before.first.key, after.first.key)
  assert.equal(list[0].first, before.first.name)
})

test('心情：固定词盖过自动结果', () => {
  const at = new Date(2026, 10, 23, 15, 0).getTime()
  const pinned = mood.moodOf(at, { pin: '愉快' }, 4)
  assert.equal(pinned.first.name, '愉快')
  assert.equal(pinned.source, 'pin')
  assert.equal(pinned.second, null)
})

test('人设：空库起步，增删改一条龙', () => {
  let current = store.emptyStore()
  current = store.mutateStore(current, { action: 'create', name: '测试', text: '这是一段人设。' })
  assert.equal(current.personas.length, 1)
  const id = current.personas[0].id
  current = store.mutateStore(current, { action: 'set-current', id })
  assert.equal(current.current, id)
  current = store.mutateStore(current, { action: 'rename', id, name: '改名后' })
  assert.equal(current.personas[0].name, '改名后')
  current = store.mutateStore(current, { action: 'remove', id })
  assert.equal(current.personas.length, 0)
  assert.equal(current.current, null)
})

test('人设：名字重复与空正文被拒', () => {
  let current = store.emptyStore()
  current = store.mutateStore(current, { action: 'create', name: '甲', text: '正文' })
  assert.throws(() => store.mutateStore(current, { action: 'create', name: '甲', text: '另一段' }))
  assert.throws(() => store.mutateStore(current, { action: 'create', name: '乙', text: '   ' }))
})

test('人设：三档阶梯与会话不启用终止', () => {
  let current = store.emptyStore()
  current = store.mutateStore(current, { action: 'create', name: '甲', text: '甲的正文' })
  current = store.mutateStore(current, { action: 'create', name: '乙', text: '乙的正文' })
  const [a, b] = current.personas
  current = store.mutateStore(current, { action: 'set-current', id: a.id })
  current = store.mutateStore(current, { action: 'set-workspace-persona', cwd: 'D:/proj', personaId: b.id })
  current = store.mutateStore(current, { action: 'set-mode', mode: 'session' })

  const globalHit = store.resolvePersona(current, store.emptyPicks(), {})
  assert.equal(globalHit.id, a.id)

  const workspaceHit = store.resolvePersona(current, store.emptyPicks(), { cwd: 'D:/proj' })
  assert.equal(workspaceHit.id, b.id)

  let picks = store.setSessionPersona(store.emptyPicks(), 's1', 'none')
  const offHit = store.resolvePersona(current, picks, { sessionId: 's1', cwd: 'D:/proj' })
  assert.equal(offHit.id, null)
  assert.equal(offHit.off, true)

  picks = store.setSessionPersona(store.emptyPicks(), 's2', b.id)
  const sessionHit = store.resolvePersona(current, picks, { sessionId: 's2', cwd: 'D:/proj' })
  assert.equal(sessionHit.id, b.id)
})

test('人设：停用后往下一层落，不改写当前', () => {
  let current = store.emptyStore()
  current = store.mutateStore(current, { action: 'create', name: '甲', text: '甲的正文' })
  const id = current.personas[0].id
  current = store.mutateStore(current, { action: 'set-current', id })
  current = store.mutateStore(current, { action: 'set-enabled', id, enabled: false })
  const hit = store.resolvePersona(current, store.emptyPicks(), {})
  assert.equal(hit.id, null)
  assert.equal(current.current, id)
})

test('人设：落盘与读回', () => {
  const draft = store.emptyStore()
  draft.suffix = '后缀一行'
  draft.personas.push({ id: 'p1', name: '落盘', text: '正文', createdAt: '2026-11-23T00:00:00.000Z', enabled: true })
  store.saveStore(draft)
  const back = store.loadStore()
  assert.equal(back.suffix, '后缀一行')
  assert.equal(back.personas.length, 1)
  assert.equal(back.personas[0].name, '落盘')
})

test('日记：追加一条格式正确', () => {
  const at = new Date(2026, 10, 23, 21, 30).getTime()
  const result = diary.appendEntry('示例甲', '今天心里起了一下。', { at, session: '归藏' })
  assert.equal(result.date, '2026-11-23')
  assert.equal(result.time, '21:30')
  const entries = diary.readMonth('示例甲', '2026-11')
  assert.equal(entries.length, 1)
  assert.equal(entries[0].parse, undefined)
  assert.equal(entries[0].parsed, true)
  assert.equal(entries[0].session, '归藏')
  assert.equal(entries[0].text, '今天心里起了一下。')
})

test('日记：补记加标记', () => {
  const at = new Date(2026, 10, 23, 22, 0).getTime()
  const result = diary.appendEntry('示例甲', '补一段。', { at, backfill: true })
  assert.equal(result.backfill, true)
  const entries = diary.readMonth('示例甲', '2026-11')
  assert.equal(entries.at(-1).text.startsWith('补记'), true)
})

test('日记：两字能搜到', () => {
  const hits = diary.searchDiary('心里')
  assert.ok(hits.length >= 1)
  assert.equal(hits[0].who, '示例甲')
})

test('日记：目录名越界被拒', () => {
  assert.throws(() => diary.personaDir('../逃出去'))
  assert.throws(() => diary.personaDir('a/b'))
  assert.throws(() => diary.monthPath('示例甲', '2026-13'))
})

test('日记：按行改正文不动时间', () => {
  const at = new Date(2026, 10, 24, 9, 0).getTime()
  diary.appendEntry('示例乙', '原句。', { at, session: '测试' })
  const month = diary.readMonth('示例乙', '2026-11')
  const target = month[0]
  diary.editEntry('示例乙', '2026-11', target.line, '改过的句子。')
  const after = diary.readMonth('示例乙', '2026-11')
  assert.equal(after[0].date, target.date)
  assert.equal(after[0].time, target.time)
  assert.equal(after[0].text, '改过的句子。')
})

test('配置：默认值与越界夹紧', () => {
  const cfg = config.normalizeConfig({})
  assert.equal(cfg.archiveThreshold, 0.21)
  assert.equal(cfg.reviewGain, 1.5)
  assert.equal(cfg.moodDayStartHour, 4)
  const bad = config.normalizeConfig({ archiveThreshold: 5, reviewGain: 0.1, lineDefault: '乱写' })
  assert.equal(bad.archiveThreshold, 0.8)
  assert.equal(bad.reviewGain, 0.5)
  assert.equal(bad.lineDefault, 'all')
})

test('提示词段：order 从 10300 起', () => {
  assert.deepEqual(Object.values(sections.SECTION_ORDERS), [10300, 10310, 10320, 10330, 10340, 10350])
  assert.equal(sections.SECTION_NAMES.prefix, 'guizang:prefix')
})
