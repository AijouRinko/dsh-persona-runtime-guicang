/**
 * 向量检索的配置与传输层。
 *
 * 默认关闭。`embeddingProvider` 为 `none` 或模型名为空时，整条链路不生效，
 * 检索与写入都走原本的纯词法路径，行为与加这一层之前完全一致。
 *
 * 打开之后走 Ollama 的 /api/embed 接口。写入时把标题与正文算成向量存进
 * `cards.embedding`，检索时把查询算成向量，与词法分按权重混合。
 *
 * 这一层只负责算与存。怎么混进打分由 search.js 决定，写入钩子由 tools.js 调。
 */

/** 支持的提供方。none 表示关闭。 */
export const EMBEDDING_PROVIDERS = ['none', 'ollama']

/** 五项配置的缺省值。 */
export const EMBEDDING_DEFAULTS = {
  embeddingProvider: 'none',
  embeddingModel: '',
  embeddingBaseURL: 'http://127.0.0.1:11434',
  embeddingWeight: 0.4,
  embeddingMinScore: 0.35,
}

/** 面板可改的五个键，顺序与 settingsSnapshot 一致。 */
export const EMBEDDING_FIELDS = [
  'embeddingProvider',
  'embeddingModel',
  'embeddingBaseURL',
  'embeddingWeight',
  'embeddingMinScore',
]

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function num(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

/**
 * 把配置收成一份标准形状。坏值回落缺省，缺项补默认。
 * @returns {{ provider:string, model:string, baseURL:string, weight:number, minScore:number }}
 */
export function embeddingConfigOf(config = {}) {
  const raw = config && typeof config === 'object' ? config : {}
  // 既认面板上的长键，也认本函数吐出来的短键，二次归一化不会把提供方丢掉。
  const providerRaw = raw.embeddingProvider ?? raw.provider
  const modelRaw = raw.embeddingModel ?? raw.model
  const baseURLRaw = raw.embeddingBaseURL ?? raw.baseURL
  const weightRaw = raw.embeddingWeight ?? raw.weight
  const minScoreRaw = raw.embeddingMinScore ?? raw.minScore

  const provider = EMBEDDING_PROVIDERS.includes(providerRaw) ? providerRaw : 'none'
  const model = String(modelRaw ?? '').trim()
  const baseURL = String(baseURLRaw ?? '').trim() || EMBEDDING_DEFAULTS.embeddingBaseURL
  const weight = clamp(num(weightRaw, EMBEDDING_DEFAULTS.embeddingWeight), 0, 1)
  const minScore = clamp(num(minScoreRaw, EMBEDDING_DEFAULTS.embeddingMinScore), 0, 1)
  return { provider, model, baseURL, weight, minScore }
}

/**
 * 这一层到底开没开。提供方不是 none 且模型名不为空才算开。
 * 只填提供方不填模型也算没开，行为与纯词法一致。
 */
export function isEmbeddingEnabled(config = {}) {
  const cfg = embeddingConfigOf(config)
  return cfg.provider !== 'none' && cfg.model !== ''
}

/** 两个等长向量的余弦相似度。任一为空或长度不等返回 0。 */
export function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) return 0
  let dot = 0
  let left = 0
  let right = 0
  for (let i = 0; i < a.length; i += 1) {
    const x = Number(a[i]) || 0
    const y = Number(b[i]) || 0
    dot += x * y
    left += x * x
    right += y * y
  }
  if (left === 0 || right === 0) return 0
  return dot / (Math.sqrt(left) * Math.sqrt(right))
}

/** 向量转 BLOB。统一 Float32，跨库读取不依赖端序假设。 */
export function vectorToBlob(vector) {
  if (!Array.isArray(vector) || vector.length === 0) return null
  const floats = new Float32Array(vector.length)
  for (let i = 0; i < vector.length; i += 1) floats[i] = Number(vector[i]) || 0
  return Buffer.from(floats.buffer, floats.byteOffset, floats.byteLength)
}

/** BLOB 转普通数组。空值或坏值返回空数组。 */
export function blobToVector(blob) {
  if (blob === null || blob === undefined) return []
  try {
    const buffer = Buffer.isBuffer(blob) ? blob : Buffer.from(blob)
    if (buffer.byteLength === 0 || buffer.byteLength % 4 !== 0) return []
    const floats = new Float32Array(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength))
    return Array.from(floats)
  } catch {
    return []
  }
}

/** 一次请求最多带几条。本地 CPU 跑 bge-m3，多了会卡。 */
export const EMBEDDING_BATCH_LIMIT = 16

/**
 * 调 Ollama 算一批文本的向量。一次最多十六条，内部按上限切块。
 *
 * 返回顺序与入参一一对应。没开启、没模型、空文本、网络失败都返回空数组，不抛错。
 *
 * @param {any} config 完整配置
 * @param {string|string[]} texts
 * @param {{ fetcher?: Function, signal?: AbortSignal }} [options]
 * @returns {Promise<number[][]>}
 */
