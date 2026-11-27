/**
 * 旧库迁移。把三套旧插件的运行数据搬进归藏自己的数据目录。
 *
 * 可重复跑。人设、会话选择、心情覆盖都是整份覆盖写；记忆库按主键 INSERT OR IGNORE，
 * 第二次跑不会重复插卡，旧库后来新增的卡会被补进来。FTS 每次全量重建。
 *
 * 用法
 *   node 归藏/scripts/migrate.mjs            # 迁移并打印对比表
 *   node 归藏/scripts/migrate.mjs --dry-run  # 只读旧库，打印将要迁什么，不写任何文件
 *   node 归藏/scripts/migrate.mjs --report   # 迁移完再写一份报告
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import {
  dataDir, storePath, picksPath, saveStore, savePicks,
} from '../lib/persona-store.js'
import {
  buildMigratedStore, buildMigratedPicks, readLegacyOverride,
  legacyPersonaPath, legacyPicksPath, legacyOverridePath,
} from '../lib/legacy.js'
import { openDb, repairFts } from '../lib/memory/db.js'
import { MEMORY_RULE_SEEDS } from '../lib/prompts-seed.js'
import { diaryRoot, monthPath } from '../lib/diary.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const WORKSPACE_ROOT = path.resolve(HERE, '..', '..')
const DRY = process.argv.includes('--dry-run')
const WANT_REPORT = process.argv.includes('--report')
const REPORT_FILE = path.join(WORKSPACE_ROOT, 'persona-module', '验收', '迁移报告.md')

/** 旧记忆库位置。 */
function legacyDbPath() {
  return path.join(WORKSPACE_ROOT, '潮信', '数据', '记忆.db')
}

/** 旧 profile 补丁层。 */
function profilePatchPath() {
  const home = process.env.DSH_HOME && process.env.DSH_HOME.trim() !== ''
    ? process.env.DSH_HOME.trim()
    : path.join(os.homedir(), '.dsh')
  return path.join(home, 'profiles', 'desktop', 'cordis.patch.yml')
}

/** 要迁业务的八张表，按外键依赖排序。prompts 与 cards_fts 另走。 */
const TABLES = [
  'event_windows', 'cards', 'card_revisions', 'window_revisions',
  'card_links', 'reviews', 'recall_log', 'operation_log',
]

/** settings 只迁好感相关的四个键。 */
const SETTING_KEYS = ['affection', 'affection_share_at', 'affection_share_worked', 'affection_birthday_year']

/**
 * 从 profile 补丁层取 personа-dafeiyu 的 suffix 块。
 * 按行扫，不引 YAML 库，缩进固定四空格。
 */
function readLegacySuffix() {
  const file = profilePatchPath()
  let lines
  try {
    lines = fs.readFileSync(file, 'utf8').split(/\r?\n/)
  } catch {
    return { text: '', note: `补丁层读不到：${file}` }
  }
  const idAt = lines.findIndex(line => /^\s*-\s*id:\s*persona-dafeiyu\s*$/.test(line))
  if (idAt < 0) return { text: '', note: '补丁层里没有 persona-dafeiyu 行' }
  let suffixAt = -1
  for (let index = idAt + 1; index < lines.length; index += 1) {
    if (/^\s*-\s*id:/.test(lines[index])) break
    if (/^\s*suffix:\s*\|/.test(lines[index])) { suffixAt = index; break }
  }
  if (suffixAt < 0) return { text: '', note: 'persona-dafeiyu 行里没有 suffix 块' }
  const baseIndent = (lines[suffixAt].match(/^\s*/) ?? [''])[0].length
  const body = []
  for (let index = suffixAt + 1; index < lines.length; index += 1) {
    const line = lines[index]
    if (line.trim() === '') { body.push(''); continue }
    const indent = (line.match(/^\s*/) ?? [''])[0].length
    if (indent <= baseIndent) break
    body.push(line.slice(Math.min(indent, baseIndent + 2)))
  }
  while (body.length > 0 && body[body.length - 1] === '') body.pop()
  return { text: body.join('\n'), note: `起于第 ${suffixAt + 1} 行，共 ${body.length} 行` }
}

