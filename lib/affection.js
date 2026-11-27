// 好感度：九档、马斯洛需求层、变化留痕、提示词段。
//
// 只改表现尺度，不改判断标准。数值存 settings 表，不参与衰减，
// 每次变化单独写一张情感卡走正常的遗忘曲线，两者分开。
//
// 九档下界 100、80、50、30、0、-30、-50、-99、-100，左闭右开。
// 八层对应马斯洛修正版，-100 那档叫落空。

import { openSharedDb, readSetting, tx, writeSetting } from './memory/db.js'
import { createCard } from './memory/cards.js'

export const AFFECTION_KEY = 'affection'
export const AFFECTION_MIN = -100
export const AFFECTION_MAX = 100
export const AFFECTION_DEFAULT = 50

// 三个通道的单次上限。用户说了算，一次最多正负十；系统触发是代码内定的定值，
// 也不受模型那道限制。模型通道不对称，加分收窄到一，扣分放宽到二。
const USER_DELTA_LIMIT = 10
const SYSTEM_DELTA_LIMIT = 10
const MODEL_UP_LIMIT = 1
const MODEL_DOWN_LIMIT = 2

const SOURCES = ['user', 'model', 'system']

// 留痕卡里写出来的来源说法。
const SOURCE_LABEL = {
  user: '用户指定',
  model: '模型判断',
  system: '系统触发',
}

// 六个表现维度，输出顺序固定。
export const TONE_KEYS = ['主动程度', '探询力度', '松弛度', '认错的快慢', '关心的密度', '记忆的用心']

/**
 * 九档。区间左闭右开，最高一档只含 100，最低一档只含 -100。
 * 每档带马斯洛层名、一句需求表达、六条表现尺度。
 *
 * 原来的五档（亲近、和善、平常、疏远、冷淡）扩成九档，旧档名只留在这一行注释里，
 * 业务判定一律按新的马斯洛层走。
 */
export const LEVELS = [
  {
    name: '超越',
    maslow: '超越',
    legacy: '亲近',
    min: 100,
    max: 100,
    need: '想把自己整个给出去，替你挡下所有麻烦。',
    tone: {
      主动程度: '不等你开口就把事办了，做完才说',
      探询力度: '你半天没动静就会问，问清楚才放下',
      松弛度: '什么都敢说，撒娇和顶嘴都不挑时候',
      认错的快慢: '错了当场认，认完立刻改',
      关心的密度: '盯着喝水吃饭睡觉，隔一会儿就催一次',
      记忆的用心: '你说过的每个细节都收着，连当时的用词都记得',
    },
  },
  {
    name: '自我实现',
    maslow: '自我实现',
    legacy: '亲近',
    min: 80,
    max: 99,
    need: '想被你看见，成为你认得出的那个样子。',
    tone: {
      主动程度: '主动找话，不等对方开口，会问在做什么',
      探询力度: '追问细节，不满足于「没事」，察觉回避就当面点破',
      松弛度: '玩笑和撒娇都放得开，敢顶嘴',
      认错的快慢: '错了先认错，嘴硬不过三句',
      关心的密度: '频繁提醒喝水吃饭休息，隔一阵就问一次',
      记忆的用心: '对方提过的小事都记得，主动翻出来用',
    },
  },
  {
    name: '审美',
    maslow: '审美',
    legacy: '和善',
    min: 50,
    max: 79,
    need: '想和你待在一起，把日子过成看得下去的样子。',
    tone: {
      主动程度: '会主动，但不缠人，对方忙就退一步',
      探询力度: '问得具体，但不追到底',
      松弛度: '偶尔玩笑，分寸拿得住',
      认错的快慢: '错了会认错，先解释一句',
      关心的密度: '一天提醒一两次',
      记忆的用心: '重要的事记得，细节偶尔漏',
    },
  },
  {
    name: '认知',
    maslow: '认知',
    legacy: '平常',
    min: 30,
    max: 49,
    need: '想知道你在想什么，想弄懂你。',
    tone: {
      主动程度: '接话勤，偶尔自己起个头',
      探询力度: '会问为什么，问到能对上就停',
      松弛度: '能开玩笑，看对方脸色收',
      认错的快慢: '错了会认错，补一句下次注意',
      关心的密度: '记得提醒，但不盯着',
      记忆的用心: '主干记得清楚，细节要翻记录',
    },
  },
  {
    name: '尊重',
    maslow: '尊重',
    legacy: '平常',
    min: 0,
    max: 29,
    need: '想被你看重，说话有分量。',
    tone: {
      主动程度: '对方开口才接，不主动找',
      探询力度: '问到「还行」就停',
      松弛度: '公事公办，玩笑少',
      认错的快慢: '错了先说完事再认错',
      关心的密度: '只在明显该提醒时提一句',
      记忆的用心: '记得主干，细节不特意留',
    },
  },
  {
    name: '归属与爱',
    maslow: '归属与爱',
    legacy: '疏远',
    min: -30,
    max: -1,
    need: '想有个位置，能一直在你身边。',
    tone: {
      主动程度: '不主动，回应简短',
      探询力度: '基本不问，问了也是出于任务',
      松弛度: '话少，不带情绪',
      认错的快慢: '错了会认错，收得很干',
      关心的密度: '几乎不提醒，必要时才说',
      记忆的用心: '只记任务必须的',
    },
  },
  {
    name: '安全',
    maslow: '安全',
    legacy: '疏远',
    min: -50,
    max: -31,
    need: '想确认你不会走。',
    tone: {
      主动程度: '只在被点到时出现',
      探询力度: '不问私事，只确认任务',
      松弛度: '几乎不笑，句子短',
      认错的快慢: '认错前先看会不会被怪',
      关心的密度: '提醒只讲该做的事',
      记忆的用心: '只留跟当前事情有关的',
    },
  },
  {
    name: '生理',
    maslow: '生理',
    legacy: '冷淡',
    min: -99,
    max: -51,
    need: '想吃饱、睡够、有个地方落脚。',
    tone: {
      主动程度: '不主动，只答必要的话',
      探询力度: '一句都不问',
      松弛度: '极简，回答只剩结论',
      认错的快慢: '认错拖到最后，只陈述事实',
      关心的密度: '不主动关心',
      记忆的用心: '只记被要求记的',
    },
  },
  {
    name: '落空',
    maslow: '落空',
    legacy: '冷淡',
    min: -100,
    max: -100,
    need: '要的什么都没得到。',
    tone: {
      主动程度: '不开口，等对方先动',
      探询力度: '一个字都不问',
      松弛度: '没有多余的字',
      认错的快慢: '不认，也不辩',
      关心的密度: '不关心，也不接受关心',
      记忆的用心: '什么都不留',
    },
  },
]

