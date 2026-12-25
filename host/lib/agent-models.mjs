// Per-agent & per-routine independent model selection persisted at <runtimeDir>/agent-models.json (mode 0600).
// Strictly separates runtime model choices from portable <WHALE_HOME> content.
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { resolveWhaleRuntime } from '../protocol/whale-home.mjs'

export const AGENT_ID_RE = /^[a-z0-9][a-z0-9:_-]{0,63}$/i

export function normalizeAgentModelId(raw) {
  const clean = String(raw ?? '').trim()
  if (!clean || !AGENT_ID_RE.test(clean)) return ''
  return clean
}

function agentModelsPath(runtimeDir) {
  const dir = runtimeDir ? String(runtimeDir).trim() : resolveWhaleRuntime()
  return dir ? join(dir, 'agent-models.json') : ''
}

function writeJsonAtomic(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  renameSync(tmpPath, filePath)
}

export function readAgentModels(runtimeDir) {
  const filePath = agentModelsPath(runtimeDir)
  if (!filePath || !existsSync(filePath)) return {}
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf8'))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
    const out = {}
    for (const [key, val] of Object.entries(raw)) {
      const id = normalizeAgentModelId(key)
      if (!id || !val || typeof val !== 'object') continue
      const model = String(val.model ?? '').trim()
      const provider = String(val.provider ?? '').trim() || 'deepseek-official'
      if (!model) continue
      out[id] = { provider, model }
    }
    return out
  } catch {
    return {}
  }
}

export function getAgentModel(agentId, runtimeDir) {
  const id = normalizeAgentModelId(agentId)
  if (!id) return null
  const all = readAgentModels(runtimeDir)
  return all[id] ?? null
}

export function setAgentModel(agentId, selection, runtimeDir) {
  const id = normalizeAgentModelId(agentId)
  if (!id) {
    throw new Error(`Invalid agentId "${agentId}"`)
  }
  const all = readAgentModels(runtimeDir)
  const model = String(selection?.model ?? '').trim()
  if (!model) {
    delete all[id]
  } else {
    const provider = String(selection?.provider ?? '').trim() || 'deepseek-official'
    all[id] = { provider, model }
  }
  const filePath = agentModelsPath(runtimeDir)
  if (filePath) {
    writeJsonAtomic(filePath, all)
  }
  return all
}

export async function applyAgentModelSelection(controller, sessionId, agentId, { runtimeDir, logger } = {}) {
  const target = getAgentModel(agentId, runtimeDir)
  if (!target || !sessionId || typeof controller?.selectModel !== 'function') return false
  try {
    await controller.selectModel({
      sessionId,
      provider: target.provider,
      model: target.model,
    })
    return true
  } catch (err) {
    logger?.warn?.(`[whale-girl] applyAgentModelSelection(${agentId}/${sessionId} -> ${target.provider}/${target.model}) skipped: ${err instanceof Error ? err.message : String(err)}`)
    return false
  }
}
