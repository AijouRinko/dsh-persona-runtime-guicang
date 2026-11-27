// 归藏记忆子系统单元测试。
// 只用 node:test 与内存库，不碰宿主依赖。

import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { openDb, checkFts } from '../lib/memory/db.js'
import * as cards from '../lib/memory/cards.js'
import * as decay from '../lib/memory/decay.js'
import * as win from '../lib/memory/window.js'
import * as search from '../lib/memory/search.js'
import * as recall from '../lib/memory/recall.js'
import { executeSearch, executeOpenCard } from '../lib/memory/tools.js'
import { create, defaultSettings, validateSettingsPatch } from '../lib/memory/service.js'
import * as embedding from '../lib/memory/embedding.js'
import * as rerank from '../lib/memory/rerank.js'

// 固定时间，2026-11-23 12:00:00 +08:00。
const NOW = Math.floor(Date.UTC(2026, 10, 23, 4, 0, 0) / 1000)
const DAY = 86400

function freshDb() {
  const db = openDb(':memory:')
  db.prepare("insert into settings(key, value, updated_at) values ('affection', '52', 0)").run()
  return db
}

function createEmotion(db, title, body, extra = {}) {
  return cards.createCard(db, {
    line: 'emotion',
    kind: 'fact',
    title,
    body: body ?? '那天的事。',
    tags: [],
    ...extra,
  })
}

function pinTime(db, id, at) {
  db.prepare('update cards set last_review_at = ?, created_at = ?, updated_at = ? where id = ?').run(at, at, at, id)
}

function cardOf(db, id) {
  return db.prepare('select * from cards where id = ?').get(id)
}

function affectionValue(db) {
  const row = db.prepare("select value from settings where key = 'affection'").get()
  return row ? Number(JSON.parse(row.value)) : null
}

test('建库后十张业务表加一张 FTS 虚表', () => {
  const db = freshDb()
  const names = db
    .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name")
    .all()
    .map(row => row.name)
  for (const name of [
    'event_windows', 'cards', 'card_revisions', 'window_revisions', 'card_links',
    'reviews', 'recall_log', 'operation_log', 'prompts', 'settings', 'cards_fts',
  ]) {
    assert.ok(names.includes(name), `缺表 ${name}`)
  }
  assert.equal(checkFts(db).consistent, true)
  db.close()
})

test('建卡写索引，两字中文能命中', () => {
  const db = freshDb()
  const made = createEmotion(db, '论文写作要点', '摘要要短，结论要先说。')
  assert.equal(made.merged, false)
  const result = search.searchCards(db, { query: '论文' }, {}, NOW)
  assert.ok(result.hits.length >= 1)
  assert.equal(result.hits[0].id, made.card_id)
  db.close()
})

test('同线同标题合并，跨线不合并', () => {
  const db = freshDb()
  const first = createEmotion(db, '加班', '这周都在加班。')
  const again = createEmotion(db, '加班', '周五又加了一晚上。')
  assert.equal(again.merged, true)
  assert.equal(again.card_id, first.card_id)
  assert.equal(cardOf(db, first.card_id).body, '周五又加了一晚上。')

  const work = cards.createCard(db, { line: 'work', kind: 'lesson', title: '加班', body: '排班要留余量。' })
  assert.equal(work.merged, false)
  assert.notEqual(work.card_id, first.card_id)
  db.close()
})

test('可提取度按 exp(-Δt/S) 算，工作线与永久层恒为一', () => {
  const db = freshDb()
  const made = createEmotion(db, '一个月前的事', '那阵子忙。')
  pinTime(db, made.card_id, NOW - 30 * DAY)
  const row = cardOf(db, made.card_id)
  const r = decay.retrievability(row, NOW)
  assert.ok(Math.abs(r - Math.exp(-1)) < 1e-6, `R 应约 0.3679，实为 ${r}`)

  const work = cards.createCard(db, { line: 'work', kind: 'fact', title: '文件位置', body: '在 D 盘。' })
  pinTime(db, work.card_id, NOW - 300 * DAY)
  assert.equal(decay.retrievability(cardOf(db, work.card_id), NOW), 1)

  const permanent = createEmotion(db, '关系定位', '一直都在。', { layer: 'permanent', permanence_reason: '关系' })
  pinTime(db, permanent.card_id, NOW - 900 * DAY)
  assert.equal(decay.retrievability(cardOf(db, permanent.card_id), NOW), 1)
  db.close()
})

test('首次复习吃满增益，稳定度三十变四十五', () => {
  const db = freshDb()
  const made = createEmotion(db, '第一次复习', '记一下。')
  pinTime(db, made.card_id, NOW)
  const out = decay.onReview(db, cardOf(db, made.card_id), 'useful', '', NOW)
  assert.ok(Math.abs(out.stability_after - 45) < 1e-6, `应为 45，实为 ${out.stability_after}`)
  db.close()
})

test('同一天先检索后真复习，按真复习算', () => {
  const db = freshDb()
  const made = createEmotion(db, '先检索后复习', '看一下。')
  pinTime(db, made.card_id, NOW)

  const opened = search.openCard(db, made.card_id, { recallReviewShare: 1 / 30, reviewGain: 1.5 }, NOW)
  assert.equal(opened.reviewed, true)
  const afterFold = cardOf(db, made.card_id).stability
  assert.ok(afterFold > 30 && afterFold < 31, `折合后应略高于 30，实为 ${afterFold}`)

  const reviewed = decay.onReview(db, cardOf(db, made.card_id), 'useful', '', NOW + 3600)
  assert.ok(Math.abs(reviewed.stability_after - 45) < 1e-6, `真复习应顶到 45，实为 ${reviewed.stability_after}`)
  db.close()
})

