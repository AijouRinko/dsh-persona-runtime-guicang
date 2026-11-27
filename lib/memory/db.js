/**
 * 归藏存储层。
 *
 * 单库单文件，WAL 模式。十张业务表加一张 FTS 虚表，表结构沿用潮信现有定义，
 * 迁移过来的库可以直接打开。
 *
 * 对外只导出公用件。设置读取、标签解析、时间折算这些小工具全库共用这一份，
 * 业务模块不再各自实现。
 */

import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync, backup } from 'node:sqlite'
import { cardTokensOf } from './tokenize.js'
import { MEMORY_RULE_SEEDS } from '../prompts-seed.js'

/** 库文件名。 */
export const DB_FILENAME = '人格.db'

/** 备份保留上限。份数上限与天数保留是或的关系。 */
const BACKUP_MAX_COUNT = 50
const BACKUP_RETENTION_DAYS = 14

/** 数据目录环境变量，装配层没给配置时的第二落点。 */
export const DATA_DIR_ENV = 'GUIZANG_DATA_DIR'

/** 设置键的裸键与前缀写法，读写两侧统一按这个约定兜底。 */
const SETTING_PREFIX = 'guizang:'

/** 普通标签的个数上限。系统标签不占名额。 */
const MAX_TAGS = 6

/** 系统标签。归藏只用三个，to_compress 作为历史值保留兼容。 */
export const SYSTEM_TAGS = ['to_compress', 'to_extract', 'faded', 'event:past']

/** 把一个键展开成「裸键在前、带前缀在后」的候选，已经带前缀的只保留一次。 */
function settingCandidates(keys) {
  const list = Array.isArray(keys) ? keys : [keys]
  const out = []
  for (const raw of list) {
    if (typeof raw !== 'string') continue
    const bare = raw.startsWith(SETTING_PREFIX) ? raw.slice(SETTING_PREFIX.length) : raw
    if (bare === '') continue
    for (const key of [bare, SETTING_PREFIX + bare]) {
      if (!out.includes(key)) out.push(key)
    }
  }
  return out
}

/**
 * 读 settings 里的一条配置，值是 JSON 编码。
 *
 * keys 传字符串或字符串数组。每个键先查裸键，再查带前缀的键；
 * 找到第一行能解析的就返回，读不到或值坏了都落到 fallback。
 * 调用点不用自己拼前缀。
 *
 * @param {DatabaseSync} db
 * @param {string | string[]} keys
 * @param {unknown} fallback
 * @returns {unknown}
 */
export function readSetting(db, keys, fallback) {
  for (const key of settingCandidates(keys)) {
    try {
      const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)
      if (!row) continue
      return JSON.parse(row.value)
    } catch {
      continue
    }
  }
  return fallback
}

/** 写一条 settings 记录，值按 JSON 编码。 */
export function writeSetting(db, key, value) {
  db.prepare(
    'insert into settings(key, value, updated_at) values (?,?,?) ' +
      'on conflict(key) do update set value = excluded.value, updated_at = excluded.updated_at',
  ).run(String(key), JSON.stringify(value), Math.floor(Date.now() / 1000))
}

/** 逗号分隔串拆成标签数组，去空、去首尾空白。 */
function splitTagText(text) {
  return text.split(',').map(part => part.trim()).filter(part => part !== '')
}

/**
 * 解析标签，不做大小写与数量归一。
 *
 * 接受三种输入：字符串数组、JSON 数组串、逗号分隔串。JSON 串解析出普通字符串时
 * 也按逗号拆一次。其余类型与非数组、非字符串的解析结果都返回空数组。
 *
 * @param {unknown} raw
 * @returns {string[]}
 */
export function parseTags(raw) {
  if (Array.isArray(raw)) {
    return raw
      .filter(item => item !== null && item !== undefined)
      .map(item => String(item).trim())
      .filter(tag => tag !== '')
  }
  if (typeof raw !== 'string') return []
  const text = raw.trim()
  if (text === '') return []
  try {
    const parsed = JSON.parse(text)
    if (Array.isArray(parsed)) return parseTags(parsed)
    if (typeof parsed === 'string') return splitTagText(parsed)
    return []
  } catch {
    return splitTagText(text)
  }
}

/**
 * 标签归一，建卡与改卡用。
 *
 * 解析后转小写、去重、去空。普通标签最多六个；四个系统标签永远保留，
 * 不占这六个名额，也保持原出现顺序。总数最多十个。
 *
 * @param {unknown} value
 * @returns {string[]}
 */
export function normalizeTags(value) {
  const out = []
  const seen = new Set()
  let normal = 0
  for (const item of parseTags(value)) {
    const tag = item.toLowerCase()
    if (tag === '' || seen.has(tag)) continue
    seen.add(tag)
    if (SYSTEM_TAGS.includes(tag)) {
      out.push(tag)
      continue
    }
    if (normal >= MAX_TAGS) continue
    out.push(tag)
    normal += 1
  }
  return out
}