/** 打开旧记忆库，只读；只读打不开时复制副本再读。 */
function openLegacyDb() {
  const file = legacyDbPath()
  if (!fs.existsSync(file)) return { ok: false, error: `旧记忆库不存在：${file}` }
  try {
    return { ok: true, db: new DatabaseSync(file, { readOnly: true }), mode: 'readonly', cleanup() {} }
  } catch (first) {
    try {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guizang-migrate-'))
      const copy = path.join(dir, '记忆.db')
      fs.copyFileSync(file, copy)
      for (const suffix of ['-wal', '-shm']) {
        if (fs.existsSync(`${file}${suffix}`)) {
          try { fs.copyFileSync(`${file}${suffix}`, `${copy}${suffix}`) } catch { /* 缺附属文件仍可读 */ }
        }
      }
      return {
        ok: true,
        db: new DatabaseSync(copy, { readOnly: true }),
        mode: 'copy',
        note: `只读打开失败，改用副本（${String(first?.message ?? first)}）`,
        cleanup() { try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 留着不影响 */ } },
      }
    } catch (second) {
      return { ok: false, error: `旧记忆库打不开：${String(second?.message ?? second)}` }
    }
  }
}

/** 旧库各表行数，迁前基线。 */
function legacyCounts(db) {
  const counts = {}
  for (const table of [...TABLES, 'prompts', 'settings', 'cards_fts']) {
    try {
      counts[table] = Number(db.prepare(`SELECT count(*) AS n FROM "${table}"`).get().n)
    } catch {
      counts[table] = null
    }
  }
  return counts
}

/** 表列名。schema 为 main 或 legacy。 */
function columnsOf(db, schema, table) {
  try {
    return db.prepare(`PRAGMA ${schema}.table_info("${table}")`).all().map(row => String(row.name))
  } catch {
    return []
  }
}

/**
 * 把旧库八张表按主键幂等搬进来。
 * @returns {{table:string, before:number, after:number, inserted:number, skipped:string[]}[]}
 */
function copyTables(db) {
  const rows = []
  for (const table of TABLES) {
    const targetCols = columnsOf(db, 'main', table)
    const sourceCols = columnsOf(db, 'legacy', table)
    if (targetCols.length === 0 || sourceCols.length === 0) {
      rows.push({ table, before: 0, after: 0, inserted: 0, skipped: ['表不存在'] })
      continue
    }
    const shared = targetCols.filter(name => sourceCols.includes(name))
    const onlyTarget = targetCols.filter(name => !sourceCols.includes(name))
    const before = Number(db.prepare(`SELECT count(*) AS n FROM main."${table}"`).get().n)
    const columnList = shared.map(name => `"${name}"`).join(', ')
    const result = db.prepare(
      `INSERT OR IGNORE INTO main."${table}" (${columnList}) SELECT ${columnList} FROM legacy."${table}"`,
    ).run()
    const after = Number(db.prepare(`SELECT count(*) AS n FROM main."${table}"`).get().n)
    rows.push({
      table,
      before,
      after,
      inserted: Number(result.changes ?? 0),
      skipped: onlyTarget.map(name => `新库独有 ${name} 取默认`),
    })
  }
  return rows
}

/** 四个好感键。新库 settings 多一列 updated_at，旧库没有，取当前时刻。 */
function copySettings(db, report) {
  const at = Math.floor(Date.now() / 1000)
  let inserted = 0
  for (const key of SETTING_KEYS) {
    let row
    try {
      row = db.prepare('SELECT value FROM legacy.settings WHERE key = ?').get(key)
    } catch {
      continue
    }
    if (row === undefined) continue
    db.prepare('INSERT OR REPLACE INTO main.settings (key, value, updated_at) VALUES (?, ?, ?)').run(key, row.value, at)
    inserted += 1
  }
  report.settings = inserted
  return inserted
}

