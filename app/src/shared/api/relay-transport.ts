// E2EE Relay client transport + 200ms LAN fast-path + offline cache/outbox.
// Strictly owns `new WebSocket(` in the frontend (enforced by `scripts/check-arch.mjs`).
import {
  computeKeyFingerprint,
  decodePairingToken,
  derivePairKeys,
  deriveSessionKey,
  generateX25519KeyPair,
  openFrame,
  sealFrame,
  type SealedRelayFrame,
} from '../../../../host/protocol/relay-crypto.mjs'

export { computeKeyFingerprint }
import type { GatewayStreamHandlers, GatewayTransport } from './transport'

const E2EE_STORAGE_KEY = 'whale.mobile.e2ee.v1'
const CACHE_STORAGE_KEY = 'whale.mobile.cache.v1'
const OUTBOX_STORAGE_KEY = 'whale.mobile.outbox.v1'
const MAX_OUTBOX_ITEMS = 50
const MAX_CACHE_BYTES = 1024 * 1024

export interface RelayE2eeSession {
  v: 1
  relayUrl: string
  lanUrl?: string
  brainId: string
  brainPub: string
  deviceId: string
  deviceToken: string
  devicePub: string
  devicePrivJwk: JsonWebKey
  relayAuthToken: string
  pairedAt: string
}

export interface RelayConnectionStatus {
  hasSession: boolean
  mode: 'none' | 'lan' | 'relay'
  relaySocketOpen: boolean
  brainOnline: boolean
  revoked: boolean
  lanUrl: string
}

export interface OfflineOutboxEntry {
  clientMsgId: string
  path: string
  method: string
  headers: Record<string, string>
  bodyBase64?: string
  queuedAt: string
}

type StatusListener = (status: RelayConnectionStatus) => void
type InboxFlushedListener = (clientMsgId: string) => void

const statusListeners = new Set<StatusListener>()
const inboxFlushedListeners = new Set<InboxFlushedListener>()
let cachedSession: RelayE2eeSession | null | undefined = undefined
let cachedSessionKey: CryptoKey | null = null
let cachedSessionKeyId = ''
let sharedWs: WebSocket | null = null
let sharedWsUrl = ''
let reconnectTimer: number | null = null
let pingTimer: number | null = null
let backoffMs = 1_000
let manualClosed = false
let relaySocketOpen = false
let brainOnline = false
let revoked = false
let activeMode: 'none' | 'lan' | 'relay' = 'none'
let activeLanUrl = ''
let lanProbeInFlight: Promise<boolean> | null = null
let lanProbedAt = 0

interface PendingRpc {
  resolve: (res: Response) => void
  reject: (err: Error) => void
  timer: number
  isInboxFallback?: boolean
  path: string
  method: string
  headers: Record<string, string>
  bodyBase64?: string
  clientMsgId?: string
}

const pendingRpcs = new Map<string, PendingRpc>()
const mediaCache = new Map<string, string>()
const mediaInFlight = new Map<string, Promise<string | null>>()
const activeStreams = new Map<string, {
  handlers: GatewayStreamHandlers
  path: string
  openFramePayload: { path: string; headers: Record<string, string> }
}>()

function randomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `s-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

function base64ToBytes(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0)
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i)
  return out
}

function toWsUrl(httpOrWsUrl: string, params: Record<string, string>): string {
  const base = String(httpOrWsUrl || '').trim().replace(/\/+$/, '')
  const wsBase = base.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://')
  const withPath = wsBase.endsWith('/ws') ? wsBase : `${wsBase}/ws`
  return `${withPath}?${new URLSearchParams(params).toString()}`
}

function isAndroidShell(): boolean {
  if (typeof window === 'undefined') return false
  return Boolean((window as unknown as { __BLOO_ANDROID__?: boolean }).__BLOO_ANDROID__ || 'BlooAndroid' in window)
}

function canAttemptLanProbe(lanUrl: string): boolean {
  if (!lanUrl || typeof window === 'undefined') return false
  if (window.location.protocol === 'http:' || isAndroidShell()) return true
  return /^https:\/\//i.test(lanUrl)
}

export function getRelaySession(): RelayE2eeSession | null {
  if (cachedSession !== undefined) return cachedSession
  if (typeof window === 'undefined' || !window.localStorage) return null
  try {
    const raw = window.localStorage.getItem(E2EE_STORAGE_KEY)
    if (!raw) {
      cachedSession = null
      return null
    }
    const parsed = JSON.parse(raw) as RelayE2eeSession
    if (!parsed || !parsed.relayUrl || !parsed.brainId || !parsed.deviceId || !parsed.deviceToken || !parsed.devicePrivJwk) {
      cachedSession = null
      return null
    }
    cachedSession = parsed
    return parsed
  } catch {
    cachedSession = null
    return null
  }
}

export function hasRelaySession(): boolean {
  return Boolean(getRelaySession())
}

function saveRelaySession(session: RelayE2eeSession) {
  cachedSession = session
  cachedSessionKey = null
  cachedSessionKeyId = ''
  revoked = false
  activeLanUrl = ''
  lanProbedAt = 0
  activeMode = 'none'
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(E2EE_STORAGE_KEY, JSON.stringify(session))
    } catch {
      // Ignore storage errors.
    }
  }
  emitStatus()
}

export function getRelayConnectionStatus(): RelayConnectionStatus {
  const session = getRelaySession()
  return {
    hasSession: Boolean(session),
    mode: session ? activeMode : 'none',
    relaySocketOpen,
    brainOnline,
    revoked,
    lanUrl: activeLanUrl || session?.lanUrl || '',
  }
}

function emitStatus() {
  const snap = getRelayConnectionStatus()
  for (const listener of statusListeners) {
    try { listener(snap) } catch { /* ignore */ }
  }
}

export function subscribeRelayStatus(listener: StatusListener): () => void {
  statusListeners.add(listener)
  listener(getRelayConnectionStatus())
  return () => {
    statusListeners.delete(listener)
  }
}

export function onInboxFlushed(listener: InboxFlushedListener): () => void {
  inboxFlushedListeners.add(listener)
  return () => {
    inboxFlushedListeners.delete(listener)
  }
}

function loadCacheMap(): Record<string, string> {
  if (typeof window === 'undefined' || !window.localStorage) return {}
  try {
    const raw = window.localStorage.getItem(CACHE_STORAGE_KEY)
    const parsed = raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function saveCacheEntry(path: string, jsonText: string) {
  if (typeof window === 'undefined' || !window.localStorage) return
  if (!path.startsWith('/gateway/history') && !path.startsWith('/gateway/feed') && !path.startsWith('/gateway/goals')) return
  if (jsonText.length > 256 * 1024) return
  try {
    const map = loadCacheMap()
    const key = path.split('?')[0]
    map[key] = jsonText
    const encoded = JSON.stringify(map)
    if (encoded.length <= MAX_CACHE_BYTES) {
      window.localStorage.setItem(CACHE_STORAGE_KEY, encoded)
    }
  } catch {
    // Ignore storage quota errors.
  }
}

function readCacheEntry(path: string): string | null {
  const map = loadCacheMap()
  return map[path.split('?')[0]] ?? null
}

export function loadOfflineOutbox(): OfflineOutboxEntry[] {
  if (typeof window === 'undefined' || !window.localStorage) return []
  try {
    const raw = window.localStorage.getItem(OUTBOX_STORAGE_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function saveOfflineOutbox(entries: OfflineOutboxEntry[]) {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    window.localStorage.setItem(OUTBOX_STORAGE_KEY, JSON.stringify(entries.slice(-MAX_OUTBOX_ITEMS)))
  } catch {
    // Ignore storage quota errors.
  }
}

function pushOfflineOutbox(entry: OfflineOutboxEntry) {
  const list = loadOfflineOutbox()
  if (!list.some((item) => item.clientMsgId === entry.clientMsgId)) {
    list.push(entry)
    saveOfflineOutbox(list)
  }
}

export function removeOfflineOutbox(clientMsgId: string) {
  const list = loadOfflineOutbox().filter((item) => item.clientMsgId !== clientMsgId)
  saveOfflineOutbox(list)
}

export function clearRelaySession(opts?: { preserveRevoked?: boolean }) {
  manualClosed = true
  if (reconnectTimer !== null) {
    window.clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  if (pingTimer !== null) {
    window.clearInterval(pingTimer)
    pingTimer = null
  }
  if (sharedWs) {
    try { sharedWs.close(1000, 'logout') } catch { /* ignore */ }
    sharedWs = null
  }
  cachedSession = null
  cachedSessionKey = null
  cachedSessionKeyId = ''
  relaySocketOpen = false
  brainOnline = false
  if (!opts?.preserveRevoked) revoked = false
  activeMode = 'none'
  activeLanUrl = ''
  lanProbedAt = 0
  for (const [, pending] of pendingRpcs) {
    window.clearTimeout(pending.timer)
    pending.reject(new Error('session cleared'))
  }
  pendingRpcs.clear()
  activeStreams.clear()
  for (const blobUrl of mediaCache.values()) {
    try { URL.revokeObjectURL(blobUrl) } catch { /* ignore */ }
  }
  mediaCache.clear()
  mediaInFlight.clear()
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.removeItem(E2EE_STORAGE_KEY)
      window.localStorage.removeItem(CACHE_STORAGE_KEY)
      window.localStorage.removeItem(OUTBOX_STORAGE_KEY)
      window.localStorage.removeItem('whale.offline.bubbles.v1')
      const keysToRemove: string[] = []
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const k = window.localStorage.key(i)
        if (k && k.startsWith('whale.device.token:')) keysToRemove.push(k)
      }
      for (const k of keysToRemove) window.localStorage.removeItem(k)
    } catch {
      // Ignore storage errors.
    }
  }
  emitStatus()
}

export function extractPairTokenFromInput(raw: string): string | null {
  const trimmed = String(raw || '').trim()
  if (!trimmed) return null
  if (trimmed.startsWith('bloo1_')) return trimmed
  const hashMatch = trimmed.match(/#(?:.*&)?pair=(bloo1_[A-Za-z0-9_-]+)/)
  if (hashMatch) return hashMatch[1]
  const queryMatch = trimmed.match(/[?&]pair=(bloo1_[A-Za-z0-9_-]+)/)
  if (queryMatch) return queryMatch[1]
  return null
}

function defaultDeviceName(): string {
  if (typeof navigator === 'undefined') return 'Mobile Client'
  const ua = navigator.userAgent || ''
  if (/android/i.test(ua)) return isAndroidShell() ? 'Bloo Android' : 'Android Browser'
  if (/iphone|ipad/i.test(ua)) return 'iOS Browser'
  return 'Mobile Web'
}

function defaultDevicePlatform(): 'android' | 'ios' | 'web' {
  if (typeof navigator === 'undefined') return 'web'
  const ua = navigator.userAgent || ''
  if (/android/i.test(ua)) return 'android'
  if (/iphone|ipad/i.test(ua)) return 'ios'
  return 'web'
}

export async function pairWithEncodedToken(
  rawToken: string,
  opts: {
    name?: string
    platform?: 'android' | 'ios' | 'web'
    httpRequest?: (url: string, init?: RequestInit) => Promise<Response>
  } = {},
): Promise<RelayE2eeSession> {
  const tokenStr = extractPairTokenFromInput(rawToken)
  const payload = tokenStr ? decodePairingToken(tokenStr) : null
  if (!payload) {
    throw new Error('配对码格式无效')
  }

  const deviceKp = await generateX25519KeyPair()
  const { pairEncKey, relayAuthToken } = await derivePairKeys({
    myPrivJwk: deviceKp.privateKeyJwk,
    peerPubB64: payload.brainPub,
    pairKeyB64: payload.key,
  })
  const streamId = randomId()
  const sealedReq = await sealFrame(
    pairEncKey,
    {
      brainId: payload.brainId,
      deviceId: '',
      kind: 'pair_req',
      streamId,
      seq: 0,
    },
    {
      pairCode: payload.code,
      name: opts.name || defaultDeviceName(),
      platform: opts.platform || defaultDevicePlatform(),
    },
  )

  const handleResponseFrame = async (responseFrame: SealedRelayFrame): Promise<RelayE2eeSession> => {
    if (
      responseFrame.kind !== 'pair_res'
      || responseFrame.streamId !== streamId
      || String(responseFrame.brainId || '').toLowerCase() !== payload.brainId.toLowerCase()
    ) {
      throw new Error('配对响应校验失败')
    }
    const opened = await openFrame<{
      ok?: boolean
      deviceId?: string
      deviceToken?: string
      brainId?: string
      brainPub?: string
    }>(pairEncKey, responseFrame)
    if (!opened?.ok || !opened.deviceId || !opened.deviceToken || responseFrame.deviceId !== opened.deviceId) {
      throw new Error('配对响应校验失败')
    }
    const session: RelayE2eeSession = {
      v: 1,
      relayUrl: payload.relay,
      ...(payload.lan ? { lanUrl: payload.lan } : {}),
      brainId: opened.brainId || payload.brainId,
      brainPub: opened.brainPub || payload.brainPub,
      deviceId: opened.deviceId,
      deviceToken: opened.deviceToken,
      devicePub: deviceKp.publicKeyB64,
      devicePrivJwk: deviceKp.privateKeyJwk,
      relayAuthToken,
      pairedAt: new Date().toISOString(),
    }
    manualClosed = false
    saveRelaySession(session)
    ensureSharedSocket()
    return session
  }

  // Try direct LAN pairing first when reachable from this runtime context.
  if (payload.lan && opts.httpRequest && canAttemptLanProbe(payload.lan)) {
    try {
      const controller = new AbortController()
      const timer = window.setTimeout(() => controller.abort(), 500)
      const res = await opts.httpRequest(`${payload.lan.replace(/\/+$/, '')}/gateway/devices/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          encrypted: true,
          devicePub: deviceKp.publicKeyB64,
          iv: sealedReq.iv,
          ct: sealedReq.ct,
          streamId,
        }),
        signal: controller.signal,
      })
      window.clearTimeout(timer)
      if (res.ok) {
        const body = (await res.json().catch(() => null)) as { responseFrame?: SealedRelayFrame } | null
        if (body?.responseFrame) {
          return await handleResponseFrame(body.responseFrame)
        }
      }
    } catch {
      // Fall through cleanly to Relay pairing.
    }
  }

  if (!payload.relay) {
    throw new Error('当前配对码缺少中继地址')
  }

  const wsUrl = toWsUrl(payload.relay, { role: 'pair' })
  return new Promise<RelayE2eeSession>((resolve, reject) => {
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      window.clearTimeout(timeout)
      fn()
    }
    const ws = new WebSocket(wsUrl)
    const timeout = window.setTimeout(() => {
      try { ws.close() } catch { /* ignore */ }
      finish(() => reject(new Error('配对超时，请重试')))
    }, 10_000)

    ws.onopen = () => {
      ws.send(JSON.stringify({
        v: 1,
        kind: 'pair_req',
        brainId: payload.brainId,
        streamId,
        devicePub: deviceKp.publicKeyB64,
        iv: sealedReq.iv,
        ct: sealedReq.ct,
      }))
    }
    ws.onmessage = (ev) => {
      let msg: Record<string, unknown> | null = null
      try { msg = JSON.parse(String(ev.data || '')) } catch { return }
      if (!msg) return
      if (msg.kind === 'pair_res') {
        void handleResponseFrame(msg as unknown as SealedRelayFrame).then(
          (session) => {
            try { ws.close(1000, 'paired') } catch { /* ignore */ }
            finish(() => resolve(session))
          },
          (err: unknown) => {
            try { ws.close() } catch { /* ignore */ }
            finish(() => reject(err instanceof Error ? err : new Error('配对解密失败')))
          },
        )
        return
      }
      if (msg.kind === 'pair_error') {
        try { ws.close() } catch { /* ignore */ }
        finish(() => reject(new Error(String(msg.error || '配对失败'))))
      }
    }
    ws.onerror = () => {
      finish(() => reject(new Error('无法连接中继服务器')))
    }
    ws.onclose = () => {
      finish(() => reject(new Error('配对连接已断开')))
    }
  })
}

