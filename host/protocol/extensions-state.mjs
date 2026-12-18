// Machine-local trust & governance state store for runtime extensions (`<WHALE_RUNTIME>/extensions-state.json`).
// Shared by Host (`plugins/mcp-registry`) and Gateway (`channel-registry.mjs`) — lives in `host/protocol/`
// so Tauri bundles it automatically without crossing the `host/lib/` boundary.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const EMPTY_STATE = () => ({ version: 1, mcps: {}, channels: {}, workers: {} })

/** Deterministic JSON serialization (sorted keys) so formatting edits never break configHash. */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const keys = Object.keys(value).sort()
  const pairs = []
  for (const k of keys) {
    if (value[k] === undefined) continue
    pairs.push(`${JSON.stringify(k)}:${canonicalJson(value[k])}`)
  }
  return `{${pairs.join(',')}}`
}

/** SHA-256 hex digest of a canonicalized config object. */
export function computeConfigHash(configObj) {
  return createHash('sha256').update(canonicalJson(configObj ?? {})).digest('hex')
}

function normalizeBucket(raw) {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
}

export function createExtensionsStateStore(runtimeDir) {
  const filePath = join(runtimeDir, 'extensions-state.json')

  function readState() {
    if (!existsSync(filePath)) return EMPTY_STATE()
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
      return {
        version: 1,
        mcps: normalizeBucket(parsed?.mcps),
        channels: normalizeBucket(parsed?.channels),
        workers: normalizeBucket(parsed?.workers),
      }
    } catch {
      // Fail-closed: corrupt trust store resets to empty (all extensions require re-approval).
      return EMPTY_STATE()
    }
  }

  function writeState(state) {
    mkdirSync(dirname(filePath), { recursive: true })
    const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
    renameSync(tmp, filePath)
  }

  function assertKind(kind) {
    if (kind !== 'mcps' && kind !== 'channels' && kind !== 'workers') {
      throw new Error(`Unsupported extension kind: ${kind}`)
    }
  }

  return {
    filePath,

    readAll() {
      return readState()
    },

    getEntry(kind, id) {
      assertKind(kind)
      const state = readState()
      return state[kind][id] ?? null
    },

    /**
     * Evaluate whether an extension with `configHash` is trusted and allowed to activate.
     * Any configHash mismatch on a previously approved entry automatically downgrades to pending (tampered=true).
     */
    evaluateTrust(kind, id, configHash) {
      assertKind(kind)
      const entry = readState()[kind][id] ?? null
      if (!entry) {
        return {
          approvalStatus: 'pending',
          approved: false,
          enabled: false,
          tampered: false,
          canActivate: false,
          approvedAt: null,
        }
      }
      if (entry.approvalStatus !== 'approved') {
        return {
          approvalStatus: 'pending',
          approved: false,
          enabled: false,
          tampered: false,
          canActivate: false,
          approvedAt: null,
        }
      }
      if (entry.configHash !== configHash) {
        return {
          approvalStatus: 'pending',
          approved: false,
          enabled: false,
          tampered: true,
          canActivate: false,
          approvedAt: entry.approvedAt ?? null,
        }
      }
      const enabled = entry.enabled !== false
      return {
        approvalStatus: 'approved',
        approved: true,
        enabled,
        tampered: false,
        canActivate: enabled,
        approvedAt: entry.approvedAt ?? null,
      }
    },

    setApproved(kind, id, configHash, enabled = true) {
      assertKind(kind)
      const state = readState()
      const now = new Date().toISOString()
      state[kind][id] = {
        enabled: Boolean(enabled),
        approvalStatus: 'approved',
        configHash: String(configHash || ''),
        approvedAt: now,
      }
      writeState(state)
      return state[kind][id]
    },

    setPending(kind, id, configHash) {
      assertKind(kind)
      const state = readState()
      state[kind][id] = {
        enabled: false,
        approvalStatus: 'pending',
        configHash: String(configHash || ''),
        approvedAt: null,
      }
      writeState(state)
      return state[kind][id]
    },

    setEnabled(kind, id, enabled) {
      assertKind(kind)
      const state = readState()
      const existing = state[kind][id]
      if (!existing || existing.approvalStatus !== 'approved') {
        throw new Error(`Cannot toggle unapproved extension: ${kind}/${id}`)
      }
      existing.enabled = Boolean(enabled)
      writeState(state)
      return existing
    },

    removeEntry(kind, id) {
      assertKind(kind)
      const state = readState()
      const existed = Object.prototype.hasOwnProperty.call(state[kind], id)
      delete state[kind][id]
      if (existed) writeState(state)
      return existed
    },
  }
}
