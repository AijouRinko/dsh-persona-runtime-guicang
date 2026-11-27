// 归藏好感度单元测试。
// 覆盖九档边界、三通道上限、冷却、生日、留痕卡与提示词段。

import test from 'node:test'
import assert from 'node:assert/strict'

import { openDb } from '../lib/memory/db.js'
import * as cards from '../lib/memory/cards.js'
import {
  AFFECTION_DEFAULT,
  AFFECTION_MAX,
  AFFECTION_MIN,
  LEVELS,
  TONE_KEYS,
  affectionSection,
  applyAffection,
  claimBirthdayBonus,
  claimShareBonus,
  clampDelta,
  getAffection,
  getState,
  levelOf,
  listHistory,
  markWorked,
  migrateLegacyHistory,
  rangeText,
} from '../lib/affection.js'

const DAY = 86400

function freshDb() {
  const db = openDb(':memory:')
  db.prepare("insert into settings(key, value, updated_at) values ('affection', '52', 0)").run()
  return db
}

function historyCount(db) {
  return Number(db.prepare("select count(*) as n from cards where source_note = 'affection'").get().n)
}

test('九档边界左闭右开，满百与负百各单独一档', () => {
  const cases = [
    [100, '超越'],
    [99, '自我实现'],
    [80, '自我实现'],
    [79, '审美'],
    [50, '审美'],
    [49, '认知'],
    [30, '认知'],
    [29, '尊重'],
    [0, '尊重'],
    [-1, '归属与爱'],
    [-30, '归属与爱'],
    [-31, '安全'],
    [-50, '安全'],
    [-51, '生理'],
    [-99, '生理'],
    [-100, '落空'],
  ]
  for (const [value, name] of cases) {
    assert.equal(levelOf(value).name, name, `${value} 应落在 ${name}`)
  }
  assert.equal(LEVELS.length, 9)
  assert.equal(LEVELS[0].min, 100)
  assert.equal(LEVELS[8].min, -100)
})

test('九档下界连成一条不重叠的链', () => {
  const mins = LEVELS.map(item => item.min)
  assert.deepEqual(mins, [100, 80, 50, 30, 0, -30, -50, -99, -100])
  for (let i = 0; i < LEVELS.length; i += 1) {
    // 值域上界由上一档的下界决定，最高一档顶到一百。
    const expectedMax = i === 0 ? 100 : LEVELS[i - 1].min - 1
    assert.equal(LEVELS[i].max, expectedMax, `${LEVELS[i].name} 的展示上界`)
    assert.equal(levelOf(LEVELS[i].min).name, LEVELS[i].name, `${LEVELS[i].min} 应落本档`)
  }
  // 跨档相邻点各验一个，确认没有缝。
  assert.equal(levelOf(79).name, '审美')
  assert.equal(levelOf(80).name, '自我实现')
  assert.equal(levelOf(49).name, '认知')
  assert.equal(levelOf(50).name, '审美')
  assert.equal(levelOf(-1).name, '归属与爱')
  assert.equal(levelOf(0).name, '尊重')
})

test('每档六个维度齐全，需求句非空', () => {
  for (const level of LEVELS) {
    for (const key of TONE_KEYS) {
      assert.ok(level.tone[key] && level.tone[key].length > 2, `${level.name} 缺 ${key}`)
    }
    assert.ok(level.need && level.need.endsWith('。'), `${level.name} 的需求句`)
    assert.ok(level.maslow.length > 0)
  }
})

test('区间文案按真实上下界给，满分与负百单值', () => {
  assert.equal(rangeText(levelOf(100)), '100')
  assert.equal(rangeText(levelOf(-100)), '-100')
  assert.equal(rangeText(levelOf(52)), '50 到 79')
  assert.equal(rangeText(levelOf(0)), '0 到 29')
  assert.equal(rangeText(levelOf(-50)), '-50 到 -31')
})

