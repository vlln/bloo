// Per-device pairing, E2EE brain identity, and token registry for mobile/remote clients.
// Uses Node built-in crypto/fs/path + pure WebCrypto relay-crypto.mjs (zero external deps).
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  base64UrlToBytes,
  derivePairKeys,
  encodePairingToken,
  openFrame,
  randomBase64Url,
  sealFrame,
  validateX25519PublicKey,
} from './relay-crypto.mjs'

export const DEFAULT_RELAY_URL = 'https://happy.paper2any.com/bloo-relay'

const PAIR_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
const DEFAULT_TICKET_TTL_MS = 120_000
const MAX_ACTIVE_TICKETS = 16
const RATE_LIMIT_WINDOW_MS = 120_000
const MAX_FAILED_PER_CALLER = 5
const LAST_SEEN_WRITE_INTERVAL_MS = 30_000
const VALID_PLATFORMS = new Set(['android', 'ios', 'web'])

function sha256Hex(value) {
  return createHash('sha256').update(String(value)).digest('hex')
}

function safeEqualStrings(a, b) {
  const bufA = Buffer.from(String(a || ''))
  const bufB = Buffer.from(String(b || ''))
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}

function writeJsonAtomic(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 })
  renameSync(tmpPath, filePath)
}

function readJsonSafe(filePath) {
  if (!filePath || !existsSync(filePath)) return null
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

function generatePairCode() {
  const bytes = randomBytes(8)
  let raw = ''
  for (let i = 0; i < 8; i += 1) {
    raw += PAIR_ALPHABET[bytes[i] % PAIR_ALPHABET.length]
  }
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}`
}

function normalizePairCode(code) {
  const compact = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (compact.length !== 8) return ''
  return `${compact.slice(0, 4)}-${compact.slice(4, 8)}`
}

function generateBrainKeyPairSync() {
  const { publicKey, privateKey } = generateKeyPairSync('x25519')
  const pubJwk = publicKey.export({ format: 'jwk' })
  const privJwk = privateKey.export({ format: 'jwk' })
  // Per RFC 8037, OKP X25519 JWK `x` is identically the base64url-encoded 32-byte raw public key.
  return {
    publicKeyB64: String(pubJwk.x),
    privateKeyJwk: privJwk,
  }
}

export function computeKeyFingerprintSync(pubB64) {
  if (typeof pubB64 !== 'string' || !pubB64.trim()) return ''
  try {
    const raw = base64UrlToBytes(pubB64.trim())
    if (raw.byteLength !== 32) return ''
    const hex = createHash('sha256').update(raw).digest('hex').slice(0, 16).toUpperCase()
    return `${hex.slice(0, 4)} ${hex.slice(4, 8)} ${hex.slice(8, 12)} ${hex.slice(12, 16)}`
  } catch {
    return ''
  }
}

function sanitizeDevice(record) {
  return {
    deviceId: record.deviceId,
    name: record.name,
    platform: record.platform,
    hasE2ee: Boolean(record.devicePub && record.relayAuthHash),
    fingerprint: record.devicePub ? computeKeyFingerprintSync(record.devicePub) : '',
    pairedAt: record.pairedAt,
    lastSeenAt: record.lastSeenAt,
    revokedAt: record.revokedAt ?? null,
  }
}

/**
 * Create a per-device token & E2EE brain registry persisted at `<runtimeDir>/devices.json` (mode 0600).
 * When `runtimeDir` is omitted, operates purely in memory.
 */
export function createDeviceRegistry({ runtimeDir = '', nowFn = Date.now, defaultRelayUrl = '' } = {}) {
  const devicesPath = runtimeDir ? join(runtimeDir, 'devices.json') : ''
  const resolvedDefaultRelay = (defaultRelayUrl || process.env.WHALE_RELAY_URL || DEFAULT_RELAY_URL).replace(/\/+$/, '')

  let state = null
  const tickets = new Map() // normalized pairCode -> { pairCode, pairKey, expiresAt }
  const failedByCaller = new Map() // callerKey -> number[] timestamps
  const lastSeenFlushedAt = new Map() // deviceId -> ms

  const now = () => Number(nowFn())

  function ensureState() {
    if (state) return state
    const loaded = readJsonSafe(devicesPath)
    let dirty = !loaded
    const brainId = typeof loaded?.brainId === 'string' && loaded.brainId.trim()
      ? loaded.brainId.trim()
      : randomUUID()
    const relaySecret = typeof loaded?.relaySecret === 'string' && loaded.relaySecret.length >= 24
      ? loaded.relaySecret
      : randomBase64Url(32)
    if (!loaded?.relaySecret) dirty = true
    const brainKeyPair = (loaded?.brainKeyPair?.publicKeyB64 && loaded?.brainKeyPair?.privateKeyJwk)
      ? loaded.brainKeyPair
      : generateBrainKeyPairSync()
    if (!loaded?.brainKeyPair?.publicKeyB64) dirty = true
    const lan = {
      enabled: Boolean(loaded?.lan?.enabled),
      port: Number.isInteger(loaded?.lan?.port) && loaded.lan.port >= 0 && loaded.lan.port <= 65535
        ? loaded.lan.port
        : 0,
    }
    const relay = {
      enabled: typeof loaded?.relay?.enabled === 'boolean' ? loaded.relay.enabled : false,
      url: typeof loaded?.relay?.url === 'string' && loaded.relay.url.trim()
        ? loaded.relay.url.trim().replace(/\/+$/, '')
        : resolvedDefaultRelay,
    }
    const devices = Array.isArray(loaded?.devices)
      ? loaded.devices.filter((d) => d && typeof d.deviceId === 'string' && typeof d.tokenHash === 'string')
      : []
    state = { v: 2, brainId, relaySecret, brainKeyPair, lan, relay, devices }
    if (dirty && devicesPath) {
      try {
        writeJsonAtomic(devicesPath, state)
      } catch {
        // Keep in memory if runtime dir is read-only.
      }
    }
    return state
  }

  function persistState() {
    if (!devicesPath) return
    writeJsonAtomic(devicesPath, ensureState())
  }

  function pruneTickets(nowMs = now()) {
    for (const [code, ticket] of tickets) {
      if (ticket.expiresAt <= nowMs) tickets.delete(code)
    }
    while (tickets.size >= MAX_ACTIVE_TICKETS) {
      const oldest = tickets.keys().next().value
      if (!oldest) break
      tickets.delete(oldest)
    }
  }

  function recentFailures(callerKey, nowMs) {
    const cutoff = nowMs - RATE_LIMIT_WINDOW_MS
    const list = (failedByCaller.get(callerKey) ?? []).filter((ts) => ts > cutoff)
    if (list.length) failedByCaller.set(callerKey, list)
    else failedByCaller.delete(callerKey)
    return list
  }

  function checkRateLimit(callerKey, nowMs) {
    const caller = String(callerKey || 'unknown').trim() || 'unknown'
    const fails = recentFailures(caller, nowMs)
    if (fails.length >= MAX_FAILED_PER_CALLER) {
      throw Object.assign(new Error('尝试过于频繁，请稍后再试'), {
        statusCode: 429,
        code: 'PAIR_RATE_LIMITED',
      })
    }
    return { caller, fails }
  }

  function recordFailure(caller, fails, nowMs) {
    fails.push(nowMs)
    failedByCaller.set(caller, fails)
  }

  return {
    getBrainId() {
      return ensureState().brainId
    },

    getBrainFingerprint() {
      return computeKeyFingerprintSync(ensureState().brainKeyPair.publicKeyB64)
    },

    getBrainIdentity() {
      const s = ensureState()
      return {
        brainId: s.brainId,
        relaySecret: s.relaySecret,
        publicKeyB64: s.brainKeyPair.publicKeyB64,
        privateKeyJwk: s.brainKeyPair.privateKeyJwk,
      }
    },

    getLanConfig() {
      const { enabled, port } = ensureState().lan
      return { enabled, port }
    },

    setLanConfig({ enabled, port } = {}) {
      const current = ensureState()
      if (typeof enabled === 'boolean') current.lan.enabled = enabled
      if (Number.isInteger(port) && port >= 0 && port <= 65535) current.lan.port = port
      persistState()
      return { ...current.lan }
    },

    getRelayConfig() {
      const { enabled, url } = ensureState().relay
      return { enabled, url: url || resolvedDefaultRelay }
    },

    setRelayConfig({ enabled, url } = {}) {
      const current = ensureState()
      if (typeof enabled === 'boolean') current.relay.enabled = enabled
      if (typeof url === 'string' && url.trim()) {
        current.relay.url = url.trim().replace(/\/+$/, '')
      }
      persistState()
      return { ...current.relay }
    },

    getRelaySyncMap() {
      const map = {}
      for (const d of ensureState().devices) {
        if (!d.revokedAt && d.relayAuthHash) {
          map[d.deviceId] = d.relayAuthHash
        }
      }
      return map
    },

    getDeviceCryptoRecord(deviceId) {
      const id = String(deviceId || '').trim()
      const record = ensureState().devices.find((d) => d.deviceId === id && !d.revokedAt)
      if (!record || !record.devicePub || !record.relayAuthHash) return null
      return {
        deviceId: record.deviceId,
        devicePub: record.devicePub,
        relayAuthHash: record.relayAuthHash,
      }
    },

    issuePairingTicket({ ttlMs = DEFAULT_TICKET_TTL_MS, lanUrl = '', relayUrl = '' } = {}) {
      const current = ensureState()
      const nowMs = now()
      pruneTickets(nowMs)
      let pairCode = generatePairCode()
      while (tickets.has(pairCode)) pairCode = generatePairCode()
      const pairKey = randomBase64Url(32)
      const expiresAt = nowMs + Math.max(1_000, Number(ttlMs) || DEFAULT_TICKET_TTL_MS)
      tickets.set(pairCode, { pairCode, pairKey, expiresAt })
      const effectiveRelay = String(relayUrl || current.relay.url || resolvedDefaultRelay).replace(/\/+$/, '')
      const pairToken = encodePairingToken({
        v: 1,
        relay: effectiveRelay,
        lan: lanUrl,
        brainId: current.brainId,
        brainPub: current.brainKeyPair.publicKeyB64,
        code: pairCode,
        key: pairKey,
      })
      return {
        pairCode,
        pairKey,
        pairToken,
        expiresAt: new Date(expiresAt).toISOString(),
        brainId: current.brainId,
        brainPub: current.brainKeyPair.publicKeyB64,
        brainFingerprint: computeKeyFingerprintSync(current.brainKeyPair.publicKeyB64),
        relayUrl: effectiveRelay,
      }
    },

    async redeemEncryptedPairing({ devicePub, iv, ct, streamId = '', callerKey = 'unknown' } = {}) {
      const nowMs = now()
      pruneTickets(nowMs)
      const { caller, fails } = checkRateLimit(callerKey, nowMs)

      if (!(await validateX25519PublicKey(devicePub))) {
        recordFailure(caller, fails, nowMs)
        throw Object.assign(new Error('无效的设备公钥'), {
          statusCode: 400,
          code: 'INVALID_DEVICE_KEY',
        })
      }

      const current = ensureState()
      let matchedTicket = null
      let matchedPlain = null
      let matchedKeys = null

      for (const ticket of tickets.values()) {
        if (ticket.expiresAt <= nowMs) continue
        try {
          const keys = await derivePairKeys({
            myPrivJwk: current.brainKeyPair.privateKeyJwk,
            peerPubB64: devicePub,
            pairKeyB64: ticket.pairKey,
          })
          const plain = await openFrame(keys.pairEncKey, {
            brainId: current.brainId,
            deviceId: '',
            kind: 'pair_req',
            streamId: String(streamId || ''),
            seq: 0,
            iv,
            ct,
          })
          if (normalizePairCode(plain?.pairCode) === ticket.pairCode) {
            matchedTicket = ticket
            matchedPlain = plain
            matchedKeys = keys
            break
          }
        } catch {
          // Try next active ticket.
        }
      }

      if (!matchedTicket || !matchedPlain || !matchedKeys) {
        recordFailure(caller, fails, nowMs)
        throw Object.assign(new Error('配对码无效或已过期'), {
          statusCode: 403,
          code: 'PAIR_CODE_INVALID',
        })
      }

      tickets.delete(matchedTicket.pairCode)
      failedByCaller.delete(caller)

      const deviceId = randomUUID()
      const deviceToken = `wgd_${randomBytes(32).toString('base64url')}`
      const cleanName = String(matchedPlain.name || '').trim().slice(0, 64) || 'Mobile Device'
      const cleanPlatform = VALID_PLATFORMS.has(String(matchedPlain.platform || '').toLowerCase())
        ? String(matchedPlain.platform).toLowerCase()
        : 'android'
      const iso = new Date(nowMs).toISOString()
      const record = {
        deviceId,
        name: cleanName,
        platform: cleanPlatform,
        tokenHash: sha256Hex(deviceToken),
        devicePub: String(devicePub).trim(),
        relayAuthHash: sha256Hex(matchedKeys.relayAuthToken),
        pairedAt: iso,
        lastSeenAt: iso,
        revokedAt: null,
      }
      current.devices.push(record)
      persistState()
      lastSeenFlushedAt.set(deviceId, nowMs)

      const responseFrame = await sealFrame(
        matchedKeys.pairEncKey,
        {
          brainId: current.brainId,
          deviceId,
          kind: 'pair_res',
          streamId: String(streamId || ''),
          seq: 0,
        },
        {
          ok: true,
          deviceId,
          deviceToken,
          brainId: current.brainId,
          brainPub: current.brainKeyPair.publicKeyB64,
        },
      )

      return {
        deviceId,
        deviceToken,
        brainId: current.brainId,
        device: sanitizeDevice(record),
        responseFrame,
      }
    },

    redeemPairingTicket({ pairCode, name = '', platform = 'android', callerKey = 'unknown' } = {}) {
      const nowMs = now()
      pruneTickets(nowMs)
      const { caller, fails } = checkRateLimit(callerKey, nowMs)

      const normalized = normalizePairCode(pairCode)
      const ticket = normalized ? tickets.get(normalized) : null
      if (!ticket || ticket.expiresAt <= nowMs) {
        recordFailure(caller, fails, nowMs)
        throw Object.assign(new Error('配对码无效或已过期'), {
          statusCode: 403,
          code: 'PAIR_CODE_INVALID',
        })
      }

      tickets.delete(normalized)
      failedByCaller.delete(caller)

      const current = ensureState()
      const deviceId = randomUUID()
      const deviceToken = `wgd_${randomBytes(32).toString('base64url')}`
      const cleanName = String(name || '').trim().slice(0, 64) || 'Mobile Device'
      const cleanPlatform = VALID_PLATFORMS.has(String(platform || '').toLowerCase())
        ? String(platform).toLowerCase()
        : 'android'
      const iso = new Date(nowMs).toISOString()
      const record = {
        deviceId,
        name: cleanName,
        platform: cleanPlatform,
        tokenHash: sha256Hex(deviceToken),
        pairedAt: iso,
        lastSeenAt: iso,
        revokedAt: null,
      }
      current.devices.push(record)
      persistState()
      lastSeenFlushedAt.set(deviceId, nowMs)

      return {
        deviceId,
        deviceToken,
        brainId: current.brainId,
        device: sanitizeDevice(record),
      }
    },

    verifyBearerHeader(authHeader, masterSecret = '') {
      const raw = String(authHeader || '').trim()
      if (!raw.toLowerCase().startsWith('bearer ')) return { ok: false }
      const token = raw.slice(7).trim()
      if (!token) return { ok: false }

      if (masterSecret && safeEqualStrings(token, masterSecret)) {
        return { ok: true, kind: 'owner', actorId: 'desktop' }
      }

      if (token.startsWith('wgd_')) {
        const candidateHash = Buffer.from(sha256Hex(token), 'hex')
        const list = ensureState().devices
        for (const record of list) {
          if (record.revokedAt) continue
          const storedHash = Buffer.from(record.tokenHash, 'hex')
          if (storedHash.length !== candidateHash.length) continue
          if (timingSafeEqual(storedHash, candidateHash)) {
            const nowMs = now()
            record.lastSeenAt = new Date(nowMs).toISOString()
            const prevFlush = lastSeenFlushedAt.get(record.deviceId) ?? 0
            if (nowMs - prevFlush >= LAST_SEEN_WRITE_INTERVAL_MS) {
              lastSeenFlushedAt.set(record.deviceId, nowMs)
              try {
                persistState()
              } catch {
                // Non-fatal: keep lastSeen updated in memory.
              }
            }
            return {
              ok: true,
              kind: 'device',
              actorId: record.deviceId,
              device: sanitizeDevice(record),
            }
          }
        }
      }

      return { ok: false }
    },

    listDevices({ includeRevoked = false } = {}) {
      return ensureState().devices
        .filter((d) => includeRevoked || !d.revokedAt)
        .map(sanitizeDevice)
    },

    revokeDevice(deviceId) {
      const id = String(deviceId || '').trim()
      if (!id) return false
      const target = ensureState().devices.find((d) => d.deviceId === id)
      if (!target) return false
      if (!target.revokedAt) {
        target.revokedAt = new Date(now()).toISOString()
        persistState()
      }
      return true
    },
  }
}