async function getSessionKey(session: RelayE2eeSession): Promise<CryptoKey> {
  const id = `${session.brainId}:${session.deviceId}:${session.brainPub}`
  if (cachedSessionKey && cachedSessionKeyId === id) return cachedSessionKey
  const key = await deriveSessionKey({
    myPrivJwk: session.devicePrivJwk,
    peerPubB64: session.brainPub,
    brainId: session.brainId,
    deviceId: session.deviceId,
  })
  cachedSessionKey = key
  cachedSessionKeyId = id
  return key
}

function parseSseBlock(block: string): { event: string; data: unknown } | null {
  let event = 'message'
  const dataLines: string[] = []
  for (const line of block.split('\n')) {
    if (!line || line.startsWith(':')) continue
    if (line.startsWith('event:')) event = line.slice('event:'.length).trim() || 'message'
    else if (line.startsWith('data:')) dataLines.push(line.slice('data:'.length).trimStart())
  }
  if (!dataLines.length) return null
  try {
    return { event, data: JSON.parse(dataLines.join('\n')) }
  } catch {
    return null
  }
}

async function flushLocalOutbox(session: RelayE2eeSession, ws: WebSocket) {
  const items = loadOfflineOutbox()
  if (!items.length) return
  const key = await getSessionKey(session)
  for (const item of items) {
    if (ws.readyState !== WebSocket.OPEN) break
    const sealed = await sealFrame(
      key,
      {
        brainId: session.brainId,
        deviceId: session.deviceId,
        kind: 'inbox_push',
        streamId: randomId(),
        seq: 0,
        clientMsgId: item.clientMsgId,
      },
      {
        method: item.method,
        path: item.path,
        headers: item.headers,
        ...(item.bodyBase64 ? { bodyBase64: item.bodyBase64 } : {}),
      },
    )
    ws.send(JSON.stringify(sealed))
  }
}

