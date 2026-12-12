import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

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
  const file = endpointsPath(runtimeDir)
  const current = readEndpoints(runtimeDir)
  current[role] = {
    ...entry,
    pid: entry?.pid ?? process.pid,
    updatedAt: new Date().toISOString(),
  }
  writeAtomic(file, current)
}

export function removeEndpoint(runtimeDir, role) {
  if (!runtimeDir || !role) return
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
}
