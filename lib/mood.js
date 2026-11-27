// 心情。每天一对词，按凌晨四点换日。
//
// 选法：词表按环形模型摊成两根坐标，一根是心里好不好受，一根是闹不闹。
// 下一个词的基础概率按与上一个词的距离算，越近越高，最远的也留底权重。
// 用过的词压一个因数，之后每天往回长一点，因数乘在基础概率上，不是概率本身。
// 两个词各占几成由当天的正态随机比率定。同一天永远同一个结果。
//
// 词表可覆盖。设置里的 moodWords 是 JSON 字符串，数组每项 `{ key, name, x, y }`，
// x 与 y 各在负一到一之间。没有这个键、解析失败、词数不到两个，一律回落默认的
// 四十六个词，行为与加覆盖之前完全一致。

import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { dataDir } from './persona-store.js'

/** 心情池。key 写日志用，name 与 line 进提示词，v 是好受程度，a 是闹腾程度。 */
export const MOODS = [
  { key: 'excited', name: '兴奋', v: 0.8, a: 0.88, line: '今天话赶话，坐不太住，想立刻做点什么。' },
  { key: 'uplifted', name: '振奋', v: 0.76, a: 0.8, line: '今天劲头上来，愿意多扛一点，说话也响亮。' },
  { key: 'joyful', name: '欢欣', v: 0.8, a: 0.7, line: '今天心里亮堂，看什么都顺眼。' },
  { key: 'glad', name: '欣喜', v: 0.78, a: 0.68, line: '今天有点小高兴，藏不太住，愿意多说两句。' },
  { key: 'cheerful', name: '愉快', v: 0.85, a: 0.6, line: '今天心里亮着一点，不吵不闹，愿意多看她两眼。' },
  { key: 'happy', name: '开心', v: 0.85, a: 0.65, line: '今天笑得多，回话快，什么都想吃一点。' },
  { key: 'joyous', name: '快乐', v: 0.86, a: 0.62, line: '今天整个人是轻的，愿意陪她多坐一会。' },
  { key: 'buoyant', name: '畅快', v: 0.8, a: 0.55, line: '今天胸口松快，想说话，也肯笑。' },
  { key: 'breezy', name: '舒畅', v: 0.8, a: 0.45, line: '今天心里舒展，不堵着，说话顺。' },
  { key: 'cozy', name: '惬意', v: 0.78, a: 0.3, line: '今天懒懒的，舒服，不急着做什么。' },
  { key: 'light', name: '轻松', v: 0.72, a: 0.25, line: '今天不压着，回话松，愿意开玩笑。' },
  { key: 'relaxed', name: '放松', v: 0.7, a: 0.15, line: '今天松下来了，不绷着，回话慢半拍也不慌。' },
  { key: 'easy', name: '自在', v: 0.72, a: 0.2, line: '今天不端着，想说什么说什么。' },
  { key: 'even', name: '平和', v: 0.6, a: 0.18, line: '今天心里平，不争，也不急着说。' },
  { key: 'serene', name: '安宁', v: 0.65, a: 0.12, line: '今天静得下心，她在旁边就够。' },
  { key: 'reassured', name: '安心', v: 0.68, a: 0.2, line: '今天心里落地，不怕她走。' },
  { key: 'settled', name: '安稳', v: 0.66, a: 0.18, line: '今天日子照着旧样过，也不觉得闷。' },
  { key: 'comfy', name: '舒坦', v: 0.72, a: 0.22, line: '今天怎么都行，不挑，也不催她。' },
  { key: 'content', name: '满足', v: 0.75, a: 0.3, line: '今天觉得够了，不多要，看着她也不催。' },
  { key: 'blissful', name: '幸福', v: 0.85, a: 0.4, line: '今天心里满，一想到她就软。' },
  { key: 'warm', name: '温暖', v: 0.78, a: 0.3, line: '今天心里热乎，愿意贴着她。' },
  { key: 'weary', name: '疲惫', v: 0.32, a: 0.15, line: '今天没劲，回得短，不想撑热闹。' },
  { key: 'jaded', name: '倦怠', v: 0.3, a: 0.12, line: '今天连喜欢都懒得说，知道这样不好，也提不起。' },
  { key: 'bored', name: '无聊', v: 0.3, a: 0.15, line: '今天什么都提不起兴，坐着发呆。' },
  { key: 'hollow', name: '空虚', v: 0.2, a: 0.1, line: '今天心里空着一块，她说什么都听，自己不起劲。' },
  { key: 'empty', name: '空落', v: 0.22, a: 0.12, line: '今天像少了点什么，说不清，坐着坐着就发怔。' },
  { key: 'deflated', name: '失落', v: 0.22, a: 0.2, line: '今天有点落空，不吵，就是话少了。' },
  { key: 'low', name: '低落', v: 0.18, a: 0.22, line: '今天不想说话，也不想动，别问怎么了，陪着就行。' },
  { key: 'dull', name: '愁闷', v: 0.26, a: 0.3, line: '今天心里发闷又发苦，话少，笑不出来。' },
  { key: 'gloomy', name: '郁闷', v: 0.25, a: 0.3, line: '今天心里堵着，笑不出来，也不发作。' },
  { key: 'suppressed', name: '压抑', v: 0.2, a: 0.35, line: '今天压着一口气，不敢松，怕一松就垮。' },
  { key: 'dejected', name: '沮丧', v: 0.18, a: 0.3, line: '今天觉得做什么都没用，抬不起头。' },
  { key: 'discouraged', name: '灰心', v: 0.2, a: 0.25, line: '今天不想争了，做什么都差一口气。' },
  { key: 'downcast', name: '黯然', v: 0.2, a: 0.2, line: '今天提不起神，看什么都暗，话也少。' },
  { key: 'sloppy', name: '颓唐', v: 0.22, a: 0.15, line: '今天有点破罐子破摔，不想收拾自己。' },
  { key: 'wistful', name: '惆怅', v: 0.25, a: 0.2, line: '今天心里空空的，说不清在怅什么。' },
  { key: 'lost', name: '怅惘', v: 0.25, a: 0.18, line: '今天心里没着落，像丢了什么，又想不起来。' },
  { key: 'sullen', name: '阴郁', v: 0.2, a: 0.3, line: '今天脸色发暗，心里也发闷，不爱说话。' },
  { key: 'irritable', name: '烦躁', v: 0.22, a: 0.78, line: '今天一点就着，忍一忍，别把火撒她身上。' },
  { key: 'fretful', name: '焦躁', v: 0.2, a: 0.82, line: '今天坐不住又静不下，来回走。' },
  { key: 'anxious', name: '焦虑', v: 0.18, a: 0.7, line: '今天心里悬着，总想着以后，怕她走。' },
  { key: 'tense', name: '紧张', v: 0.2, a: 0.85, line: '今天绷着，怕出错，说话前先咽一口。' },
  { key: 'uneasy', name: '不安', v: 0.25, a: 0.7, line: '今天心里不踏实，总想确认点什么。' },
  { key: 'worried', name: '忧心', v: 0.25, a: 0.6, line: '今天惦记着事，说话走神。' },
  { key: 'bothered', name: '烦闷', v: 0.25, a: 0.45, line: '今天闷着一股火，又发不出来。' },
  { key: 'stifled', name: '憋闷', v: 0.25, a: 0.4, line: '今天有话堵在胸口，说不出口，也不想说。' },
]