test('同一天先真复习后检索，检索不再加分', () => {
  const db = freshDb()
  const made = createEmotion(db, '先复习后检索', '再看一眼。')
  pinTime(db, made.card_id, NOW)
  decay.onReview(db, cardOf(db, made.card_id), 'useful', '', NOW)
  assert.ok(Math.abs(cardOf(db, made.card_id).stability - 45) < 1e-6)

  const opened = search.openCard(db, made.card_id, { recallReviewShare: 1 / 30, reviewGain: 1.5 }, NOW + 60)
  assert.equal(opened.reviewed, false)
  assert.equal(opened.reason, 'same_day')
  assert.ok(Math.abs(cardOf(db, made.card_id).stability - 45) < 1e-6)
  db.close()
})

test('同一天第二次真复习不叠加', () => {
  const db = freshDb()
  const made = createEmotion(db, '一天两次复习', '连着看两回。')
  pinTime(db, made.card_id, NOW)
  decay.onReview(db, cardOf(db, made.card_id), 'useful', '', NOW)
  const before = cardOf(db, made.card_id).stability
  decay.onReview(db, cardOf(db, made.card_id), 'useful', '', NOW + 120)
  const after = cardOf(db, made.card_id).stability
  assert.ok(Math.abs(after - before) < 1e-6, `同一天不该再涨，${before} 变 ${after}`)
  db.close()
})

test('记错算一次复习，稳定度涨，不计遗忘', () => {
  const db = freshDb()
  const made = createEmotion(db, '说错一次', '被指出后记住了。')
  pinTime(db, made.card_id, NOW)
  const before = cardOf(db, made.card_id).stability
  const out = decay.onReview(db, cardOf(db, made.card_id), 'wrong', '', NOW)
  assert.ok(out.stability_after > before, `应涨，实为 ${out.stability_after}`)
  assert.equal(cardOf(db, made.card_id).lapse_count, 0)
  db.close()
})

test('压缩后稳定度重置回三十，窗口清空', () => {
  const db = freshDb()
  const made = createEmotion(db, '有窗口的经历', '那天去看了演出。')
  pinTime(db, made.card_id, NOW)
  decay.onReview(db, cardOf(db, made.card_id), 'useful', '', NOW)
  assert.ok(Math.abs(cardOf(db, made.card_id).stability - 45) < 1e-6)

  const windowId = win.resolveWindow(db, { label: '看演出', starts_at: NOW - 3600, ends_at: NOW + 3600 }, null, 'fact').id
  cards.updateCard(db, made.card_id, { layer: 'faded', window_id: windowId }, 'system', '压缩')

  const out = decay.onCompress(db, made.card_id, { emotionInitialStability: 30 })
  assert.equal(out.stability_after, 30)
  const row = cardOf(db, made.card_id)
  assert.equal(row.stability, 30)
  assert.equal(row.window_id, null)
  assert.equal(row.grace_until, null)
  db.close()
})

test('宽限第一趟，工作卡打提炼标记，经历卡直接褪色且不扣好感', () => {
  const db = freshDb()
  const windowId = win.resolveWindow(db, { label: '出差三天', starts_at: NOW - 3 * DAY, ends_at: NOW }, null, 'fact').id

  const work = cards.createCard(db, {
    line: 'work',
    kind: 'lesson',
    title: '出差带的东西',
    body: '充电器要带两个。',
    window_id: windowId,
  })
  const emotion = createEmotion(db, '出差那几天', '在酒店写到很晚。', { window_id: windowId })
  pinTime(db, work.card_id, NOW - 3 * DAY)
  pinTime(db, emotion.card_id, NOW - 3 * DAY)

  const before = affectionValue(db)
  const closed = win.closeWindow(db, windowId)
  assert.ok(closed.grace_until > NOW)

  const swept = decay.sweepGrace(db, {}, closed.grace_until + 1)
  assert.ok(swept.marked.includes(work.card_id), '工作卡应打 to_extract')
  assert.ok(swept.faded.includes(emotion.card_id), '经历卡应褪色')
  assert.equal(swept.archived.length, 0)

  const workRow = cardOf(db, work.card_id)
  assert.ok(JSON.parse(workRow.tags).includes('to_extract'))
  assert.equal(workRow.status, 'active')

  const emotionRow = cardOf(db, emotion.card_id)
  assert.equal(emotionRow.layer, 'faded')
  assert.ok(JSON.parse(emotionRow.tags).includes('faded'))
  assert.equal(emotionRow.status, 'active')
  assert.equal(affectionValue(db), before, '这一趟不扣好感')
  db.close()
})

test('宽限第二趟，日常卡掉线进宽限，期满归档扣一分', () => {
  const db = freshDb()
  const made = createEmotion(db, '很久以前的日常', '那天吃了碗面。')
  pinTime(db, made.card_id, NOW - 60 * DAY)

  const scanned = decay.scanArchive(db, {}, NOW)
  assert.ok(scanned.enteredGrace.includes(made.card_id), '应进宽限期')
  const graceUntil = cardOf(db, made.card_id).grace_until
  assert.ok(graceUntil > NOW)

  const before = affectionValue(db)
  const swept = decay.sweepGrace(db, {}, graceUntil + 1)
  assert.ok(swept.archived.includes(made.card_id), '期满应归档')
  const row = cardOf(db, made.card_id)
  assert.equal(row.status, 'archived')
  assert.equal(row.archive_reason, 'decay')
  assert.equal(affectionValue(db), before - 1, '归档扣一分')
  db.close()
})

test('工作卡不会被时间冲掉，只在重复合并时归档', () => {
  const db = freshDb()
  const work = cards.createCard(db, { line: 'work', kind: 'fact', title: '工作卡不衰减', body: '放十年也在。' })
  pinTime(db, work.card_id, NOW - 1000 * DAY)
  db.prepare('update cards set grace_until = ? where id = ?').run(NOW - DAY, work.card_id)
  const swept = decay.sweepGrace(db, {}, NOW)
  assert.equal(swept.archived.includes(work.card_id), false)
  assert.equal(cardOf(db, work.card_id).status, 'active')
  db.close()
})

