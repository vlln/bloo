#!/usr/bin/env node
/**
 * sync-pet-assets.mjs — 把 pet/assets/（唯一可信源）同步进 app/public/pet-assets/（构建产物）。
 *
 * 纪律：
 * - 方向单向：pet/assets/ → app/public/pet-assets/。反向改会死——app 侧的手改
 *   在下次同步时被覆盖，所以本脚本先检测分叉：目标文件与源不一致且并非旧版拷贝时
 *   报错退出，除非显式 --force（表示你确认 app 侧的改动要丢弃）。
 * - 目标里多出来的文件（源里不存在）报错列出，不自动删：可能是忘了进源的新件，
 *   也可能是该清理的死件，需要人判断后手动删或补进源。
 * - --check 模式只校验不写，给 verify/CI 用。
 *
 * 用法：node scripts/sync-pet-assets.mjs [--check] [--force]
 */
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const SRC = join(root, 'pet/assets')
const DST = join(root, 'app/public/pet-assets')

const checkOnly = process.argv.includes('--check')
const force = process.argv.includes('--force')

function md5(p) {
  return createHash('md5').update(readFileSync(p)).digest('hex')
}

/** SOURCES.md 是源侧文档，不进 app 运行时目录；点文件（.DS_Store 等）一律忽略。 */
const EXCLUDE = new Set(['SOURCES.md'])

function walk(dir, base = dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    if (name.startsWith('.')) continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...walk(p, base))
    else {
      const rel = relative(base, p)
      if (!EXCLUDE.has(rel)) out.push(rel)
    }
  }
  return out.sort()
}

if (!existsSync(SRC)) {
  console.error(`源不存在：${SRC}`)
  process.exit(1)
}

const srcFiles = walk(SRC)
const dstFiles = existsSync(DST) ? walk(DST) : []

const problems = []
const actions = []

// 源里有、目标缺失或内容不同 → 拷贝
for (const rel of srcFiles) {
  const s = join(SRC, rel)
  const d = join(DST, rel)
  if (!existsSync(d)) {
    actions.push({ op: 'copy', rel })
  } else if (md5(s) !== md5(d)) {
    if (force) {
      actions.push({ op: 'overwrite', rel })
    } else {
      problems.push(`分叉：${rel} 目标与源不一致（若是新改动请先进 pet/assets/；确认丢弃用 --force）`)
    }
  }
}

// 目标里有、源里没有 → 可能是死件或漏进源
for (const rel of dstFiles) {
  if (!srcFiles.includes(rel)) {
    problems.push(`多余：${rel} 存在于 app/public/pet-assets/ 但不在 pet/assets/（死件请手动删，漏进源请补）`)
  }
}

if (problems.length) {
  console.error(problems.map((p) => `  ✗ ${p}`).join('\n'))
  process.exit(1)
}

if (checkOnly) {
  if (actions.length) {
    console.error(`不同步：${actions.length} 个文件待拷贝`)
    process.exit(1)
  }
  console.log(`✓ pet-assets 与 pet/assets/ 一致（${srcFiles.length} 个文件）`)
  process.exit(0)
}

if (!actions.length) {
  console.log(`✓ 已是最新（${srcFiles.length} 个文件），无需同步`)
  process.exit(0)
}

for (const { op, rel } of actions) {
  const d = join(DST, rel)
  mkdirSync(dirname(d), { recursive: true })
  cpSync(join(SRC, rel), d)
  console.log(`  ${op === 'copy' ? '+' : '~'} ${rel}`)
}

// 清理目标里的空目录
const cleanEmpty = (dir) => {
  if (!existsSync(dir)) return
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) {
      cleanEmpty(p)
      if (readdirSync(p).length === 0) rmSync(p, { recursive: true })
    }
  }
}
cleanEmpty(DST)
console.log(`✓ 同步完成：${actions.length} 个文件`)