test('初始值五十，五十二落审美档', () => {
  const blank = openDb(':memory:')
  assert.equal(getAffection(blank).value, AFFECTION_DEFAULT)
  blank.close()

  const db = freshDb()
  const current = getAffection(db)
  assert.equal(current.value, 52)
  assert.equal(current.level, '审美')
  assert.equal(current.maslow, '审美')
  db.close()
})

test('三通道单次上限，用户十、模型正一负二、系统十', () => {
  assert.equal(clampDelta(15, 'user'), 10)
  assert.equal(clampDelta(-15, 'user'), -10)
  assert.equal(clampDelta(5, 'model'), 1)
  assert.equal(clampDelta(-5, 'model'), -2)
  assert.equal(clampDelta(15, 'system'), 10)
  assert.equal(clampDelta(0, 'model'), 0)

  const db = freshDb()
  const up = applyAffection(db, { delta: 9, source: 'model', reason: '模型加' })
  assert.equal(up.applied, 1)

  const down = applyAffection(db, { delta: -9, source: 'model', reason: '模型扣' })
  assert.equal(down.applied, -2)

  const big = applyAffection(db, { delta: 99, source: 'user', reason: '用户加' })
  assert.equal(big.applied, 10)
  db.close()
})

test('值夹在负一百到一百', () => {
  const db = freshDb()
  db.prepare("update settings set value = '100' where key = 'affection'").run()
  const top = applyAffection(db, { delta: 10, source: 'user', reason: '顶满' })
  assert.equal(top.after, AFFECTION_MAX)
  assert.equal(top.changed, false, '顶满不再变')
  assert.equal(historyCount(db), 0, '顶满不留痕')

  db.prepare("update settings set value = '-98' where key = 'affection'").run()
  const bottom = applyAffection(db, { delta: -10, source: 'user', reason: '到底' })
  assert.equal(bottom.after, AFFECTION_MIN)
  assert.equal(bottom.changed, true)
  db.close()
})

test('每次真变化写一张留痕卡，来源与档位写进正文', () => {
  const db = freshDb()
  const out = applyAffection(db, { delta: 3, source: 'system', reason: '测试留痕' })
  assert.equal(out.changed, true)
  assert.equal(historyCount(db), 1)
  const row = db.prepare("select title, body from cards where source_note = 'affection' order by id desc limit 1").get()
  assert.ok(row.title.includes('好感度 +3'))
  assert.ok(row.body.includes('系统触发'))
  assert.ok(row.body.includes('测试留痕'))
  db.close()
})

test('分享加分要过八小时冷却与工作标记两道', () => {
  const db = freshDb()
  const noWork = claimShareBonus(db, '没干活就想加')
  assert.equal(noWork.changed, false)
  assert.equal(noWork.rejected, 'no_work')

  markWorked(db)
  const first = claimShareBonus(db, '她说了晚安')
  assert.equal(first.changed, true)
  assert.equal(first.applied, 1)

  markWorked(db)
  const second = claimShareBonus(db, '她又说了晚安')
  assert.equal(second.changed, false)
  assert.equal(second.rejected, 'cooldown')
  db.close()
})

test('生日按设置的月份日期加分，一年只加一次', () => {
  const db = freshDb()
  const cfg = { birthdayMonth: 10, birthdayDay: 13, birthdayBonus: 5 }
  const birthday = Math.floor(Date.UTC(2026, 9, 13, 4, 0, 0) / 1000)
  const first = claimBirthdayBonus(db, birthday, cfg)
  assert.equal(first.changed, true)
  assert.equal(first.applied, 5)

  const again = claimBirthdayBonus(db, birthday + 3600, cfg)
  assert.equal(again.skipped, 'already')

  const nextYear = Math.floor(Date.UTC(2027, 9, 13, 4, 0, 0) / 1000)
  const second = claimBirthdayBonus(db, nextYear, cfg)
  assert.equal(second.changed, true)

  const wrongDay = Math.floor(Date.UTC(2026, 9, 14, 4, 0, 0) / 1000)
  assert.equal(claimBirthdayBonus(db, wrongDay, cfg).skipped, 'not_birthday')
  db.close()
})

