/**
 * 工具注册层。
 *
 * 唯一引用宿主包的文件。单测不导入本文件，避免测试环境要装 @deepseek-ai/dsh-tools。
 */

import { defineTool } from '@deepseek-ai/dsh-tools'
import { buildToolDefinitions } from './tools.js'

/**
 * 把六个工具注册到 tools 服务。拿不到服务就返回 false，不拦插件启动。
 *
 * @param {any} ctx cordis 上下文
 * @param {any} deps 业务依赖
 * @returns {boolean}
 */
export function registerMemoryTools(ctx, deps) {
  const tools = typeof ctx?.get === 'function' ? ctx.get('tools') : ctx?.tools
  if (!tools || typeof tools.register !== 'function') return false

  const disposers = []
  const failures = []
  let registered = 0

  for (const spec of buildToolDefinitions(deps)) {
    const tool = {
      ...spec,
      output: {
        schema: { type: 'string' },
        render(_args, value) {
          return [{ type: 'text', text: String(value ?? '') }]
        },
      },
    }
    try {
      const off = tools.register(defineTool(tool))
      if (typeof off === 'function') disposers.push(off)
      registered += 1
    } catch (error) {
      failures.push(`${spec?.name ?? '(无名工具)'}：${error?.message || error}`)
    }
  }

  if (failures.length > 0) {
    try {
      if (typeof ctx?.logger?.warn === 'function') {
        ctx.logger.warn(`归藏有 ${failures.length} 个工具没注册上：${failures.join('；')}`)
      }
    } catch {
      // 日志服务异常不影响其余工具。
    }
  }

  if (disposers.length > 0 && typeof ctx?.effect === 'function') {
    ctx.effect(() => () => {
      for (const off of disposers) {
        try {
          off()
        } catch {
          // 单个工具卸载失败不影响其它工具。
        }
      }
    }, 'guizang: memory tools')
  }

  return registered > 0
}
