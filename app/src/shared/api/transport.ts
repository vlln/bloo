// Unified client transport layer (4 methods):
//   1. request(path, init)          — authenticated HTTP request
//   2. subscribe(path, handlers)    — SSE stream (EventSource loopback, fetch-SSE with deviceToken)
//   3. peekMediaUrl(pathOrUrl)      — synchronous cache/direct URL lookup
//   4. resolveMediaUrl(pathOrUrl)   — async authenticated blob URL loader
//
// Business components and domain API modules must never call `fetch(` or
// `new EventSource(` directly (enforced by `scripts/check-arch.mjs`).

import {
  clearRelaySession,
  computeKeyFingerprint,
  createRelayGatewayTransport,
  extractPairTokenFromInput,
  getRelayConnectionStatus,
  getRelaySession,
  hasRelaySession,
  onInboxFlushed,
  pairWithEncodedToken,
  subscribeRelayStatus,
  type RelayConnectionStatus,
  type RelayE2eeSession,
} from './relay-transport'

export {
  clearRelaySession,
  computeKeyFingerprint,
  extractPairTokenFromInput,
  getRelayConnectionStatus,
  getRelaySession,
  hasRelaySession,
  onInboxFlushed,
  pairWithEncodedToken,
  subscribeRelayStatus,
  type RelayConnectionStatus,
  type RelayE2eeSession,
}

export interface GatewayStreamHandlers {
  onEvent: (event: string, data: unknown) => void
  onError?: () => void
}

export interface GatewayTransport {
  readonly kind: string
  request(path: string, init?: RequestInit): Promise<Response>
  subscribe(path: string, handlers: GatewayStreamHandlers): () => void
  peekMediaUrl(pathOrUrl: string): string | null
  resolveMediaUrl(pathOrUrl: string): Promise<string | null>
}

export interface StreamEventSourceLike {
  addEventListener(type: string, listener: (ev: Event) => void): void
  onerror: ((ev: Event) => void) | null
  close(): void
}

const STREAM_EVENT_TYPES = [
  'ready',
  'inbound',
  'outbound',
  'presence',
  'card_action',
  'card_upsert',
  'approval_request',
  'approval_resolved',
  'body_cue',
  'body_interaction',
  'surface_focus',
  'reaction',
  'turn_fact',
  'turn_facts_reset',
] as const

const MAX_MEDIA_CACHE = 200
const DEVICE_TOKEN_PREFIX = 'whale.device.token:'

let discoveredBaseUrl = ''
const activeMediaRevokers = new Set<() => void>()

export function setDiscoveredGatewayBaseUrl(url: string) {
  discoveredBaseUrl = url ? url.replace(/\/+$/, '') : ''
}

export function getDiscoveredGatewayBaseUrl(): string {
  return discoveredBaseUrl
}

export function resolveGatewayBaseUrl(): string {
  if (typeof window === 'undefined') return ''
  const params = new URLSearchParams(window.location.search)
  const fromQuery = params.get('gateway')
  if (fromQuery) return fromQuery.replace(/\/+$/, '')
  const fromStorage = window.localStorage.getItem('whale.gateway.url')
  if (fromStorage) return fromStorage.replace(/\/+$/, '')
  if (discoveredBaseUrl) return discoveredBaseUrl
  return ''
}

function deviceTokenScope(explicitBase?: string): string {
  const base = (explicitBase ?? resolveGatewayBaseUrl()).replace(/\/+$/, '')
  if (base) return base
  if (typeof window !== 'undefined' && window.location?.origin) return window.location.origin
  return ''
}

export function apiUrl(path: string): string {
  if (/^(?:https?:|data:|blob:)/i.test(path)) return path
  const base = resolveGatewayBaseUrl()
  return `${base}${path}`
}

export function isLoopbackHostname(hostname: string): boolean {
  const host = String(hostname || '').toLowerCase()
  return host === '127.0.0.1' || host === '::1' || host === '[::1]' || host === 'localhost'
}

export function isPrivateLanOrTailscaleHost(hostname: string): boolean {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '')
  if (isLoopbackHostname(host)) return true
  if (host.endsWith('.local')) return true
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (!ipv4) return false
  const a = Number(ipv4[1])
  const b = Number(ipv4[2])
  if (a === 10) return true
  if (a === 192 && b === 168) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  // Tailscale CGNAT range 100.64.0.0/10
  if (a === 100 && b >= 64 && b <= 127) return true
  return false
}

export function isAllowedGatewayUrl(url: URL): boolean {
  if (url.protocol === 'https:') return true
  if (url.protocol === 'http:') return isPrivateLanOrTailscaleHost(url.hostname)
  return false
}

