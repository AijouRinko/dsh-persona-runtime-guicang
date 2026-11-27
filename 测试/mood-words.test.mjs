// 心情词表覆盖的单元测试。
// 用临时 DSH_HOME 隔离设置文件，不碰真实数据。

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'guizang-mood-'))
process.env.DSH_HOME = HOME
const DATA_DIR = path.join(HOME, 'storages', 'dsh-guizang')
fs.mkdirSync(DATA_DIR, { recursive: true })
const SETTINGS = path.join(DATA_DIR, '设置.json')

const mood = await import('../lib/mood.js')
const config = await import('../lib/config.js')

function writeSettings(value) {
  fs.writeFileSync(SETTINGS, JSON.stringify(value, null, 2), 'utf8')
  // 把修改时间往后拨一秒，确保按文件时间做的失效判断能看见变化。
  const stamp = Date.now() / 1000 + 1
  fs.utimesSync(SETTINGS, stamp, stamp)
}

function clearSettings() {
  try {
    fs.rmSync(SETTINGS, { force: true })
  } catch {
    // 没有就算了。
  }
  mood.resetMoodCache()
}

function wordsOf(list) {
  return JSON.stringify(list.map(item => ({ key: item.key, name: item.name, x: item.x, y: item.y })))
}

test('没有设置文件时用出厂四十六个词', () => {
  clearSettings()
  const pool = mood.moodPool()
  assert.equal(pool.length, 46)
  assert.equal(pool.some(item => item.key === 'even'), true)
  const today = mood.moodOf('2026-11-23', {}, 4)
  assert.ok(today.first.key)
  assert.ok(today.second.key)
  assert.equal(today.source, 'auto')
})

test('覆盖词表生效，五个入口都读它', () => {
  writeSettings({ moodWords: wordsOf([
    { key: 'a1', name: '甲', x: 0.1, y: 0.2 },
    { key: 'a2', name: '乙', x: -0.3, y: -0.4 },
  ]) })

  const pool = mood.moodPool()
  assert.deepEqual(pool.map(item => item.key), ['a1', 'a2'])

  const today = mood.moodOf('2026-11-23', {}, 4)
  assert.ok(['a1', 'a2'].includes(today.first.key), '今天的第一个词应来自覆盖表')
  assert.ok(['a1', 'a2'].includes(today.second.key), '今天的第二个词应来自覆盖表')

  const forecast = mood.forecastOf('2026-11-23', 3, {}, 4)
  assert.equal(forecast.length, 3)
  assert.ok(['甲', '乙'].includes(forecast[0].first))

  assert.notEqual(mood.moodByKey('a1'), null)
  assert.equal(mood.moodByKey('even'), null, '覆盖后不认默认词表里的词')

  const section = mood.moodSection('2026-11-23', {}, 4)
  assert.ok(section.includes('今天的心情'))
  assert.ok(section.includes('只管怎么说'))
})

test('词数不到两个按默认处理', () => {
  writeSettings({ moodWords: wordsOf([{ key: 'only', name: '独', x: 0, y: 0 }]) })
  assert.equal(mood.moodPool().length, 46)
})

test('超过一百二十个截断到一百二十', () => {
  const words = Array.from({ length: 150 }, (_, index) => ({
    key: `w${index}`,
    name: `词${index}`,
    x: 0,
    y: 0,
  }))
  writeSettings({ moodWords: wordsOf(words) })
  const pool = mood.moodPool()
  assert.equal(pool.length, 120)
  assert.equal(pool[119].key, 'w119')
})

test('解析失败回落默认，空串也回落', () => {
  writeSettings({ moodWords: '{不是 JSON' })
  assert.equal(mood.moodPool().length, 46)
  writeSettings({ moodWords: 'null' })
  assert.equal(mood.moodPool().length, 46)
  writeSettings({ moodWords: '' })
  assert.equal(mood.moodPool().length, 46)
  writeSettings({ moodWords: '[1,2,3]' })
  assert.equal(mood.moodPool().length, 46)
})

test('词表换了，按旧词表算出来的推演缓存跟着作废', () => {
  clearSettings()
  const before = mood.moodOf('2026-12-01', {}, 4)
  assert.notEqual(before.first.key, 'a1')

  writeSettings({ moodWords: wordsOf([
    { key: 'a1', name: '甲', x: 0, y: 0 },
    { key: 'a2', name: '乙', x: 0.5, y: 0.5 },
  ]) })
  const after = mood.moodOf('2026-12-01', {}, 4)
  assert.ok(['a1', 'a2'].includes(after.first.key), '换词表后不该还用旧结果')
})

test('坐标夹在负一到一，非法项跳过', () => {
  const list = mood.normalizeMoodWords([
    { key: 'x1', name: '甲', x: 5, y: -5 },
    { key: '', name: '空名', x: 0, y: 0 },
    { key: 'x2', name: '乙', x: 'abc', y: 0 },
    { key: 'x3', name: '丙', x: 0.2, y: 0.3 },
    { key: 'x1', name: '重复', x: 0, y: 0 },
  ])
  assert.equal(list.length, 2)
  assert.equal(list[0].key, 'x1')
  assert.equal(list[0].v, 1)
  assert.equal(list[0].a, -1)
  assert.equal(list[1].key, 'x3')
})

test('覆盖词没有描述句时不硬凑一句', () => {
  writeSettings({ moodWords: wordsOf([
    { key: 'p', name: '平静', x: 0, y: 0 },
    { key: 'q', name: '雀跃', x: 0.8, y: 0.8 },
  ]) })
  const section = mood.moodSection('2026-12-02', { pin: 'p' }, 4)
  assert.ok(section.includes('今天的心情：平静。'))
  assert.ok(section.includes('只管怎么说'))
})

test('配置里 moodWords 默认空串，最长一百 KB', () => {
  assert.equal(config.DEFAULTS.moodWords, '')
  assert.equal(config.normalizeConfig({}).moodWords, '')
  const long = 'x'.repeat(200 * 1024)
  const normalized = config.normalizeConfig({ moodWords: long })
  assert.equal(normalized.moodWords.length, 100 * 1024)
})

test('清理临时目录', () => {
  fs.rmSync(HOME, { recursive: true, force: true })
  assert.equal(fs.existsSync(HOME), false)
})