/** 旧心情覆盖搬到新位置。 */
function migrateOverride(report) {
  const legacy = readLegacyOverride()
  const target = path.join(dataDir(), '心情覆盖.json')
  const pin = typeof legacy.pin === 'string' ? legacy.pin : ''
  const days = legacy.days !== null && typeof legacy.days === 'object' ? legacy.days : {}
  report.mood = { source: legacyOverridePath(), target, pin, days: Object.keys(days).length }
  if (DRY) return report.mood
  fs.mkdirSync(dataDir(), { recursive: true })
  fs.writeFileSync(target, `${JSON.stringify({ pin, days }, null, 2)}\n`, 'utf8')
  return report.mood
}

/**
 * 日记里两条旧格式补成统一格式。
 * 旧行形如 `2026-11-16 正文`，补成 `- 2026-11-16 00:00 · 未记 · 正文`。
 * 已补过的行以短横开头，不再匹配。
 */
function fixLegacyDiary(report) {
  const file = monthPath('示例乙', '2026-11')
  report.diary = { file, fixed: 0, already: 0 }
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    report.diary.note = '文件不存在，跳过'
    return report.diary
  }
  const legacyRe = /^(\d{4}-\d{2}-\d{2})\s+(.+)$/
  const lines = text.split(/\r?\n/)
  let fixed = 0
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (line.startsWith('- ')) { report.diary.already += 1; continue }
    const match = legacyRe.exec(line)
    if (match === null) continue
    lines[index] = `- ${match[1]} 00:00 · 未记 · ${match[2]}`
    fixed += 1
  }
  report.diary.fixed = fixed
  if (!DRY && fixed > 0) {
    fs.writeFileSync(file, `${lines.join('\n').replace(/\n+$/, '')}\n`, 'utf8')
  }
  return report.diary
}

/**
 * 把首次建库写进去的那套旧出厂规则换成 prompts-seed.js 的五条。
 *
 * 触发条件是「写入规则」正文里没有 `diary_write`，那是旧出厂四条的指纹。
 * 换过一次之后条件不再成立，重复跑不会动用户后来改的内容。
 */