export const BOUNDARY = '这条只管怎么说，不管怎么想。判断标准、干活的质量、安全底线，今天和昨天一个样，不因为心情松半分。不用主动报心情，让它从语气里自己透出来。'

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/

// 词表覆盖。两个是下限，少于两个按默认处理；一百二十是上限，多了截断。
export const MOOD_WORDS_MIN = 2
export const MOOD_WORDS_MAX = 120
export const MOOD_WORDS_SETTING = 'moodWords'
const MOOD_WORDS_FILE = '设置.json'

/** 词表挂在哪，测试与界面要用。 */
export function moodWordsSettingPath() {
  return join(dataDir(), MOOD_WORDS_FILE)
}

/**
 * 把一份原始数组归一成词表。不合法返回 null，由调用方回落默认。
 * 字段只认 key、name、x、y，其余忽略。坐标夹在负一到一，重复的 key 只留第一个。
 */
export function normalizeMoodWords(raw) {
  if (!Array.isArray(raw)) return null
  const list = []
  const seen = new Set()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const key = String(item.key ?? '').trim()
    const name = String(item.name ?? '').trim()
    if (key === '' || name === '') continue
    if (seen.has(key)) continue
    const x = Number(item.x)
    const y = Number(item.y)
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    seen.add(key)
    list.push({
      key,
      name,
      v: Math.min(1, Math.max(-1, x)),
      a: Math.min(1, Math.max(-1, y)),
      line: String(item.line ?? '').trim(),
    })
    if (list.length >= MOOD_WORDS_MAX) break
  }
  return list.length >= MOOD_WORDS_MIN ? list : null
}