test('生日没填就不生效', () => {
  const db = freshDb()
  const birthday = Math.floor(Date.UTC(2026, 9, 13, 4, 0, 0) / 1000)
  assert.equal(claimBirthdayBonus(db, birthday, { birthdayMonth: 0, birthdayDay: 0 }).skipped, 'disabled')
  assert.equal(claimBirthdayBonus(db, birthday, {}).skipped, 'disabled')
  assert.equal(claimBirthdayBonus(db, birthday, { birthdayMonth: 10, birthdayDay: 0 }).skipped, 'disabled')
  db.close()
})

test('提示词段给当前值、真实区间、六条尺度与需求句，末尾边界两句', () => {
  const db = freshDb()
  const text = affectionSection(db)
  assert.ok(text.includes('好感度：52'))
  assert.ok(text.includes('和善 · 审美'))
  assert.ok(text.includes('50 到 79'))
  assert.ok(text.includes('和善 · 审美'))
  for (const key of TONE_KEYS) {
    assert.ok(text.includes(`- ${key}：`), `缺维度 ${key}`)
  }
  assert.ok(text.includes('需求层：'))
  assert.ok(text.includes('好感度只改表现尺度'))
  assert.ok(text.includes('好感度只活在对话里'))
  const lines = text.split('\n')
  assert.equal(lines[0].startsWith('好感度：'), true)
  db.close()
})

test('满分时区间文案只给一个数', () => {
  const db = freshDb()
  db.prepare("update settings set value = '100' where key = 'affection'").run()
  const text = affectionSection(db)
  assert.ok(text.includes('好感度：100（亲近 · 超越，100）'))
  db.close()
})

test('getState 形状带 value、level、history', () => {
  const db = freshDb()
  applyAffection(db, { delta: 2, source: 'user', reason: '抬上去' })
  applyAffection(db, { delta: -1, source: 'model', reason: '降下来' })
  const state = getState(db)
  assert.equal(typeof state.value, 'number')
  assert.equal(typeof state.level, 'string')
  assert.ok(Array.isArray(state.history))
  assert.ok(state.history.length >= 2)
  const item = state.history[0]
  for (const key of ['at', 'delta', 'before', 'after', 'level', 'source', 'reason']) {
    assert.ok(key in item, '缺字段 ' + key)
  }
  assert.equal(typeof item.at, 'number')
  assert.equal(typeof item.delta, 'number')
  assert.equal(typeof item.level, 'string')
  assert.equal(typeof item.source, 'string')
  assert.equal(state.levels.length, 9)
  db.close()
})

test('历史按时间倒序，增量与原因都带得出来', () => {
  const db = freshDb()
  applyAffection(db, { delta: 2, source: 'user', reason: '第一次' })
  applyAffection(db, { delta: 3, source: 'user', reason: '第二次' })
  const history = listHistory(db, 10)
  assert.equal(history.length, 2)
  assert.equal(history[0].delta, 3)
  assert.equal(history[1].delta, 2)
  assert.equal(history[0].reason, '第二次')
  db.close()
})

test('source 只收三值，工具入口另有限制', () => {
  const db = freshDb()
  assert.throws(() => applyAffection(db, { delta: 1, source: 'other', reason: 'x' }), /source/)
  assert.throws(() => applyAffection(db, { delta: 1, source: 'user', reason: '' }), /reason/)
  assert.throws(() => applyAffection(db, { source: 'user', reason: 'x' }), /delta/)
  db.close()
})

// ---------- 双写与流水 ----------

test('每次变更双写，值、流水、留痕卡三样都在', () => {
  const db = freshDb()
  const out = applyAffection(db, { delta: 3, source: 'system', reason: '双写测试' })
  assert.equal(out.changed, true)
  assert.equal(typeof out.log_id, 'number')

  const log = db.prepare('select * from affection_log order by id desc limit 1').get()
  assert.equal(log.delta, 3)
  assert.equal(log.before, 52)
  assert.equal(log.after, 55)
  assert.equal(log.level_before, '审美')
  assert.equal(log.level_after, '审美')
  assert.equal(log.source, 'system')
  assert.equal(log.reason, '双写测试')

  assert.equal(historyCount(db), 1, '留痕卡还在')
  assert.equal(getAffection(db).value, 55)
  db.close()
})

