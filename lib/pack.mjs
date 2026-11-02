// Pack: 出厂层和她家之间那一层合并。
//
// 规则只有一条：**她没动过的跟着版本走，她动过的永远不被覆盖**（DESIGN-FILES.md §5）。
// 这里不碰记忆、不碰动作库，只管 IDENTITY.md / SOUL.md 和 pack.json / pack.lock.json。
//
// 纯文件操作，不依赖宿主；可以在 node 里直接跑（见 /tmp 的验收脚本）。

import { readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

const ID_RE = /^[a-z][a-z0-9-]{1,31}$/

/** 她名下每个字段对应出厂层哪个目录。 */
const FOLDERS = {
  character: 'characters',
  voice: 'voices',
  motion: 'motions',
  seeds: 'seeds',
}

export const DEFAULT_PACK = {
  schema: 'pack/1',
  id: 'whale-girl-default',
  character: 'whale-girl',
  voice: 'childlike',
  motion: 'whale-girl',
  seeds: 'whale-girl',
}

/** 每个出厂文件落到她家的哪个名字。 */
const MERGED = [
  { dest: 'IDENTITY.md', field: 'character', file: 'CHARACTER.md' },
  { dest: 'SOUL.md', field: 'voice', file: 'VOICE.md' },
]

const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex')

async function readText(path) {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return null
  }
}

async function readJson(path) {
  const raw = await readText(path)
  if (raw === null) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

/** 坏掉的 id 退回出厂默认，文件本身不动（她的选择不能因为我们看不懂就没了）。 */
export function resolvePack(raw, personas) {
  const pack = { ...DEFAULT_PACK, ...(raw && typeof raw === 'object' ? raw : {}) }
  const problems = []
  for (const field of Object.keys(FOLDERS)) {
    const value = String(pack[field] ?? '')
    if (!ID_RE.test(value)) {
      problems.push(`${field} 不合规：${JSON.stringify(value)}`)
      pack[field] = DEFAULT_PACK[field]
      continue
    }
    if (!existsSync(join(personas, FOLDERS[field], value))) {
      problems.push(`${field} 指向不存在的 ${FOLDERS[field]}/${value}`)
      pack[field] = DEFAULT_PACK[field]
    }
  }
  return { pack, problems }
}

/**
 * 一次合并。返回这次动了什么，调用方负责写日志和日记。
 *
 * mode = 'baseline'：第一次跑（没有 pack.lock.json）。**一个文件都不改**，
 *   只把出厂 hash 记成基线——他现在的 SOUL/IDENTITY 是手工部署的，第一刀不能砍下去。
 * mode = 'merge'：按 hash 三分支。
 */
export async function syncPack({ packageRoot, workspace, log = () => {} }) {
  const personas = join(packageRoot, 'personas')
  const packPath = join(workspace, 'pack.json')
  const lockPath = join(workspace, 'pack.lock.json')
  const rawPack = await readJson(packPath)
  const { pack, problems } = resolvePack(rawPack, personas)
  for (const problem of problems) log(`pack: ${problem}（这一项退回出厂默认）`)

  const lock = await readJson(lockPath)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const result = {
    mode: lock ? 'merge' : 'baseline',
    stamp,
    pack,
    seeded: [],
    updated: [],
    kept: [],
    written: [],
  }
  const nextLock = {}

  for (const item of MERGED) {
    const from = join(personas, FOLDERS[item.field], pack[item.field], item.file)
    const rel = `${FOLDERS[item.field]}/${pack[item.field]}/${item.file}`
    const factory = await readText(from)
    if (factory === null) {
      log(`pack: 出厂没有 ${rel}，跳过 ${item.dest}`)
      if (lock && lock[item.dest]) nextLock[item.dest] = lock[item.dest]
      continue
    }
    const factorySha = sha256(factory)
    const destPath = join(workspace, item.dest)
    const hers = await readText(destPath)
    const recorded = String(lock?.[item.dest]?.sha ?? '')

    if (hers === null) {
      // 没这个文件：从出厂拷一份，不算覆盖
      await writeFile(destPath, factory)
      result.seeded.push(item.dest)
    } else if (!lock) {
      // 第一次跑：只记基线，什么都不动
    } else if (recorded && sha256(hers) === recorded) {
      // 她没动过：跟着版本走，旧版留一份
      if (sha256(hers) !== factorySha) {
        await writeFile(`${destPath}.bak-${stamp}`, hers)
        await writeFile(destPath, factory)
        result.updated.push(item.dest)
      }
    } else if (recorded !== factorySha) {
      // 她动过：保留她的，新版放 .new；同样的内容不重复写、不重复记日记
      const nextPath = `${destPath}.new`
      const existing = await readText(nextPath)
      if (existing !== factory) await writeFile(nextPath, factory)
      result.kept.push(item.dest)
    }
    nextLock[item.dest] = { from: rel, sha: factorySha }
  }

  await writeFile(lockPath, `${JSON.stringify(nextLock, null, 2)}\n`)
  if (rawPack === null) {
    await writeFile(packPath, `${JSON.stringify(pack, null, 2)}\n`)
    result.written.push('pack.json')
  }
  return result
}