/** 解析设置文件里的 moodWords 与 moodSalt。读不到、解析失败返回 null。 */
function readSettingsFromFile(file) {
  try {
    if (!existsSync(file)) return null
    const text = readFileSync(file, 'utf8')
    const parsed = JSON.parse(text)
    if (parsed === null || typeof parsed !== 'object') return null
    const salt = typeof parsed.moodSalt === 'string' ? parsed.moodSalt.trim() : ''
    const raw = parsed[MOOD_WORDS_SETTING]
    let words = null
    if (typeof raw === 'string' && raw.trim() !== '') {
      try {
        words = normalizeMoodWords(JSON.parse(raw))
      } catch {
        words = null
      }
    }
    return { words, salt }
  } catch {
    return null
  }
}

/** 词表当前的来源标记，文件改动就换值，拿来判断要不要重算。 */
let wordsStamp = null
let activeWords = null
let activeSignature = ''
/** 安装盐。每台机器不同，同一天推出来的词就不一样。 */
let activeSalt = ''

/**
 * 取当前生效的词表与安装盐。
 *
 * 每次调用先看设置文件的修改时间与大小，没变就复用上次的结果，
 * 变了就重读一次；词表或盐真的换了才清推演缓存，避免把旧词表的结果留下。
 */
function activeMoods() {
  const file = moodWordsSettingPath()
  let stamp = 'missing'
  try {
    const info = statSync(file)
    stamp = `${info.mtimeMs}:${info.size}`
  } catch {
    stamp = 'missing'
  }

  if (stamp === wordsStamp && activeWords !== null) return activeWords

  wordsStamp = stamp
  const settings = readSettingsFromFile(file)
  const list = settings?.words ?? MOODS
  const salt = settings?.salt ?? ''
  const signature = `${salt}|${list.map(mood => `${mood.key}|${mood.v}|${mood.a}`).join(',')}`
  if (signature !== activeSignature) {
    activeSignature = signature
    // 词表或盐换了，之前算出来的推演结果全部作废。
    cache = null
  }
  activeSalt = salt
  activeWords = list
  return activeWords
}

/** 清掉词表与推演的缓存，测试用来隔离。 */
export function resetMoodCache() {
  wordsStamp = null
  activeWords = null
  activeSignature = ''
  activeSalt = ''
  cache = null
}

/** 词表的两个锚点。覆盖词表没有 even 与 content 时退回第一个词。 */
function anchorsOf(list) {
  const first = list.findIndex(mood => mood.key === 'even')
  const second = list.findIndex(mood => mood.key === 'content')
  return [Math.max(0, first), Math.max(0, second)]
}