export function createClientMsgId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `cm-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function isTauriWindow(): boolean {
  if (typeof window === 'undefined') return false
  const tauri = (window as unknown as { __TAURI_INTERNALS__?: { invoke?: unknown } }).__TAURI_INTERNALS__
  return typeof tauri?.invoke === 'function'
}

/**
 * Channel identity comes strictly from the explicit runtime surface or device token —
 * never from responsive viewport width.
 */
export function detectClientChannelId(): string {
  if (typeof window === 'undefined') return 'web'
  const surface = new URLSearchParams(window.location.search).get('surface')
  if (surface === 'mobile') return 'mobile'
  if (typeof document !== 'undefined' && document.documentElement?.dataset?.surface === 'mobile') return 'mobile'
  if (!isTauriWindow() && (deviceToken() || hasRelaySession()) && !workKey()) return 'mobile'
  return 'web'
}

export function deviceToken(explicitBase?: string): string {
  if (typeof window === 'undefined' || !window.localStorage) return ''
  try {
    const scope = deviceTokenScope(explicitBase)
    if (scope) {
      const scoped = window.localStorage.getItem(`${DEVICE_TOKEN_PREFIX}${scope}`)
      if (scoped) return scoped
    }
    if (!explicitBase) {
      const relay = getRelaySession()
      if (relay?.deviceToken) return relay.deviceToken
    }
    return ''
  } catch {
    return ''
  }
}

export function saveDeviceToken(token: string, gatewayBase?: string) {
  if (typeof window === 'undefined' || !window.localStorage) return
  const scope = deviceTokenScope(gatewayBase)
  if (!scope) return
  const key = `${DEVICE_TOKEN_PREFIX}${scope}`
  const value = token.trim()
  try {
    if (value) window.localStorage.setItem(key, value)
    else window.localStorage.removeItem(key)
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

export function clearDeviceToken(gatewayBase?: string) {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    if (gatewayBase !== undefined) {
      window.localStorage.removeItem(`${DEVICE_TOKEN_PREFIX}${deviceTokenScope(gatewayBase)}`)
    } else {
      const scope = deviceTokenScope()
      if (scope) window.localStorage.removeItem(`${DEVICE_TOKEN_PREFIX}${scope}`)
    }
  } catch {
    // Ignore storage errors.
  }
  for (const revoke of activeMediaRevokers) revoke()
  if (gatewayBase === undefined) clearRelaySession()
}

export function workKey(): string {
  if (typeof window === 'undefined' || !window.sessionStorage) return ''
  const scoped = window.sessionStorage.getItem(`whale.work.key:${resolveGatewayBaseUrl()}`)
  if (scoped) return scoped
  for (let i = 0; i < window.sessionStorage.length; i += 1) {
    const k = window.sessionStorage.key(i)
    if (k?.startsWith('whale.work.key:')) {
      const v = window.sessionStorage.getItem(k)
      if (v) return v
    }
  }
  return ''
}

export function saveWorkKey(key: string) {
  if (typeof window === 'undefined' || !window.sessionStorage) return
  const storageKey = `whale.work.key:${resolveGatewayBaseUrl()}`
  const value = key.trim()
  if (value) window.sessionStorage.setItem(storageKey, value)
  else window.sessionStorage.removeItem(storageKey)
}

export function activeAuthToken(): string {
  if (isTauriWindow()) return workKey()
  return workKey() || deviceToken()
}

export function ownerHeaders(): Record<string, string> {
  const token = activeAuthToken()
  return token ? { authorization: `Bearer ${token}` } : {}
}

function mergeAuthHeader(init: RequestInit | undefined): Headers {
  const headers = new Headers(init?.headers)
  const token = activeAuthToken()
  if (token && !headers.has('authorization')) {
    headers.set('authorization', `Bearer ${token}`)
  }
  return headers
}

function isExternalUrl(pathOrUrl: string): boolean {
  return /^(?:https?:|data:|blob:)/i.test(pathOrUrl)
}

function shouldUseDeviceAuth(): boolean {
  return !isTauriWindow() && Boolean(deviceToken()) && !workKey()
}

function parseSseBlock(block: string): { event: string; data: unknown } | null {
  let event = 'message'
  const dataLines: string[] = []
  for (const line of block.split('\n')) {
    if (!line || line.startsWith(':')) continue
    if (line.startsWith('event:')) {
      event = line.slice('event:'.length).trim() || 'message'
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice('data:'.length).trimStart())
    }
  }
  if (!dataLines.length) return null
  const raw = dataLines.join('\n')
  try {
    return { event, data: JSON.parse(raw) }
  } catch {
    return null
  }
}

export function createHttpGatewayTransport(): GatewayTransport {
  const mediaCache = new Map<string, string>() // path -> blob url
  const mediaInFlight = new Map<string, Promise<string | null>>()

  activeMediaRevokers.add(() => {
    for (const url of mediaCache.values()) {
      if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url)
    }
    mediaCache.clear()
  })

  function cacheBlobUrl(key: string, url: string) {
    if (mediaCache.has(key)) {
      mediaCache.delete(key)
    }
    mediaCache.set(key, url)
    // Evict cache key metadata only; keep live object URLs valid until clearDeviceToken()
    // so mounted images never break mid-session during long scroll-backs.
    while (mediaCache.size > MAX_MEDIA_CACHE) {
      const oldestKey = mediaCache.keys().next().value
      if (!oldestKey) break
      mediaCache.delete(oldestKey)
    }
  }

  const transport: GatewayTransport = {
    kind: 'http',

    async request(path: string, init?: RequestInit): Promise<Response> {
      const targetStr = apiUrl(path)
      if (typeof window !== 'undefined') {
        const origin = window.location?.origin || 'http://localhost'
        const resolved = new URL(targetStr, origin)
        if (!isAllowedGatewayUrl(resolved)) {
          throw new Error('工作面板需要 HTTPS 或本机连接')
        }
      }
      const headers = mergeAuthHeader(init)
      return fetch(targetStr, {
        ...init,
        headers,
      })
    },

    subscribe(path: string, handlers: GatewayStreamHandlers): () => void {
      const useFetchSse = shouldUseDeviceAuth()
      if (!useFetchSse && typeof EventSource !== 'undefined') {
        const es = new EventSource(apiUrl(path)) as unknown as StreamEventSourceLike
        for (const eventType of STREAM_EVENT_TYPES) {
          es.addEventListener(eventType, (ev) => {
            try {
              const parsed = JSON.parse((ev as MessageEvent).data)
              handlers.onEvent(eventType, parsed)
            } catch {
              // Ignore malformed event payloads.
            }
          })
        }
        es.onerror = () => {
          handlers.onError?.()
        }
        return () => es.close()
      }

      const abort = new AbortController()
      let closed = false
      void (async () => {
        let backoffMs = 1_000
        while (!closed && !abort.signal.aborted) {
          try {
            const res = await transport.request(path, {
              method: 'GET',
              headers: { accept: 'text/event-stream' },
              signal: abort.signal,
            })
            if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
            backoffMs = 1_000
            const reader = res.body.getReader()
            const decoder = new TextDecoder()
            let buf = ''
            while (!closed && !abort.signal.aborted) {
              const { done, value } = await reader.read()
              if (done) break
              buf += decoder.decode(value, { stream: true })
              let idx: number
              while ((idx = buf.indexOf('\n\n')) >= 0) {
                const block = buf.slice(0, idx)
                buf = buf.slice(idx + 2)
                const parsed = parseSseBlock(block)
                if (parsed) handlers.onEvent(parsed.event, parsed.data)
              }
            }
          } catch {
            if (closed || abort.signal.aborted) break
            handlers.onError?.()
          }
          if (closed || abort.signal.aborted) break
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, backoffMs)
            abort.signal.addEventListener('abort', () => {
              clearTimeout(timer)
              resolve()
            }, { once: true })
          })
          backoffMs = Math.min(backoffMs * 2, 15_000)
        }
      })()
      return () => {
        closed = true
        abort.abort()
      }
    },

    peekMediaUrl(pathOrUrl: string): string | null {
      const raw = String(pathOrUrl || '').trim()
      if (!raw) return null
      if (isExternalUrl(raw)) return raw
      if (!raw.startsWith('/')) return null
      if (!shouldUseDeviceAuth()) return apiUrl(raw)
      return mediaCache.get(raw) ?? null
    },

    async resolveMediaUrl(pathOrUrl: string): Promise<string | null> {
      const raw = String(pathOrUrl || '').trim()
      if (!raw) return null
      if (isExternalUrl(raw)) return raw
      if (!raw.startsWith('/')) return null
      if (!shouldUseDeviceAuth()) return apiUrl(raw)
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
          cacheBlobUrl(raw, blobUrl)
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

const defaultHttpTransport: GatewayTransport = createHttpGatewayTransport()
let activeTransport: GatewayTransport = createRelayGatewayTransport(defaultHttpTransport)

export function getRawHttpTransport(): GatewayTransport {
  return defaultHttpTransport
}

export function getGatewayTransport(): GatewayTransport {
  return activeTransport
}

export function setGatewayTransport(next: GatewayTransport) {
  activeTransport = next
}