/**
 * 往已有标签里追加一个系统标签，打标记专用。
 *
 * 返回新数组。已在里面就原样返回，不在就追加到末尾。不做截断、不重排，
 * 普通标签一条不动。只收 SYSTEM_TAGS 名单里的值，传别的抛 INVALID_ARG。
 *
 * @param {unknown} tags 现有标签，数组 / JSON 串 / 逗号串都认
 * @param {string} tag 要追加的系统标签
 * @returns {string[]}
 */
export function appendSystemTag(tags, tag) {
  const list = parseTags(tags)
  const name = String(tag ?? '').trim().toLowerCase()
  if (!SYSTEM_TAGS.includes(name)) {
    const error = new Error(`appendSystemTag 只接受系统标签：${SYSTEM_TAGS.join('、')}`)
    error.code = 'INVALID_ARG'
    throw error
  }
  if (list.some(item => item.toLowerCase() === name)) return list
  return [...list, name]
}

/**
 * 读运行态的 unigramScope，只认 all 与 title，非法值回落 all。
 *
 * @param {DatabaseSync} db
 * @returns {'all' | 'title'}
 */
export function readUnigramScope(db) {
  return readSetting(db, 'unigramScope', 'all') === 'title' ? 'title' : 'all'
}

/**
 * 把 Unix 秒、毫秒或 ISO 8601 字符串折成 Unix 秒，认不出返回 null。
 * 毫秒按是否大于 1e12 判断，兼容秒级时间戳与 Date.now() 两种写法。
 *
 * @param {unknown} value
 * @returns {number | null}
 */
export function toUnixSeconds(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1e12 ? Math.floor(value / 1000) : Math.floor(value)
  }
  if (typeof value !== 'string' || value.trim() === '') return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null
}

/**
 * 建表语句。
 *
 * 字段名、CHECK、默认值、索引条件沿用潮信定义，只多了 IF NOT EXISTS，
 * 让 openDb 对同一个库重复调用是幂等的。
 */
const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS event_windows (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  label      TEXT    NOT NULL,
  starts_at  INTEGER NOT NULL,
  ends_at    INTEGER NOT NULL,
  timezone   TEXT    NOT NULL DEFAULT 'Asia/Shanghai',
  place      TEXT    NOT NULL DEFAULT '',
  confidence TEXT    NOT NULL DEFAULT 'estimated'
                     CHECK (confidence IN ('estimated','confirmed','inferred')),
  status     TEXT    NOT NULL DEFAULT 'open'
                     CHECK (status IN ('open','closed','cancelled')),
  note       TEXT    NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  grace_until INTEGER,
  CHECK (ends_at >= starts_at)
);
CREATE INDEX IF NOT EXISTS idx_win_span   ON event_windows(status, starts_at, ends_at);
CREATE INDEX IF NOT EXISTS idx_win_ends   ON event_windows(ends_at) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS cards (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  line          TEXT    NOT NULL CHECK (line IN ('emotion','work')),
  kind          TEXT    NOT NULL CHECK (kind IN ('fact','state','preference','decision','lesson')),
  title         TEXT    NOT NULL,
  body          TEXT    NOT NULL,
  summary       TEXT    NOT NULL DEFAULT '',
  tags          TEXT    NOT NULL DEFAULT '[]',
  layer         TEXT    NOT NULL DEFAULT 'normal' CHECK (layer IN ('normal','faded','permanent')),
  status        TEXT    NOT NULL DEFAULT 'active'
                        CHECK (status IN ('pending','active','archived','trashed')),
  stability     REAL    NOT NULL DEFAULT 3,
  difficulty    REAL    NOT NULL DEFAULT 5,
  last_review_at INTEGER NOT NULL,
  review_count  INTEGER NOT NULL DEFAULT 0,
  lapse_count   INTEGER NOT NULL DEFAULT 0,
  window_id     INTEGER REFERENCES event_windows(id) ON DELETE SET NULL,
  permanence_reason TEXT NOT NULL DEFAULT '',
  source_session TEXT   NOT NULL DEFAULT '',
  source_note   TEXT    NOT NULL DEFAULT '',
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  archived_at   INTEGER,
  archive_reason TEXT   NOT NULL DEFAULT '',
  trashed_at    INTEGER,
  grace_until   INTEGER,
  confidence    REAL    NOT NULL DEFAULT 0.7,
  topped_at     INTEGER,
  pref_kind     TEXT    NOT NULL DEFAULT '',
  embedding     BLOB
);
CREATE INDEX IF NOT EXISTS idx_cards_live    ON cards(status, line, last_review_at DESC) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_cards_layer   ON cards(layer, status) WHERE layer = 'permanent';
CREATE INDEX IF NOT EXISTS idx_cards_window  ON cards(window_id) WHERE window_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cards_kind    ON cards(kind, status);
CREATE INDEX IF NOT EXISTS idx_cards_created ON cards(created_at DESC);

