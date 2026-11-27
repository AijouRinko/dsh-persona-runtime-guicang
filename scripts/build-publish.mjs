// 生成发布副本。本地保持「归藏」与 @local/dsh-guizang，发布版换成人格核心与 dsh-persona-core。
//
// 用法：node scripts/build-publish.mjs
// 产物在 dist/，进去 npm publish 即可。

import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dist = join(root, 'dist')

rmSync(dist, { recursive: true, force: true })
mkdirSync(dist, { recursive: true })

for (const file of ['index.js', 'client.js', 'cordis.patch.yml', 'README.md', 'LICENSE']) {
  cpSync(join(root, file), join(dist, file))
}
cpSync(join(root, 'lib'), join(dist, 'lib'), { recursive: true })
cpSync(join(root, 'docs'), join(dist, 'docs'), { recursive: true })

// 包名带归藏（guī cáng），不占通用名。先用占位符挡住，最后再换，免得被内部标识那条规则吃掉。
const PKG_NAME = 'dsh-persona-runtime-guicang'

const RENAME = [
  ['归藏', '归藏'],
  ['@local/dsh-guizang', '__PKGNAME__'],
  ['dsh-guizang', '__PKGNAME__'],
  ['dsh-persona-runtime-guicang', '__PKGNAME__'],
  ['id: guizang', 'id: persona-runtime'],
  ['guizang', 'persona'],
  ['GUIZANG', 'PERSONA'],
  ['Guizang', 'Persona'],
  ['__PKGNAME__', PKG_NAME],
]

const exts = new Set(['.js', '.mjs', '.json', '.yml', '.md'])

function walk(dir) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const stat = statSync(full)
    if (stat.isDirectory()) {
      walk(full)
      continue
    }
    if (!exts.has(extname(entry))) continue
    let text = readFileSync(full, 'utf8')
    for (const [from, to] of RENAME) text = text.split(from).join(to)
    writeFileSync(full, text, 'utf8')
  }
}
walk(dist)

const pkgPath = join(dist, 'package.json')
// 源 package.json 也过一遍改名，description 里不能留旧名。
let pkgText = readFileSync(join(root, 'package.json'), 'utf8')
for (const [from, to] of RENAME) pkgText = pkgText.split(from).join(to)
const pkg = JSON.parse(pkgText)
pkg.name = PKG_NAME
pkg.files = ['index.js', 'client.js', 'lib', 'docs', 'cordis.patch.yml', 'README.md', 'LICENSE']
writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8')

console.log('发布副本已生成：' + dist)
console.log('下一步：cd dist && npm publish')
