/**
 * 归藏分词。
 *
 * 两套口径。
 *   文档侧：中日韩逐字出 unigram，相邻两字出 bigram，ASCII 连续段出整词。
 *   查询侧：连续中文两字以上只取 bigram，孤立的单字取 unigram，ASCII 出前缀词。
 *
 * 两字中文能命中，才不用 trigram 那种三字才生效的分词器。
 * 规则改动只许改这里，索引与查询两侧必须用同一份字表。
 */

// 中日韩字符区间：CJK 统一表意文字、日文假名、韩文音节。
const CJK_RANGES = [
  [0x3400, 0x9fff],
  [0x3040, 0x30ff],
  [0xac00, 0xd7af],
]

// ASCII 字母、数字、下划线连续段算一个整词。
const ASCII_WORD = /[A-Za-z0-9_]/

/** 码位是否落在中日韩区间。 */
function isCjk(codePoint) {
  for (const [start, end] of CJK_RANGES) {
    if (codePoint >= start && codePoint <= end) return true
  }
  return false
}

/**
 * 文档侧切词，产出进 cards_fts 的 tokens 列。
 *
 * 词项按出现顺序排列，重复不合并。FTS5 索引里同一个词出现多次只是多占几个位置，
 * 语义不变；要压缩体积由调用方决定是否去重。
 *
 * @param {string} text 待切文本
 * @param {'all' | 'title'} [scope] 口径。all 全量（默认），title 只要 bigram，
 *   供 unigramScope 设为 title 时的正文使用，标题与标签仍按默认口径切。
 * @returns {string[]}
 */
export function docTokens(text, scope = 'all') {
  if (typeof text !== 'string' || text === '') return []
  const withUnigram = scope !== 'title'
  const tokens = []
  let ascii = ''
  let previous = ''

  for (const ch of text) {
    if (isCjk(ch.codePointAt(0))) {
      if (ascii !== '') {
        tokens.push(ascii)
        ascii = ''
      }
      if (withUnigram) tokens.push(ch)
      if (previous !== '') tokens.push(previous + ch)
      previous = ch
    } else if (ASCII_WORD.test(ch)) {
      previous = ''
      ascii += ch
    } else {
      previous = ''
      if (ascii !== '') {
        tokens.push(ascii)
        ascii = ''
      }
    }
  }

  if (ascii !== '') tokens.push(ascii)
  return tokens
}

/** 标签归一成空格分隔的文本，数组、JSON 串、普通串都认。 */
function tagText(tags) {
  if (Array.isArray(tags)) return tags.map(String).join(' ')
  if (typeof tags !== 'string') return ''
  const text = tags.trim()
  if (text === '') return ''
  try {
    const parsed = JSON.parse(text)
    if (Array.isArray(parsed)) return parsed.map(String).join(' ')
    if (typeof parsed === 'string') return parsed
  } catch {
    // 不是 JSON 就当普通文本切。
  }
  return text
}

/**
 * 卡片级 tokens 串，写索引与重建索引共用同一份实现。
 *
 * 标题与标签按 all 口径切，正文按 unigramScope 决定 all 还是 title；
 * 三段合并后按出现顺序去重，返回空格分隔串。
 *
 * @param {{ title?: string, body?: string, tags?: string[] | string }} card
 * @param {'all' | 'title'} [unigramScope] 默认 all
 * @returns {string}
 */
export function cardTokensOf(card, unigramScope = 'all') {
  const bodyScope = unigramScope === 'title' ? 'title' : 'all'
  const parts = [
    ...docTokens(String(card?.title ?? ''), 'all'),
    ...docTokens(tagText(card?.tags), 'all'),
    ...docTokens(String(card?.body ?? ''), bodyScope),
  ]
  const seen = new Set()
  const tokens = []
  for (const token of parts) {
    if (token === '' || seen.has(token)) continue
    seen.add(token)
    tokens.push(token)
  }
  return tokens.join(' ')
}

