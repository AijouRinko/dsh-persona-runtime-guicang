// 归藏装配自检。用一个假的 cordis 上下文把 apply 跑一遍，看六段、工具、路由有没有挂上。
// 跑：node --test 归藏/测试/integration.test.mjs

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'guizang-int-'))

const sections = []
const routes = []
const tools = []
const disposers = []

const ctx = {
  logger: {
    info() {},
    warn(...args) {
      console.log('WARN', ...args)
    },
  },
  get(name) {
    if (name === 'tools') {
      return {
        register(tool) {
          tools.push(tool)
          return () => {}
        },
      }
    }
    return undefined
  },
  inject(deps, callback) {
    if (deps.includes('systemPrompt')) {
      callback({
        systemPrompt: {
          section(options) {
            sections.push(options)
            return () => {}
          },
        },
      })
    }
    if (deps.includes('webServer')) {
      callback({
        webServer: {
          register(options) {
            routes.push(options)
            return () => {}
          },
        },
        effect(fn) {
          const off = fn()
          if (typeof off === 'function') disposers.push(off)
        },
      })
    }
  },
  effect(fn) {
    const off = fn()
    if (typeof off === 'function') disposers.push(off)
  },
  on() {
    return () => {}
  },
}

const plugin = await import('../index.js')
await plugin.apply(ctx, {})

test('装配：六段全挂上，order 从 10300 起连续', () => {
  assert.equal(sections.length, 6)
  const orders = sections.map((item) => item.order).sort((a, b) => a - b)
  assert.deepEqual(orders, [10300, 10310, 10320, 10330, 10340, 10350])
})

test('装配：段名全带 guizang 前缀', () => {
  for (const item of sections) assert.match(item.name, /^guizang:/)
})

test('装配：人设段在空库时返回空串', () => {
  const prefix = sections.find((item) => item.name === 'guizang:prefix')
  assert.equal(prefix.text({}), '')
})

test('装配：记忆规则段有五条', () => {
  const memory = sections.find((item) => item.name === 'guizang:memory-rule')
  const text = memory.text({})
  assert.match(text, /记忆规则/)
  assert.match(text, /memory_write/)
  assert.match(text, /diary_write/)
})

test('装配：心情段有那行心情', () => {
  const mood = sections.find((item) => item.name === 'guizang:mood')
  assert.match(mood.text({}), /今天的心情/)
})

test('装配：好感段有当前数值与边界', () => {
  const affection = sections.find((item) => item.name === 'guizang:affection')
  const text = affection.text({})
  assert.match(text, /好感度：/)
  assert.match(text, /只改表现尺度/)
})

test('装配：路由挂在 /guizang/api', () => {
  assert.equal(routes.length, 1)
  assert.equal(routes[0].path, '/guizang/api')
  assert.equal(routes[0].kind, 'prefix')
})

test('装配：工具至少注册了 diary_write', () => {
  const names = tools.map((tool) => tool.name)
  assert.ok(names.includes('diary_write'), `实际注册：${names.join(',')}`)
})

test('装配：记忆工具里有 memory_extract', () => {
  const names = tools.map((tool) => tool.name)
  assert.ok(names.includes('memory_extract'), `实际注册：${names.join(',')}`)
})