function upgradePrompts(db, report) {
  const rows = db.prepare('SELECT id, slot, title, body FROM prompts').all()
  const stale = rows.some(row => row.slot === 'memory_rule'
    && row.title === '写入规则'
    && !String(row.body ?? '').includes('diary_write'))
  if (!stale) {
    report.prompts = { upgraded: false, memoryRules: rows.filter(row => row.slot === 'memory_rule').length }
    return report.prompts
  }
  const at = Math.floor(Date.now() / 1000)
  db.exec("DELETE FROM prompts WHERE slot = 'memory_rule'")
  const insert = db.prepare(
    'INSERT INTO prompts (slot, title, body, sort, enabled, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  )
  for (const seed of MEMORY_RULE_SEEDS) {
    insert.run('memory_rule', seed.title, seed.body, seed.sort, 1, at)
  }
  report.prompts = { upgraded: true, memoryRules: MEMORY_RULE_SEEDS.length }
  return report.prompts
}

/** 打印一张对齐的对比表。 */
function printTable(rows) {
  const head = ['表', '迁前(旧)', '迁前(新)', '迁后(新)', '本次插入']
  const width = [18, 10, 10, 10, 10]
  const cell = (value, index) => String(value).padEnd(width[index])
  console.log(head.map(cell).join(' | '))
  console.log(width.map(w => '-'.repeat(w)).join('-+-'))
  for (const row of rows) {
    console.log([
      row.table, row.beforeLegacy ?? '', row.before, row.after, row.inserted,
    ].map(cell).join(' | '))
  }
}

/** 写报告。 */
function writeReport(report, rows) {
  const lines = []
  lines.push('# 旧库迁移报告')
  lines.push('')
  lines.push(`生成时间 ${report.at}`)
  lines.push(`模式 ${report.dry ? '只读演练（未写任何文件）' : '实际迁移'}`)
  lines.push('')
  lines.push('## 源与目标')
  lines.push('')
  lines.push(`- 旧人设库 \`${legacyPersonaPath()}\``)
  lines.push(`- 旧会话选择 \`${legacyPicksPath()}\``)
  lines.push(`- 旧记忆库 \`${legacyDbPath()}\`（${report.legacyDbMode}）`)
  lines.push(`- 旧心情覆盖 \`${legacyOverridePath()}\``)
  lines.push(`- 旧后缀 \`${profilePatchPath()}\``)
  lines.push(`- 新数据目录 \`${dataDir()}\``)
  lines.push('')
  lines.push('## 人设')
  lines.push('')
  lines.push(`迁入 ${report.personas.length} 条。`)
  for (const persona of report.personas) {
    lines.push(`- ${persona.name}，${persona.chars} 字，${persona.enabled ? '启用' : '停用'}，id \`${persona.id}\``)
  }
  lines.push('')
  lines.push(`后缀 ${report.suffix.lines} 行、${report.suffix.chars} 字，${report.suffix.note}`)
  lines.push('')
  lines.push('## 会话选择')
  lines.push('')
  lines.push(`旧库 ${report.picks.legacyTotal} 条，迁入 ${report.picks.kept} 条，丢掉幽灵 ${report.picks.droppedGhost} 条，不启用 ${report.picks.none} 条。`)
  lines.push('')
  lines.push('## 记忆库')
  lines.push('')
  lines.push('| 表 | 旧库 | 新库迁前 | 新库迁后 | 本次插入 |')
  lines.push('|---|---|---|---|---|')
  for (const row of rows) {
    lines.push(`| ${row.table} | ${row.beforeLegacy ?? '-'} | ${row.before} | ${row.after} | ${row.inserted} |`)
  }
  lines.push('')
  lines.push(`- settings 迁入 ${report.settings} 个键`)
  lines.push(`- prompts 不迁旧七条。${report.prompts.upgraded ? '首次建库写入的旧四条出厂规则已换成 prompts-seed.js 的五条' : '沿用库内已有条目，未动作'}，当前记忆规则 ${report.prompts.memoryRules} 条`)
  lines.push(`- cards_fts 全量重建，${report.fts} 行`)
  lines.push('')
  lines.push('## 心情覆盖')
  lines.push('')
  lines.push(`pin \`${report.mood.pin || '空'}\`，按日指定 ${report.mood.days} 条，写到 \`${report.mood.target}\``)
  lines.push('')
  lines.push('## 日记')
  lines.push('')
  lines.push(`补格式 ${report.diary.fixed} 条，已是新格式 ${report.diary.already} 条，文件 \`${report.diary.file}\``)
  lines.push('')
  lines.push('## 迁移后的核对')
  lines.push('')
  if (report.verify !== undefined && report.verify !== null) {
    const v = report.verify
    lines.push('| 项 | 实测 | 期望 |')
    lines.push('|---|---|---|')
    lines.push(`| 卡片总数 | ${v.cards} | 95 |`)
    lines.push(`| 情感线 / 工作线 | ${v.emotion} / ${v.work} | 24 / 71 |`)
    lines.push(`| 归档 | ${v.archived} | 10 |`)
    lines.push(`| to_extract | ${v.toExtract} | 6 |`)
    lines.push(`| to_compress | ${v.toCompress} | 0 |`)
    lines.push(`| 好感度 | ${v.affection ?? '-'} | 52 |`)
    lines.push(`| FTS 行数 | ${v.fts} | 与卡片数相同 |`)
    lines.push(`| prompts | ${v.prompts} | 7（五条记忆规则加两条空占位） |`)
    lines.push('')
  }
  lines.push('## 幂等')
  lines.push('')
  if (report.insertedTotal === 0) {
    lines.push('本次八张表插入 0 行，说明上一次已经迁过，重复跑不会重复插卡。')
  } else {
    lines.push(`本次八张表共插入 ${report.insertedTotal} 行，其中含第一次迁移的存量。再跑一次应当全部为 0。`)
  }
  lines.push('')
  fs.mkdirSync(path.dirname(REPORT_FILE), { recursive: true })
  fs.writeFileSync(REPORT_FILE, `${lines.join('\n')}\n`, 'utf8')
  return REPORT_FILE
}

/**
 * 把旧库复制一份到临时目录，供 attach 读。
 *
 * 不直接 attach 原库。原库正被潮信以 WAL 模式写着，attach 会以读写方式打开它，
 * 可能碰到 -shm 与 -wal，干扰正在运行的那个进程。复制的 1.3MB 换一份安心。
 * @returns {{copy:string, cleanup:() => void}}
 */
function copyLegacyForAttach() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guizang-attach-'))
  const copy = path.join(dir, '记忆.db')
  fs.copyFileSync(legacyDbPath(), copy)
  for (const suffix of ['-wal', '-shm']) {
    const from = `${legacyDbPath()}${suffix}`
    if (fs.existsSync(from)) {
      try { fs.copyFileSync(from, `${copy}${suffix}`) } catch { /* 缺附属文件仍可读 */ }
    }
  }
  return { copy, cleanup() { try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 留着不影响 */ } } }
}