/**
 * 查询侧切词，产出 FTS5 MATCH 用的词项。
 *
 * 连续中文两字以上只取 bigram，孤立的单字取 unigram，ASCII 词带尾星号走前缀索引。
 * 全部词项为空时返回空数组，调用方据此直接返回空结果，不降级成全表扫描。
 *
 * @param {string} query 用户查询
 * @returns {string[]}
 */
export function queryTerms(query) {
  if (typeof query !== 'string' || query === '') return []
  const terms = []
  const seen = new Set()
  const push = (term) => {
    if (seen.has(term)) return
    seen.add(term)
    terms.push(term)
  }

  let run = []
  let ascii = ''
  const flushRun = () => {
    if (run.length === 1) push(run[0])
    else {
      for (let i = 0; i + 1 < run.length; i += 1) push(run[i] + run[i + 1])
    }
    run = []
  }
  const flushAscii = () => {
    if (ascii !== '') {
      push(ascii + '*')
      ascii = ''
    }
  }

  for (const ch of query) {
    if (isCjk(ch.codePointAt(0))) {
      flushAscii()
      run.push(ch)
    } else if (ASCII_WORD.test(ch)) {
      flushRun()
      ascii += ch
    } else {
      flushRun()
      flushAscii()
    }
  }
  flushRun()
  flushAscii()
  return terms
}

/**
 * 把词项拼成已转义的 FTS5 MATCH 串，词项之间用 AND。
 *
 * 每个词项包成双引号字符串，内部双引号翻倍转义，避免查询里的符号被当成
 * FTS5 语法。末尾星号保留在引号外，前缀查询仍然生效。
 *
 * @param {string[]} terms
 * @returns {string} 空数组返回空串
 */
export function matchExpression(terms) {
  if (!Array.isArray(terms) || terms.length === 0) return ''
  const parts = []
  for (const raw of terms) {
    if (typeof raw !== 'string') continue
    let term = raw.trim()
    if (term === '') continue
    const prefix = term.endsWith('*')
    if (prefix) term = term.slice(0, -1)
    if (term === '') continue
    const quoted = `"${term.replace(/"/g, '""')}"`
    parts.push(prefix ? `${quoted}*` : quoted)
  }
  return parts.join(' AND ')
}

/**
 * 从正文取摘要，缺省前 160 字。
 *
 * 换行与连续空白压成单个空格，避免摘要里出现空洞的换行。按码位截断，
 * 不把代理对切一半。截断不补省略号，长度不会超过 max。
 *
 * @param {string} body
 * @param {number} [max] 最多保留的字符数，默认 160
 * @returns {string}
 */
export function summaryOf(body, max = 160) {
  if (typeof body !== 'string') return ''
  const limit = Number.isFinite(max) ? Math.floor(max) : 160
  if (limit <= 0) return ''
  const flat = body.replace(/\s+/g, ' ').trim()
  const chars = Array.from(flat)
  if (chars.length <= limit) return flat
  return chars.slice(0, limit).join('').trimEnd()
}

/**
 * 把一段文本切成可遮掩的片段，中文两字一组，末尾单字单独一组，ASCII 整词一组，
 * 标点与空白各自单独一组但不会成为遮掩目标。
 *
 * @param {string} text
 * @returns {{ piece: string, word: boolean }[]}
 */
export function maskSegments(text) {
  const source = String(text ?? '')
  const out = []
  let run = []
  let ascii = ''
  const flushRun = () => {
    if (run.length === 1) out.push({ piece: run[0], word: true })
    else {
      for (let i = 0; i + 1 < run.length; i += 2) {
        out.push({ piece: run[i] + (run[i + 1] ?? ''), word: true })
      }
    }
    run = []
  }
  const flushAscii = () => {
    if (ascii !== '') {
      out.push({ piece: ascii, word: true })
      ascii = ''
    }
  }
  for (const ch of source) {
    if (isCjk(ch.codePointAt(0))) {
      flushAscii()
      run.push(ch)
    } else if (ASCII_WORD.test(ch)) {
      flushRun()
      ascii += ch
    } else {
      flushRun()
      flushAscii()
      out.push({ piece: ch, word: false })
    }
  }
  flushRun()
  flushAscii()
  return out
}