async function reopenActiveStreams(session: RelayE2eeSession, ws: WebSocket) {
  if (!activeStreams.size) return
  const key = await getSessionKey(session)
  for (const [streamId, entry] of activeStreams.entries()) {
    if (ws.readyState !== WebSocket.OPEN) break
    const sealed = await sealFrame(
      key,
      {
        brainId: session.brainId,
        deviceId: session.deviceId,
        kind: 'stream_open',
        streamId,
        seq: 0,
      },
      entry.openFramePayload,
    )
    ws.send(JSON.stringify(sealed))
  }
}

function scheduleReconnect() {
  if (manualClosed || revoked || !getRelaySession() || reconnectTimer !== null || typeof window === 'undefined') return
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = null
    ensureSharedSocket()
  }, backoffMs)
  backoffMs = Math.min(backoffMs * 2, 15_000)
}

function ensureSharedSocket(): WebSocket | null {
  const session = getRelaySession()
  if (!session || manualClosed || revoked || typeof WebSocket === 'undefined') return null
  const wsUrl = toWsUrl(session.relayUrl, { role: 'device', brainId: session.brainId, deviceId: session.deviceId })
  if (sharedWs && sharedWsUrl === wsUrl && (sharedWs.readyState === WebSocket.OPEN || sharedWs.readyState === WebSocket.CONNECTING)) {
    return sharedWs
  }
  if (sharedWs) {
    try { sharedWs.close() } catch { /* ignore */ }
    sharedWs = null
  }
  sharedWsUrl = wsUrl
  const ws = new WebSocket(wsUrl)
  sharedWs = ws

  ws.onopen = () => {
    ws.send(JSON.stringify({
      kind: 'hello_device',
      brainId: session.brainId,
      deviceId: session.deviceId,
      relayAuthToken: session.relayAuthToken,
    }))
    if (pingTimer !== null) window.clearInterval(pingTimer)
    pingTimer = window.setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ kind: 'ping' }))
    }, 25_000)
  }

  ws.onmessage = (ev) => {
    let msg: Record<string, unknown> | null = null
    try { msg = JSON.parse(String(ev.data || '')) } catch { return }
    if (!msg) return
    const kind = String(msg.kind || '')
    if (kind === 'relay_ready') {
      backoffMs = 1_000
      relaySocketOpen = true
      brainOnline = Boolean(msg.brainOnline)
      if (activeMode !== 'lan') activeMode = 'relay'
      emitStatus()
      void flushLocalOutbox(session, ws)
      if (brainOnline) void reopenActiveStreams(session, ws)
      return
    }
    if (kind === 'brain_presence') {
      const nextOnline = Boolean(msg.brainOnline)
      const cameOnline = !brainOnline && nextOnline
      brainOnline = nextOnline
      emitStatus()
      if (cameOnline) void reopenActiveStreams(session, ws)
      else if (!nextOnline) {
        for (const entry of activeStreams.values()) entry.handlers.onError?.()
      }
      return
    }
    if (kind === 'pong') {
      const nextOnline = Boolean(msg.brainOnline)
      if (nextOnline !== brainOnline) {
        brainOnline = nextOnline
        emitStatus()
      }
      return
    }
    if (kind === 'auth_error' && msg.code === 'DEVICE_REVOKED') {
      revoked = true
      relaySocketOpen = false
      brainOnline = false
      clearRelaySession({ preserveRevoked: true })
      return
    }
    if (kind === 'inbox_queued') {
      const clientMsgId = String(msg.clientMsgId || '')
      const streamEntry = [...pendingRpcs.entries()].find(([, p]) => p.clientMsgId === clientMsgId)
      if (streamEntry) {
        const [sid, pending] = streamEntry
        pendingRpcs.delete(sid)
        window.clearTimeout(pending.timer)
        pending.resolve(new Response(JSON.stringify({ ok: true, queuedOffline: true, clientMsgId }), {
          status: 202,
          headers: { 'content-type': 'application/json' },
        }))
      }
      return
    }
    if (kind === 'inbox_flushed') {
      const clientMsgId = String(msg.clientMsgId || '')
      removeOfflineOutbox(clientMsgId)
      for (const listener of inboxFlushedListeners) {
        try { listener(clientMsgId) } catch { /* ignore */ }
      }
      return
    }
    if (kind === 'rpc_offline') {
      const sid = String(msg.streamId || '')
      const pending = pendingRpcs.get(sid)
      if (!pending) return
      pendingRpcs.delete(sid)
      window.clearTimeout(pending.timer)
      if (pending.isInboxFallback && pending.clientMsgId) {
        pushOfflineOutbox({
          clientMsgId: pending.clientMsgId,
          path: pending.path,
          method: pending.method,
          headers: pending.headers,
          bodyBase64: pending.bodyBase64,
          queuedAt: new Date().toISOString(),
        })
        pending.resolve(new Response(JSON.stringify({ ok: true, queuedOffline: true, clientMsgId: pending.clientMsgId }), {
          status: 202,
          headers: { 'content-type': 'application/json' },
        }))
      } else {
        const cached = pending.method === 'GET' ? readCacheEntry(pending.path) : null
        if (cached) {
          pending.resolve(new Response(cached, {
            status: 200,
            headers: { 'content-type': 'application/json', 'x-bloo-cache': '1' },
          }))
        } else {
          pending.reject(new Error('电脑当前不在线'))
        }
      }
      return
    }
    if (kind === 'rpc_res') {
      const sid = String(msg.streamId || '')
      const pending = pendingRpcs.get(sid)
      if (!pending) return
      pendingRpcs.delete(sid)
      window.clearTimeout(pending.timer)
      void (async () => {
        try {
          const key = await getSessionKey(session)
          const opened = await openFrame<{ status: number; headers?: Record<string, string>; bodyBase64?: string }>(
            key,
            msg as unknown as SealedRelayFrame,
          )
          const bytes = base64ToBytes(opened.bodyBase64 || '')
          const contentType = opened.headers?.['content-type'] || 'application/json'
          if (pending.method === 'GET' && opened.status >= 200 && opened.status < 300 && contentType.includes('json')) {
            try {
              saveCacheEntry(pending.path, new TextDecoder().decode(bytes))
            } catch { /* ignore */ }
          }
          pending.resolve(new Response(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, {
            status: opened.status || 200,
            headers: opened.headers || {},
          }))
        } catch (err) {
          pending.reject(err instanceof Error ? err : new Error('响应解密失败'))
        }
      })()
      return
    }
    if (kind === 'stream_event') {
      const sid = String(msg.streamId || '')
      const entry = activeStreams.get(sid)
      if (!entry) return
      void (async () => {
        try {
          const key = await getSessionKey(session)
          const opened = await openFrame<{ rawBlock?: string }>(key, msg as unknown as SealedRelayFrame)
          if (opened?.rawBlock) {
            const parsed = parseSseBlock(opened.rawBlock)
            if (parsed) entry.handlers.onEvent(parsed.event, parsed.data)
          }
        } catch {
          // Ignore malformed/tampered frame.
        }
      })()
      return
    }
    if (kind === 'stream_close') {
      const sid = String(msg.streamId || '')
      const entry = activeStreams.get(sid)
      if (entry) entry.handlers.onError?.()
    }
  }

  ws.onerror = () => {
    // Handled by onclose.
  }
  ws.onclose = () => {
    if (sharedWs === ws) {
      sharedWs = null
      relaySocketOpen = false
      brainOnline = false
      if (pingTimer !== null) {
        window.clearInterval(pingTimer)
        pingTimer = null
      }
      emitStatus()
      for (const entry of activeStreams.values()) entry.handlers.onError?.()
      scheduleReconnect()
    }
  }
  return ws
}

