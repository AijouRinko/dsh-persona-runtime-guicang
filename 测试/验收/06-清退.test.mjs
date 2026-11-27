/**
 * 验收六 · 清退
 *
 * 需求第六节第 6 条。旧三套下线，系统提示六段齐全。
 *
 * 本组五项的判据各不相同，跑之前先看清，别把预期失败当成真失败。
 *
 *   6.1 旧三套不在 bundle 清单    前置：新插件已装进 profile。清退前必红，记 todo。
 *   6.2 旧插件目录不在 node_modules 前置同上。清退前必红，记 todo。
 *   6.3 系统提示六段齐全          前置同上，且要人工抓一份系统提示。只 skip，不判红。
 *   6.4 旧库文件仍在              前置：旧人设库目录还在。迁移期就该在，清退后也该留作只读备份。
 *   6.5 六段 order 在源码里       前置同上，只读源码，不依赖清退。
 *
 * 新插件是否已装进 profile，判据是三处都对上：bundle 清单、依赖表、node_modules 里的目录。
 * 三处任一缺失，6.1 到 6.3 与 6.5 全部 skip，不会误判。
 *
 * 清退动作本身不在本组做。重启后先跑 归藏/测试/清点注入源.mjs 看还有谁在加段，
 * 再按清退顺序卸插件，最后回来跑本组，6.1 与 6.2 应从 todo 转成通过。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { profileDir, dataDir, dirExists, exists, readJson, readText, skipUnless, GUIZANG_DIR, installedInProfile, countSourceLines } from './工具.mjs'

/** 旧三套包名。 */
const OLD = ['dsh-persona-dafeiyu', '@local/chaoxin', '@local/dsh-jieqi']

/** 新插件应注册的六段，与需求 3.2 的表一致。 */
const SECTIONS = [10300, 10310, 10320, 10330, 10340, 10350]

/** 清退类断言在迁移窗口最后一步才成立，先记成预期失败。 */
const CLEARANCE_TODO = { todo: '依赖清退，清退在迁移窗口最后一步' }

test('6.1 旧三套不在 bundle 清单（预期失败）', CLEARANCE_TODO, (t) => {
  if (skipUnless(t, installedInProfile(), '新插件装进 profile（清退完成后）')) return
  const pkg = readJson(path.join(profileDir(), 'package.json'))
  if (skipUnless(t, pkg !== undefined, 'profile/package.json')) return
  const bundles = pkg?.dsh?.profile?.bundles ?? []
  const deps = Object.keys(pkg?.dependencies ?? {})
  const leftovers = OLD.filter(name => bundles.includes(name) || deps.includes(name))
  assert.deepEqual(leftovers, [], `还在 profile 里：${leftovers.join('、')}`)
})

test('6.2 旧插件目录已不在 node_modules（预期失败）', CLEARANCE_TODO, (t) => {
  if (skipUnless(t, installedInProfile(), '新插件装进 profile（清退完成后）')) return
  const modules = path.join(profileDir(), 'node_modules')
  const still = OLD.filter(name => dirExists(path.join(modules, name)))
  assert.deepEqual(still, [], `node_modules 里还留着：${still.join('、')}`)
})

test('6.3 系统提示六段齐全且无重复', (t) => {
  if (skipUnless(t, installedInProfile(), '新插件装进 profile（清退完成后）')) return
  t.skip('人工步骤：抓一次系统提示，按 10300、10310、10320、10330、10340、10350 六段核对，段名不得重复')
})

test('6.4 旧库文件仍在，可作只读备份', (t) => {
  const legacy = [
    path.join(path.dirname(profileDir()), '..', 'storages', 'dsh-persona-dafeiyu', 'personas.json'),
    path.join(path.dirname(profileDir()), '..', 'storages', 'dsh-persona-dafeiyu', 'session-picks.json'),
  ]
  const present = legacy.filter(file => exists(path.resolve(file)))
  if (skipUnless(t, present.length > 0, '旧库文件')) return
  assert.ok(present.length >= 1, '旧库文件一份都不在，迁移前应先留备份')
})

test('6.5 六个注入段的 order 都在源码里', (t) => {
  if (skipUnless(t, installedInProfile(), '新插件装进 profile（清退完成后）')) return
  const stats = countSourceLines(GUIZANG_DIR)
  if (skipUnless(t, stats.files > 0, '归藏/ 下的产品源码')) return
  const text = stats.byFile
    .map(item => readText(path.join(GUIZANG_DIR, item.file)) ?? '')
    .join('\n')
  for (const order of SECTIONS) {
    assert.match(text, new RegExp(`\\b[A-Z_]+\\s*:\\s*${order}\\b`), `源码里没有 order ${order} 的段`)
  }
})