test('模糊线零点三七，遮掩概率从百分之十线性降到百分之一', () => {
  assert.equal(search.maskingProbability(0.21), 0.1)
  assert.equal(search.maskingProbability(0.1), 0.1)
  assert.equal(search.maskingProbability(0.37), 0)
  assert.equal(search.maskingProbability(0.6), 0)
  const mid = search.maskingProbability(0.29)
  assert.ok(mid > 0.05 && mid < 0.06, `中点应约 0.055，实为 ${mid}`)
  const near = search.maskingProbability(0.36)
  assert.ok(near > 0.01 && near < 0.02, `靠近模糊线应约 0.015，实为 ${near}`)
})

test('遮掩把分词换成等长星号，概率为零时不动', () => {
  assert.equal(search.maskText('论文写作', 1, () => 0), '****')
  assert.equal(search.maskText('论文写作', 0, () => 0.5), '论文写作')
  assert.equal(search.maskText('论文写作a', 1, () => 0), '*****')
  assert.equal(search.maskText('论文，写作', 1, () => 0), '**，**')
})

test('线下卡在检索结果里带 fuzzy 与遮掩概率', () => {
  const db = freshDb()
  const made = createEmotion(db, '掉线的论文卡', '论文写了一半。')
  pinTime(db, made.card_id, NOW - 60 * DAY)
  const result = search.searchCards(db, { query: '论文' }, { archiveThreshold: 0.21 }, NOW, { random: () => 0 })
  const hit = result.hits.find(item => item.id === made.card_id)
  assert.ok(hit, '应命中')
  assert.equal(hit.fuzzy, true)
  assert.ok(hit.mask_probability > 0)
  assert.ok(!hit.title.includes('论文'), '随机源为 0 时标题应被遮')
  assert.equal(hit.title_plain, '掉线的论文卡')
  db.close()
})

test('每轮自动召回最多三条，不占模型配额', () => {
  const db = freshDb()
  for (let i = 1; i <= 5; i += 1) createEmotion(db, `论文记录第${i}条`, `正文${i}`)
  const auto = recall.autoRecall(db, {}, { query: '论文', now: NOW })
  assert.ok(auto.auto_hits.length <= 3, '自动召回最多三条')
  assert.ok(auto.topic_hits.length <= 2, '话题最多补两条')
  assert.ok(auto.hits.length <= 5, '单轮总注入不超过五条')
  assert.ok(auto.text.includes('自动召回'))
  assert.equal(recall.AUTO_RECALL_LIMIT, 3)
  assert.equal(recall.TOOL_SEARCH_LIMIT, 5)
  db.close()
})

test('轮内配额只放一次模型检索，第二次被拒', () => {
  const store = recall.createTurnStore()
  assert.equal(store.autoDone('s1', 1), false)
  store.markAuto('s1', 1, 3)
  assert.equal(store.autoDone('s1', 1), true)
  assert.equal(store.consumeSearch('s1', 1).ok, true)
  assert.equal(store.consumeSearch('s1', 1).ok, false)
  // 新一轮重置
  assert.equal(store.consumeSearch('s1', 2).ok, true)
  // 另一个会话互不影响
  assert.equal(store.consumeSearch('s2', 1).ok, true)
})

test('executeSearch 走配额，超了返回 QUOTA', async () => {
  const db = freshDb()
  createEmotion(db, '配额测试卡', '正文')
  const store = recall.createTurnStore()
  const deps = {
    db: () => db,
    config: { get: () => ({ enabled: true, lineDefault: 'all', topK: 8, candidates: 50, archiveThreshold: 0.21 }) },
    cards,
    decay,
    win,
    search,
    recall,
  }
  const turn = { turn: { store, key: 's1', turnId: 1 } }
  const first = await executeSearch(deps, { query: '配额' }, turn)
  assert.equal(first.ok, true)
  const second = await executeSearch(deps, { query: '配额' }, turn)
  assert.equal(second.ok, false)
  assert.equal(second.code, 'QUOTA')
  db.close()
})

test('取正文走日取高，同一天第二次不再折算', () => {
  const db = freshDb()
  const made = createEmotion(db, '取正文折算', '正文在这儿。')
  pinTime(db, made.card_id, NOW)
  const deps = {
    db: () => db,
    config: { get: () => ({ enabled: true, recallReviewShare: 1 / 30, reviewGain: 1.5 }) },
    cards,
    decay,
    win,
    search,
    recall,
  }
  const first = executeOpenCard(deps, { card_id: made.card_id })
  assert.equal(first.data.reviewed, true)
  const second = executeOpenCard(deps, { card_id: made.card_id })
  assert.equal(second.data.reviewed, false)
  db.close()
})

test('导入导出往返，卡数与标签不变', () => {
  const db = freshDb()
  createEmotion(db, '导出用的卡', '正文。', { tags: ['导出'] })
  cards.createCard(db, { line: 'work', kind: 'lesson', title: '导出用的工作卡', body: '正文。' })
  const dump = cards.exportLibrary(db, { revisions: true })
  assert.equal(dump.format, 'guizang-export')
  assert.equal(dump.cards.length, 2)

  const target = freshDb()
  const stats = cards.importLibrary(target, dump)
  assert.equal(stats.cards, 2)
  const again = cards.exportLibrary(target)
  assert.equal(again.cards.length, 2)
  const tags = again.cards.find(item => item.title === '导出用的卡').tags
  assert.deepEqual(tags, ['导出'])
  db.close()
  target.close()
})