async function queueEncryptedInbox(
  session: RelayE2eeSession,
  ws: WebSocket | null,
  params: { clientMsgId: string; path: string; method: string; headers: Record<string, string>; bodyBase64?: string },
): Promise<Response> {
  pushOfflineOutbox({
    clientMsgId: params.clientMsgId,
    path: params.path,
    method: params.method,
    headers: params.headers,
    bodyBase64: params.bodyBase64,
    queuedAt: new Date().toISOString(),
  })
  if (ws && ws.readyState === WebSocket.OPEN) {
    try {
      const key = await getSessionKey(session)
      const sealed = await sealFrame(
        key,
        {
          brainId: session.brainId,
          deviceId: session.deviceId,
          kind: 'inbox_push',
          streamId: randomId(),
          seq: 0,
          clientMsgId: params.clientMsgId,
        },
        {
          method: params.method,
          path: params.path,
          headers: params.headers,
          ...(params.bodyBase64 ? { bodyBase64: params.bodyBase64 } : {}),
        },
      )
      ws.send(JSON.stringify(sealed))
    } catch {
      // Keep locally in outbox until reconnect.
    }
  }
  return new Response(JSON.stringify({ ok: true, queuedOffline: true, clientMsgId: params.clientMsgId }), {
    status: 202,
    headers: { 'content-type': 'application/json' },
  })
}

