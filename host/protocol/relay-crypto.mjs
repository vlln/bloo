// Zero-dependency WebCrypto E2EE primitives shared across Node (host/relay) and Browser/WebView (app).
// Uses ONLY Web-standard globals (crypto.subtle, TextEncoder, TextDecoder, Uint8Array) — no node:* imports.

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const B64URL_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
const B64URL_LOOKUP = new Int16Array(128).fill(-1)
for (let i = 0; i < B64URL_CHARS.length; i += 1) {
  B64URL_LOOKUP[B64URL_CHARS.charCodeAt(i)] = i
}

export function bytesToBase64Url(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]
    const has1 = i + 1 < bytes.length
    const has2 = i + 2 < bytes.length
    const b1 = has1 ? bytes[i + 1] : 0
    const b2 = has2 ? bytes[i + 2] : 0
    const triple = (b0 << 16) | (b1 << 8) | b2
    out += B64URL_CHARS[(triple >> 18) & 63]
    out += B64URL_CHARS[(triple >> 12) & 63]
    if (has1) out += B64URL_CHARS[(triple >> 6) & 63]
    if (has2) out += B64URL_CHARS[triple & 63]
  }
  return out
}

export function base64UrlToBytes(raw) {
  const clean = String(raw || '').replace(/=+$/g, '').replace(/\+/g, '-').replace(/\//g, '_')
  if (!clean) return new Uint8Array(0)
  const outLen = Math.floor((clean.length * 3) / 4)
  const out = new Uint8Array(outLen)
  let outIdx = 0
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = clean.charCodeAt(i)
    const c1 = clean.charCodeAt(i + 1)
    const v0 = c0 < 128 ? B64URL_LOOKUP[c0] : -1
    const v1 = c1 < 128 ? B64URL_LOOKUP[c1] : -1
    if (v0 < 0 || v1 < 0) throw new Error('Invalid base64url')
    const has2 = i + 2 < clean.length
    const has3 = i + 3 < clean.length
    const c2 = has2 ? clean.charCodeAt(i + 2) : 65
    const c3 = has3 ? clean.charCodeAt(i + 3) : 65
    const v2 = c2 < 128 ? B64URL_LOOKUP[c2] : -1
    const v3 = c3 < 128 ? B64URL_LOOKUP[c3] : -1
    if (v2 < 0 || v3 < 0) throw new Error('Invalid base64url')
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3
    if (outIdx < outLen) out[outIdx++] = (triple >> 16) & 255
    if (has2 && outIdx < outLen) out[outIdx++] = (triple >> 8) & 255
    if (has3 && outIdx < outLen) out[outIdx++] = triple & 255
  }
  return out
}

export function randomBase64Url(byteLen = 32) {
  const bytes = new Uint8Array(byteLen)
  globalThis.crypto.getRandomValues(bytes)
  return bytesToBase64Url(bytes)
}

export async function sha256HexWeb(input) {
  const bytes = typeof input === 'string'
    ? encoder.encode(input)
    : input instanceof Uint8Array
      ? input
      : new Uint8Array(input)
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
  const view = new Uint8Array(digest)
  let hex = ''
  for (let i = 0; i < view.length; i += 1) {
    hex += view[i].toString(16).padStart(2, '0')
  }
  return hex
}

export async function generateX25519KeyPair() {
  const pair = await globalThis.crypto.subtle.generateKey(
    { name: 'X25519' },
    true,
    ['deriveBits'],
  )
  const rawPub = new Uint8Array(await globalThis.crypto.subtle.exportKey('raw', pair.publicKey))
  const privateKeyJwk = await globalThis.crypto.subtle.exportKey('jwk', pair.privateKey)
  return {
    publicKeyB64: bytesToBase64Url(rawPub),
    privateKeyJwk,
  }
}

export async function validateX25519PublicKey(pubB64) {
  if (typeof pubB64 !== 'string' || !pubB64.trim()) return false
  try {
    const raw = base64UrlToBytes(pubB64.trim())
    if (raw.byteLength !== 32) return false
    await globalThis.crypto.subtle.importKey('raw', raw, { name: 'X25519' }, false, [])
    return true
  } catch {
    return false
  }
}

export async function computeKeyFingerprint(pubB64) {
  if (typeof pubB64 !== 'string' || !pubB64.trim()) return ''
  try {
    const raw = base64UrlToBytes(pubB64.trim())
    if (raw.byteLength !== 32) return ''
    const hex = (await sha256HexWeb(raw)).slice(0, 16).toUpperCase()
    return `${hex.slice(0, 4)} ${hex.slice(4, 8)} ${hex.slice(8, 12)} ${hex.slice(12, 16)}`
  } catch {
    return ''
  }
}

async function deriveSharedHkdfKey(myPrivJwk, peerPubB64) {
  const myPriv = await globalThis.crypto.subtle.importKey(
    'jwk',
    myPrivJwk,
    { name: 'X25519' },
    false,
    ['deriveBits'],
  )
  const peerRaw = base64UrlToBytes(peerPubB64)
  if (peerRaw.byteLength !== 32) throw new Error('Invalid X25519 public key length')
  const peerPub = await globalThis.crypto.subtle.importKey(
    'raw',
    peerRaw,
    { name: 'X25519' },
    false,
    [],
  )
  const sharedBits = await globalThis.crypto.subtle.deriveBits(
    { name: 'X25519', public: peerPub },
    myPriv,
    256,
  )
  return globalThis.crypto.subtle.importKey('raw', sharedBits, { name: 'HKDF' }, false, ['deriveKey', 'deriveBits'])
}

