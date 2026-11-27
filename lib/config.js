// 配置。十六个记忆参数加四个新参数，全部有默认值与取值范围。
// 不引入 schemastery，自己校验，本地 link 安装时少一层依赖。

export const DEFAULTS = Object.freeze({
  archiveThreshold: 0.21,
  reviewGain: 1.5,
  emotionInitialStability: 30,
  recallReviewShare: 1 / 30,
  graceDays: 7,
  dailyGraceDays: 3,
  scanIntervalDays: 30,
  stabilityMax: 365,
  defaultStateTtlHours: 72,
  candidates: 50,
  topK: 8,
  lineDefault: 'all',
  auditMode: 'none',
  unigramScope: 'all',
  backupRetentionDays: 14,
  injectPersona: false,
  moodDayStartHour: 4,
  memoryRecallLimit: 3,
  memorySearchLimit: 5,
  diarySummaryDay: 1,
  embeddingProvider: 'none',
  embeddingModel: '',
  embeddingBaseURL: 'http://127.0.0.1:11434',
  embeddingWeight: 0.4,
  embeddingMinScore: 0.35,
  rerankProvider: 'none',
  rerankModel: '',
  rerankBaseURL: '',
  rerankTopN: 10,
  rerankMinScore: 0.1,
  birthdayMonth: 0,
  birthdayDay: 0,
  birthdayBonus: 5,
  affectionLevels: '',
  // 心情词表覆盖。JSON 字符串，数组每项 `{ key, name, x, y }`。空串表示用出厂词表。
  moodWords: '',
  // 安装盐。每台机器生成一次，心情推演靠它区分，同一天不同安装不同词。
  moodSalt: '',
})

/** 可改参数的取值范围，越界夹到边界，类型不对退回默认。 */
export const RULES = Object.freeze({
  archiveThreshold: { min: 0, max: 0.8 },
  reviewGain: { min: 0.5, max: 4 },
  emotionInitialStability: { min: 1, max: 365 },
  recallReviewShare: { min: 0, max: 1 },
  graceDays: { min: 3, max: 7, integer: true },
  dailyGraceDays: { min: 1, max: 30, integer: true },
  scanIntervalDays: { min: 1, max: 365, integer: true },
  stabilityMax: { min: 30, max: 3650 },
  defaultStateTtlHours: { min: 6, max: 720 },
  candidates: { min: 10, max: 200, integer: true },
  topK: { min: 1, max: 20, integer: true },
  backupRetentionDays: { min: 1, max: 365, integer: true },
  moodDayStartHour: { min: 0, max: 12, integer: true },
  memoryRecallLimit: { min: 1, max: 10, integer: true },
  memorySearchLimit: { min: 1, max: 20, integer: true },
  diarySummaryDay: { min: 1, max: 28, integer: true },
  embeddingWeight: { min: 0, max: 1 },
  embeddingMinScore: { min: 0, max: 1 },
  rerankTopN: { min: 1, max: 50, integer: true },
  rerankMinScore: { min: 0, max: 1 },
  birthdayMonth: { min: 0, max: 12, integer: true },
  birthdayDay: { min: 0, max: 31, integer: true },
  birthdayBonus: { min: 0, max: 10, integer: true },
})

export const ENUMS = Object.freeze({
  lineDefault: ['emotion', 'work', 'all'],
  auditMode: ['none', 'all'],
  unigramScope: ['all', 'title'],
  embeddingProvider: ['none', 'ollama'],
  rerankProvider: ['none', 'http'],
})

/** 原样透传的字符串字段，去首尾空白。 */
export const STRINGS = Object.freeze(['embeddingModel', 'embeddingBaseURL', 'rerankModel', 'rerankBaseURL', 'moodWords', 'affectionLevels', 'moodSalt'])

/** 字符串字段的长度上限，按字符算。没列出的不截断。 */
export const STRING_MAX_LENGTH = Object.freeze({
  moodWords: 100 * 1024,
})

export const BOOLEANS = Object.freeze(['injectPersona'])

/** 固定值，不上面板。 */
export const FIXED = Object.freeze({
  stabilityMin: 0.5,
  initialStability: 30,
})

/** 把任意输入规整成一份可用配置。缺的补默认，越界夹紧，枚举不在集合里退回默认。 */
export function normalizeConfig(raw) {
  const input = raw !== null && typeof raw === 'object' ? raw : {}
  const out = { ...DEFAULTS }
  for (const key of Object.keys(RULES)) {
    const rule = RULES[key]
    const value = Number(input[key])
    if (!Number.isFinite(value)) continue
    const clamped = Math.min(rule.max, Math.max(rule.min, rule.integer ? Math.trunc(value) : value))
    out[key] = clamped
  }
  for (const key of Object.keys(ENUMS)) {
    const value = input[key]
    if (ENUMS[key].includes(value)) out[key] = value
  }
  for (const key of BOOLEANS) {
    if (typeof input[key] === 'boolean') out[key] = input[key]
  }
  for (const key of STRINGS) {
    if (typeof input[key] !== 'string') continue
    const trimmed = input[key].trim()
    const max = STRING_MAX_LENGTH[key]
    out[key] = max && trimmed.length > max ? trimmed.slice(0, max) : trimmed
  }
  return out
}

/** 只取面板字段，给界面用。 */
export function publicSettings(config) {
  const out = {}
  for (const key of Object.keys(DEFAULTS)) out[key] = config[key]
  return out
}