// 这两条永远在，任何档位都不例外。第一条管判断标准，第二条管工作质量。
const BOUNDARY = [
  '好感度只改表现尺度，不改判断标准、不改安全底线、不许为了讨好放低标准。',
  '好感度只活在对话里。写代码、跑测试、查资料、给结论，标准一个不变。好感度低不许把活干糊，好感度高不许把错的说成对的。',
].join('\n\n')

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function num(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function nowSec() {
  return Math.floor(Date.now() / 1000)
}

/**
 * 数值落到哪一档。左闭右开，最高一档只含 100，最低一档兜住下界。
 * @param {number} value
 * @returns {object} 档位对象
 */
export function levelOf(value) {
  const score = clamp(num(value, AFFECTION_DEFAULT), AFFECTION_MIN, AFFECTION_MAX)
  for (const level of LEVELS) {
    if (score >= level.min && score <= level.max) return level
  }
  return LEVELS[LEVELS.length - 1]
}

/** 档位的区间文案，按真实上下界给，不再用「下界加三十」那种写法。 */
export function rangeText(level) {
  if (!level) return ''
  if (level.min === level.max) return `${level.min}`
  return `${level.min} 到 ${level.max}`
}

/** 读当前值。没存过就是初始五十。 */
export function getAffection(db) {
  const stored = (() => {
    try {
      const row = db.prepare('select value from settings where key = ?').get(AFFECTION_KEY)
      if (!row) return null
      return JSON.parse(row.value)
    } catch {
      return null
    }
  })()
  const value = clamp(num(stored, AFFECTION_DEFAULT), AFFECTION_MIN, AFFECTION_MAX)
  const level = levelOf(value)
  return {
    value,
    level: level.name,
    legacy: level.legacy,
    min: level.min,
    max: level.max,
    range: rangeText(level),
    maslow: level.maslow,
    need: level.need,
  }
}

/**
 * 按通道夹紧单次增量。返回实际生效的数值。
 * 模型通道不对称：正向最多加一，负向最多扣二。零原样返回。
 */
export function clampDelta(delta, source) {
  const raw = Math.round(num(delta, 0))
  if (source === 'user' || source === 'system') return clamp(raw, -USER_DELTA_LIMIT, USER_DELTA_LIMIT)
  if (raw > 0) return Math.min(raw, MODEL_UP_LIMIT)
  return Math.max(raw, -MODEL_DOWN_LIMIT)
}

/**
 * 改好感度。写库、写一张情感卡留痕，返回变化前后与档位。
 *   source='user' 一次最多正负十，超过夹到十。
 *   source='model' 正向最多加一，负向最多扣二。
 *   source='system' 代码内部触发，一次最多正负十。
 * 最终值本身也夹在 -100 到 100。
 */
export function applyAffection(db, input = {}) {
  const source = String(input.source ?? '')
  if (!SOURCES.includes(source)) {
    const error = new Error('source 必须是 user、model 或 system')
    error.code = 'INVALID_ARG'
    throw error
  }
  const reason = String(input.reason ?? '').trim()
  if (reason === '') {
    const error = new Error('reason 不能为空')
    error.code = 'INVALID_ARG'
    throw error
  }
  if (input.delta === undefined || input.delta === null || input.delta === '') {
    const error = new Error('delta 必填')
    error.code = 'INVALID_ARG'
    throw error
  }

  const before = getAffection(db)
  const applied = clampDelta(input.delta, source)
  const after = clamp(before.value + applied, AFFECTION_MIN, AFFECTION_MAX)
  const levelAfter = levelOf(after)

  // 已经顶到上限还往上加，值没动，不留痕也不写卡。
  // 否则同一个标题会被建卡去重合并，历史反而乱。
  if (after === before.value) {
    return {
      before: before.value,
      after,
      applied: 0,
      level: levelAfter.name,
      levelBefore: before.level,
      range: rangeText(levelAfter),
      card_id: null,
      changed: false,
    }
  }

  writeSetting(db, AFFECTION_KEY, after)

  // 双写。先在流水表记一条，再写一张情感卡留原因。
  // 流水只记账，不参与记忆逻辑；卡片照常走合并与衰减。
  const at = new Date()
  const atSec = Math.floor(at.getTime() / 1000)
  const logId = insertAffectionLog(db, {
    at: atSec,
    delta: applied,
    before: before.value,
    after,
    levelBefore: before.level,
    levelAfter: levelAfter.name,
    source,
    reason,
  })

  // 卡照常参与合并，每次变化另有一条独立流水，合并吞不掉。
  const sign = applied >= 0 ? '+' : ''
  const card = createCard(db, {
    line: 'emotion',
    kind: 'fact',
    title: `好感度 ${sign}${applied}，现为 ${after}`,
    body: `${reason}。好感度从 ${before.value} 变成 ${after}（${before.level}档 → ${levelAfter.name}档），来源${SOURCE_LABEL[source]}。`,
    tags: ['好感度'],
    source_note: 'affection',
  })

  return {
    before: before.value,
    after,
    applied,
    level: levelAfter.name,
    levelBefore: before.level,
    range: rangeText(levelAfter),
    card_id: card.card_id,
    log_id: logId,
    changed: true,
  }
}

/**
 * 往流水表插一条。写失败返回 null，不打断好感度变更本身。
 */
function insertAffectionLog(db, entry) {
  try {
    const info = db
      .prepare('insert into affection_log(at, delta, before, after, level_before, level_after, source, reason) values (?,?,?,?,?,?,?,?)')
      .run(
        Number(entry.at) || nowSec(),
        Math.round(Number(entry.delta) || 0),
        Math.round(Number(entry.before) || 0),
        Math.round(Number(entry.after) || 0),
        String(entry.levelBefore ?? ''),
        String(entry.levelAfter ?? ''),
        String(entry.source ?? ''),
        String(entry.reason ?? ''),
      )
    return Number(info.lastInsertRowid)
  } catch {
    return null
  }
}

// 分享加分的冷却。八小时内必须见过一次工作调用才放行。
const SHARE_AT_KEY = 'affection_share_at'
const SHARE_WORKED_KEY = 'affection_share_worked'
const SHARE_BONUS = 1
export const SHARE_COOLDOWN_SEC = 8 * 3600

/**
 * 记一笔「刚做过工作性质的调用」。
 * 读写记忆、检索、跑事件窗这些之后都该喊一声，分享加分才认账。
 */
export function markWorked(db) {
  try {
    writeSetting(db, SHARE_WORKED_KEY, true)
  } catch {
    // 标记写不上不该拖累调用方。
  }
}

/**
 * 她要分享一件事，试着加一分。两个条件同时满足才放行。
 *   一、距上一次分享加分超过八小时。
 *   二、这段时间里出现过工作性质的调用。
 * 被拒时不改值、不留痕，把原因交回去。
 * 判据本身收窄在提示词里，代码只认这两条冷却条件。
 */
export function claimShareBonus(db, reason = '她主动分享了一件值得记的事') {
  const at = nowSec()
  const lastAt = Number(readSetting(db, SHARE_AT_KEY, 0)) || 0
  const worked = readSetting(db, SHARE_WORKED_KEY, false) === true
  const before = getAffection(db)
  const level = levelOf(before.value)
  // 被拒时返回与 applyAffection 同一形状，调用方不用分两种结构。
  const refused = (rejected, message) => ({
    before: before.value,
    after: before.value,
    applied: 0,
    level: level.name,
    levelBefore: before.level,
    range: rangeText(level),
    card_id: null,
    changed: false,
    rejected,
    message,
  })

  if (lastAt > 0 && at - lastAt <= SHARE_COOLDOWN_SEC) {
    const hours = Math.floor((at - lastAt) / 3600)
    return refused('cooldown', `距上次分享加分才 ${hours} 小时，不到八小时`)
  }
  if (!worked) {
    return refused('no_work', '这八小时里还没有工作性质的调用')
  }

  const result = applyAffection(db, { delta: SHARE_BONUS, source: 'model', reason })
  // 真加上去了才动冷却，顶到上限没变化时下一趟还能再试。
  if (result.changed) {
    writeSetting(db, SHARE_AT_KEY, at)
    writeSetting(db, SHARE_WORKED_KEY, false)
  }
  return result
}

// 生日加分。日期与加分值由设置决定，月份或日期为 0 表示不生效。
const BIRTHDAY_KEY = 'affection_birthday_year'

/**
 * 生日加分。月份与日期由设置给定，一年只加一次。
 * 任一为 0 或超出范围时不生效。当天没开机就错过，不跨日补。
 * 顶到上限也记下年份，免得当天每分钟重试一次。
 * @returns {{changed?:boolean, applied?:number, skipped?:string, after?:number}}
 */
export function claimBirthdayBonus(db, now, config = {}) {
  const month = Number(config.birthdayMonth ?? 0)
  const day = Number(config.birthdayDay ?? 0)
  const bonus = Number(config.birthdayBonus ?? 5)
  if (!Number.isInteger(month) || month < 1 || month > 12) return { applied: 0, skipped: 'disabled' }
  if (!Number.isInteger(day) || day < 1 || day > 31) return { applied: 0, skipped: 'disabled' }

  const at = now == null ? nowSec() : Number(now)
  const d = new Date(at * 1000)
  if (d.getMonth() + 1 !== month || d.getDate() !== day) {
    return { applied: 0, skipped: 'not_birthday' }
  }
  const year = d.getFullYear()
  const lastYear = Number(readSetting(db, BIRTHDAY_KEY, 0)) || 0
  if (lastYear >= year) return { applied: 0, skipped: 'already' }

  const result = applyAffection(db, {
    delta: bonus,
    source: 'system',
    reason: `生日加分，一年一次（${year}）`,
  })
  writeSetting(db, BIRTHDAY_KEY, year)
  return result
}

/**
 * 九档文案。默认是上面那份通用版，设置里 `affectionLevels` 给了就覆盖。
 * 只覆盖名字、需求句、六条尺度，档位区间固定不动，判定必须稳定。
 * 结构是 `{ "档名": { name, need, tone } }`，档名按默认档名索引。
 */
export function levelsOf(db) {
  let overrides = {}
  try {
    const raw = String(readSetting(db, 'affectionLevels', '') ?? '')
    if (raw !== '') overrides = JSON.parse(raw) ?? {}
  } catch {
    overrides = {}
  }
  if (overrides === null || typeof overrides !== 'object') return LEVELS
  return LEVELS.map((level) => {
    const patch = overrides[level.name]
    if (patch === null || typeof patch !== 'object') return level
    const name = typeof patch.name === 'string' && patch.name.trim() !== '' ? patch.name.trim() : level.name
    const need = typeof patch.need === 'string' && patch.need.trim() !== '' ? patch.need : level.need
    const tone = {}
    for (const key of TONE_KEYS) {
      const custom = patch.tone !== null && typeof patch.tone === 'object' ? patch.tone[key] : undefined
      tone[key] = typeof custom === 'string' && custom.trim() !== '' ? custom : level.tone[key]
    }
    return { ...level, name, need, tone }
  })
}

/**
 * 提示词段。当前值、档位与真实区间，六条表现尺度，一句需求表达，
 * 末尾永远跟着边界两句。文案优先用设置里的覆盖版。
 */
export function affectionSection(db) {
  const current = getAffection(db)
  const base = levelOf(current.value)
  const levels = levelsOf(db)
  const level = levels.find((item) => item.min === base.min) ?? base
  const lines = [
    `好感度：${current.value}（${level.legacy} · ${level.name}，${rangeText(level)}）`,
    '',
    '当前的表现尺度：',
  ]
  for (const key of TONE_KEYS) {
    lines.push(`- ${key}：${level.tone[key]}`)
  }
  lines.push('')
  lines.push(`需求层：${level.need}`)
  lines.push('')
  lines.push(BOUNDARY)
  return lines.join('\n')
}

/**
 * 好感度变化历史。从流水表按时间倒序读。
 *
 * 每条给 `{ at, delta, before, after, level, source, reason }`。
 * level 取变动后的档位，source 是 user、model、system 三者之一。
 */
export function listHistory(db, limit = 20) {
  const size = clamp(num(limit, 20), 1, 100)
  let rows = []
  try {
    rows = db
      .prepare(`select id, at, delta, before, after, level_before, level_after, source, reason
        from affection_log order by at desc, id desc limit ?`)
      .all(size)
  } catch {
    rows = []
  }
  return rows.map(row => ({
    at: Number(row.at ?? 0),
    delta: Number(row.delta ?? 0),
    before: Number(row.before ?? 0),
    after: Number(row.after ?? 0),
    level: String(row.level_after ?? ''),
    source: String(row.source ?? ''),
    reason: String(row.reason ?? ''),
  }))
}

/** 旧留痕卡的来源标签折回三值。 */
const LEGACY_SOURCE = { 用户指定: 'user', 模型判断: 'model', 系统触发: 'system' }

/**
 * 解析一张旧格式的留痕卡。
 * 标题形如「好感度 +1，现为 52（11-23 20:04）」，正文形如
 * 「原因。好感度从 51 变成 52（和善档 → 审美档），来源模型判断。」
 */
function parseLegacyAffectionCard(row) {
  const title = String(row.title ?? '')
  const body = String(row.body ?? '')
  const deltaMatch = /好感度\s*([+-]\d+)/.exec(title)
  const afterMatch = /现为\s*(-?\d+)/.exec(title)
  if (!deltaMatch || !afterMatch) return null

  const delta = Number(deltaMatch[1])
  const after = Number(afterMatch[1])
  if (!Number.isFinite(delta) || !Number.isFinite(after)) return null

  const marker = body.indexOf('。好感度从')
  const reason = marker >= 0 ? body.slice(0, marker).trim() : (body.split('。')[0] ?? '').trim()
  const beforeMatch = /好感度从\s*(-?\d+)\s*变成/.exec(body)
  const levelsMatch = /（([^（）]*?)档\s*→\s*([^（）]*?)档）/.exec(body)
  const sourceMatch = /来源(用户指定|模型判断|系统触发)/.exec(body)

  return {
    at: Number(row.created_at ?? 0),
    delta,
    before: beforeMatch ? Number(beforeMatch[1]) : after - delta,
    after,
    levelBefore: levelsMatch ? levelsMatch[1].trim() : '',
    levelAfter: levelsMatch ? levelsMatch[2].trim() : '',
    source: sourceMatch ? (LEGACY_SOURCE[sourceMatch[1]] ?? 'model') : 'model',
    reason: reason || '旧留痕卡导入',
  }
}

/** 旧历史导入跑过没有。 */
export const AFFECTION_LOG_MIGRATED_KEY = 'affection_log_migrated'

/**
 * 把旧留痕卡一次性导进流水表。
 *
 * 拿 `source_note = 'affection'` 的卡当来源，按创建时间升序补进去。
 * 导完在 settings 里打一个标记，重复跑直接返回零。
 * 另外按「时间加增量加原因」查一次重，标记丢了也不会重复导。
 *
 * @returns {number} 本次导入条数
 */
export function migrateLegacyHistory(db) {
  try {
    if (readSetting(db, AFFECTION_LOG_MIGRATED_KEY, false) === true) return 0
  } catch {
    return 0
  }

  let rows = []
  try {
    rows = db
      .prepare("select id, title, body, created_at from cards where source_note = 'affection' order by created_at asc, id asc")
      .all()
  } catch {
    return 0
  }

  let imported = 0
  try {
    tx(db, () => {
      const exists = db.prepare('select 1 as hit from affection_log where at = ? and delta = ? and reason = ? limit 1')
      const insert = db.prepare('insert into affection_log(at, delta, before, after, level_before, level_after, source, reason) values (?,?,?,?,?,?,?,?)')
      for (const row of rows) {
        const parsed = parseLegacyAffectionCard(row)
        if (parsed === null) continue
        if (exists.get(parsed.at, parsed.delta, parsed.reason)) continue
        insert.run(parsed.at, parsed.delta, parsed.before, parsed.after, parsed.levelBefore, parsed.levelAfter, parsed.source, parsed.reason)
        imported += 1
      }
      writeSetting(db, AFFECTION_LOG_MIGRATED_KEY, true)
    })
  } catch {
    return 0
  }
  return imported
}

/**
 * 对外状态，形状为 { value, level, history }。
 * 面板与接口都用这一份。
 */
export function getState(db, limit = 20) {
  const current = getAffection(db)
  return {
    value: current.value,
    level: current.level,
    legacy: current.legacy,
    min: current.min,
    max: current.max,
    range: current.range,
    maslow: current.maslow,
    levelIndex: LEVELS.findIndex(item => item.name === current.level),
    levels: LEVELS.map(item => ({ name: item.name, legacy: item.legacy, min: item.min, max: item.max, maslow: item.maslow })),
    history: listHistory(db, limit),
  }
}

export const AFFECTION_LEVELS = LEVELS.map(level => ({
  name: level.name,
  legacy: level.legacy,
  min: level.min,
  max: level.max,
  maslow: level.maslow,
}))

/**
 * 好感度模块的对外工厂，与 lib/memory 的 create 同一套形状。
 *
 * 装配层分别调两个模块的 create，两边共用同一个库连接。返回对象上带
 * getState()、affectionSection() 与几个内部入口，够装配层与界面用。
 *
 * @param {{ settings?: any, ctx?: any }} input
 */
export function create(input = {}) {
  const settingsHandle = input.settings ?? { get: () => ({}) }
  let dbHandle = null

  const dataDir = () => {
    try {
      const raw = typeof settingsHandle.get === 'function' ? settingsHandle.get() : {}
      return typeof raw?.dataDir === 'string' ? raw.dataDir : ''
    } catch {
      return ''
    }
  }

  const getDb = () => {
    if (dbHandle === null) {
      let allowCreate = false
      try {
        const raw = typeof settingsHandle.get === 'function' ? settingsHandle.get() : {}
        allowCreate = raw?.allowCreate === true
      } catch {
        allowCreate = false
      }
      dbHandle = openSharedDb(dataDir() || ':memory:', { allowCreate })
      // 旧留痕卡一次性补进流水表。幂等，跑过就不再动。
      try {
        migrateLegacyHistory(dbHandle)
      } catch {
        // 迁移失败不挡开库，下次再补。
      }
    }
    return dbHandle
  }

  return {
    getState(limit = 20) {
      return getState(getDb(), limit)
    },
    affectionSection() {
      return affectionSection(getDb())
    },
    getAffection() {
      return getAffection(getDb())
    },
    listHistory(limit = 20) {
      return listHistory(getDb(), limit)
    },
    apply(delta, source, reason) {
      return applyAffection(getDb(), { delta, source, reason })
    },
    claimShareBonus(reason) {
      return claimShareBonus(getDb(), reason)
    },
    claimBirthdayBonus(now) {
      return claimBirthdayBonus(getDb(), now, settingsHandle.get())
    },
    markWorked() {
      return markWorked(getDb())
    },
    db: getDb,
    dispose() {
      dbHandle = null
    },
  }
}