export async function derivePairKeys({ myPrivJwk, peerPubB64, pairKeyB64 }) {
  const hkdfKey = await deriveSharedHkdfKey(myPrivJwk, peerPubB64)
  const salt = base64UrlToBytes(pairKeyB64)
  if (salt.byteLength < 16) throw new Error('Invalid pairKey length')
  const pairEncKey = await globalThis.crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: encoder.encode('bloo-pair-enc-v1') },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
  const relayAuthBits = await globalThis.crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt, info: encoder.encode('bloo-relay-auth-v1') },
    hkdfKey,
    256,
  )
  return {
    pairEncKey,
    relayAuthToken: bytesToBase64Url(new Uint8Array(relayAuthBits)),
  }
}

export async function deriveSessionKey({ myPrivJwk, peerPubB64, brainId, deviceId }) {
  const hkdfKey = await deriveSharedHkdfKey(myPrivJwk, peerPubB64)
  const salt = encoder.encode(`${brainId || ''}:${deviceId || ''}`)
  return globalThis.crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: encoder.encode('bloo-e2ee-session-v1') },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

export function buildFrameAad(header) {
  const h = header || {}
  const parts = [
    'v1',
    String(h.brainId || ''),
    String(h.deviceId || ''),
    String(h.kind || ''),
    String(h.streamId || ''),
    String(h.seq ?? 0),
    String(h.clientMsgId || ''),
  ]
  return encoder.encode(parts.join('|'))
}

export async function sealFrame(aesKey, header, payloadObj) {
  const iv = new Uint8Array(12)
  globalThis.crypto.getRandomValues(iv)
  const plain = encoder.encode(JSON.stringify(payloadObj))
  const cipherBuf = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: buildFrameAad(header) },
    aesKey,
    plain,
  )
  return {
    v: 1,
    brainId: String(header.brainId || ''),
    deviceId: String(header.deviceId || ''),
    kind: String(header.kind || ''),
    ...(header.streamId !== undefined ? { streamId: String(header.streamId) } : {}),
    seq: Number(header.seq ?? 0),
    ...(header.clientMsgId ? { clientMsgId: String(header.clientMsgId) } : {}),
    iv: bytesToBase64Url(iv),
    ct: bytesToBase64Url(new Uint8Array(cipherBuf)),
  }
}

export async function openFrame(aesKey, frame) {
  if (!frame || typeof frame !== 'object' || typeof frame.iv !== 'string' || typeof frame.ct !== 'string') {
    throw new Error('Malformed encrypted frame')
  }
  const iv = base64UrlToBytes(frame.iv)
  if (iv.byteLength !== 12) throw new Error('Invalid IV length')
  const ct = base64UrlToBytes(frame.ct)
  const plainBuf = await globalThis.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, additionalData: buildFrameAad(frame) },
    aesKey,
    ct,
  )
  return JSON.parse(decoder.decode(plainBuf))
}

export function encodePairingToken(info) {
  const payload = {
    v: 1,
    relay: String(info.relay || '').replace(/\/+$/, ''),
    ...(info.lan ? { lan: String(info.lan).replace(/\/+$/, '') } : {}),
    brainId: String(info.brainId || '').trim().toLowerCase(),
    brainPub: String(info.brainPub || ''),
    code: String(info.code || '').trim().toUpperCase(),
    key: String(info.key || ''),
  }
  return `bloo1_${bytesToBase64Url(encoder.encode(JSON.stringify(payload)))}`
}

export function decodePairingToken(raw) {
  const text = String(raw || '').trim()
  if (!text) return null
  let tokenStr = ''
  if (text.startsWith('bloo1_')) {
    tokenStr = text.split(/\s/)[0]
  } else {
    const m = text.match(/[#?&]pair=(bloo1_[A-Za-z0-9_-]+)/)
    if (m) tokenStr = m[1]
    else if (text.includes('bloo1_')) {
      const m2 = text.match(/(bloo1_[A-Za-z0-9_-]+)/)
      if (m2) tokenStr = m2[1]
    }
  }
  if (!tokenStr.startsWith('bloo1_')) return null
  try {
    const bytes = base64UrlToBytes(tokenStr.slice('bloo1_'.length))
    const parsed = JSON.parse(decoder.decode(bytes))
    if (!parsed || parsed.v !== 1) return null
    if (typeof parsed.brainId !== 'string' || !parsed.brainId.trim()) return null
    if (typeof parsed.brainPub !== 'string' || !parsed.brainPub.trim()) return null
    if (typeof parsed.code !== 'string' || !parsed.code.trim()) return null
    if (typeof parsed.key !== 'string' || !parsed.key.trim()) return null
    const relay = typeof parsed.relay === 'string' ? parsed.relay.trim().replace(/\/+$/, '') : ''
    const lan = typeof parsed.lan === 'string' ? parsed.lan.trim().replace(/\/+$/, '') : ''
    if (!relay && !lan) return null
    return {
      v: 1,
      relay,
      lan,
      brainId: parsed.brainId.trim().toLowerCase(),
      brainPub: parsed.brainPub.trim(),
      code: parsed.code.trim().toUpperCase(),
      key: parsed.key.trim(),
    }
  } catch {
    return null
  }
}