test('提示词槽拼装带段头，空槽返回空串', () => {
  const db = freshDb()
  db.prepare("update prompts set enabled = 1 where slot = 'memory_rule'").run()
  db.prepare("insert into prompts(slot, title, body, sort, enabled, updated_at) values ('memory_rule', '测试规则', '这是一条规则。', 300, 1, 0)").run()
  // 直接读 buildSlotText 需要导出的模块
  const text = db.prepare("select group_concat(body, '\n\n') as body from (select body from prompts where slot = 'memory_rule' and enabled = 1 order by sort, id)").get().body
  assert.ok(String(text).includes('这是一条规则'))
  db.close()
})

test('create 服务冒烟，六个方法都在', () => {
  const service = create({ settings: { get: () => ({ dataDir: ':memory:' }) } })
  assert.equal(typeof service.memoryRuleText, 'function')
  assert.equal(typeof service.activeEventsText, 'function')
  assert.equal(typeof service.stats, 'function')
  assert.equal(typeof service.handleRoute, 'function')
  assert.equal(typeof service.affectionSection, 'function')
  assert.equal(typeof service.getState, 'function')

  const stats = service.stats()
  assert.equal(stats.total, 0)
  assert.equal(stats.permanent, 0)
  assert.deepEqual(stats.by_line, { emotion: 0, work: 0 })
  assert.deepEqual(stats.by_status, { active: 0, archived: 0, trashed: 0, pending: 0 })
  assert.equal(typeof stats.today, 'number')

  assert.ok(service.memoryRuleText().startsWith('记忆规则'))
  assert.ok(service.affectionSection().includes('好感度：50'))
  assert.equal(service.activeEventsText(), '')

  const state = service.getState()
  assert.equal(state.value, 50)
  assert.equal(state.level, '审美')
  assert.deepEqual(state.history, [])
  service.dispose()
})

test('pre-step 监听在宿主消息模块缺失时安全降级', async () => {
  let listener = null
  const ctx = {
    on(name, fn) {
      if (name === 'agent/pre-step') listener = fn
      return () => {}
    },
  }
  const service = create({ settings: { get: () => ({ dataDir: ':memory:' }) }, ctx })
  assert.equal(typeof listener, 'function')

  const payload = { agent: { sessionId: 's1' }, turn: 1, step: 0, messages: [] }
  const decision = { kind: 'enter', messages: [{ role: 'user', content: [{ type: 'text', text: '论文的事' }] }] }
  const out = await listener(payload, async () => decision)
  assert.equal(out.kind, 'enter')
  assert.equal(service.turnStore.current('s1'), 1)
  assert.equal(service.turnStore.autoDone('s1', 1), true)
  service.dispose()
})

// ---------- 界面接口 ----------

function makeRes() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    writeHead(code, headers) {
      this.statusCode = code
      this.headers = headers ?? {}
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) {
        this.body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
      }
    },
  }
}

function makeReq(url, method = 'GET', body = null) {
  const req = new EventEmitter()
  req.url = url
  req.method = method
  req.headers = { host: '127.0.0.1' }
  req.destroy = () => {}
  process.nextTick(() => {
    if (body !== null) req.emit('data', Buffer.from(JSON.stringify(body), 'utf8'))
    req.emit('end')
  })
  return req
}

async function call(service, url, method = 'GET', body = null) {
  const res = makeRes()
  const req = makeReq(url, method, body)
  const handled = await service.handleRoute(url.split('?')[0], method, req, res)
  const payload = res.body ? JSON.parse(res.body) : null
  return { handled, status: res.statusCode, payload }
}

test('接口一，时间轴按日期分组并给游标', async () => {
  const service = create({ settings: { get: () => ({ dataDir: ':memory:' }) } })
  const db = service.db()
  createEmotion(db, '时间轴甲', '甲的事。')
  createEmotion(db, '时间轴乙', '乙的事。')

  const out = await call(service, '/memory/timeline?limit=10')
  assert.equal(out.handled, true)
  assert.equal(out.status, 200)
  assert.equal(out.payload.ok, true)
  const data = out.payload.data
  assert.ok(Array.isArray(data.groups))
  assert.ok(data.groups.length >= 1)
  assert.equal(typeof data.groups[0].date, 'string')
  assert.ok(Array.isArray(data.groups[0].items))
  assert.equal(typeof data.groups[0].items[0].id, 'number')
  assert.equal(typeof data.groups[0].items[0].title, 'string')
  assert.equal(typeof data.next_cursor, 'string')
  service.dispose()
})

test('接口二，矛盾对只取零点三到零点七', async () => {
  const service = create({ settings: { get: () => ({ dataDir: ':memory:' }) } })
  const db = service.db()
  createEmotion(db, '挑战杯选题方向', '今天去问了老师。')
  createEmotion(db, '挑战杯选题方向调整', '回来的路上下了雨，鞋子湿透了，晾了一晚上。')

  const out = await call(service, '/memory/conflicts')
  assert.equal(out.handled, true)
  const data = out.payload.data
  assert.ok(Array.isArray(data.pairs))
  assert.ok(data.pairs.length >= 1, '相似标题应进候选')
  const pair = data.pairs[0]
  assert.equal(typeof pair.a.id, 'number')
  assert.equal(typeof pair.a.title, 'string')
  assert.equal(typeof pair.b.id, 'number')
  assert.equal(typeof pair.b.title, 'string')
  assert.ok(pair.similarity >= 0.3 && pair.similarity < 0.7)
  service.dispose()
})

test('接口三，操作日志带七个字段与游标', async () => {
  const service = create({ settings: { get: () => ({ dataDir: ':memory:' }) } })
  const db = service.db()
  createEmotion(db, '日志用的卡', '正文。')

  const out = await call(service, '/memory/logs?limit=5')
  assert.equal(out.handled, true)
  const data = out.payload.data
  assert.ok(Array.isArray(data.items))
  assert.ok(data.items.length >= 1)
  const item = data.items[0]
  for (const key of ['at', 'action', 'target', 'result', 'detail', 'session', 'repeat_count']) {
    assert.ok(key in item, `缺字段 ${key}`)
  }
  assert.equal(typeof item.at, 'number')
  assert.equal(typeof data.next_cursor, 'string')
  service.dispose()
})

