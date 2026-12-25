// Zero-dependency persistent store for the Bloo E2EE Relay server.
// Uses atomic JSON writes (compatible with Node 20/22/24 without native addons).
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const INBOX_TTL_MS = 7 * 24 * 60 * 60 * 1000
const MAX_INBOX_PER_BRAIN = 100
const MAX_CT_CHARS = 360_000 // ~256KB binary ciphertext in base64url

function sha256Hex(value) {
  return createHash('sha256').update(String(value)).digest('hex')
}

function safeEqualHex(a, b) {
  const ba = Buffer.from(String(a || ''), 'hex')
  const bb = Buffer.from(String(b || ''), 'hex')
  if (ba.length === 0 || ba.length !== bb.length) return false
  return timingSafeEqual(ba, bb)
}

function writeJsonAtomic(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 })
  renameSync(tmp, filePath)
}

function readJsonSafe(filePath, fallback) {
  if (!filePath || !existsSync(filePath)) return fallback
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'))
  } catch {
    return fallback
  }
}

export function createRelayStore({ dataDir = '', nowFn = Date.now } = {}) {
  const brainsPath = dataDir ? join(dataDir, 'brains.json') : ''
  const inboxDir = dataDir ? join(dataDir, 'inbox') : ''
  const now = () => Number(nowFn())

  const brainsData = readJsonSafe(brainsPath, { v: 1, brains: {} })
  if (!brainsData.brains || typeof brainsData.brains !== 'object') brainsData.brains = {}
  const inboxCache = new Map() // brainId -> Array<{ key, deviceId, clientMsgId, queuedAt, frame }>

  function persistBrains() {
    if (!brainsPath) return
    writeJsonAtomic(brainsPath, brainsData)
  }

  function inboxPath(brainId) {
    if (!inboxDir || !UUID_RE.test(brainId)) return ''
    return join(inboxDir, `${brainId.toLowerCase()}.json`)
  }

  function loadInbox(brainId) {
    if (inboxCache.has(brainId)) return inboxCache.get(brainId)
    const p = inboxPath(brainId)
    const raw = p ? readJsonSafe(p, { v: 1, items: [] }) : { v: 1, items: [] }
    const list = Array.isArray(raw?.items) ? raw.items : []
    inboxCache.set(brainId, list)
    return list
  }

  function persistInbox(brainId) {
    const p = inboxPath(brainId)
    if (!p) return
    writeJsonAtomic(p, { v: 1, items: loadInbox(brainId) })
  }

  function pruneInbox(brainId, nowMs = now()) {
    const list = loadInbox(brainId)
    const cutoff = nowMs - INBOX_TTL_MS
    const next = list.filter((item) => item && Number(item.queuedAt) > cutoff)
    if (next.length !== list.length) {
      inboxCache.set(brainId, next)
      persistInbox(brainId)
    }
    return next
  }

  return {
    verifyOrRegisterBrain(brainId, brainSecret) {
      const id = String(brainId || '').trim().toLowerCase()
      const secret = String(brainSecret || '')
      if (!UUID_RE.test(id) || secret.length < 24) return { ok: false, code: 'INVALID_BRAIN_AUTH' }
      const secretHash = sha256Hex(secret)
      const existing = brainsData.brains[id]
      if (!existing) {
        brainsData.brains[id] = {
          secretHash,
          devices: {},
          updatedAt: new Date(now()).toISOString(),
        }
        persistBrains()
        return { ok: true, brainId: id, created: true }
      }
      if (!safeEqualHex(existing.secretHash, secretHash)) {
        return { ok: false, code: 'BRAIN_SECRET_MISMATCH' }
      }
      return { ok: true, brainId: id, created: false }
    },

    syncBrainDevices(brainId, devicesMap) {
      const id = String(brainId || '').trim().toLowerCase()
      const entry = brainsData.brains[id]
      if (!entry) return false
      const clean = {}
      if (devicesMap && typeof devicesMap === 'object') {
        for (const [deviceId, hash] of Object.entries(devicesMap)) {
          const cleanHash = typeof hash === 'string' ? hash : hash?.relayAuthHash
          if (UUID_RE.test(deviceId) && /^[0-9a-f]{64}$/i.test(String(cleanHash || ''))) {
            clean[deviceId] = { relayAuthHash: String(cleanHash).toLowerCase() }
          }
        }
      }
      entry.devices = clean
      entry.updatedAt = new Date(now()).toISOString()
      persistBrains()
      return true
    },

    verifyDeviceRelayAuth(brainId, deviceId, relayAuthToken) {
      const bId = String(brainId || '').trim().toLowerCase()
      const dId = String(deviceId || '').trim()
      const token = String(relayAuthToken || '')
      if (!UUID_RE.test(bId) || !UUID_RE.test(dId) || token.length < 16) {
        return { ok: false, code: 'DEVICE_REVOKED' }
      }
      const entry = brainsData.brains[bId]
      const device = entry?.devices?.[dId]
      if (!device?.relayAuthHash) return { ok: false, code: 'DEVICE_REVOKED' }
      if (!safeEqualHex(device.relayAuthHash, sha256Hex(token))) {
        return { ok: false, code: 'DEVICE_REVOKED' }
      }
      return { ok: true, brainId: bId, deviceId: dId }
    },

    enqueueInbox(brainId, deviceId, frame) {
      const bId = String(brainId || '').trim().toLowerCase()
      const dId = String(deviceId || '').trim()
      const clientMsgId = String(frame?.clientMsgId || '').trim()
      if (!UUID_RE.test(bId) || !UUID_RE.test(dId) || !clientMsgId || clientMsgId.length > 128) {
        return { ok: false, code: 'INVALID_INBOX_FRAME' }
      }
      if (!frame?.iv || !frame?.ct || typeof frame.ct !== 'string' || frame.ct.length > MAX_CT_CHARS) {
        return { ok: false, code: 'INBOX_PAYLOAD_TOO_LARGE' }
      }
      const nowMs = now()
      const list = pruneInbox(bId, nowMs)
      const dedupeKey = `${dId}::${clientMsgId}`
      const existing = list.find((item) => item.key === dedupeKey)
      if (existing) {
        return { ok: true, queued: true, deduplicated: true, queuedAt: existing.queuedAt }
      }
      if (list.length >= MAX_INBOX_PER_BRAIN) {
        return { ok: false, code: 'INBOX_FULL' }
      }
      const item = {
        key: dedupeKey,
        deviceId: dId,
        clientMsgId,
        queuedAt: nowMs,
        frame: {
          v: 1,
          brainId: bId,
          deviceId: dId,
          kind: 'inbox_deliver',
          streamId: String(frame.streamId || ''),
          seq: Number(frame.seq ?? 0),
          clientMsgId,
          iv: String(frame.iv),
          ct: String(frame.ct),
        },
      }
      list.push(item)
      inboxCache.set(bId, list)
      persistInbox(bId)
      return { ok: true, queued: true, deduplicated: false, queuedAt: nowMs }
    },

    listInbox(brainId) {
      const bId = String(brainId || '').trim().toLowerCase()
      return pruneInbox(bId, now()).map((item) => ({ ...item }))
    },

    ackInbox(brainId, deviceId, clientMsgId) {
      const bId = String(brainId || '').trim().toLowerCase()
      const dedupeKey = `${String(deviceId || '').trim()}::${String(clientMsgId || '').trim()}`
      const list = loadInbox(bId)
      const next = list.filter((item) => item.key !== dedupeKey)
      if (next.length === list.length) return false
      inboxCache.set(bId, next)
      persistInbox(bId)
      return true
    },
  }
}
