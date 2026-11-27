// 归藏插件入口。装配顺序：配置 → 人设库 → 提示词六段 → 工具 → HTTP 路由 → 定时任务。
//
// 每一步都用 ctx.effect 登记释放。记忆与好感两块由 lib/memory 与 lib/affection 提供，
// 文件还没到位时插件照常起，缺的段与接口跳过，不拦启动。

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

import { DEFAULTS, normalizeConfig, publicSettings } from './lib/config.js'
import * as store from './lib/persona-store.js'
import * as mood from './lib/mood.js'
import * as diary from './lib/diary.js'
import { mountSections } from './lib/sections.js'
import { renderMemoryRules } from './lib/prompts-seed.js'

export const name = 'guizang'
export const inject = []

const API = '/guizang/api'

function nowMs() {
  return Date.now()
}

function sendJson(res, status, value) {
  const body = Buffer.from(JSON.stringify(value), 'utf8')
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

function isLoopback(req) {
  const address = req.socket?.remoteAddress ?? ''
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

function readBody(req, limit = 512 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(Object.assign(new Error('请求体过大'), { code: 'TOO_LARGE' }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

async function readJson(req, limit) {
  const raw = await readBody(req, limit)
  if (raw.length === 0) return {}
  try {
    return JSON.parse(raw.toString('utf8'))
  } catch {
    throw Object.assign(new Error('请求体不是 JSON'), { code: 'BAD_JSON' })
  }
}

function errorOf(error) {
  return { ok: false, error: { code: error?.code || 'ERROR', message: String(error?.message || error) } }
}

/** 心情覆盖文件。新位置在数据目录，旧位置在 节气 插件目录，读的时候两处都认。 */
function overridePath() {
  return join(store.dataDir(), '心情覆盖.json')
}

function settingsPath() {
  return join(store.dataDir(), '设置.json')
}

function loadSettings() {
  try {
    if (!existsSync(settingsPath())) return {}
    return JSON.parse(readFileSync(settingsPath(), 'utf8'))
  } catch {
    return {}
  }
}

function saveSettings(value) {
  try {
    mkdirSync(store.dataDir(), { recursive: true })
    writeFileSync(settingsPath(), JSON.stringify(value, null, 2), 'utf8')
  } catch {
    // 写不进设置不影响本次进程内生效。
  }
}

function legacyOverridePath() {
  return join(process.cwd(), '节气', 'dsh-jieqi', 'override.json')
}

function loadOverride() {
  const candidates = [overridePath(), legacyOverridePath()]
  for (const path of candidates) {
    try {
      if (!existsSync(path)) continue
      const raw = JSON.parse(readFileSync(path, 'utf8'))
      return {
        pin: typeof raw.pin === 'string' ? raw.pin : '',
        days: raw.days !== null && typeof raw.days === 'object' ? raw.days : {},
      }
    } catch {
      continue
    }
  }
  return { pin: '', days: {} }
}

function saveOverride(value) {
  mkdirSync(store.dataDir(), { recursive: true })
  writeFileSync(overridePath(), JSON.stringify(value, null, 2), 'utf8')
}

/**
 * 插件入口。
 * @param {any} ctx cordis 上下文
 * @param {any} config apply 收到的配置
 */
export async function apply(ctx, config = {}) {
  const persisted = loadSettings()
  const settings = normalizeConfig({ ...persisted, ...config })

  // 两个子模块都按 handle 取配置，dataDir 现补，保证它们打开同一个库。
  // allowCreate 只在「库和人设库都不存在」时放行，其余情况拒绝新建，防止在错路径静默建空库。
  const allowCreateDb = !existsSync(join(store.dataDir(), '人格.db')) && !existsSync(store.storePath())
  const settingsHandle = {
    get: () => ({ ...state.settings, dataDir: store.dataDir(), allowCreate: allowCreateDb }),
  }
  const state = {
    settings,
    store: store.loadStore(),
    picks: store.loadPicks(),
  }

  // 心情推演的安装盐。每台机器生成一次，之后不再变，同一天不同安装拿到不同词。
  if (state.settings.moodSalt === '') {
    state.settings.moodSalt = randomUUID().replace(/-/g, '').slice(0, 16)
    try {
      saveSettings(state.settings)
    } catch {
      // 写不上就这次会话用内存值，不影响推演。
    }
  }

  const reload = () => {
    state.store = store.loadStore()
    state.picks = store.loadPicks()
  }

  // 手改人设文件后，下一个请求就用新内容。节流一秒，免得一次组装读十遍盘。
  let lastReload = 0
  const maybeReload = () => {
    const at = Date.now()
    if (at - lastReload < 1000) return
    lastReload = at
    try {
      reload()
    } catch {
      // 读盘失败沿用内存里的那份。
    }
  }

  const persist = (next) => {
    store.saveStore(next)
    state.store = store.loadStore()
    return state.store
  }

  // 提示词六段。systemPrompt 可能晚到，用 ctx.inject 等。
  let sectionCtx = null
  let disposeSections = null

  const mount = () => {
    if (sectionCtx === null) return
    if (typeof disposeSections === 'function') {
      try {
        disposeSections()
      } catch {
        // 旧段撤不掉不挡重挂。
      }
      disposeSections = null
    }
    disposeSections = mountSections(sectionCtx.systemPrompt, {
      suffix: () => state.store.suffix,
      memory: (context) => {
        maybeReload()
        const hit = store.resolvePersona(state.store, state.picks, {
          sessionId: context?.agent?.session?.header?.id ?? '',
          cwd: context?.agent?.session?.header?.cwd ?? '',
        })
        return renderMemoryRules(hit.name)
      },
      prefix: (context) => {
        maybeReload()
        const sessionId = context?.agent?.session?.header?.id
        const cwd = context?.agent?.session?.header?.cwd
        const hit = store.resolvePersona(state.store, state.picks, {
          sessionId: typeof sessionId === 'string' ? sessionId : '',
          cwd: typeof cwd === 'string' ? cwd : '',
        })
        return hit.text
      },
      events: () => memory?.instance?.activeEventsText?.() ?? '',
      mood: () => mood.moodSection(nowMs(), loadOverride(), settings.moodDayStartHour),
      affection: () => affection?.instance?.affectionSection?.() ?? '',
    })
  }

  ctx.inject(['systemPrompt'], (child) => {
    const service = typeof child.get === 'function' ? child.get('systemPrompt') : child.systemPrompt
    sectionCtx = service === undefined ? null : { systemPrompt: service }
    mount()
  })

  ctx.effect(() => () => {
    if (typeof disposeSections === 'function') {
      try {
        disposeSections()
      } catch {
        // 卸载时单段失败不挡其它段。
      }
    }
  }, 'guizang: prompt sections')

  // 记忆与好感。文件没到位时跳过，插件照常起。
  let memory = null
  let affection = null
  try {
    const mod = await import('./lib/memory/index.js')
    memory = { module: mod, instance: typeof mod.create === 'function' ? mod.create({ settings: settingsHandle, ctx }) : null }
  } catch (error) {
    ctx.logger.warn(`归藏：记忆模块未就绪 ${String(error?.message || error)}`)
  }

  // 卸载时把共享库连接收掉。记忆模块与好感模块共用同一个句柄。
  ctx.effect(() => () => {
    try {
      if (typeof memory?.module?.db?.closeSharedDb === 'function') memory.module.db.closeSharedDb(store.dataDir())
    } catch {
      // 关库失败不挡卸载。
    }
  }, 'guizang: memory db')

  // 记忆六工具。依赖运行时提供 tools 服务，拿不到就跳过。
  if (memory?.instance !== null && memory?.instance !== undefined) {
    try {
      const registerMod = await import('./lib/memory/register.js')
      if (typeof registerMod.registerMemoryTools === 'function') {
        registerMod.registerMemoryTools(ctx, memory.instance.deps)
      }
    } catch (error) {
      ctx.logger.warn(`归藏：记忆工具注册失败 ${String(error?.message || error)}`)
    }
  }
  try {
    const mod = await import('./lib/affection.js')
    affection = { module: mod, instance: typeof mod.create === 'function' ? mod.create({ settings: settingsHandle, ctx, store: state }) : null }
    // 生日加分，启动时查一次。设置里没填月份或日期就不生效。
    try {
      affection.instance?.claimBirthdayBonus?.(Date.now())
    } catch (error) {
      ctx.logger.warn(`归藏：生日检查失败 ${String(error?.message || error)}`)
    }
  } catch (error) {
    ctx.logger.warn(`归藏：好感模块未就绪 ${String(error?.message || error)}`)
  }

  // 工具。记忆六件由记忆模块注册，日记一件在这里注册。
  const registerDiaryTool = async () => {
    const tools = typeof ctx.get === 'function' ? ctx.get('tools') : ctx.tools
    if (tools === undefined || tools === null || typeof tools.register !== 'function') return
    let define = null
    try {
      const mod = await import('@deepseek-ai/dsh-tools')
      define = typeof mod.defineTool === 'function' ? mod.defineTool : null
    } catch {
      define = null
    }
    if (define === null) {
      ctx.logger.warn('归藏：运行时没有 defineTool，diary_write 跳过')
      return
    }
    try {
      tools.register(define({
        name: 'diary_write',
        description: '写日记。只传正文、人设名与是否补记，时间与会话名由插件生成。',
        parameters: {
          who: { type: 'string', required: true, description: '人设名，与日记目录同名' },
          text: { type: 'string', required: true, description: '日记正文，写感受不写工作台账' },
          backfill: { type: 'boolean', description: '是不是隔天补记' },
        },
        output: {
          schema: { type: 'string' },
          render(_args, value) {
            return [{ type: 'text', text: String(value ?? '') }]
          },
        },
        execute: async (args, exec) => {
          const sessionId = exec?.agent?.session?.header?.id ?? ''
          let sessionName = ''
          try {
            const title = typeof ctx.get === 'function' ? ctx.get('sessionTitle') : undefined
            if (title !== undefined && typeof title.get === 'function') {
              const hit = title.get(exec?.agent?.session)
              sessionName = typeof hit === 'string' ? hit : String(hit?.title ?? '')
            }
          } catch {
            sessionName = ''
          }
          if (sessionName.trim() === '' && sessionId !== '') sessionName = `session-${String(sessionId).slice(0, 8)}`
          const result = diary.appendEntry(args.who, args.text, {
            session: sessionName,
            backfill: args.backfill === true,
          })
          return `已写入 ${args.who} 的日记，${result.date} ${result.time}${result.backfill ? '，补记' : ''}。`
        },
      }))
    } catch (error) {
      ctx.logger.warn(`归藏：注册 diary_write 失败 ${String(error?.message || error)}`)
    }
  }
  await registerDiaryTool()

  // HTTP 路由。
  const handle = async (req, res) => {
    if (!isLoopback(req)) {
      sendJson(res, 403, { ok: false, error: { code: 'FORBIDDEN', message: '本机之外不提供' } })
      return
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const path = url.pathname
    const method = req.method ?? 'GET'

    try {
      if (path === `${API}/overview` && method === 'GET') {
        const missing = []
        const affectionValue = affection?.instance?.getState?.() ?? null
        const memoryStats = memory?.instance?.stats?.() ?? null
        if (affectionValue === null) missing.push('affection')
        if (memoryStats === null) missing.push('memory')
        const hit = store.resolvePersona(state.store, state.picks, {
          sessionId: url.searchParams.get('sessionId') ?? '',
          cwd: url.searchParams.get('cwd') ?? '',
        })
        const today = mood.moodOf(nowMs(), loadOverride(), settings.moodDayStartHour)
        const diaryNow = diary.diaryStats()
        const stamp = mood.dateKeyOf(nowMs(), settings.moodDayStartHour)
        sendJson(res, 200, {
          ok: true,
          data: {
            persona: { name: hit.name, mode: state.store.mode, source: hit.off ? 'none' : 'store', chars: hit.text.length },
            affection: affectionValue === null ? null : { value: affectionValue.value, level: affectionValue.level },
            mood: { date: today.date, first: today.first.name, second: today.second?.name ?? '', ratio: today.ratio, source: today.source },
            memory: memoryStats === null ? null : { total: memoryStats.total ?? 0, today: memoryStats.today ?? 0 },
            diary: { total: diaryNow.count, month: stamp.slice(0, 7) },
            missing,
          },
        })
        return
      }

      if (path === `${API}/persona/status` && method === 'GET') {
        reload()
        const sessionId = url.searchParams.get('sessionId') ?? ''
        const cwd = url.searchParams.get('cwd') ?? ''
        const picked = sessionId === '' ? undefined : state.picks.picks[sessionId]
        const effective = store.resolvePersona(state.store, state.picks, { sessionId, cwd })
        sendJson(res, 200, {
          ok: true,
          data: {
            mode: state.store.mode,
            current: state.store.current,
            currentName: state.store.personas.find((item) => item.id === state.store.current)?.name ?? '',
            enabled: state.store.enabled,
            suffixChars: state.store.suffix.length,
            personas: store.buildCatalog(state.store).map((item) => ({
              id: item.id,
              name: item.name,
              source: 'store',
              chars: item.chars,
              enabled: item.enabled,
              current: item.current,
            })),
            workspaces: state.store.workspaces,
            storePath: store.storePath(),
            picksPath: store.picksPath(),
            sessionPersona: picked === store.NO_PERSONA ? 'none' : (picked ?? null),
            sessionOff: picked === store.NO_PERSONA,
            effective: {
              id: effective.id,
              name: effective.name,
              source: effective.source,
              enabled: effective.id !== null,
            },
          },
        })
        return
      }

      if (path === `${API}/persona/text` && method === 'GET') {
        const id = url.searchParams.get('id') ?? ''
        const hit = state.store.personas.find((item) => item.id === id)
        if (hit === undefined) {
          sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: '没有这条人设' } })
          return
        }
        sendJson(res, 200, { ok: true, data: hit })
        return
      }

      if (path === `${API}/persona/suffix` && method === 'GET') {
        sendJson(res, 200, { ok: true, data: { suffix: state.store.suffix } })
        return
      }

      if (path === `${API}/persona/mutate` && method === 'POST') {
        const body = await readJson(req)
        if (typeof body.sessionId === 'string' && body.sessionId !== '' && body.action === 'set-session-persona') {
          state.picks = store.setSessionPersona(state.picks, body.sessionId, body.personaId ?? null)
          store.savePicks(state.picks)
          mount()
          sendJson(res, 200, { ok: true, data: { picks: state.picks.picks } })
          return
        }
        const next = store.mutateStore(state.store, body)
        persist(next)
        // 新建或导入人设时，顺手把日记目录建出来，免得写第一条时才发现没有。
        if (body.action === 'create' || body.action === 'import') {
          const wanted = String(body.name ?? '').trim().slice(0, 60)
          const created = next.personas.find((item) => item.name === wanted)
          if (created !== undefined) {
            try {
              diary.ensurePersonaDir(created.name)
            } catch (error) {
              ctx.logger.warn(`归藏：建日记目录失败 ${String(error?.message || error)}`)
            }
          }
        }
        mount()
        sendJson(res, 200, { ok: true, data: { mode: next.mode, current: next.current } })
        return
      }

      if (path === `${API}/settings` && method === 'GET') {
        sendJson(res, 200, { ok: true, data: { settings: publicSettings(state.settings), defaults: DEFAULTS } })
        return
      }

      if (path === `${API}/settings` && method === 'PATCH') {
        const body = await readJson(req)
        Object.assign(state.settings, normalizeConfig({ ...state.settings, ...body }))
        saveSettings(state.settings)
        mount()
        sendJson(res, 200, { ok: true, data: { settings: publicSettings(state.settings) } })
        return
      }

      if (path === `${API}/mood/today` && method === 'GET') {
        const options = loadOverride()
        const today = mood.moodOf(nowMs(), options, settings.moodDayStartHour)
        sendJson(res, 200, {
          ok: true,
          data: {
            date: today.date,
            first: today.first,
            second: today.second,
            ratio: today.ratio,
            source: today.source,
            text: mood.moodSection(nowMs(), options, settings.moodDayStartHour),
            pin: options.pin === '' ? null : options.pin,
            days: options.days,
          },
        })
        return
      }

      if (path === `${API}/mood/pool` && method === 'GET') {
        sendJson(res, 200, { ok: true, data: { pool: mood.moodPool() } })
        return
      }

      if (path === `${API}/mood/forecast` && method === 'GET') {
        const days = Math.min(30, Math.max(1, Number(url.searchParams.get('days') ?? '7') || 7))
        sendJson(res, 200, {
          ok: true,
          data: { days: mood.forecastOf(nowMs(), days, loadOverride(), settings.moodDayStartHour) },
        })
        return
      }

      if (path === `${API}/mood/pin` && method === 'POST') {
        const body = await readJson(req)
        const options = loadOverride()
        const key = String(body.pin ?? body.key ?? '').trim()
        if (key !== '' && mood.moodByKey(key) === null) {
          sendJson(res, 400, { ok: false, error: { code: 'INVALID_ARG', message: '没有这个心情词' } })
          return
        }
        options.pin = key
        saveOverride(options)
        sendJson(res, 200, { ok: true, data: options })
        return
      }

      if (path === `${API}/mood/days` && method === 'POST') {
        const body = await readJson(req)
        const date = String(body.date ?? '').trim()
        if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(date)) {
          sendJson(res, 400, { ok: false, error: { code: 'INVALID_ARG', message: '日期要是 YYYY-MM-DD，月份与日子都要真实存在' } })
          return
        }
        const key = String(body.key ?? '').trim()
        const options = loadOverride()
        if (key === '') delete options.days[date]
        else {
          if (mood.moodByKey(key) === null) {
            sendJson(res, 400, { ok: false, error: { code: 'INVALID_ARG', message: '没有这个心情词' } })
            return
          }
          options.days[date] = key
        }
        saveOverride(options)
        sendJson(res, 200, { ok: true, data: options })
        return
      }

      if (path === `${API}/mood/reset` && method === 'POST') {
        saveOverride({ pin: '', days: {} })
        sendJson(res, 200, { ok: true, data: { pin: '', days: {} } })
        return
      }

      if (path === `${API}/diary/tree` && method === 'GET') {
        sendJson(res, 200, { ok: true, data: { groups: diary.diaryTree() } })
        return
      }

      if (path === `${API}/diary/month` && method === 'GET') {
        const who = url.searchParams.get('who') ?? ''
        const ym = url.searchParams.get('ym') ?? ''
        sendJson(res, 200, { ok: true, data: { entries: diary.readMonth(who, ym) } })
        return
      }

      if (path === `${API}/diary/search` && method === 'GET') {
        const q = url.searchParams.get('q') ?? ''
        const who = url.searchParams.get('who')
        sendJson(res, 200, { ok: true, data: { hits: diary.searchDiary(q, { who }) } })
        return
      }

      if (path === `${API}/diary/append` && method === 'POST') {
        const body = await readJson(req)
        const result = diary.appendEntry(body.who, body.text, {
          session: body.session,
          at: body.at,
          backfill: body.backfill === true,
        })
        sendJson(res, 200, { ok: true, data: result })
        return
      }

      if (path === `${API}/diary/line` && method === 'PATCH') {
        const body = await readJson(req)
        const result = diary.editEntry(body.who, body.ym, body.line, body.text)
        sendJson(res, 200, { ok: true, data: result })
        return
      }

      if (path === `${API}/diary/rule`) {
        if (method === 'GET') {
          sendJson(res, 200, { ok: true, data: { text: diary.readRules() } })
          return
        }
        if (method === 'PUT') {
          const body = await readJson(req)
          const saved = diary.writeRules(body.text)
          sendJson(res, 200, { ok: true, data: { path: saved } })
          return
        }
      }

      // 记忆模块的路由挂在同一个前缀下。
      if (memory?.instance?.handleRoute !== undefined) {
        const handled = await memory.instance.handleRoute(path.slice(API.length), method, req, res)
        if (handled === true) return
      }

      sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: '没有这条接口' } })
    } catch (error) {
      if (!res.headersSent) sendJson(res, 400, errorOf(error))
    }
  }

  ctx.inject(['webServer'], (child) => {
    const webServer = typeof child.get === 'function' ? child.get('webServer') : child.webServer
    if (webServer === undefined || webServer === null || typeof webServer.register !== 'function') return
    try {
      const off = webServer.register({ kind: 'prefix', path: API, handler: handle })
      if (typeof off === 'function') child.effect(() => off, 'guizang: routes')
    } catch (error) {
      ctx.logger.warn(`归藏：挂路由失败 ${String(error?.message || error)}`)
    }
  })

  // 定时任务。每月一号归档上月的 summary，宽限清扫与生日由记忆模块自己跑。
  let lastArchiveDay = ''
  ctx.effect(() => {
    const tick = () => {
      const now = new Date()
      const key = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`
      if (key === lastArchiveDay) return
      lastArchiveDay = key
      if (now.getDate() !== settings.diarySummaryDay) return
      for (const who of diary.personasWithDiary()) {
        try {
          const target = diary.archiveSummary(who, now.getTime())
          if (target !== null) ctx.logger.info(`归藏：日记摘要归档到 ${target}`)
        } catch (error) {
          ctx.logger.warn(`归藏：归档 ${who} 的日记摘要失败 ${String(error?.message || error)}`)
        }
      }
    }
    tick()
    const timer = setInterval(tick, 30 * 60 * 1000)
    if (typeof timer.unref === 'function') timer.unref()
    return () => clearInterval(timer)
  }, 'guizang: diary archive')

  ctx.logger.info(`归藏已装配，数据目录 ${store.dataDir()}`)
}

export default { name, inject, apply }