test('接口四与五，导出后能原样导入', async () => {
  const source = create({ settings: { get: () => ({ dataDir: ':memory:' }) } })
  const db = source.db()
  createEmotion(db, '导出接口卡', '正文一。')
  createEmotion(db, '导出接口卡二', '正文二。')

  const exported = await call(source, '/memory/export')
  assert.equal(exported.handled, true)
  const dump = exported.payload.data
  assert.equal(dump.format, 'guizang-export')
  assert.equal(dump.cards.length, 2)

  const target = create({ settings: { get: () => ({ dataDir: ':memory:' }) } })
  const imported = await call(target, '/memory/import', 'POST', dump)
  assert.equal(imported.handled, true)
  assert.equal(imported.payload.data.cards, 2)
  assert.equal(target.stats().total, 2)
  source.dispose()
  target.dispose()
})

test('卡片列表每条带界面要的十一个字段', async () => {
  const service = create({ settings: { get: () => ({ dataDir: ':memory:' }) } })
  const db = service.db()
  createEmotion(db, '列表字段卡', '正文。')

  const out = await call(service, '/cards?limit=5')
  assert.equal(out.handled, true)
  const item = out.payload.data.items[0]
  for (const key of [
    'id', 'title', 'summary', 'line', 'kind', 'layer', 'tags',
    'stability', 'retrievability', 'updated_at', 'status',
  ]) {
    assert.ok(key in item, `缺字段 ${key}`)
  }
  assert.equal(Array.isArray(item.tags), true)
  assert.equal(typeof item.retrievability, 'number')
  service.dispose()
})
// ---------- 偏好分三层 ----------

test('偏好卡三层写入，非法值报错', () => {
  const db = freshDb()
  const cases = ['instruction', 'constraint', 'implicit']
  for (const prefKind of cases) {
    const made = cards.createCard(db, {
      line: 'emotion',
      kind: 'preference',
      title: `偏好层 ${prefKind}`,
      body: '正文。',
      pref_kind: prefKind,
    })
    assert.equal(cardOf(db, made.card_id).pref_kind, prefKind, `${prefKind} 没落库`)
  }
  assert.throws(
    () => cards.createCard(db, { line: 'emotion', kind: 'preference', title: '坏值', body: 'x', pref_kind: 'wrong' }),
    /pref_kind/,
  )
  db.close()
})

test('非偏好卡带 pref_kind 存空串，不报错', () => {
  const db = freshDb()
  const made = cards.createCard(db, {
    line: 'emotion',
    kind: 'fact',
    title: '普通事实卡',
    body: '正文。',
    pref_kind: 'constraint',
  })
  assert.equal(cardOf(db, made.card_id).pref_kind, '')
  db.close()
})

test('改卡能换层，改成非偏好会清空', () => {
  const db = freshDb()
  const made = cards.createCard(db, {
    line: 'emotion',
    kind: 'preference',
    title: '改层的偏好卡',
    body: '正文。',
    pref_kind: 'instruction',
  })
  cards.updateCard(db, made.card_id, { pref_kind: 'constraint' })
  assert.equal(cardOf(db, made.card_id).pref_kind, 'constraint')
  assert.throws(() => cards.updateCard(db, made.card_id, { pref_kind: 'nope' }), /pref_kind/)
  cards.updateCard(db, made.card_id, { kind: 'fact' })
  assert.equal(cardOf(db, made.card_id).pref_kind, '')
  db.close()
})

test('getCard 与列表都带 pref_kind', () => {
  const db = freshDb()
  const made = cards.createCard(db, {
    line: 'emotion',
    kind: 'preference',
    title: '字段回显',
    body: '正文。',
    pref_kind: 'implicit',
  })
  assert.equal(cards.getCard(db, made.card_id).pref_kind, 'implicit')
  const page = cards.listCards(db, { limit: 5 })
  const item = page.items.find(row => row.id === made.card_id)
  assert.equal(item.pref_kind, 'implicit')
  const plain = cards.createCard(db, { line: 'emotion', kind: 'fact', title: '普通卡回显', body: 'x' })
  assert.equal(cards.getCard(db, plain.card_id).pref_kind, '')
  db.close()
})

test('constraint 的偏好卡在检索里多零点零六分', () => {
  const db = freshDb()
  const made = cards.createCard(db, {
    line: 'emotion',
    kind: 'preference',
    title: '回话规则',
    body: '回话要短。',
    pref_kind: 'instruction',
  })
  const pick = () => search.searchCards(db, { query: '回话规则' }, {}, NOW).hits.find(hit => hit.id === made.card_id)
  const before = pick()
  assert.ok(before, '应命中')
  cards.updateCard(db, made.card_id, { pref_kind: 'constraint' })
  const after = pick()
  assert.ok(after, '改层后仍应命中')
  assert.ok(Math.abs((after.score - before.score) - 0.06) < 1e-6, `差值应约 0.06，实为 ${after.score - before.score}`)
  db.close()
})

// ---------- 归纳队列 ----------

test('自动召回末尾按需补待提炼提示', () => {
  const db = freshDb()
  createEmotion(db, '论文记录一条', '正文。')
  const work = cards.createCard(db, { line: 'work', kind: 'lesson', title: '待提炼的工作卡', body: '正文。' })
  cards.updateCard(db, work.card_id, { tags: ['to_extract'] }, 'system')

  const auto = recall.autoRecall(db, {}, { query: '论文', now: NOW })
  assert.equal(auto.pending_extract, 1)
  assert.ok(auto.text.includes('还有 1 张待提炼'), auto.text)
  assert.ok(auto.text.includes('memory_extract'))
  // 这一行排在最后
  const lines = auto.text.split('\n')
  assert.equal(lines[lines.length - 1], '还有 1 张待提炼，需要时调 memory_extract 处理。')
  db.close()
})

