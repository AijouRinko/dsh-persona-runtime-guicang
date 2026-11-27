/**
 * 验收运行器。先报前置状态，再把八组验收交给 node --test 跑。
 *
 * 用法
 *   node 归藏/测试/运行验收.mjs
 *   node 归藏/测试/运行验收.mjs --list
 */
import path from 'node:path'
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  GUIZANG_DIR, WORKSPACE_ROOT, SNAPSHOT_FILE, dataDir, diaryDir, profileDir,
  dirExists, exists, readJson,
} from './验收/工具.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SUITE = path.join(HERE, '验收')

/** 新插件包名。装进 profile 与否按这个名字查。 */
const PACKAGE = '@local/dsh-guizang'

/** 测试文件列表。直接传目录会被当作模块解析，这里显式列文件。 */
const SUITE_FILES = fs.readdirSync(SUITE)
  .filter(name => name.endsWith('.test.mjs'))
  .sort()
  .map(name => path.join(SUITE, name))

/** 八条验收标准与对应测试文件。 */
const GROUPS = [
  ['一 人设', '01-人设.test.mjs'],
  ['二 记忆', '02-记忆.test.mjs'],
  ['三 好感', '03-好感.test.mjs'],
  ['四 心情', '04-心情.test.mjs'],
  ['五 日记', '05-日记.test.mjs'],
  ['六 清退', '06-清退.test.mjs'],
  ['七 代码量', '07-代码量.test.mjs'],
  ['八 工程体检', '08-工程体检.test.mjs'],
]

/**
 * 新插件是否已装进 profile。
 * 三处都要有：bundle 清单、依赖表、node_modules 里的目录。
 * @returns {{ready:boolean, detail:string}}
 */
function installState() {
  const dir = profileDir()
  const pkg = readJson(path.join(dir, 'package.json'))
  if (pkg === undefined) return { ready: false, detail: 'profile 的 package.json 读不到' }
  const bundles = Array.isArray(pkg?.dsh?.profile?.bundles) ? pkg.dsh.profile.bundles : []
  const deps = pkg?.dependencies !== null && typeof pkg?.dependencies === 'object' ? Object.keys(pkg.dependencies) : []
  const inBundles = bundles.includes(PACKAGE)
  const inDeps = deps.includes(PACKAGE)
  const inModules = dirExists(path.join(dir, 'node_modules', '@local', 'dsh-guizang'))
  const parts = [
    `bundle ${inBundles ? '有' : '无'}`,
    `依赖 ${inDeps ? '有' : '无'}`,
    `node_modules ${inModules ? '有' : '无'}`,
  ]
  return { ready: inBundles && inDeps && inModules, detail: parts.join('，') }
}

if (process.argv.includes('--list')) {
  for (const [label, file] of GROUPS) console.log(`${label}  ${file}`)
  process.exit(0)
}

/** 前置状态一览，先让人知道为什么一组会全 skip。 */
const install = installState()
const checks = [
  { label: '旧库快照', target: SNAPSHOT_FILE, ready: () => exists(SNAPSHOT_FILE) },
  {
    label: '旧人设库',
    target: path.join(process.env.GUIZANG_DSH_HOME || process.env.DSH_HOME || path.join(process.env.USERPROFILE || '', '.dsh'), 'storages', 'dsh-persona-dafeiyu', 'personas.json'),
    ready: (target) => exists(target),
  },
  { label: '新数据目录', target: dataDir(), ready: () => dirExists(dataDir()) },
  { label: '产品源码', target: GUIZANG_DIR, ready: () => dirExists(GUIZANG_DIR) },
  { label: '新插件已装进 profile', target: profileDir(), ready: () => install.ready },
  { label: '日记目录', target: diaryDir(), ready: () => dirExists(diaryDir()) },
  { label: 'profile', target: profileDir(), ready: () => dirExists(profileDir()) },
]
console.log('== 前置状态 ==')
for (const check of checks) {
  const ready = check.ready(check.target)
  const extra = check.label === '新插件已装进 profile' ? `（${install.detail}）` : ''
  console.log(`${ready ? '有' : '无'}  ${check.label}  ${check.target}${extra}`)
}
console.log('')
console.log('== 验收分组 ==')
for (const [label, file] of GROUPS) {
  const present = exists(path.join(SUITE, file))
  console.log(`${present ? '有' : '缺'}  ${label}  ${file}`)
}
console.log('')
console.log('产品代码与数据还没到位时，各子项会带「等待 …」跳过，不算失败。')
console.log('')

const result = spawnSync(process.execPath, ['--test', ...SUITE_FILES], {
  stdio: 'inherit',
  cwd: WORKSPACE_ROOT,
})

if (result.error !== undefined) {
  console.error(`启动 node --test 失败：${String(result.error.message ?? result.error)}`)
  process.exit(1)
}
process.exit(result.status === null ? 1 : result.status)