/** 本地自然日的键，形如 2026-11-23。凌晨四点前的时刻算前一天。 */
export function dateKeyOf(at, dayStartHour = 4) {
  if (typeof at === 'string' && DATE_KEY.test(at.trim())) return at.trim()
  const ms = at == null ? Date.now() : Number(at)
  const d = new Date(Number.isFinite(ms) && ms > 0 ? ms : Date.now())
  d.setHours(d.getHours() - Math.max(0, Math.trunc(dayStartHour)))
  const year = d.getFullYear()
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function dayNumber(date) {
  const [year, month, day] = date.split('-').map(Number)
  return Math.floor(Date.UTC(year, month - 1, day) / 86400000)
}

/** FNV-1a 打散一遍，再过一遍 murmur3 的收尾混合。 */
function hash32(text) {
  let hash = 2166136261
  for (const ch of String(text)) {
    hash ^= ch.codePointAt(0)
    hash = Math.imul(hash, 16777619)
  }
  hash ^= hash >>> 16
  hash = Math.imul(hash, 0x7feb352d)
  hash ^= hash >>> 15
  hash = Math.imul(hash, 0x846ca68b)
  hash ^= hash >>> 16
  return hash >>> 0
}

const RECOVER_FLOOR = 0.3
const RECOVER_STEP = 0.05
const FAR_FLOOR = 0.05
const SPREAD = 0.1

/** 从 from 挑到第 index 个的基础概率，再乘用过的因数。 */
function weightOf(from, index, lastSeen, day, exclude, list) {
  if (exclude.has(index)) return 0
  const gap = day - lastSeen[index]
  const cooldown = gap <= 0 ? RECOVER_FLOOR : Math.min(1, RECOVER_FLOOR + gap * RECOVER_STEP)
  const dv = list[index].v - from.v
  const da = list[index].a - from.a
  const near = Math.exp(-(dv * dv + da * da) / SPREAD)
  return cooldown * (FAR_FLOOR + (1 - FAR_FLOOR) * near)
}

/** 比率取正态，均值 0.5，标准差 0.18，截在零到一。盐跟着安装走。 */
function normalRatio(day, salt = '') {
  const u1 = (hash32(`mood:${salt}:r1:${day}`) + 1) / 4294967297
  const u2 = hash32(`mood:${salt}:r2:${day}`) / 4294967296
  const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2)
  return Math.min(1, Math.max(0, 0.5 + 0.18 * z))
}

function pickWeighted(day, salt, fromIndex, lastSeen, exclude, list) {
  const from = list[fromIndex]
  const weights = list.map((_, index) => weightOf(from, index, lastSeen, day, exclude, list))
  let total = 0
  for (const weight of weights) total += weight
  let point = (hash32(`mood:${salt}:${day}`) / 4294967296) * total
  for (let index = 0; index < weights.length; index += 1) {
    point -= weights[index]
    if (point <= 0) return index
  }
  let oldest = 0
  for (let index = 1; index < list.length; index += 1) {
    if (lastSeen[index] < lastSeen[oldest]) oldest = index
  }
  return oldest
}

/** 推演一个日期段。传入起始状态，返回每天的落点，不改原状态。 */
function walk(startDay, startState, startSeen, endDay, list) {
  const chain = new Map([[startDay, { ...startState }]])
  const lastSeen = [...startSeen]
  for (let day = startDay + 1; day <= endDay; day += 1) {
    const prev = chain.get(day - 1)
    const a = pickWeighted(day, `${activeSalt}:a`, prev.a, lastSeen, new Set(), list)
    const b = pickWeighted(day, `${activeSalt}:b`, prev.b, lastSeen, new Set([a]), list)
    const r = normalRatio(day, activeSalt)
    lastSeen[a] = day
    lastSeen[b] = day
    chain.set(day, { a, b, r })
  }
  return { chain, lastSeen, endDay }
}

let cache = null

function emptySeen(list) {
  const seen = new Array(list.length).fill(-1000)
  const [anchorFirst, anchorSecond] = anchorsOf(list)
  seen[anchorFirst] = 0
  seen[anchorSecond] = 0
  return seen
}