CREATE TABLE IF NOT EXISTS card_revisions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  card_id    INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  field      TEXT    NOT NULL,
  old_value  TEXT,
  new_value  TEXT,
  reason     TEXT    NOT NULL DEFAULT '',
  actor      TEXT    NOT NULL DEFAULT 'model',
  at         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rev_card ON card_revisions(card_id, at DESC);

CREATE TABLE IF NOT EXISTS window_revisions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  window_id  INTEGER NOT NULL REFERENCES event_windows(id) ON DELETE CASCADE,
  field      TEXT    NOT NULL,
  old_value  TEXT,
  new_value  TEXT,
  source     TEXT    NOT NULL DEFAULT '',
  at         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wrev_window ON window_revisions(window_id, at DESC);

CREATE TABLE IF NOT EXISTS card_links (
  from_id  INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  to_id    INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  rel      TEXT    NOT NULL CHECK (rel IN ('related','merged','supersedes','same_event')),
  weight   REAL    NOT NULL DEFAULT 1,
  at       INTEGER NOT NULL,
  PRIMARY KEY (from_id, to_id, rel)
);
CREATE INDEX IF NOT EXISTS idx_links_to ON card_links(to_id);

CREATE TABLE IF NOT EXISTS reviews (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  card_id    INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  kind       TEXT    NOT NULL CHECK (kind IN ('recall','useful','forgot','wrong','fix')),
  retrievability REAL NOT NULL DEFAULT 0,
  stability_before REAL NOT NULL DEFAULT 0,
  stability_after  REAL NOT NULL DEFAULT 0,
  note       TEXT    NOT NULL DEFAULT '',
  at         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reviews_card ON reviews(card_id, at DESC);

CREATE TABLE IF NOT EXISTS recall_log (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  query   TEXT    NOT NULL,
  line    TEXT    NOT NULL DEFAULT 'all',
  hits    INTEGER NOT NULL DEFAULT 0,
  top_ids TEXT    NOT NULL DEFAULT '[]',
  ms      INTEGER NOT NULL DEFAULT 0,
  source  TEXT    NOT NULL DEFAULT 'tool',
  at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_recall_at ON recall_log(at DESC);

CREATE TABLE IF NOT EXISTS operation_log (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  at      INTEGER NOT NULL,
  action  TEXT    NOT NULL,
  target  TEXT    NOT NULL DEFAULT '',
  result  TEXT    NOT NULL DEFAULT 'ok' CHECK (result IN ('ok','fail')),
  detail  TEXT    NOT NULL DEFAULT '',
  session TEXT    NOT NULL DEFAULT 'system',
  repeat_count INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_oplog_at ON operation_log(at DESC);
CREATE INDEX IF NOT EXISTS idx_oplog_action ON operation_log(action, at DESC);

CREATE TABLE IF NOT EXISTS prompts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  slot       TEXT    NOT NULL CHECK (slot IN ('persona','memory_rule','preference','custom')),
  title      TEXT    NOT NULL,
  body       TEXT    NOT NULL,
  sort       INTEGER NOT NULL DEFAULT 100,
  enabled    INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_prompts_slot ON prompts(slot, sort);

CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 好感度变动的流水。只记账，不参与记忆的任何逻辑。
-- 数值本身还存 settings 表，留痕卡还走记忆生命周期，两边各管各的。
CREATE TABLE IF NOT EXISTS affection_log (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  at           INTEGER NOT NULL,
  delta        INTEGER NOT NULL,
  before       INTEGER NOT NULL,
  after        INTEGER NOT NULL,
  level_before TEXT    NOT NULL DEFAULT '',
  level_after  TEXT    NOT NULL DEFAULT '',
  source       TEXT    NOT NULL DEFAULT '',
  reason       TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_affection_at ON affection_log(at DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS cards_fts USING fts5(
  tokens,
  tokenize = 'unicode61',
  prefix = '2 3'
);
`

/** 嵌套事务用的保存点序号，只在模块内部周转。 */
let savepointSeq = 0

/**
 * 首次建库的提示词种子。prompts 表里只要还有行就整组跳过。
 *
 * 文案唯一来源是 lib/prompts-seed.js 的五条，注入时占位符由装配层替换。
 * 这里只做形状转换，不再维护第二份文案。
 */
const PROMPT_SEEDS = MEMORY_RULE_SEEDS.map((item) => ({
  slot: 'memory_rule',
  title: item.title,
  body: item.body,
  sort: item.sort,
  enabled: 1,
}))

/**
 * 写提示词种子，幂等。
 *
 * 先读一次行数，非空立刻返回，不占写锁；空了再进事务复核一遍，
 * 两个进程同时首启也只会落一份。
 *
 * @param {DatabaseSync} db
 * @returns {number} 本次写入的行数
 */
function seedPrompts(db) {
  const existing = Number(db.prepare('SELECT count(*) AS n FROM prompts').get().n)
  if (existing > 0) return 0

  return tx(db, () => {
    const again = Number(db.prepare('SELECT count(*) AS n FROM prompts').get().n)
    if (again > 0) return 0
    const at = Math.floor(Date.now() / 1000)
    const insert = db.prepare(
      'INSERT INTO prompts (slot, title, body, sort, enabled, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    for (const seed of PROMPT_SEEDS) {
      insert.run(seed.slot, seed.title, seed.body, seed.sort, seed.enabled, at)
    }
    return PROMPT_SEEDS.length
  })
}

/**
 * 老库补列与约束对齐。建表语句只管新库，已经存在的库靠这里对齐。
 *
 * `layer` 加了第三档 faded 之后老库只能重建表。重建全程在事务里，外键先关掉，
 * 拷完数据删旧表改名，再把外键打开。只有检测到老定义缺 faded 时才走这条路。
 */
function migrate(db) {
  const windowColumns = db.prepare('PRAGMA table_info(event_windows)').all().map(row => row.name)
  if (windowColumns.length > 0 && !windowColumns.includes('grace_until')) {
    db.exec('ALTER TABLE event_windows ADD COLUMN grace_until INTEGER')
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_win_grace ON event_windows(grace_until) WHERE grace_until IS NOT NULL')

  const opColumns = db.prepare('PRAGMA table_info(operation_log)').all().map(row => row.name)
  if (opColumns.length > 0 && !opColumns.includes('repeat_count')) {
    db.exec('ALTER TABLE operation_log ADD COLUMN repeat_count INTEGER NOT NULL DEFAULT 1')
  }

  const cardColumns = db.prepare('PRAGMA table_info(cards)').all().map(row => row.name)
  if (cardColumns.length > 0 && !cardColumns.includes('confidence')) {
    db.exec('ALTER TABLE cards ADD COLUMN confidence REAL NOT NULL DEFAULT 0.7')
  }
  if (cardColumns.length > 0 && !cardColumns.includes('topped_at')) {
    db.exec('ALTER TABLE cards ADD COLUMN topped_at INTEGER')
  }
  // 偏好分三层。老库补列，已有卡默认空串。
  if (cardColumns.length > 0 && !cardColumns.includes('pref_kind')) {
    db.exec("ALTER TABLE cards ADD COLUMN pref_kind TEXT NOT NULL DEFAULT ''")
  }
  // 向量列。老库补列，已有卡留空，等下次写入或重建时补算。
  if (cardColumns.length > 0 && !cardColumns.includes('embedding')) {
    db.exec('ALTER TABLE cards ADD COLUMN embedding BLOB')
  }

  const tableSql = String(
    db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'cards'").get()?.sql ?? '',
  )
  if (tableSql === '') return

  if (tableSql.includes("'faded'")) {
    db.exec('CREATE INDEX IF NOT EXISTS idx_cards_grace ON cards(grace_until) WHERE grace_until IS NOT NULL')
    return
  }

  const existing = db.prepare('PRAGMA table_info(cards)').all().map(row => row.name)
  const shared = [
    'id', 'line', 'kind', 'title', 'body', 'summary', 'tags', 'layer', 'status', 'stability', 'difficulty',
    'last_review_at', 'review_count', 'lapse_count', 'window_id', 'permanence_reason',
    'source_session', 'source_note', 'created_at', 'updated_at', 'archived_at', 'archive_reason', 'trashed_at',
    'grace_until', 'confidence', 'topped_at', 'pref_kind', 'embedding',
  ].filter(name => existing.includes(name))

  db.exec('PRAGMA foreign_keys = OFF')
  try {
    tx(db, () => {
      db.exec(`CREATE TABLE cards_migrate (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        line          TEXT    NOT NULL CHECK (line IN ('emotion','work')),
        kind          TEXT    NOT NULL CHECK (kind IN ('fact','state','preference','decision','lesson')),
        title         TEXT    NOT NULL,
        body          TEXT    NOT NULL,
        summary       TEXT    NOT NULL DEFAULT '',
        tags          TEXT    NOT NULL DEFAULT '[]',
        layer         TEXT    NOT NULL DEFAULT 'normal' CHECK (layer IN ('normal','faded','permanent')),
        status        TEXT    NOT NULL DEFAULT 'active'
                              CHECK (status IN ('pending','active','archived','trashed')),
        stability     REAL    NOT NULL DEFAULT 3,
        difficulty    REAL    NOT NULL DEFAULT 5,
        last_review_at INTEGER NOT NULL,
        review_count  INTEGER NOT NULL DEFAULT 0,
        lapse_count   INTEGER NOT NULL DEFAULT 0,
        window_id     INTEGER REFERENCES event_windows(id) ON DELETE SET NULL,
        permanence_reason TEXT NOT NULL DEFAULT '',
        source_session TEXT   NOT NULL DEFAULT '',
        source_note   TEXT    NOT NULL DEFAULT '',
        created_at    INTEGER NOT NULL,
        updated_at    INTEGER NOT NULL,
        archived_at   INTEGER,
        archive_reason TEXT   NOT NULL DEFAULT '',
        trashed_at    INTEGER,
        grace_until   INTEGER,
        confidence    REAL    NOT NULL DEFAULT 0.7,
        topped_at     INTEGER,
        pref_kind     TEXT    NOT NULL DEFAULT '',
        embedding     BLOB
      )`)
      const list = shared.join(', ')
      db.exec(`INSERT INTO cards_migrate (${list}) SELECT ${list} FROM cards`)
      db.exec('DROP TABLE cards')
      db.exec('ALTER TABLE cards_migrate RENAME TO cards')
    })
  } finally {
    db.exec('PRAGMA foreign_keys = ON')
  }

  db.exec("CREATE INDEX IF NOT EXISTS idx_cards_live ON cards(status, line, last_review_at DESC) WHERE status = 'active'")
  db.exec("CREATE INDEX IF NOT EXISTS idx_cards_layer ON cards(layer, status) WHERE layer = 'permanent'")
  db.exec('CREATE INDEX IF NOT EXISTS idx_cards_window ON cards(window_id) WHERE window_id IS NOT NULL')
  db.exec('CREATE INDEX IF NOT EXISTS idx_cards_kind ON cards(kind, status)')
  db.exec('CREATE INDEX IF NOT EXISTS idx_cards_created ON cards(created_at DESC)')
  db.exec('CREATE INDEX IF NOT EXISTS idx_cards_grace ON cards(grace_until) WHERE grace_until IS NOT NULL')
}

/** 目录是否存在且真是目录。 */
function isDirectory(path) {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * 解析数据目录的绝对路径。
 *
 * 优先级：config.dataDir → 环境变量 GUIZANG_DATA_DIR → DSH_HOME 下的
 * storages/dsh-guizang → 插件目录下的 data。不建目录、不碰库，只算路径。
 *
 * @param {{ dataDir?: string }} [config]
 * @param {{ home?: string, pluginDir?: string }} [options]
 * @returns {string}
 */
export function resolveDataDir(config = {}, options = {}) {
  const configured = typeof config?.dataDir === 'string' ? config.dataDir.trim() : ''
  if (configured !== '') return resolve(configured)

  const fromEnv = (process.env[DATA_DIR_ENV] ?? '').trim()
  if (fromEnv !== '') return resolve(fromEnv)

  const home = String(options.home ?? process.env.DSH_HOME ?? '').trim()
  if (home !== '') return join(resolve(home), 'storages', 'dsh-guizang')

  const pluginDir = options.pluginDir
    ? resolve(options.pluginDir)
    : resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
  if (home === '') {
    let cursor = pluginDir
    for (let depth = 0; depth < 12; depth += 1) {
      const projectDir = join(cursor, '归藏')
      if (isDirectory(projectDir)) return join(projectDir, '数据')
      const parent = dirname(cursor)
      if (parent === cursor) break
      cursor = parent
    }
  }
  return join(pluginDir, 'data')
}

/**
 * 打开库，建表，设 pragma，返回句柄。
 *
 * dir 为 ':memory:' 时开内存库，供测试与演练用；其余情况按目录建 人格.db。
 * 目录不可写、库文件打不开、WAL 切不过去时都抛带处置办法的错误，不静默降级。
 *
 * @param {string} dir
 * @returns {DatabaseSync}
 */
export function openDb(dir, options = {}) {
  const memory = dir === ':memory:'
  const target = memory ? ':memory:' : resolve(dir)
  const file = memory ? ':memory:' : join(target, DB_FILENAME)

  if (!memory) {
    try {
      mkdirSync(target, { recursive: true })
    } catch (error) {
      throw new Error(
        `归藏数据目录建不出来：${target}。请用插件配置 dataDir 或环境变量 ${DATA_DIR_ENV} 指向可写目录。`,
        { cause: error },
      )
    }
  }

  // 写入路径的 fail-closed：基底文件不在时不新建，免得在错路径上静默建空库。
  if (!memory && options.allowCreate !== true && !existsSync(file)) {
    throw new Error(
      `归藏记忆库找不到：${file}。基底文件不在时拒绝新建，请确认数据目录是否正确。`,
    )
  }

  let db
  try {
    db = new DatabaseSync(file)
  } catch (error) {
    throw new Error(
      `归藏数据库打不开：${file}。请检查目录写权限，或用 dataDir、${DATA_DIR_ENV} 指定可写目录。`,
      { cause: error },
    )
  }

  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL;')
    if (memory) {
      db.exec('PRAGMA journal_mode = WAL;')
    } else {
      const mode = db.prepare('PRAGMA journal_mode = WAL').get().journal_mode
      if (mode !== 'wal') {
        throw new Error(`journal_mode 仍是 ${mode}，不是 wal`)
      }
    }
  } catch (error) {
    try {
      db.close()
    } catch {
      // 关闭失败不重要，保留下面这个能照做的错误。
    }
    throw new Error(
      `归藏数据库不可写：${file}（${error.message}）。请用插件配置 dataDir 或环境变量 ${DATA_DIR_ENV} 指定可写目录。`,
      { cause: error },
    )
  }

  try {
    db.exec(SCHEMA_SQL)
    migrate(db)
    seedPrompts(db)
    return db
  } catch (error) {
    try {
      db.close()
    } catch {
      // 关闭失败不重要，保留建表失败的原因。
    }
    throw error
  }
}

/**
 * 同步事务包装。
 *
 * 已在事务里时改用保存点，嵌套调用不会互相踩。fn 必须是同步函数，
 * 返回 Promise 会立刻报错并回滚。
 *
 * @template T
 * @param {DatabaseSync} db
 * @param {() => T} fn
 * @returns {T}
 */
export function tx(db, fn) {
  if (typeof fn !== 'function') throw new TypeError('tx 需要同步函数')
  const nested = db.isTransaction === true
  const savepoint = `guizang_sp_${++savepointSeq}`
  db.exec(nested ? `SAVEPOINT ${savepoint}` : 'BEGIN IMMEDIATE')

  try {
    const result = fn()
    if (result !== null && typeof result === 'object' && typeof result.then === 'function') {
      throw new TypeError('tx 不接受异步函数')
    }
    db.exec(nested ? `RELEASE ${savepoint}` : 'COMMIT')
    return result
  } catch (error) {
    try {
      db.exec(nested ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : 'ROLLBACK')
    } catch {
      // 事务已经被 SQLite 自己收回时，rollback 会报 no transaction，
      // 此时原始错误更有用，保留它。
    }
    throw error
  }
}

/**
 * 同进程共享连接缓存。
 *
 * 记忆与好感度两个模块都要读同一个库，各自 openDb 会开两个连接，写的时候容易撞锁。
 * 按解析后的库路径缓存一份，两边拿到同一个句柄。内存库不缓存，每个测试各自独立。
 */
const sharedDbs = new Map()

/**
 * 打开共享连接。
 * @param {string} dir
 * @returns {DatabaseSync}
 */
export function openSharedDb(dir, options = {}) {
  if (dir === ':memory:') return openDb(dir, options)
  const key = resolve(dir)
  const existing = sharedDbs.get(key)
  if (existing) return existing
  const db = openDb(key, options)
  sharedDbs.set(key, db)
  return db
}

/**
 * 关掉并移除共享连接。插件卸载时由装配层统一调一次。
 * @param {string} dir
 */
export function closeSharedDb(dir) {
  if (dir === ':memory:') return
  const key = resolve(dir)
  const db = sharedDbs.get(key)
  if (!db) return
  sharedDbs.delete(key)
  try {
    db.close()
  } catch {
    // 已经关过就算了。
  }
}

/** 备份文件名里的本地时间戳。 */
function timestamp(date) {
  const pad = value => String(value).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

/** 操作日志的动作清单，清单外一律 INVALID_ARG。 */
const OPERATION_ACTIONS = [
  'write', 'search', 'review', 'archive', 'restore',
  'trash', 'delete', 'window_open', 'window_revise', 'window_close', 'window_cancel',
]

/** 操作日志的结果清单。 */
const OPERATION_RESULTS = ['ok', 'fail']

// 写入侧截断口径，读侧不再裁。
const OP_TARGET_MAX = 120
const OP_DETAIL_MAX = 500
const OP_SESSION_MAX = 40
const OP_KEEP_DAYS_DEFAULT = 30

// 检索聚合窗口。同一 session 十分钟内的连续检索并成一条。
export const OP_AGGREGATE_SEC = 10 * 60
const OP_AGGREGATE_ACTION = 'search'

/**
 * 写一条操作日志。四个业务模块共用这一个入口。
 *
 * action 必须是清单里的十种之一，传错说明调用方写错了代码，抛 INVALID_ARG 早暴露。
 * 检索做聚合。同一 session 十分钟内上一条也是 search，就把它的 repeat_count 加一、
 * 时间与 detail 刷成这一次的，不新插行。
 *
 * @param {any} db DatabaseSync 句柄
 * @param {{action:string, at?:number, target?:string, result?:'ok'|'fail', detail?:string, session?:string}} entry
 */
export function logOperation(db, entry) {
  const action = String(entry?.action ?? '')
  if (!OPERATION_ACTIONS.includes(action)) {
    const error = new Error(`action 必须是 ${OPERATION_ACTIONS.join('、')} 之一`)
    error.code = 'INVALID_ARG'
    throw error
  }
  const result = OPERATION_RESULTS.includes(entry?.result) ? entry.result : 'ok'
  const at = Number.isFinite(Number(entry?.at)) ? Math.floor(Number(entry.at)) : Math.floor(Date.now() / 1000)
  const target = String(entry?.target ?? '').slice(0, OP_TARGET_MAX)
  const detail = String(entry?.detail ?? '').slice(0, OP_DETAIL_MAX)
  const session = (String(entry?.session ?? 'system') || 'system').slice(0, OP_SESSION_MAX)

  try {
    if (action === OP_AGGREGATE_ACTION) {
      const last = db
        .prepare("select id, at from operation_log where action = ? and session = ? order by at desc, id desc limit 1")
        .get(OP_AGGREGATE_ACTION, session)
      if (last && at - Number(last.at) <= OP_AGGREGATE_SEC) {
        db.prepare('update operation_log set at = ?, target = ?, result = ?, detail = ?, repeat_count = repeat_count + 1 where id = ?')
          .run(at, target, result, detail, Number(last.id))
        return
      }
    }
    db.prepare('insert into operation_log(at, action, target, result, detail, session, repeat_count) values (?,?,?,?,?,?,?)')
      .run(at, action, target, result, detail, session, 1)
  } catch {
    // operation_log 没建好或库不可写，跳过这条日志，不打断业务。
  }
}

/**
 * 清掉超过保留期的操作日志，返回删除条数。
 * 由归档扫描顺手调用，不单独开定时器。
 */
export function pruneOperationLog(db, keepDays = OP_KEEP_DAYS_DEFAULT) {
  const days = Number.isFinite(Number(keepDays)) && Number(keepDays) > 0 ? Number(keepDays) : OP_KEEP_DAYS_DEFAULT
  const cutoff = Math.floor(Date.now() / 1000) - Math.round(days * 86400)
  try {
    const info = db.prepare('delete from operation_log where at < ?').run(cutoff)
    return Number(info?.changes ?? 0)
  } catch {
    return 0
  }
}

/** 日志游标解析，形如「时间戳-编号」，解析不出返回 null。 */
function parseLogCursor(raw) {
  if (raw === null || raw === undefined || raw === '') return null
  const text = String(raw)
  const cut = text.indexOf('-')
  if (cut <= 0) return null
  const at = Number(text.slice(0, cut))
  const id = Number(text.slice(cut + 1))
  if (!Number.isFinite(at) || !Number.isFinite(id)) return null
  return { at: Math.floor(at), id: Math.floor(id) }
}

/**
 * 读操作日志。按时间倒序，支持 action 过滤与游标翻页。
 * 游标是「时间戳-编号」，与 at、id 的复合排序对齐，同一秒写多条也不会翻页错位。
 *
 * @param {any} db
 * @param {{ limit?:number, action?:string, cursor?:string }} [filter]
 * @returns {{ items:Array, next_cursor:string }}
 */
export function listOperationLogs(db, filter = {}) {
  const limitRaw = Number(filter.limit)
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(200, Math.floor(limitRaw)) : 50
  const action = typeof filter.action === 'string' && filter.action !== '' && filter.action !== 'all'
    ? filter.action
    : ''
  const cursor = parseLogCursor(filter.cursor)

  const where = []
  const params = []
  if (action !== '') {
    where.push('action = ?')
    params.push(action)
  }
  if (cursor) {
    where.push('(at < ? or (at = ? and id < ?))')
    params.push(cursor.at, cursor.at, cursor.id)
  }
  const whereSql = where.length ? `where ${where.join(' and ')}` : ''

  const rows = db
    .prepare(`select id, at, action, target, result, detail, session, repeat_count from operation_log ${whereSql} order by at desc, id desc limit ?`)
    .all(...params, limit + 1)

  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  const last = page[page.length - 1]

  return {
    items: page.map(row => ({
      at: Number(row.at),
      action: row.action,
      target: row.target ?? '',
      result: row.result ?? 'ok',
      detail: row.detail ?? '',
      session: row.session ?? '',
      repeat_count: Number(row.repeat_count ?? 1),
    })),
    next_cursor: hasMore && last ? `${Number(last.at)}-${Number(last.id)}` : '',
  }
}

/**
 * 列出备份目录里的备份文件，按修改时间从旧到新排。
 * 只认 backupDb 命名的 人格-*.db，目录里别的文件不碰。
 */
function listBackupEntries(dir) {
  let names
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  const entries = []
  for (const name of names) {
    if (!name.startsWith('人格-') || !name.endsWith('.db')) continue
    const file = join(dir, name)
    try {
      const info = statSync(file)
      if (info.isFile()) entries.push({ name, file, mtimeMs: info.mtimeMs })
    } catch {
      // 文件刚被别人删掉，跳过。
    }
  }
  entries.sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name))
  return entries
}

/**
 * 按份数上限与保留天数清备份，两个条件取或，命中任意一条就删。
 * 返回删掉的文件名与被留下的份数。
 */
function pruneBackups(dir, options = {}) {
  const rawCount = Number(options.maxCount)
  const maxCount = Number.isFinite(rawCount) && rawCount > 0 ? Math.floor(rawCount) : BACKUP_MAX_COUNT
  const rawDays = Number(options.retentionDays)
  const days = Number.isFinite(rawDays) && rawDays > 0 ? rawDays : BACKUP_RETENTION_DAYS
  const cutoff = Date.now() - Math.round(days * 86400000)

  const entries = listBackupEntries(dir)
  const excess = Math.max(0, entries.length - maxCount)
  const removed = []
  entries.forEach((entry, index) => {
    const tooOld = entry.mtimeMs < cutoff
    const overCount = index < excess
    if (!tooOld && !overCount) return
    try {
      unlinkSync(entry.file)
      removed.push(entry.name)
    } catch {
      // 删不掉（被占用或已不存在）就留到下一次备份再清。
    }
  })
  return { removed, kept: entries.length - removed.length }
}

/**
 * 备份到 dir 目录，文件名带时间戳，返回落盘路径与字节数。
 *
 * 走 SQLite 在线备份接口，WAL 里未合并的内容也会进备份，不需要先停写。
 * 落盘后按份数上限与保留天数清理旧备份，份数默认 50，天数默认 14。
 *
 * @param {DatabaseSync} db
 * @param {string} dir
 * @param {{ maxCount?: number, retentionDays?: number }} [options]
 * @returns {Promise<{ file: string, bytes: number }>}
 */
export async function backupDb(db, dir, options = {}) {
  const target = resolve(dir)
  mkdirSync(target, { recursive: true })
  const stem = `人格-${timestamp(new Date())}`
  let file = join(target, `${stem}.db`)
  for (let index = 1; existsSync(file); index += 1) {
    file = join(target, `${stem}-${index}.db`)
  }
  await backup(db, file)
  pruneBackups(target, options)
  return { file, bytes: statSync(file).size }
}

/**
 * 核对 cards 与 cards_fts 是否一一对应。
 *
 * consistent 为真要求两个方向都没有缺口：每张卡在索引里有一行，
 * 索引里没有指向已删卡的孤儿行。
 *
 * @param {DatabaseSync} db
 * @returns {{ consistent: boolean, cards: number, fts: number }}
 */
export function checkFts(db) {
  const row = db.prepare(`
    SELECT (SELECT count(*) FROM cards) AS cards,
           (SELECT count(*) FROM cards_fts) AS fts,
           (SELECT count(*) FROM cards WHERE id NOT IN (SELECT rowid FROM cards_fts)) AS missing,
           (SELECT count(*) FROM cards_fts WHERE rowid NOT IN (SELECT id FROM cards)) AS orphan
  `).get()
  const cards = Number(row.cards)
  const fts = Number(row.fts)
  const consistent = Number(row.missing) === 0 && Number(row.orphan) === 0
  return { consistent, cards, fts }
}

/**
 * 全量重建 cards_fts，返回重建的行数。
 *
 * 切词走 tokenize.js 的 cardTokensOf，与 cards.js 写索引是同一份实现，
 * 所以重建一次 tokens 逐字不变。整段在一个事务里，中间失败整体回滚。
 *
 * @param {DatabaseSync} db
 * @returns {number}
 */
export function repairFts(db) {
  return tx(db, () => {
    const unigramScope = readUnigramScope(db)
    const rows = db.prepare('SELECT id, title, tags, body FROM cards ORDER BY id').all()
    db.exec('DELETE FROM cards_fts')
    const insert = db.prepare('INSERT INTO cards_fts(rowid, tokens) VALUES (?, ?)')
    for (const row of rows) insert.run(row.id, cardTokensOf(row, unigramScope))
    return rows.length
  })
}