test('顶上限不动值，也不写流水', () => {
  const db = freshDb()
  db.prepare("update settings set value = '100' where key = 'affection'").run()
  const out = applyAffection(db, { delta: 5, source: 'user', reason: '顶满' })
  assert.equal(out.changed, false)
  assert.equal(Number(db.prepare('select count(*) as n from affection_log').get().n), 0)
  assert.equal(historyCount(db), 0)
  db.close()
})

test('历史从流水表读，字段形状是新的', () => {
  const db = freshDb()
  applyAffection(db, { delta: 2, source: 'user', reason: '第一条' })
  applyAffection(db, { delta: -1, source: 'model', reason: '第二条' })
  const history = listHistory(db, 10)
  assert.equal(history.length, 2)
  assert.equal(history[0].delta, -1)
  assert.equal(history[0].before, 54)
  assert.equal(history[0].after, 53)
  assert.equal(history[0].level, '审美')
  assert.equal(history[0].source, 'model')
  assert.equal(history[0].reason, '第二条')
  assert.deepEqual(
    Object.keys(history[0]).sort(),
    ['after', 'at', 'before', 'delta', 'level', 'reason', 'source'],
  )
  db.close()
})

test('旧留痕卡一次性补进流水表，重复跑不重复', () => {
  const db = freshDb()
  const insert = db.prepare(
    'insert into cards (line, kind, title, body, summary, tags, layer, status, stability, difficulty, last_review_at, review_count, lapse_count, source_note, created_at, updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  )
  insert.run(
    'emotion', 'fact', '好感度 +1，现为 53（11-20 10:00）',
    '她说了晚安。好感度从 52 变成 53（审美档 → 审美档），来源模型判断。',
    '', '["好感度"]', 'normal', 'active', 30, 5, 1700000000, 0, 0, 'affection', 1700000000, 1700000000,
  )
  insert.run(
    'emotion', 'fact', '好感度 -2，现为 51（11-21 09:00）',
    '写错了。好感度从 53 变成 51（审美档 → 审美档），来源用户指定。',
    '', '["好感度"]', 'normal', 'active', 30, 5, 1700100000, 0, 0, 'affection', 1700100000, 1700100000,
  )

  const imported = migrateLegacyHistory(db)
  assert.equal(imported, 2)
  const rows = db.prepare('select * from affection_log order by at asc').all()
  assert.equal(rows.length, 2)
  assert.equal(rows[0].delta, 1)
  assert.equal(rows[0].before, 52)
  assert.equal(rows[0].after, 53)
  assert.equal(rows[0].level_after, '审美')
  assert.equal(rows[0].source, 'model')
  assert.equal(rows[0].reason, '她说了晚安')
  assert.equal(rows[1].delta, -2)
  assert.equal(rows[1].source, 'user')

  assert.equal(migrateLegacyHistory(db), 0, '第二次跑不重复导')
  assert.equal(Number(db.prepare('select count(*) as n from affection_log').get().n), 2)
  db.close()
})

test('整库导出带上好感流水，导入不翻倍', () => {
  const db = freshDb()
  applyAffection(db, { delta: 2, source: 'user', reason: '导出测试' })
  const dump = cards.exportLibrary(db)
  assert.equal(dump.affection_log.length, 1)
  assert.equal(dump.counts.affection_logs, 1)

  const target = freshDb()
  const stats = cards.importLibrary(target, dump)
  assert.equal(stats.affection_logs, 1)
  assert.equal(Number(target.prepare('select count(*) as n from affection_log').get().n), 1)

  const again = cards.importLibrary(target, dump)
  assert.equal(again.affection_logs, 0, '同一份导两次不翻倍')
  assert.equal(Number(target.prepare('select count(*) as n from affection_log').get().n), 1)
  db.close()
  target.close()
})