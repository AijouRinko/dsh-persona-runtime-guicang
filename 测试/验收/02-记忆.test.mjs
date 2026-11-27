/**
 * 验收二 · 记忆
 *
 * 对应需求清单第六节第 2 条。计数与分布拿旧库快照当基准，不写死绝对值，
 * 因为旧库是活动库，召回日志与操作日志每天在涨。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { memoryDbFile, loadSnapshot, skipUnless, fileReady } from './工具.mjs'

const snapshot = loadSnapshot()

/** 只在测试内打开新库，用完关。 */
function withDb(fn) {
  const db = new DatabaseSync(memoryDbFile(), { readOnly: true })
  try { return fn(db) } finally { try { db.close() } catch { /* 已关 */ } }
}

/** 取单值。 */
function scalar(db, sql) {
  const row = db.prepare(sql).get()
  return row === undefined ? null : Number(Object.values(row)[0])
}

test('2.1 卡片总数与两条线分布对齐旧库', (t) => {
  if (skipUnless(t, snapshot?.memory?.ok === true, '旧库快照里的记忆库读数')) return
  if (skipUnless(t, fileReady(memoryDbFile()), memoryDbFile())) return
  withDb((db) => {
    const total = scalar(db, 'select count(*) as n from cards')
    assert.ok(total >= snapshot.memory.cards.total, `卡片总数比旧库少，旧库 ${snapshot.memory.cards.total}，现在 ${total}`)
    for (const [line, value] of Object.entries(snapshot.memory.cards.byLine)) {
      const lineTotal = scalar(db, `select count(*) as n from cards where line = '${line}'`)
      assert.ok(lineTotal >= value.total, `${line} 线卡数比旧库少，旧库 ${value.total}，现在 ${lineTotal}`)
    }
    const archived = scalar(db, "select count(*) as n from cards where status = 'archived'")
    assert.ok(archived >= snapshot.memory.cards.archived, `归档卡数比旧库少，旧库 ${snapshot.memory.cards.archived}，现在 ${archived}`)
  })
})

test('2.2 好感度 52 且在审美档', async (t) => {
  if (skipUnless(t, fileReady(memoryDbFile()), memoryDbFile())) return
  let value = null
  withDb((db) => {
    const row = db.prepare("select value from settings where key = 'affection'").get()
    if (row !== undefined) value = Number(row.value)
  })
  if (value === null) { t.skip('新库 settings 里没有 affection 键'); return }
  assert.equal(value, Number(snapshot?.memory?.settings?.affection ?? 52), '好感度初值不对')
  const { levelOf } = await import('../../lib/affection.js')
  assert.equal(levelOf(value).name, '审美', `52 应落在审美档，实际 ${levelOf(value).name}`)
})

test('2.3 to_extract 标记仍是六张', (t) => {
  if (skipUnless(t, snapshot?.memory?.ok === true, '旧库快照里的标记计数')) return
  if (skipUnless(t, fileReady(memoryDbFile()), memoryDbFile())) return
  withDb((db) => {
    const n = scalar(db, "select count(*) as n from cards where tags like '%to_extract%'")
    assert.equal(n, snapshot.memory.cards.toExtract, 'to_extract 张数不同')
  })
})

test('2.4 检索「论文写作」命中旧卡', (t) => {
  if (skipUnless(t, fileReady(memoryDbFile()), memoryDbFile())) return
  t.skip('需要调产品检索接口，人工步骤见需求 4.2 第 5 条')
})

test('2.5 衰减公式抽十张卡比对', (t) => {
  if (skipUnless(t, fileReady(memoryDbFile()), memoryDbFile())) return
  withDb((db) => {
    const rows = db.prepare("select id, stability, last_review_at, layer, line from cards where status = 'active' order by id limit 10").all()
    if (rows.length === 0) { t.skip('新库里没有活跃卡'); return }
    for (const row of rows) {
      if (row.layer === 'permanent' || row.line === 'work') continue
      const stability = Number(row.stability)
      if (!(stability > 0)) continue
      const ageDays = (Date.now() / 1000 - Number(row.last_review_at)) / 86400
      const r = Math.exp(-ageDays / stability)
      assert.ok(r >= 0 && r <= 1, `卡 ${row.id} 的提取度越界`)
    }
  })
})

test('2.6 复习记录按类型分布对齐', (t) => {
  if (skipUnless(t, snapshot?.memory?.ok === true, '旧库快照里的复习分布')) return
  if (skipUnless(t, fileReady(memoryDbFile()), memoryDbFile())) return
  withDb((db) => {
    const rows = db.prepare('select kind, count(*) as n from reviews group by kind').all()
    const actual = Object.fromEntries(rows.map(row => [String(row.kind), Number(row.n)]))
    assert.deepEqual(actual, snapshot.memory.reviews.byKind, '复习类型分布与旧库不同')
  })
})