async function probeLanFastPath(httpTransport: GatewayTransport, session: RelayE2eeSession): Promise<boolean> {
  const lanUrl = session.lanUrl?.replace(/\/+$/, '') || ''
  if (!lanUrl || !canAttemptLanProbe(lanUrl)) return false
  const now = Date.now()
  if (now - lanProbedAt < 15_000) return activeMode === 'lan'
  if (lanProbeInFlight) return lanProbeInFlight
  lanProbeInFlight = (async () => {
    try {
      const controller = new AbortController()
      const timer = window.setTimeout(() => controller.abort(), 200)
      const res = await httpTransport.request(`${lanUrl}/gateway/health`, {
        method: 'GET',
        signal: controller.signal,
      })
      window.clearTimeout(timer)
      if (res.ok) {
        activeMode = 'lan'
        activeLanUrl = lanUrl
        brainOnline = true
        lanProbedAt = Date.now()
        emitStatus()
        return true
      }
    } catch {
      // Fall back to relay.
    } finally {
      lanProbeInFlight = null
    }
    if (activeMode === 'lan') activeMode = relaySocketOpen ? 'relay' : 'none'
    lanProbedAt = Date.now()
    emitStatus()
    return false
  })()
  return lanProbeInFlight
}

async function serializeRequestBody(init?: RequestInit): Promise<{ bodyBase64?: string; clientMsgId?: string }> {
  const body = init?.body
  if (!body) return {}
  let bytes: Uint8Array
  let textForId = ''
  if (typeof body === 'string') {
    textForId = body
    bytes = new TextEncoder().encode(body)
  } else if (body instanceof Uint8Array) {
    bytes = body
  } else if (body instanceof ArrayBuffer) {
    bytes = new Uint8Array(body)
  } else if (typeof Blob !== 'undefined' && body instanceof Blob) {
    bytes = new Uint8Array(await body.arrayBuffer())
  } else {
    textForId = String(body)
    bytes = new TextEncoder().encode(textForId)
  }
  let clientMsgId: string | undefined
  if (textForId) {
    try {
      const parsed = JSON.parse(textForId) as { clientMsgId?: unknown }
      if (typeof parsed?.clientMsgId === 'string' && parsed.clientMsgId) clientMsgId = parsed.clientMsgId
    } catch {
      // Non-JSON payload.
    }
  }
  return { bodyBase64: bytesToBase64(bytes), clientMsgId }
}

