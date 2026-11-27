/**
 * 检索重排层的配置与传输。
 *
 * 默认关闭。`rerankProvider` 为 `none` 或地址为空时整条链路跳过，一次请求都不发。
 *
 * 打开之后走通用 HTTP 接口。POST 到 `<baseURL>/rerank`，
 * 请求体是 `{ model, query, documents }`，响应体是 `{ results: [{ index, relevance_score }] }`。
 * 这一套同时兼容 llama.cpp server 的 rerank 端点与 TEI 的 `/rerank`，
 * Ollama 跑不了 cross-encoder，所以不按它的形状写。
 *
 * 重排只做一件事，把已经混好的候选按外部分数重新排队。
 * 服务不通、响应格式不对时返回 null，调用方退回混合分，不报错。
 */

/** 支持的提供方。none 表示关闭。 */
export const RERANK_PROVIDERS = ['none', 'http']

/** 五项配置的缺省值。 */
export const RERANK_DEFAULTS = {
  rerankProvider: 'none',
  rerankModel: '',
  rerankBaseURL: '',
  rerankTopN: 10,
  rerankMinScore: 0.1,
}

/** 面板可改的五个键，顺序与 settingsSnapshot 一致。 */
export const RERANK_FIELDS = [
  'rerankProvider',
  'rerankModel',
  'rerankBaseURL',
  'rerankTopN',
  'rerankMinScore',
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
 * 把配置收成一份标准形状。坏值回落缺省。
 * @returns {{ provider:string, model:string, baseURL:string, topN:number, minScore:number }}
 */
export function rerankConfigOf(config = {}) {
  const raw = config && typeof config === 'object' ? config : {}
  const providerRaw = raw.rerankProvider ?? raw.provider
  const modelRaw = raw.rerankModel ?? raw.model
  const baseURLRaw = raw.rerankBaseURL ?? raw.baseURL
  const topNRaw = raw.rerankTopN ?? raw.topN
  const minScoreRaw = raw.rerankMinScore ?? raw.minScore

  const provider = RERANK_PROVIDERS.includes(providerRaw) ? providerRaw : 'none'
  const model = String(modelRaw ?? '').trim()
  const baseURL = String(baseURLRaw ?? '').trim()
  const topN = clamp(Math.round(num(topNRaw, RERANK_DEFAULTS.rerankTopN)), 1, 50)
  const minScore = clamp(num(minScoreRaw, RERANK_DEFAULTS.rerankMinScore), 0, 1)
  return { provider, model, baseURL, topN, minScore }
}

/**
 * 这一层开没开。提供方不是 none 且地址不为空才算开。
 * 模型名可以为空，TEI 那类服务不需要它。
 */
export function isRerankEnabled(config = {}) {
  const cfg = rerankConfigOf(config)
  return cfg.provider !== 'none' && cfg.baseURL !== ''
}

/**
 * 调一次重排服务。
 *
 * @param {any} config 完整配置
 * @param {string} query
 * @param {string[]} documents
 * @param {{ fetcher?: Function, signal?: AbortSignal }} [options]
 * @returns {Promise<Array<{index:number, relevance_score:number}>|null>} 失败返回 null
 */
export async function rerankDocuments(config, query, documents, options = {}) {
  const cfg = rerankConfigOf(config)
  if (!isRerankEnabled(cfg)) return null

  const docs = (Array.isArray(documents) ? documents : [])
    .map(document => String(document ?? '').trim())
  if (!docs.length || docs.some(document => document === '')) return null

  const fetcher = options.fetcher ?? globalThis.fetch
  if (typeof fetcher !== 'function') return null

  const url = `${cfg.baseURL.replace(/\/+$/, '')}/rerank`
  try {
    const response = await fetcher(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: cfg.model,
        query: String(query ?? ''),
        documents: docs,
      }),
      signal: options.signal,
    })
    if (!response || response.ok === false) return null
    const payload = typeof response.json === 'function' ? await response.json() : null
    const list = Array.isArray(payload?.results) ? payload.results : null
    if (!list || list.length === 0) return null

    const rawScores = []
    for (const item of list) {
      const index = Number(item?.index)
      const score = Number(item?.relevance_score)
      if (!Number.isInteger(index) || !Number.isFinite(score)) continue
      if (index < 0 || index >= docs.length) continue
      rawScores.push({ index, score })
    }
    if (rawScores.length === 0) return null

    // llama.cpp 这类服务给的是原始 logits，不在零到一之间，补一个 sigmoid 归一。
    // 已经在零到一之间的（TEI 那类）原样用，不再压一遍。
    const plain = rawScores.every(item => item.score >= 0 && item.score <= 1)
    return rawScores.map(item => ({
      index: item.index,
      relevance_score: plain ? item.score : 1 / (1 + Math.exp(-item.score)),
    }))
  } catch {
    return null
  }
}

/**
 * 按重排分重新排队。
 *
 * 分数降序，低于 minScore 的丢掉，再截断到 limit。
 * 重排响应里没提到的条目视为没分，一并丢掉。
 * 原混合分留在 score 字段里，新分记在 rerank_score，两套数字都能查。
 *
 * @param {Array} hits 原候选，顺序即原排名
 * @param {Array<{index:number, relevance_score:number}>} results
 * @param {{ limit?:number, minScore?:number }} [options]
 * @returns {Array}
 */
export function applyRerank(hits, results, options = {}) {
  const pool = Array.isArray(hits) ? hits : []
  const list = Array.isArray(results) ? results : []
  if (!pool.length) return []
  const limit = clamp(Math.round(num(options.limit, pool.length)), 1, 50)
  const minScore = clamp(num(options.minScore, RERANK_DEFAULTS.rerankMinScore), 0, 1)

  const scored = []
  for (const item of list) {
    const index = Number(item?.index)
    const score = Number(item?.relevance_score)
    if (!Number.isInteger(index) || !Number.isFinite(score)) continue
    if (index < 0 || index >= pool.length) continue
    if (score < minScore) continue
    scored.push({ index, score })
  }

  scored.sort((a, b) => b.score - a.score || a.index - b.index)
  return scored.slice(0, limit).map(item => ({
    ...pool[item.index],
    rerank_score: Math.round(item.score * 1e4) / 1e4,
  }))
}
