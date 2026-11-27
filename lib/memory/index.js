/**
 * 归藏记忆子系统的聚合出口。
 *
 * 装配层只需要两样。create({ settings, ctx }) 拿服务，registerMemoryTools 装工具。
 * 其余导出供测试与二次开发使用。
 */

export {
  create,
  defaultSettings,
  normalizeSettings,
  validateSettingsPatch,
  SETTINGS_FIELDS,
  SETTINGS_RULES,
  FIXED_SETTINGS,
  buildToolDefinitions,
} from './service.js'

export * as db from './db.js'
export * as cards from './cards.js'
export * as decay from './decay.js'
export * as win from './window.js'
export * as search from './search.js'
export * as recall from './recall.js'
export * as prompts from './prompts.js'
export * as tools from './tools.js'