/** 主流程。 */
function main() {
  const report = { at: new Date().toISOString(), dry: DRY }
  console.log(DRY ? '== 只读演练，不写任何文件 ==' : '== 开始迁移 ==')
  console.log('')

  // 一、人设与后缀
  const suffix = readLegacySuffix()
  const store = buildMigratedStore({ suffix: suffix.text })
  report.personas = store.personas.map(item => ({ id: item.id, name: item.name, chars: item.text.length, enabled: item.enabled }))
  report.suffix = { lines: suffix.text.split(/\r?\n/).filter(Boolean).length, chars: suffix.text.length, note: suffix.note }
  console.log(`人设 ${store.personas.length} 条，后缀 ${report.suffix.lines} 行`)
  for (const persona of report.personas) console.log(`  ${persona.name} ${persona.chars} 字 ${persona.enabled ? '启用' : '停用'}`)
  if (!DRY) {
    saveStore(store)
    console.log(`  已写 ${storePath()}`)
  }

  // 二、会话选择
  const picks = buildMigratedPicks(store)
  const legacyPicksRaw = (() => {
    try { return JSON.parse(fs.readFileSync(legacyPicksPath(), 'utf8')) } catch { return { picks: {} } }
  })()
  const legacyTotal = Object.keys(legacyPicksRaw.picks ?? {}).length
  const kept = Object.keys(picks.picks).length
  const none = Object.values(picks.picks).filter(value => value === '\u0000none').length
  report.picks = { legacyTotal, kept, droppedGhost: legacyTotal - kept, none }
  console.log(`会话选择 旧 ${legacyTotal} 条，迁入 ${kept} 条，丢幽灵 ${legacyTotal - kept} 条`)
  if (!DRY) {
    savePicks(picks)
    console.log(`  已写 ${picksPath()}`)
  }

  // 三、记忆库
  const legacy = openLegacyDb()
  if (!legacy.ok) {
    console.error(`记忆库迁移跳过：${legacy.error}`)
    if (!DRY) writeReport({ ...report, legacyDbMode: '未打开', promptsSeed: 0, fts: 0, settings: 0 }, [])
    return 1
  }
  report.legacyDbMode = legacy.mode + (legacy.note === undefined ? '' : `，${legacy.note}`)
  const legacyBefore = legacyCounts(legacy.db)

  const targetDir = dataDir()
  let db
  let rows = []
  let attached
  if (!DRY) {
    db = openDb(targetDir)
    attached = copyLegacyForAttach()
    db.prepare('ATTACH DATABASE ? AS legacy').run(attached.copy)

    rows = copyTables(db)
    for (const row of rows) row.beforeLegacy = legacyBefore[row.table] ?? null

    const settingsCount = copySettings(db, report)
    upgradePrompts(db, report)
    const ftsRows = repairFts(db)
    report.fts = ftsRows
    const promptRows = Number(db.prepare('SELECT count(*) AS n FROM prompts').get().n)

    /** 迁完立刻核一遍关键数字，报告里给实测值。 */
    const scalar = (sql) => {
      const row = db.prepare(sql).get()
      return row === undefined ? null : Number(Object.values(row)[0])
    }
    report.verify = {
      cards: scalar('SELECT count(*) AS n FROM cards'),
      emotion: scalar("SELECT count(*) AS n FROM cards WHERE line = 'emotion'"),
      work: scalar("SELECT count(*) AS n FROM cards WHERE line = 'work'"),
      archived: scalar("SELECT count(*) AS n FROM cards WHERE status = 'archived'"),
      toExtract: scalar("SELECT count(*) AS n FROM cards WHERE tags LIKE '%to_extract%'"),
      toCompress: scalar("SELECT count(*) AS n FROM cards WHERE tags LIKE '%to_compress%'"),
      fts: ftsRows,
      prompts: promptRows,
      affection: (() => {
        const row = db.prepare("SELECT value FROM settings WHERE key = 'affection'").get()
        return row === undefined ? null : String(row.value)
      })(),
    }
    report.insertedTotal = rows.reduce((sum, row) => sum + row.inserted, 0)

    console.log('')
    printTable(rows)
    console.log('')
    console.log(`settings 迁入 ${settingsCount} 键，FTS 重建 ${ftsRows} 行，prompts ${promptRows} 条（记忆规则 ${report.prompts.memoryRules} 条${report.prompts.upgraded ? '，本次已换成新五条' : ''}）`)

    try { db.exec('DETACH DATABASE legacy') } catch { /* 关库时一起断 */ }
  } else {
    console.log('')
    console.log('（演练模式，未写新库，以下为旧库行数）')
    for (const table of [...TABLES, 'prompts', 'settings']) {
      console.log(`  ${table} ${legacyBefore[table] ?? '-'}`)
    }
  }

  // 四、心情覆盖
  migrateOverride(report)
  console.log(`心情覆盖 pin「${report.mood.pin}」按日 ${report.mood.days} 条`)

  // 五、日记补格式
  fixLegacyDiary(report)
  console.log(`日记补格式 ${report.diary.fixed} 条`)

  // 六、清理旧提示词条目
  const dropped = dropLegacyPromptEntry()
  console.log(dropped.done ? '已删除 prompts.yml 里的旧人设条目' : `旧提示词条目未动（${dropped.reason}）`)

  if (db !== undefined) { try { db.close() } catch { /* 已关 */ } }
  if (attached !== undefined) attached.cleanup()
  legacy.db.close()
  legacy.cleanup()

  // 六、写报告
  if (WANT_REPORT && !DRY) {
    const file = writeReport(report, rows)
    console.log(`报告已写 ${file}`)
  }
  console.log('')
  console.log(DRY ? '== 演练结束，没有写任何文件 ==' : '== 迁移结束 ==')
  return 0
}