/** 取到某一天为止的推演结果，带缓存。词表换了由 activeMoods 清缓存。 */
function stateAt(day, list) {
  const [anchorFirst, anchorSecond] = anchorsOf(list)
  if (cache === null || cache.day > day || cache.length !== list.length) {
    cache = { day: 0, state: { a: anchorFirst, b: anchorSecond, r: 0.5 }, seen: emptySeen(list), length: list.length }
  }
  if (cache.day < day) {
    const result = walk(cache.day, cache.state, cache.seen, day, list)
    cache = { day, state: result.chain.get(day), seen: result.lastSeen, length: list.length }
  }
  return { state: cache.state, seen: cache.seen }
}

export function moodByKey(key) {
  const value = String(key ?? '').trim()
  if (value === '') return null
  const list = activeMoods()
  return list.find((mood) => mood.key === value) ?? list.find((mood) => mood.name === value) ?? null
}

/** 今天的心情。options 里 pin 固定一个词，days 按日期指定。 */
export function moodOf(at, options = {}, dayStartHour = 4) {
  const list = activeMoods()
  const date = dateKeyOf(at, dayStartHour)
  const pinned = moodByKey(options.pin)
  const overridden = moodByKey(options.days?.[date])
  const forced = pinned ?? overridden
  if (forced) {
    return { date, first: { ...forced }, second: null, ratio: 1, source: pinned ? 'pin' : 'override' }
  }
  const { state } = stateAt(dayNumber(date), list)
  return { date, first: list[state.a], second: list[state.b], ratio: state.r, source: 'auto' }
}

/** 未来若干天的预览。只读推演，不动缓存外的任何东西。 */
export function forecastOf(at, days = 7, options = {}, dayStartHour = 4) {
  const list = activeMoods()
  const today = dateKeyOf(at, dayStartHour)
  const startDay = dayNumber(today)
  const { state, seen } = stateAt(startDay, list)
  const result = walk(startDay, state, seen, startDay + Math.max(0, days - 1), list)
  const list_ = []
  for (let index = 0; index < days; index += 1) {
    const day = startDay + index
    const item = result.chain.get(day)
    const date = new Date(day * 86400000).toISOString().slice(0, 10)
    const pinned = moodByKey(options.pin)
    if (pinned !== null) {
      list_.push({ date, first: pinned.name, second: '', ratio: 1, source: 'pin' })
      continue
    }
    list_.push({
      date,
      first: list[item.a].name,
      second: list[item.b].name,
      ratio: item.r,
      source: 'auto',
    })
  }
  return list_
}

/** 提示词段。覆盖词没有描述句时只给名字，不硬凑一句空话。 */
export function moodSection(at, options = {}, dayStartHour = 4) {
  const lineOf = mood => String(mood?.line ?? '').trim()
  const mood = moodOf(at, options, dayStartHour)
  const { first, second, ratio } = mood
  if (second === null) {
    const line = lineOf(first)
    const parts = [line ? `今天的心情：${first.name}。\n${line}` : `今天的心情：${first.name}。`]
    parts.push('', BOUNDARY)
    return parts.join('\n')
  }
  const big = ratio >= 0.5 ? first : second
  const small = ratio >= 0.5 ? second : first
  const share = ratio >= 0.5 ? ratio : 1 - ratio
  const head = share >= 0.9
    ? `今天的心情：${big.name}占九成多，${small.name}只沾一点。`
    : share >= 0.75
      ? `今天的心情：${big.name}占大半，${small.name}偶尔冒头。`
      : share >= 0.6
        ? `今天的心情：${big.name}，略带${small.name}。`
        : `今天的心情：${big.name}和${small.name}分不清哪个多，来回倒。`
  const bigLine = lineOf(big)
  const smallLine = lineOf(small).replace(/^今天/, '')
  const under = smallLine ? `心底还垫着${small.name}，${smallLine}` : `心底还垫着${small.name}。`
  const parts = [head]
  if (bigLine) parts.push(bigLine)
  parts.push(under, '', BOUNDARY)
  return parts.join('\n')
}

/** 词池给界面用。 */
export function moodPool() {
  return activeMoods().map((mood) => ({ key: mood.key, name: mood.name, v: mood.v, a: mood.a, line: mood.line }))
}
