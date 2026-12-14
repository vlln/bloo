import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

const LOCK_STALE_MS = 5_000
const LOCK_MAX_WAIT_MS = 2_000
const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4))

function sleepMs(ms) {
  Atomics.wait(SLEEP_BUF, 0, 0, ms)
}

function withEndpointsLock(runtimeDir, fn) {
  mkdirSync(runtimeDir, { recursive: true })
  const lockDir = join(runtimeDir, '.endpoints.lock')
  const deadline = Date.now() + LOCK_MAX_WAIT_MS
  let acquired = false
  while (!acquired) {
    try {
      mkdirSync(lockDir)
      acquired = true
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err
      try {
        const age = Date.now() - statSync(lockDir).mtimeMs
        if (age > LOCK_STALE_MS) rmSync(lockDir, { recursive: true, force: true })
      } catch {
        // Lock disappeared between EEXIST and stat; retry immediately.
      }
      if (Date.now() >= deadline) break
      sleepMs(4)
    }
  }
  try {
    return fn()
  } finally {
    if (acquired) {
      try { rmSync(lockDir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  }
}

export function endpointsPath(runtimeDir) {
  return join(runtimeDir, 'endpoints.json')
}

export function readEndpoints(runtimeDir) {
  if (!runtimeDir) return {}
  const file = endpointsPath(runtimeDir)
  if (!existsSync(file)) return {}
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function readEndpoint(runtimeDir, role) {
  const all = readEndpoints(runtimeDir)
  const entry = all?.[role]
  return entry && typeof entry === 'object' ? entry : null
}

function writeAtomic(file, data) {
  mkdirSync(join(file, '..'), { recursive: true })
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  renameSync(tmp, file)
}

export function writeEndpoint(runtimeDir, role, entry) {
  if (!runtimeDir || !role) return
  withEndpointsLock(runtimeDir, () => {
    const file = endpointsPath(runtimeDir)
    const current = readEndpoints(runtimeDir)
    current[role] = {
      ...entry,
      pid: entry?.pid ?? process.pid,
      updatedAt: new Date().toISOString(),
    }
    writeAtomic(file, current)
  })
}

export function removeEndpoint(runtimeDir, role) {
  if (!runtimeDir || !role) return
  withEndpointsLock(runtimeDir, () => {
    const file = endpointsPath(runtimeDir)
    if (!existsSync(file)) return
    const current = readEndpoints(runtimeDir)
    if (!(role in current)) return
    delete current[role]
    if (Object.keys(current).length === 0) {
      try { rmSync(file, { force: true }) } catch { /* ignore */ }
      return
    }
    writeAtomic(file, current)
  })
}