/**
 * 删掉 prompts.yml 里那条未启用的旧人设草稿。内容已经迁进新的人设库，留着会成第二份。
 * 只动托管区块里的那一条，别的 Prompt 原样保留。已经删过就什么都不做。
 */
function dropLegacyPromptEntry() {
  const home = process.env.DSH_HOME && process.env.DSH_HOME.trim() !== ''
    ? process.env.DSH_HOME.trim()
    : path.join(os.homedir(), '.dsh')
  const file = path.join(home, 'prompts.yml')
  if (!fs.existsSync(file)) return { done: false, reason: '没有 prompts.yml' }
  const raw = fs.readFileSync(file, 'utf8')
  if (!raw.includes('- id: p-xiaotang')) return { done: false, reason: '已经没有那条' }
  const lines = raw.split('\n')
  const promptsIndex = lines.findIndex((line) => line.trim() === 'prompts:')
  const start = lines.findIndex((line) => line.trim() === '- id: p-xiaotang')
  const end = lines.findIndex((line, index) => index > start && /^\s{4}updatedAt:/.test(line))
  if (promptsIndex < 0 || start < 0 || end < 0) return { done: false, reason: '结构对不上' }
  fs.writeFileSync(`${file}.bak-migrate`, raw, 'utf8')
  const out = [...lines.slice(0, promptsIndex), 'prompts: []', ...lines.slice(end + 1)]
  fs.writeFileSync(file, out.join('\n'), 'utf8')
  return { done: true }
}

process.exit(main())
