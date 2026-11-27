/**
 * 做一场梦。种子取当前心情词与最近一条日记，算出的随机数直接当字用：
 * 十六位随机数映射到汉字区，硬拼成段。没有词表，没有语料，词义全靠读的人自己认。
 *
 * 只生成、只存档，不影响心情、记忆、好感。跑法：
 *   node 归藏/scripts/dream.mjs            做一场
 *   node 归藏/scripts/dream.mjs --print    只打出来，不写文件
 *   node 归藏/scripts/dream.mjs --seed 123 指定种子，同一场梦可复现
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { moodOf } from '../lib/mood.js'
import { diaryRoot, diaryTree, readMonth } from '../lib/diary.js'

const WANT_PRINT_ONLY = process.argv.includes('--print')
const SEED_ARG = process.argv.indexOf('--seed')
const FIXED_SEED = SEED_ARG > 0 ? Number(process.argv[SEED_ARG + 1]) : null
const DAY_KEY = new Date().toISOString().slice(0, 10)

/** 段内停顿，只放标点。 */
const STOPS = ['，', '，', '。', '；', '……', '，', '、']

function dshHome() {
  return process.env.DSH_HOME && process.env.DSH_HOME.trim() !== ''
    ? process.env.DSH_HOME.trim()
    : path.join(os.homedir(), '.dsh')
}

/** 三十二位整数哈希，FNV 变形。 */
function hash(text) {
  let h = 2166136261
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/** xorshift32，同种子出同序列。 */
function makeRandom(seed) {
  let x = seed === 0 ? 0x9e3779b9 : seed
  return () => {
    x ^= x << 13
    x >>>= 0
    x ^= x >>> 17
    x ^= x << 5
    x >>>= 0
    return x / 4294967296
  }
}

function pick(random, list) {
  return list[Math.floor(random() * list.length)]
}

/** 一个随机汉字。取国标一级汉字区，十六到五十五区，三千七百五十五个常用字。 */
const GBK = new TextDecoder('gbk')
function hanzi(random) {
  const zone = 16 + Math.floor(random() * 40)
  const position = 1 + Math.floor(random() * 94)
  return GBK.decode(Buffer.from([zone + 0xa0, position + 0xa0]))
}

/** 心情覆盖文件，跟插件读同一份。 */
function moodOverride() {
  try {
    const file = path.join(dshHome(), 'storages', 'dsh-guizang', '心情覆盖.json')
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    return raw && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

/** 最近一条日记，只当种子用。 */
function latestDiarySnippet() {
  try {
    const tree = diaryTree()
    const groups = Array.isArray(tree) ? tree : (Array.isArray(tree?.groups) ? tree.groups : [])
    const months = []
    for (const group of groups) {
      for (const month of Array.isArray(group.months) ? group.months : []) {
        months.push({ who: group.who, ym: String(month.ym) })
      }
    }
    months.sort((a, b) => (a.ym < b.ym ? 1 : -1))
    if (months.length === 0) return ''
    const entries = readMonth(months[0].who, months[0].ym)
    const list = Array.isArray(entries) ? entries : []
    const last = list[list.length - 1]
    return String(last?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)
  } catch {
    return ''
  }
}

/**
 * 一场梦。全是随机汉字，只按停顿切开。
 * 每段三到六个「词」，每个词二到四字，都是硬拼的。
 */
function makeDreamText(random) {
  const rounds = 4 + Math.floor(random() * 3)
  const lines = []
  for (let i = 0; i < rounds; i += 1) {
    const count = 3 + Math.floor(random() * 4)
    const words = []
    for (let j = 0; j < count; j += 1) {
      const length = 2 + Math.floor(random() * 3)
      let word = ''
      for (let k = 0; k < length; k += 1) word += hanzi(random)
      words.push(word)
    }
    lines.push(words.join(pick(random, STOPS)))
  }
  return lines.join('\n\n')
}

/** 梦里认得的词。从乱码里挑几段，当它们有意义。 */
function strangeWords(random) {
  const out = []
  const count = 2 + Math.floor(random() * 2)
  for (let i = 0; i < count; i += 1) {
    let word = ''
    const length = 2 + Math.floor(random() * 2)
    for (let k = 0; k < length; k += 1) word += hanzi(random)
    out.push(word)
  }
  return out
}

function dream() {
  const now = new Date()
  const mood = moodOf(now.getTime(), { days: moodOverride().days ?? {} })
  const first = String(mood?.first?.name ?? '平静')
  const second = String(mood?.second?.name ?? '')
  const moodWord = second === '' ? first : `${first}·${second}`
  const snippet = latestDiarySnippet()

  const seed = FIXED_SEED !== null && Number.isFinite(FIXED_SEED)
    ? FIXED_SEED
    : hash(`${moodWord}|${snippet}|${DAY_KEY}`)
  const random = makeRandom(seed)

  const words = strangeWords(random)
  return {
    at: now,
    moodWord,
    seed,
    words,
    text: makeDreamText(random),
  }
}

function save(result) {
  const file = path.join(diaryRoot(), '梦', `${DAY_KEY}.md`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const head = `---\n种子: ${result.seed}\n心情: ${result.moodWord}\n条目: ${DAY_KEY}\n---\n\n`
  const tail = `\n\n梦里认得的词：${result.words.join('、')}`
  fs.writeFileSync(file, `${head}${result.text}${tail}\n`, 'utf8')
  return file
}

const result = dream()
console.log(`种子 ${result.seed}｜心情 ${result.moodWord}`)
console.log('')
console.log(result.text)
console.log('')
console.log(`梦里认得的词：${result.words.join('、')}`)
if (!WANT_PRINT_ONLY) {
  console.log('')
  console.log(`存到 ${save(result)}`)
}
