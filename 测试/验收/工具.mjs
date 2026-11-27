/**
 * 验收测试共用件。路径、旧库基准、前置判断、断言小工具。
 *
 * 原则：产品代码与数据还没出现时，测试一律 skip 并写明在等什么，不报红。
 * 这样框架先立住，产品落地后逐项自动启用。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** 本文件目录，归藏/测试/验收。 */
const HERE = path.dirname(fileURLToPath(import.meta.url))

/** 归藏 目录，测试的上一级。 */
export const GUIZANG_DIR = path.resolve(HERE, '..', '..')

/** 工作区根目录。 */
export const WORKSPACE_ROOT = path.resolve(GUIZANG_DIR, '..')

/** 旧库快照，迁移基准。 */
export const SNAPSHOT_FILE = path.join(WORKSPACE_ROOT, 'persona-module', '验收', '旧库快照.json')

/** 取环境变量里的非空路径。 */
function envPath(name) {
  const value = process.env[name]
  return typeof value === 'string' && value.trim().length > 0 ? path.resolve(value.trim()) : undefined
}

/** DSH 家目录。 */
export function dshHome() {
  return envPath('GUIZANG_DSH_HOME') || envPath('DSH_HOME') || path.join(os.homedir(), '.dsh')
}

/** 新插件数据目录。 */
export function dataDir() {
  return path.join(dshHome(), 'storages', 'dsh-guizang')
}

/** 新插件人设库。 */
export function personaFile() {
  return path.join(dataDir(), '人设.json')
}

/** 新插件会话选择。 */
export function sessionPicksFile() {
  return path.join(dataDir(), '会话选择.json')
}

/** 新插件心情覆盖。 */
export function moodOverrideFile() {
  return path.join(dataDir(), '心情覆盖.json')
}

/** 新插件记忆库。 */
export function memoryDbFile() {
  return path.join(dataDir(), '人格.db')
}

/** 日记总目录。 */
export function diaryDir() {
  return envPath('GUIZANG_DIARY_DIR') || path.join(dshHome(), 'diary')
}

/** profile 目录。 */
export function profileDir() {
  return envPath('GUIZANG_PROFILE_DIR') || path.join(dshHome(), 'profiles', 'desktop')
}

/** 文件是否存在。 */
export function exists(file) {
  try { return fs.statSync(file).isFile() } catch { return false }
}

/** 目录是否存在。 */
export function dirExists(dir) {
  try { return fs.statSync(dir).isDirectory() } catch { return false }
}

/** 读 JSON，失败返回 undefined。 */
export function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return undefined }
}

/** 读文本，失败返回 undefined。 */
export function readText(file) {
  try { return fs.readFileSync(file, 'utf8') } catch { return undefined }
}

/** 读旧库快照。 */
export function loadSnapshot() {
  return readJson(SNAPSHOT_FILE)
}

/**
 * 前置不满足就 skip。
 * @returns {boolean} true 表示已 skip，调用方直接 return
 */
export function skipUnless(t, ready, reason) {
  if (ready) return false
  t.skip(`等待 ${reason}`)
  return true
}

/** 产品数据目录是否就绪。 */
export function productReady() {
  return dirExists(dataDir())
}

/** 产品数据目录与某个文件是否都就绪。 */
export function fileReady(file) {
  return exists(file)
}

/** 新插件是否已装进 profile。清退类断言的前置。 */
export function installedInProfile() {
  const pkg = readJson(path.join(profileDir(), 'package.json'))
  if (pkg === undefined) return false
  const bundles = Array.isArray(pkg?.dsh?.profile?.bundles) ? pkg.dsh.profile.bundles : []
  const deps = pkg?.dependencies !== null && typeof pkg?.dependencies === 'object' ? Object.keys(pkg.dependencies) : []
  return bundles.includes('@local/dsh-guizang') && deps.includes('@local/dsh-guizang')
}

/** 统计文本行数。 */
export function countLines(text, predicate = () => true) {
  if (typeof text !== 'string') return 0
  return text.split(/\r?\n/).filter(line => line.trim().length > 0 && predicate(line)).length
}

/**
 * 统计某个目录下的源码行数，排除 node_modules、dist 与测试夹具。
 * @param {string} dir
 */
export function countSourceLines(dir) {
  const EXCLUDE_DIRS = new Set(['node_modules', 'dist', 'build', '.git', '测试', 'test', 'tests', 'fixtures'])
  const EXT = /\.(js|mjs|cjs|ts|tsx|jsx)$/
  const result = { files: 0, lines: 0, byFile: [] }
  const walk = (current) => {
    let entries
    try { entries = fs.readdirSync(current, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (EXCLUDE_DIRS.has(entry.name)) continue
        walk(path.join(current, entry.name))
        continue
      }
      if (!entry.isFile() || !EXT.test(entry.name)) continue
      const full = path.join(current, entry.name)
      const text = readText(full)
      if (text === undefined) continue
      const lines = text.split(/\r?\n/).length
      result.files += 1
      result.lines += lines
      result.byFile.push({ file: path.relative(dir, full), lines })
    }
  }
  walk(dir)
  return result
}

/** 断言两个数组元素一致，失败时列出差异。 */
export function assertSameSet(assert, actual, expected, label) {
  const a = new Set(actual)
  const b = new Set(expected)
  const missing = [...b].filter(item => !a.has(item))
  const extra = [...a].filter(item => !b.has(item))
  assert.deepEqual(
    { missing, extra },
    { missing: [], extra: [] },
    `${label}不一致，缺 ${missing.join('、') || '无'}，多 ${extra.join('、') || '无'}`,
  )
}