export async function embedTexts(config, texts, options = {}) {
  const cfg = embeddingConfigOf(config)
  if (!isEmbeddingEnabled(cfg)) return []
  const inputs = (Array.isArray(texts) ? texts : [texts]).map(text => String(text ?? '').trim())
  if (!inputs.length || inputs.some(text => text === '')) return []

  const fetcher = options.fetcher ?? globalThis.fetch
  if (typeof fetcher !== 'function') return []

  const url = `${cfg.baseURL.replace(/\/+$/, '')}/api/embed`
  try {
    const response = await fetcher(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: cfg.model, input: inputs }),
      signal: options.signal,
    })
    if (!response || response.ok === false) return []
    const payload = typeof response.json === 'function' ? await response.json() : null
    const list = Array.isArray(payload?.embeddings) ? payload.embeddings : null
    if (!list || list.length !== inputs.length) return []
    return list.map(vector => (Array.isArray(vector) ? vector.map(item => Number(item) || 0) : []))
  } catch {
    return []
  }
}

/**
 * 算一段文本的向量。没开启返回 null。
 * @returns {Promise<number[]|null>}
 */
export async function embedText(config, text, options = {}) {
  const list = await embedTexts(config, [text], options)
  return list.length === 1 && list[0].length > 0 ? list[0] : null
}

/** 把向量写进卡片。写失败返回 false。 */
export function storeEmbedding(db, cardId, vector) {
  const blob = vectorToBlob(vector)
  if (blob === null) return false
  try {
    db.prepare('update cards set embedding = ? where id = ?').run(blob, Number(cardId))
    return true
  } catch {
    return false
  }
}

/**
 * 写入后补算向量。没开启时立即返回 null，一次网络请求都不发。
 * @returns {Promise<number|null>} 向量维度，没算成返回 null
 */
export async function attachEmbedding(db, cardId, config, options = {}) {
  if (!isEmbeddingEnabled(config)) return null
  let row = null
  try {
    row = db.prepare('select title, body from cards where id = ?').get(Number(cardId))
  } catch {
    return null
  }
  if (!row) return null
  const vector = await embedText(config, `${row.title}\n${row.body}`, options)
  if (vector === null) return null
  storeEmbedding(db, cardId, vector)
  return vector.length
}

/**
 * 批量补算向量。一次最多十六条，按上限切块，块内文本一次请求算完。
 *
 * @param {any} db
 * @param {number[]|number} cardIds
 * @param {any} config
 * @param {{ fetcher?: Function, signal?: AbortSignal }} [options]
 * @returns {Promise<number>} 写成功的条数
 */
export async function attachEmbeddingsBatch(db, cardIds, config, options = {}) {
  if (!isEmbeddingEnabled(config)) return 0
  const ids = [...new Set((Array.isArray(cardIds) ? cardIds : [cardIds])
    .map(Number)
    .filter(Number.isFinite))]
  if (!ids.length) return 0

  let written = 0
  for (let offset = 0; offset < ids.length; offset += EMBEDDING_BATCH_LIMIT) {
    const chunk = ids.slice(offset, offset + EMBEDDING_BATCH_LIMIT)
    const rows = []
    for (const id of chunk) {
      try {
        const row = db.prepare('select id, title, body from cards where id = ?').get(id)
        if (row) rows.push(row)
      } catch {
        // 单张读不出来就跳过，不影响这一块其余卡。
      }
    }
    if (!rows.length) continue
    const vectors = await embedTexts(config, rows.map(row => `${row.title}\n${row.body}`), options)
    if (vectors.length !== rows.length) continue
    for (let index = 0; index < rows.length; index += 1) {
      if (storeEmbedding(db, rows[index].id, vectors[index])) written += 1
    }
  }
  return written
}

/**
 * 把库里还没有向量的卡补算一轮。迁移之后与换模型之后都调它。
 *
 * @param {{ limit?: number }} [options]
 * @returns {Promise<number>} 补上的条数
 */
export async function embedMissing(db, config, options = {}) {
  if (!isEmbeddingEnabled(config)) return 0
  const rawLimit = Number(options.limit)
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : 400
  let rows = []
  try {
    rows = db.prepare('select id from cards where embedding is null order by id limit ?').all(limit)
  } catch {
    return 0
  }
  return attachEmbeddingsBatch(db, rows.map(row => Number(row.id)), config, options)
}

/**
 * 词法分与向量分的加权混合。
 *
 * 没开启、没向量、相似度低于 minScore 时原样返回词法分。
 * 开启时按 weight 加权平均，weight 为 0 也等于纯词法。
 */
export function blendScore(lexical, vector, config = {}) {
  const lex = Number.isFinite(Number(lexical)) ? Number(lexical) : 0
  if (!isEmbeddingEnabled(config)) return lex
  const cfg = embeddingConfigOf(config)
  if (cfg.weight <= 0) return lex
  const vec = Number(vector)
  if (!Number.isFinite(vec) || vec < cfg.minScore) return lex
  return lex * (1 - cfg.weight) + vec * cfg.weight
}