export function createRelayGatewayTransport(httpTransport: GatewayTransport): GatewayTransport {
  const transport: GatewayTransport = {
    kind: 'relay',

    async request(path: string, init?: RequestInit): Promise<Response> {
      const session = getRelaySession()
      if (!session) return httpTransport.request(path, init)
      if (/^https?:\/\//i.test(path)) return httpTransport.request(path, init)

      const lanOk = await probeLanFastPath(httpTransport, session)
      if (lanOk && session.lanUrl) {
        const headers = new Headers(init?.headers)
        if (!headers.has('authorization')) headers.set('authorization', `Bearer ${session.deviceToken}`)
        try {
          const res = await httpTransport.request(`${session.lanUrl.replace(/\/+$/, '')}${path}`, {
            ...init,
            headers,
          })
          return res
        } catch {
          activeMode = relaySocketOpen ? 'relay' : 'none'
          emitStatus()
        }
      }

      const method = String(init?.method || 'GET').toUpperCase()
      const headersObj: Record<string, string> = { authorization: `Bearer ${session.deviceToken}` }
      const hdrs = new Headers(init?.headers)
      hdrs.forEach((v, k) => {
        if (k.toLowerCase() !== 'authorization') headersObj[k] = v
      })
      const { bodyBase64, clientMsgId } = await serializeRequestBody(init)
      const isInbound = method === 'POST' && path.split('?')[0] === '/gateway/inbound'
      const effectiveClientMsgId = clientMsgId || (isInbound ? randomId() : undefined)

      const ws = ensureSharedSocket()
      if (!ws || ws.readyState !== WebSocket.OPEN || !brainOnline) {
        if (isInbound && effectiveClientMsgId) {
          return queueEncryptedInbox(session, ws, {
            clientMsgId: effectiveClientMsgId,
            path,
            method,
            headers: headersObj,
            bodyBase64,
          })
        }
        if (method === 'GET') {
          const cached = readCacheEntry(path)
          if (cached) {
            return new Response(cached, {
              status: 200,
              headers: { 'content-type': 'application/json', 'x-bloo-cache': '1' },
            })
          }
        }
        throw new Error('电脑当前不在线')
      }

      const key = await getSessionKey(session)
      const streamId = randomId()
      const sealed = await sealFrame(
        key,
        {
          brainId: session.brainId,
          deviceId: session.deviceId,
          kind: 'rpc_req',
          streamId,
          seq: 0,
          ...(effectiveClientMsgId ? { clientMsgId: effectiveClientMsgId } : {}),
        },
        {
          method,
          path,
          headers: headersObj,
          ...(bodyBase64 ? { bodyBase64 } : {}),
        },
      )

      return new Promise<Response>((resolve, reject) => {
        const timer = window.setTimeout(() => {
          pendingRpcs.delete(streamId)
          if (isInbound && effectiveClientMsgId) {
            void queueEncryptedInbox(session, ws, {
              clientMsgId: effectiveClientMsgId,
              path,
              method,
              headers: headersObj,
              bodyBase64,
            }).then(resolve, reject)
          } else {
            reject(new Error('请求超时'))
          }
        }, 12_000)
        pendingRpcs.set(streamId, {
          resolve,
          reject,
          timer,
          isInboxFallback: isInbound,
          path,
          method,
          headers: headersObj,
          bodyBase64,
          clientMsgId: effectiveClientMsgId,
        })
        ws.send(JSON.stringify(sealed))
      })
    },

    subscribe(path: string, handlers: GatewayStreamHandlers): () => void {
      const session = getRelaySession()
      if (!session) return httpTransport.subscribe(path, handlers)

      const streamId = randomId()
      const openFramePayload = {
        path,
        headers: { authorization: `Bearer ${session.deviceToken}` },
      }
      activeStreams.set(streamId, { handlers, path, openFramePayload })
      const ws = ensureSharedSocket()
      if (ws && ws.readyState === WebSocket.OPEN && brainOnline) {
        void (async () => {
          const key = await getSessionKey(session)
          const sealed = await sealFrame(
            key,
            {
              brainId: session.brainId,
              deviceId: session.deviceId,
              kind: 'stream_open',
              streamId,
              seq: 0,
            },
            openFramePayload,
          )
          if (activeStreams.has(streamId) && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify(sealed))
          }
        })()
      }
      return () => {
        activeStreams.delete(streamId)
        if (sharedWs && sharedWs.readyState === WebSocket.OPEN) {
          sharedWs.send(JSON.stringify({ kind: 'stream_close', streamId }))
        }
      }
    },

    peekMediaUrl(pathOrUrl: string): string | null {
      const raw = String(pathOrUrl || '').trim()
      if (!raw) return null
      if (/^(?:https?:|data:|blob:)/i.test(raw)) return raw
      return mediaCache.get(raw) ?? httpTransport.peekMediaUrl(raw)
    },

    async resolveMediaUrl(pathOrUrl: string): Promise<string | null> {
      const raw = String(pathOrUrl || '').trim()
      if (!raw) return null
      if (/^(?:https?:|data:|blob:)/i.test(raw)) return raw
      if (!raw.startsWith('/')) return null
      const cached = mediaCache.get(raw)
      if (cached) return cached
      const existing = mediaInFlight.get(raw)
      if (existing) return existing
      const pending = (async () => {
        try {
          const res = await transport.request(raw, { method: 'GET' })
          if (!res.ok) return null
          const blob = await res.blob()
          const blobUrl = URL.createObjectURL(blob)
          mediaCache.set(raw, blobUrl)
          if (mediaCache.size > 150) {
            const oldest = mediaCache.keys().next().value
            if (oldest) {
              const oldUrl = mediaCache.get(oldest)
              mediaCache.delete(oldest)
              if (oldUrl) {
                try { URL.revokeObjectURL(oldUrl) } catch { /* ignore */ }
              }
            }
          }
          return blobUrl
        } catch {
          return null
        } finally {
          mediaInFlight.delete(raw)
        }
      })()
      mediaInFlight.set(raw, pending)
      return pending
    },
  }

  return transport
}
