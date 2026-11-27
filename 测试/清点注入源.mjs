/**
 * 注入源清点。扫 profile 里已装与已启用的插件，找出谁在往系统提示加东西。
 *
 * 静态扫描只给候选，不给结论。命中的规则四条。
 *  1. `systemPrompt.section(` —— 直接注册分段。
 *  2. `systemPrompt.register(` 或 `promptSection(` —— 旧写法。
 *  3. `assembleContext(` —— 组装期改写上下文。
 *  4. `system-prompt/assemble` 钩子或 `sections.push(` —— 组装期往段列表里塞。
 *
 * 真正生效的结果以运行时为准：重启后抓一份系统提示，或看各插件自己的状态接口。
 *
 * 用法
 *   node 归藏/测试/清点注入源.mjs
 *   node 归藏/测试/清点注入源.mjs --json > 注入源.json
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

/** profile 目录。 */
function profileDir() {
  const env = process.env.GUIZANG_PROFILE_DIR || process.env.DSH_PROFILE_DIR
  if (typeof env === 'string' && env.trim() !== '') return path.resolve(env.trim())
  const home = process.env.DSH_HOME && process.env.DSH_HOME.trim() !== ''
    ? process.env.DSH_HOME.trim()
    : path.join(os.homedir(), '.dsh')
  return path.join(home, 'profiles', 'desktop')
}

/** 读 JSON，失败给 undefined。 */
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return undefined }
}

/** 命中规则。 */
const RULES = [
  { key: 'section', re: /systemPrompt\s*\.\s*section\s*\(/ },
  { key: 'register', re: /systemPrompt\s*\.\s*register\s*\(|promptSection\s*\(/ },
  { key: 'assemble', re: /assembleContext\s*\(/ },
  { key: 'assemble-hook', re: /system-prompt\/assemble|sections\s*\.\s*push\s*\(/ },
]

/** 跳过的大目录与文件。 */
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', '.git', '测试', 'test', 'tests', '__tests__'])
const SOURCE_RE = /\.(js|mjs|cjs|ts)$/
const MAX_FILE_BYTES = 2 * 1024 * 1024

/**
 * 扫一个包里的注入点。
 * @param {string} dir
 * @returns {{file:string, line:number, rule:string, text:string}[]}
 */
function scanPackage(dir) {
  const hits = []
  const walk = (current) => {
    let entries
    try { entries = fs.readdirSync(current, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue
        walk(path.join(current, entry.name))
        continue
      }
      if (!entry.isFile() || !SOURCE_RE.test(entry.name)) continue
      const file = path.join(current, entry.name)
      let stat
      try { stat = fs.statSync(file) } catch { continue }
      if (stat.size > MAX_FILE_BYTES) continue
      let text
      try { text = fs.readFileSync(file, 'utf8') } catch { continue }
      const lines = text.split(/\r?\n/)
      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index]
        if (line.trim().startsWith('//') || line.trim().startsWith('*')) continue
        for (const rule of RULES) {
          if (rule.re.test(line)) {
            hits.push({
              file: path.relative(dir, file),
              line: index + 1,
              rule: rule.key,
              text: line.trim().slice(0, 120),
            })
            break
          }
        }
      }
    }
  }
  walk(dir)
  return hits
}

/** 收集要扫的包。 */
function packagesOf(profile) {
  const pkg = readJson(path.join(profile, 'package.json')) ?? {}
  const deps = Object.keys(pkg?.dependencies ?? {})
  const bundles = Array.isArray(pkg?.dsh?.profile?.bundles) ? pkg.dsh.profile.bundles : []
  const names = new Set([...deps, ...bundles])
  const out = []
  for (const name of names) {
    const dir = path.join(profile, 'node_modules', name)
    let real = dir
    try { real = fs.realpathSync(dir) } catch { out.push({ name, dir: null, real: null }); continue }
    out.push({ name, dir, real })
  }
  return { names: [...names].sort(), entries: out.sort((a, b) => a.name.localeCompare(b.name)) }
}

const profile = profileDir()
const { names, entries } = packagesOf(profile)
const results = []
for (const entry of entries) {
  if (entry.real === null) { results.push({ ...entry, hits: [], note: '未安装' }); continue }
  const hits = scanPackage(entry.real)
  results.push({ ...entry, hits })
}

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ profile, packages: names.length, results }, null, 2))
  process.exit(0)
}

console.log(`profile ${profile}`)
console.log(`扫 ${names.length} 个包，其中 ${results.filter(item => item.hits.length > 0).length} 个命中注入点`)
console.log('')
const withHits = results.filter(item => item.hits.length > 0)
if (withHits.length === 0) {
  console.log('没有命中。要么这些包确实不碰系统提示，要么注入点写在被跳过的目录里，需人工再看。')
}
for (const item of withHits) {
  console.log(`== ${item.name}`)
  for (const hit of item.hits.slice(0, 8)) {
    console.log(`   ${hit.rule}  ${hit.file}:${hit.line}`)
    console.log(`      ${hit.text}`)
  }
  if (item.hits.length > 8) console.log(`   …另有 ${item.hits.length - 8} 处`)
  console.log('')
}
console.log('以上是静态候选。真正生效的以运行时系统提示为准，重启后抓一份对照。')
