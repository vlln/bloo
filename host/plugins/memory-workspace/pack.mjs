// Pack: merges factory persona files with the user's workspace without overwriting user edits.
import { readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

const ID_RE = /^[a-z][a-z0-9-]{1,31}$/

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

/** Validate pack selection fields and fall back to defaults for invalid entries. */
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
 * Three-way hash merge between factory files and the workspace copies.
 * Preserves files edited by the user and stores newer factory files as `.new`.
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
      await writeFile(destPath, factory)
      result.seeded.push(item.dest)
    } else if (!lock) {
      // First run records baseline hashes without modifying user files.
    } else if (recorded && sha256(hers) === recorded) {
      if (sha256(hers) !== factorySha) {
        await writeFile(`${destPath}.bak-${stamp}`, hers)
        await writeFile(destPath, factory)
        result.updated.push(item.dest)
      }
    } else if (recorded !== factorySha) {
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