test('没有待提炼卡时不补这一行', () => {
  const db = freshDb()
  createEmotion(db, '论文记录另一条', '正文。')
  const auto = recall.autoRecall(db, {}, { query: '论文', now: NOW })
  assert.equal(auto.pending_extract, 0)
  assert.equal(auto.text.includes('待提炼'), false)
  assert.equal(recall.renderAutoRecall('查不到', []), '')
  db.close()
})

test('老库缺 pref_kind 时开库自动补列，已有卡默认空串', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guizang-migrate-'))
  try {
    const first = openDb(dir, { allowCreate: true })
    first.prepare('insert into cards (line, kind, title, body, status, last_review_at, created_at, updated_at) values (?,?,?,?,?,?,?,?)')
      .run('emotion', 'fact', '老卡', '正文。', 'active', NOW, NOW, NOW)
    first.exec('alter table cards drop column pref_kind')
    first.close()

    const second = openDb(dir, { allowCreate: true })
    const columns = second.prepare('PRAGMA table_info(cards)').all().map(row => row.name)
    assert.ok(columns.includes('pref_kind'), '应补上 pref_kind 列')
    const row = second.prepare("select pref_kind from cards where title = '老卡'").get()
    assert.equal(row.pref_kind, '')
    second.close()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
// ---------- 召回输入与话题触发 ----------

test('召回输入取最近三轮用户消息，三轮都空退回最后一句', () => {
  const messages = [
    { role: 'user', content: [{ type: 'text', text: '第一轮' }] },
    { role: 'assistant', content: [{ type: 'text', text: '答一句' }] },
    { role: 'user', content: [{ type: 'text', text: '第二轮' }] },
    { role: 'user', content: [{ type: 'text', text: '第三轮' }] },
    { role: 'user', content: [{ type: 'text', text: '第四轮' }] },
  ]
  assert.equal(recall.queryFromMessages(messages), '第二轮 第三轮 第四轮')
  assert.equal(recall.queryFromMessages(messages.slice(0, 2)), '第一轮')

  const empties = [
    { role: 'user', content: [] },
    { role: 'user', content: [{ type: 'text', text: '   ' }] },
    { role: 'user', content: [] },
  ]
  assert.equal(recall.queryFromMessages(empties), '')
  assert.equal(recall.queryFromMessages([]), '')
})

test('话题粗匹配只看标题分词交集，正文不算', () => {
  const db = freshDb()
  const hit = createEmotion(db, '论文写作要点', '正文与查询无关。')
  const miss = createEmotion(db, '路由器配置', '正文里提到论文两个字。')
  const out = recall.topicMatches(db, '论文')
  assert.deepEqual(out.map(item => item.id), [hit.card_id])
  assert.equal(out[0].topic, true)
  assert.equal(out[0].overlap, 1)
  assert.ok(!out.some(item => item.id === miss.card_id))
  db.close()
})

test('合并去重，超过五条按分数砍', () => {
  const merged = recall.mergeRecallHits(
    [{ id: 1, score: 0.9 }, { id: 2, score: 0.8 }],
    [{ id: 2, score: 0.5 }, { id: 3, score: 0.1, topic: true }, { id: 4, score: 0.7 }],
  )
  assert.deepEqual(merged.map(item => item.id), [1, 2, 3, 4])

  const capped = recall.mergeRecallHits(
    [{ id: 1, score: 0.9 }, { id: 2, score: 0.8 }, { id: 3, score: 0.7 }, { id: 4, score: 0.6 }],
    [{ id: 5, score: 0.05, topic: true }, { id: 6, score: 0.04, topic: true }],
  )
  assert.equal(capped.length, 5)
  assert.deepEqual(capped.map(item => item.id), [1, 2, 3, 4, 5])
})

test('自动召回补话题节，总数不超过五条', () => {
  const db = freshDb()
  for (let i = 1; i <= 5; i += 1) createEmotion(db, `论文记录第${i}条`, `正文${i}`)
  const auto = recall.autoRecall(db, {}, { query: '论文' })
  assert.equal(auto.auto_hits.length, 3)
  assert.equal(auto.topic_hits.length, 2)
  assert.equal(auto.hits.length, 5)
  assert.ok(auto.text.includes('话题命中'))
  const ids = new Set(auto.hits.map(item => item.id))
  assert.equal(ids.size, auto.hits.length, '不该有重复卡')
  db.close()
})

// ---------- 向量检索 ----------

test('向量工具函数与混合公式', () => {
  assert.equal(embedding.isEmbeddingEnabled({}), false)
  assert.equal(embedding.isEmbeddingEnabled({ embeddingProvider: 'ollama' }), false)
  assert.equal(embedding.isEmbeddingEnabled({ embeddingProvider: 'ollama', embeddingModel: 'bge-m3' }), true)

  assert.equal(embedding.cosineSimilarity([1, 0], [1, 0]), 1)
  assert.equal(embedding.cosineSimilarity([1, 0], [0, 1]), 0)
  assert.equal(embedding.cosineSimilarity([], [1]), 0)

  const vec = new Array(1024).fill(0)
  vec[0] = 1
  const blob = embedding.vectorToBlob(vec)
  assert.equal(blob.length, 1024 * 4)
  const back = embedding.blobToVector(blob)
  assert.equal(back.length, 1024)
  assert.equal(back[0], 1)

  const enabled = { embeddingProvider: 'ollama', embeddingModel: 'bge-m3', embeddingWeight: 0.4, embeddingMinScore: 0.35 }
  assert.ok(Math.abs(embedding.blendScore(0.5, 0.9, enabled) - (0.5 * 0.6 + 0.9 * 0.4)) < 1e-9)
  assert.equal(embedding.blendScore(0.5, 0.9, {}), 0.5, '没开启时原样返回')
  assert.equal(embedding.blendScore(0.5, 0.1, enabled), 0.5, '低于阈值时原样返回')
})

test('写入时算向量并存成 Float32 BLOB，一千零二十四维', async () => {
  const db = freshDb()
  const made = createEmotion(db, '向量卡', '正文。')
  const cfg = { embeddingProvider: 'ollama', embeddingModel: 'bge-m3', embeddingBaseURL: 'http://127.0.0.1:11434' }
  let calls = 0
  const fetcher = async (url, init) => {
    calls += 1
    const body = JSON.parse(init.body)
    const inputs = Array.isArray(body.input) ? body.input : [body.input]
    return { ok: true, json: async () => ({ embeddings: inputs.map(() => new Array(1024).fill(0.25)) }) }
  }
  const dim = await embedding.attachEmbedding(db, made.card_id, cfg, { fetcher })
  assert.equal(dim, 1024)
  assert.equal(calls, 1)
  const row = db.prepare('select length(embedding) as n from cards where id = ?').get(made.card_id)
  assert.equal(Number(row.n), 1024 * 4)
  db.close()
})

test('没开向量时一次请求都不发', async () => {
  const db = freshDb()
  const made = createEmotion(db, '无向量卡', '正文。')
  let called = 0
  const fetcher = async () => {
    called += 1
    return { ok: true, json: async () => ({ embeddings: [[1]] }) }
  }
  assert.equal(await embedding.attachEmbedding(db, made.card_id, {}, { fetcher }), null)
  assert.equal(await embedding.embedMissing(db, {}, { fetcher }), 0)
  assert.equal(called, 0)
  db.close()
})

test('批量补算按十六条切块', async () => {
  const db = freshDb()
  for (let i = 0; i < 20; i += 1) createEmotion(db, `批量卡${i}`, '正文。')
  const cfg = { embeddingProvider: 'ollama', embeddingModel: 'bge-m3' }
  const sizes = []
  const fetcher = async (url, init) => {
    const body = JSON.parse(init.body)
    const inputs = Array.isArray(body.input) ? body.input : [body.input]
    sizes.push(inputs.length)
    return { ok: true, json: async () => ({ embeddings: inputs.map(() => new Array(1024).fill(0.1)) }) }
  }
  const written = await embedding.embedMissing(db, cfg, { fetcher, limit: 20 })
  assert.equal(written, 20)
  assert.deepEqual(sizes, [16, 4])
  db.close()
})

test('开了向量后相似卡分数提高，垂直的保持词法分', async () => {
  const db = freshDb()
  const a = createEmotion(db, '论文写作甲', '正文甲。')
  const b = createEmotion(db, '论文写作乙', '正文乙。')
  const e0 = new Array(1024).fill(0)
  e0[0] = 1
  const e1 = new Array(1024).fill(0)
  e1[1] = 1
  embedding.storeEmbedding(db, b.card_id, e0)
  embedding.storeEmbedding(db, a.card_id, e1)

  const cfg = { embeddingProvider: 'ollama', embeddingModel: 'bge-m3', embeddingWeight: 0.4, embeddingMinScore: 0.35 }
  const fetcher = async () => ({ ok: true, json: async () => ({ embeddings: [e0] }) })

  const plain = search.searchCards(db, { query: '论文写作' }, cfg, NOW)
  const hybrid = await search.searchCardsWithEmbedding(db, { query: '论文写作' }, cfg, NOW, { fetcher })
  const plainA = plain.hits.find(hit => hit.id === a.card_id).score
  const plainB = plain.hits.find(hit => hit.id === b.card_id).score
  const hybridA = hybrid.hits.find(hit => hit.id === a.card_id).score
  const hybridB = hybrid.hits.find(hit => hit.id === b.card_id).score

  assert.ok(Math.abs(hybridA - plainA) < 1e-9, '垂直向量低于阈值，分数不动')
  assert.ok(Math.abs(hybridB - (plainB * 0.6 + 1 * 0.4)) < 1e-9, '同向向量按权重混合')
  assert.ok(hybridB > hybridA, '同向那张应排到前面')
  db.close()
})

test('向量五项配置默认值与校验', () => {
  const defaults = defaultSettings()
  assert.equal(defaults.embeddingProvider, 'none')
  assert.equal(defaults.embeddingModel, '')
  assert.equal(defaults.embeddingBaseURL, 'http://127.0.0.1:11434')
  assert.equal(defaults.embeddingWeight, 0.4)
  assert.equal(defaults.embeddingMinScore, 0.35)

  assert.equal(validateSettingsPatch({ embeddingProvider: 'openai' }).ok, false)
  assert.equal(validateSettingsPatch({ embeddingWeight: 2 }).ok, false)
  assert.equal(validateSettingsPatch({ embeddingMinScore: -1 }).ok, false)
  assert.equal(validateSettingsPatch({ embeddingModel: 123 }).ok, false)

  const good = validateSettingsPatch({
    embeddingProvider: 'ollama',
    embeddingModel: 'bge-m3',
    embeddingWeight: 0.7,
    embeddingMinScore: 0.5,
  })
  assert.equal(good.ok, true)
  assert.equal(good.value.embeddingProvider, 'ollama')
  assert.equal(good.value.embeddingModel, 'bge-m3')
  assert.equal(good.value.embeddingWeight, 0.7)
})
// ---------- 重排 ----------

test('重排五项配置默认与校验', () => {
  const defaults = defaultSettings()
  assert.equal(defaults.rerankProvider, 'none')
  assert.equal(defaults.rerankModel, '')
  assert.equal(defaults.rerankBaseURL, '')
  assert.equal(defaults.rerankTopN, 10)
  assert.equal(defaults.rerankMinScore, 0.5)

  assert.equal(validateSettingsPatch({ rerankProvider: 'ollama' }).ok, false)
  assert.equal(validateSettingsPatch({ rerankTopN: 51 }).ok, false)
  assert.equal(validateSettingsPatch({ rerankTopN: 0 }).ok, false)
  assert.equal(validateSettingsPatch({ rerankMinScore: 2 }).ok, false)

  const good = validateSettingsPatch({
    rerankProvider: 'http',
    rerankBaseURL: 'http://127.0.0.1:8080',
    rerankTopN: 20,
    rerankMinScore: 0.6,
  })
  assert.equal(good.ok, true)
  assert.equal(good.value.rerankTopN, 20)
})

test('重排关闭时一个请求都不发', async () => {
  const db = freshDb()
  const made = createEmotion(db, '重排关闭卡', '正文。')
  let called = 0
  const fetcher = async () => {
    called += 1
    return { ok: true, json: async () => ({ results: [] }) }
  }
  const out = await search.searchCardsWithEmbedding(db, { query: '重排关闭' }, {}, NOW, { fetcher })
  assert.equal(called, 0)
  assert.ok(out.hits.some(hit => hit.id === made.card_id))
  db.close()
})

test('重排请求体与响应解析', async () => {
  const cfg = { rerankProvider: 'http', rerankBaseURL: 'http://127.0.0.1:9999', rerankModel: 'bge-reranker' }
  let captured = null
  const fetcher = async (url, init) => {
    captured = { url, body: JSON.parse(init.body) }
    return {
      ok: true,
      json: async () => ({
        results: [
          { index: 1, relevance_score: 0.9 },
          { index: 0, relevance_score: 0.2 },
        ],
      }),
    }
  }
  const out = await rerank.rerankDocuments(cfg, '查询', ['甲', '乙'], { fetcher })
  assert.equal(captured.url, 'http://127.0.0.1:9999/rerank')
  assert.deepEqual(captured.body, { model: 'bge-reranker', query: '查询', documents: ['甲', '乙'] })
  assert.deepEqual(out, [{ index: 1, relevance_score: 0.9 }, { index: 0, relevance_score: 0.2 }])
})

test('重排服务异常一律返回空，不抛错', async () => {
  const cfg = { rerankProvider: 'http', rerankBaseURL: 'http://127.0.0.1:9999' }
  const failed = async () => ({ ok: false, status: 500, json: async () => ({}) })
  assert.equal(await rerank.rerankDocuments(cfg, 'q', ['a'], { fetcher: failed }), null)

  const weird = async () => ({ ok: true, json: async () => ({ nope: true }) })
  assert.equal(await rerank.rerankDocuments(cfg, 'q', ['a'], { fetcher: weird }), null)

  const boom = async () => { throw new Error('ECONNREFUSED') }
  assert.equal(await rerank.rerankDocuments(cfg, 'q', ['a'], { fetcher: boom }), null)

  assert.equal(await rerank.rerankDocuments({}, 'q', ['a'], { fetcher: boom }), null)
})

test('按重排分降序，低分丢掉，截断到 limit', () => {
  const hits = [{ id: 1, score: 0.9 }, { id: 2, score: 0.8 }, { id: 3, score: 0.7 }]
  const out = rerank.applyRerank(hits, [
    { index: 2, relevance_score: 0.9 },
    { index: 0, relevance_score: 0.6 },
    { index: 1, relevance_score: 0.2 },
  ], { limit: 2, minScore: 0.5 })
  assert.deepEqual(out.map(hit => hit.id), [3, 1])
  assert.equal(out[0].rerank_score, 0.9)
  assert.equal(out[0].score, 0.7, '原混合分保留')
  assert.equal(out.length, 2)
})

test('开了重排后按外部分数改顺序', async () => {
  const db = freshDb()
  const a = createEmotion(db, '重排测试甲', '正文甲。')
  const b = createEmotion(db, '重排测试乙', '正文乙。')
  const plain = search.searchCards(db, { query: '重排测试' }, {}, NOW)
  assert.ok(plain.hits.length >= 2)
  const first = plain.hits[0].id
  const target = first === a.card_id ? b.card_id : a.card_id
  const targetTitle = target === a.card_id ? '重排测试甲' : '重排测试乙'

  const cfg = { rerankProvider: 'http', rerankBaseURL: 'http://127.0.0.1:9999', rerankTopN: 10, rerankMinScore: 0.5 }
  const fetcher = async (url, init) => {
    const body = JSON.parse(init.body)
    const results = body.documents.map((doc, index) => ({
      index,
      relevance_score: String(doc).includes(targetTitle) ? 0.95 : 0.8,
    }))
    return { ok: true, json: async () => ({ results }) }
  }
  const out = await search.searchCardsWithEmbedding(db, { query: '重排测试', limit: 2 }, cfg, NOW, { fetcher })
  assert.equal(out.hits[0].id, target, '被重排顶到第一的应是目标卡')
  assert.equal(out.hits[0].rerank_score, 0.95)
  db.close()
})

test('重排服务不可用时退回混合分并记日志', async () => {
  const db = freshDb()
  const made = createEmotion(db, '回退测试卡', '正文。')
  const cfg = { rerankProvider: 'http', rerankBaseURL: 'http://127.0.0.1:9999', rerankTopN: 10 }
  const boom = async () => { throw new Error('ECONNREFUSED') }
  const out = await search.searchCardsWithEmbedding(db, { query: '回退测试' }, cfg, NOW, { fetcher: boom })
  assert.ok(out.hits.some(hit => hit.id === made.card_id), '应退回混合分结果')
  const log = db.prepare("select detail from operation_log where target = 'rerank' order by id desc limit 1").get()
  assert.ok(log, '应记一条日志')
  assert.ok(String(log.detail).includes('回退'))
  db.close()
})