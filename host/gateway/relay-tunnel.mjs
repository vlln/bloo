// Outbound E2EE Relay tunnel running inside the desktop Gateway process.
// Connects to `wss://<relay>/ws?role=brain&brainId=...`, decrypts E2EE frames from
// paired mobile devices, and dispatches them strictly to loopback `/gateway/*` routes.
import { deriveSessionKey, openFrame, sealFrame } from '../protocol/relay-crypto.mjs'
import { connectWebSocket } from '../protocol/ws-codec.mjs'

const MAX_RPC_RESPONSE_BYTES = 8 * 1024 * 1024

function toWsUrl(httpOrWsUrl, params) {
  const base = String(httpOrWsUrl || '').trim().replace(/\/+$/, '')
  const wsBase = base.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://')
  const withPath = wsBase.endsWith('/ws') ? wsBase : `${wsBase}/ws`
  const qs = new URLSearchParams(params).toString()
  return `${withPath}?${qs}`
}

function isAllowedTunnelPath(path) {
  const raw = String(path || '')
  if (!raw || (!raw.startsWith('/gateway/') && !raw.startsWith('/whale/'))) return false
  if (/[\\\r\n]/.test(raw) || raw.includes('..')) return false
  try {
    const parsed = new URL(raw, 'http://127.0.0.1')
    if (parsed.origin !== 'http://127.0.0.1') return false
    const decoded = decodeURIComponent(parsed.pathname)
    if (decoded.includes('..') || decoded.includes('\\')) return false
    return parsed.pathname.startsWith('/gateway/') || parsed.pathname.startsWith('/whale/')
  } catch {
    return false
  }
}

function isAllowedStreamPath(path) {
  const raw = String(path || '')
  if (!raw || !raw.startsWith('/gateway/stream') || /[\\\r\n]/.test(raw) || raw.includes('..')) return false
  try {
    const parsed = new URL(raw, 'http://127.0.0.1')
    return parsed.origin === 'http://127.0.0.1' && parsed.pathname === '/gateway/stream'
  } catch {
    return false
  }
}

function safeBase64ToBuffer(b64) {
  if (!b64) return undefined
  return Buffer.from(String(b64), 'base64')
}

export function createRelayTunnel({ deviceRegistry, getLocalOrigin, onStatusChange } = {}) {
  let ws = null
  let enabled = false
  let connected = false
  let stopped = false
  let reconnectTimer = null
  let backoffMs = 1_000
  let currentUrl = ''
  const sessionKeyCache = new Map() // `${deviceId}:${devicePub}` -> CryptoKey
  const activeStreams = new Map() // streamId -> { deviceId, abort }
  let inboxChain = Promise.resolve()

  function verifyTunnelDeviceAuth(plainHeaders, expectedDeviceId) {
    if (!plainHeaders || typeof plainHeaders !== 'object') return false
    let authHeader = ''
    for (const [k, v] of Object.entries(plainHeaders)) {
      if (k.toLowerCase() === 'authorization') {
        authHeader = String(v || '')
        break
      }
    }
    const auth = deviceRegistry.verifyBearerHeader(authHeader)
    return Boolean(auth.ok && auth.kind === 'device' && auth.actorId === expectedDeviceId)
  }

  function setConnected(next) {
    if (connected === next) return
    connected = next
    onStatusChange?.({ enabled, connected, url: currentUrl })
  }

  async function getSessionKey(deviceRecord) {
    const cacheKey = `${deviceRecord.deviceId}:${deviceRecord.devicePub}`
    if (sessionKeyCache.has(cacheKey)) return sessionKeyCache.get(cacheKey)
    const identity = deviceRegistry.getBrainIdentity()
    const key = await deriveSessionKey({
      myPrivJwk: identity.privateKeyJwk,
      peerPubB64: deviceRecord.devicePub,
      brainId: identity.brainId,
      deviceId: deviceRecord.deviceId,
    })
    sessionKeyCache.set(cacheKey, key)
    return key
  }

  function closeStreamsForDevice(deviceId) {
    for (const [streamId, entry] of [...activeStreams.entries()]) {
      if (deviceId && entry.deviceId !== deviceId) continue
      entry.abort.abort()
      activeStreams.delete(streamId)
    }
  }

  function syncDevices() {
    if (!ws || ws.closed) return
    ws.sendJson({
      kind: 'brain_sync_devices',
      devices: deviceRegistry.getRelaySyncMap(),
    })
  }

  function scheduleReconnect() {
    if (!enabled || stopped || reconnectTimer) return
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      void connectOnce()
    }, backoffMs)
    reconnectTimer.unref?.()
    backoffMs = Math.min(backoffMs * 2, 15_000)
  }

  async function handlePairReq(msg) {
    try {
      const redeemed = await deviceRegistry.redeemEncryptedPairing({
        devicePub: msg.devicePub,
        iv: msg.iv,
        ct: msg.ct,
        streamId: msg.streamId,
        callerKey: msg.callerKey || 'relay',
      })
      syncDevices()
      ws?.sendJson(redeemed.responseFrame)
    } catch (err) {
      ws?.sendJson({
        kind: 'pair_error',
        streamId: String(msg.streamId || ''),
        code: err?.code || 'PAIR_CODE_INVALID',
        error: err?.message || '配对码无效或已过期',
      })
    }
  }

  async function handleRpcOrInbox(frame, isInbox) {
    const device = deviceRegistry.getDeviceCryptoRecord(frame.deviceId)
    if (!device) {
      syncDevices()
      return
    }
    const key = await getSessionKey(device)
    let plain
    try {
      const openTarget = isInbox ? { ...frame, kind: 'inbox_push' } : frame
      plain = await openFrame(key, openTarget)
    } catch {
      if (isInbox && frame.clientMsgId) {
        // Drop undecryptable poison frames so they cannot replay until the 7-day TTL expires.
        ws?.sendJson({
          kind: 'inbox_ack',
          deviceId: frame.deviceId,
          clientMsgId: frame.clientMsgId,
        })
      }
      return
    }
    if (!verifyTunnelDeviceAuth(plain?.headers, frame.deviceId)) {
      if (isInbox) return
      const sealed = await sealFrame(
        key,
        {
          brainId: frame.brainId,
          deviceId: frame.deviceId,
          kind: 'rpc_res',
          streamId: frame.streamId,
          seq: 0,
        },
        { status: 403, headers: { 'content-type': 'application/json' }, bodyBase64: Buffer.from(JSON.stringify({ ok: false, error: 'device authorization required' })).toString('base64') },
      )
      ws?.sendJson(sealed)
      return
    }
    const path = String(plain?.path || '')
    if (!isAllowedTunnelPath(path)) {
      const sealed = await sealFrame(
        key,
        {
          brainId: frame.brainId,
          deviceId: frame.deviceId,
          kind: 'rpc_res',
          streamId: frame.streamId,
          seq: 0,
          ...(frame.clientMsgId ? { clientMsgId: frame.clientMsgId } : {}),
        },
        { status: 403, headers: { 'content-type': 'application/json' }, bodyBase64: Buffer.from(JSON.stringify({ ok: false, error: 'forbidden path' })).toString('base64') },
      )
      ws?.sendJson(sealed)
      return
    }

    const localOrigin = getLocalOrigin()
    if (!localOrigin) return
    const method = String(plain.method || 'GET').toUpperCase()
    const headers = new Headers()
    if (plain.headers && typeof plain.headers === 'object') {
      for (const [k, v] of Object.entries(plain.headers)) {
        const lower = k.toLowerCase()
        if (lower === 'host' || lower === 'connection' || lower === 'content-length') continue
        headers.set(k, String(v))
      }
    }
    const reqBody = method === 'GET' || method === 'HEAD' ? undefined : safeBase64ToBuffer(plain.bodyBase64)

    let status = 502
    let contentType = 'application/json; charset=utf-8'
    let respBuf = Buffer.from(JSON.stringify({ ok: false, error: 'local gateway unavailable' }))
    try {
      const res = await fetch(`${localOrigin}${path}`, {
        method,
        headers,
        body: reqBody,
        redirect: 'manual',
      })
      status = res.status
      contentType = res.headers.get('content-type') || 'application/octet-stream'
      const rawBuf = Buffer.from(await res.arrayBuffer())
      if (rawBuf.length > MAX_RPC_RESPONSE_BYTES) {
        status = 413
        contentType = 'application/json; charset=utf-8'
        respBuf = Buffer.from(JSON.stringify({ ok: false, error: 'response too large' }))
      } else {
        respBuf = rawBuf
      }
    } catch (err) {
      respBuf = Buffer.from(JSON.stringify({ ok: false, error: String(err?.message ?? err) }))
    }

    if (isInbox) {
      if (status < 500) {
        ws?.sendJson({
          kind: 'inbox_ack',
          deviceId: frame.deviceId,
          clientMsgId: frame.clientMsgId,
        })
      }
      return
    }

    const sealed = await sealFrame(
      key,
      {
        brainId: frame.brainId,
        deviceId: frame.deviceId,
        kind: 'rpc_res',
        streamId: frame.streamId,
        seq: 0,
      },
      {
        status,
        headers: { 'content-type': contentType },
        bodyBase64: respBuf.toString('base64'),
      },
    )
    ws?.sendJson(sealed)
  }

  async function handleStreamOpen(frame, socket) {
    const device = deviceRegistry.getDeviceCryptoRecord(frame.deviceId)
    if (!device) {
      syncDevices()
      return
    }
    const key = await getSessionKey(device)
    let plain
    try {
      plain = await openFrame(key, frame)
    } catch {
      return
    }
    if (!verifyTunnelDeviceAuth(plain?.headers, frame.deviceId)) return
    const path = String(plain?.path || '')
    if (!isAllowedStreamPath(path)) return
    const streamId = String(frame.streamId || '')
    if (!streamId) return

    const prev = activeStreams.get(streamId)
    if (prev) prev.abort.abort()

    const abort = new AbortController()
    activeStreams.set(streamId, { deviceId: frame.deviceId, abort })

    const headers = new Headers({ accept: 'text/event-stream' })
    if (plain.headers && typeof plain.headers === 'object') {
      for (const [k, v] of Object.entries(plain.headers)) {
        if (k.toLowerCase() === 'authorization') headers.set('authorization', String(v))
      }
    }

    void (async () => {
      let seq = 1
      try {
        const res = await fetch(`${getLocalOrigin()}${path}`, { headers, signal: abort.signal })
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
        const reader = res.body.getReader()
        const dec = new TextDecoder()
        let buf = ''
        while (!abort.signal.aborted) {
          const { done, value } = await reader.read()
          if (done) break
          buf += dec.decode(value, { stream: true })
          let idx
          while ((idx = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, idx)
            buf = buf.slice(idx + 2)
            if (!block.trim() || block.startsWith(':')) continue
            const sealed = await sealFrame(
              key,
              {
                brainId: frame.brainId,
                deviceId: frame.deviceId,
                kind: 'stream_event',
                streamId,
                seq,
              },
              { rawBlock: block },
            )
            seq += 1
            if (!socket.closed) socket.sendJson(sealed)
          }
        }
      } catch {
        // Stream aborted or local gateway closed.
      } finally {
        if (activeStreams.get(streamId)?.abort === abort) {
          activeStreams.delete(streamId)
        }
        if (!socket.closed) {
          socket.sendJson({
            kind: 'stream_close',
            deviceId: frame.deviceId,
            streamId,
          })
        }
      }
    })()
  }

  async function connectOnce() {
    if (!enabled || stopped) return
    const cfg = deviceRegistry.getRelayConfig()
    const identity = deviceRegistry.getBrainIdentity()
    currentUrl = cfg.url
    if (!currentUrl) return

    try {
      const wsUrl = toWsUrl(currentUrl, { role: 'brain', brainId: identity.brainId })
      const socket = await connectWebSocket(wsUrl, { timeoutMs: 10_000 })
      if (stopped || !enabled) {
        socket.close(1000, 'disabled')
        return
      }
      ws = socket
      socket.on('message', (raw) => {
        let msg
        try { msg = JSON.parse(raw) } catch { return }
        if (!msg || typeof msg !== 'object') return
        if (msg.kind === 'brain_ready') {
          backoffMs = 1_000
          setConnected(true)
          return
        }
        if (msg.kind === 'pair_req') {
          void handlePairReq(msg)
          return
        }
        if (msg.kind === 'rpc_req') {
          void handleRpcOrInbox(msg, false)
          return
        }
        if (msg.kind === 'inbox_deliver') {
          inboxChain = inboxChain.then(() => handleRpcOrInbox(msg, true)).catch(() => {})
          return
        }
        if (msg.kind === 'stream_open') {
          void handleStreamOpen(msg, socket)
          return
        }
        if (msg.kind === 'stream_close') {
          const entry = activeStreams.get(String(msg.streamId || ''))
          if (entry && entry.deviceId === msg.deviceId) {
            entry.abort.abort()
            activeStreams.delete(String(msg.streamId || ''))
          }
        }
      })
      socket.on('close', () => {
        if (ws === socket) {
          ws = null
          closeStreamsForDevice('')
          setConnected(false)
          scheduleReconnect()
        }
      })
      socket.on('error', () => {
        // Handled by close + reconnect.
      })
      socket.sendJson({
        kind: 'hello_brain',
        brainId: identity.brainId,
        brainSecret: identity.relaySecret,
        devices: deviceRegistry.getRelaySyncMap(),
      })
    } catch {
      setConnected(false)
      scheduleReconnect()
    }
  }

  return {
    start({ url } = {}) {
      stopped = false
      enabled = true
      if (url) {
        deviceRegistry.setRelayConfig({ enabled: true, url })
      } else {
        deviceRegistry.setRelayConfig({ enabled: true })
      }
      currentUrl = deviceRegistry.getRelayConfig().url
      if (reconnectTimer) {
        clearTimeout(reconnectTimer)
        reconnectTimer = null
      }
      if (!ws || ws.closed) {
        void connectOnce()
      }
      return this.status()
    },

    stop() {
      enabled = false
      deviceRegistry.setRelayConfig({ enabled: false })
      if (reconnectTimer) {
        clearTimeout(reconnectTimer)
        reconnectTimer = null
      }
      closeStreamsForDevice('')
      if (ws) {
        const old = ws
        ws = null
        old.close(1000, 'stopped')
      }
      setConnected(false)
      return this.status()
    },

    close() {
      stopped = true
      enabled = false
      if (reconnectTimer) {
        clearTimeout(reconnectTimer)
        reconnectTimer = null
      }
      closeStreamsForDevice('')
      if (ws) {
        const old = ws
        ws = null
        old.close(1000, 'close')
      }
      setConnected(false)
    },

    notifyDeviceRevoked(deviceId) {
      closeStreamsForDevice(deviceId)
      for (const k of [...sessionKeyCache.keys()]) {
        if (k.startsWith(`${deviceId}:`)) sessionKeyCache.delete(k)
      }
      syncDevices()
    },

    syncDevices,

    status() {
      return {
        enabled,
        connected,
        url: currentUrl || deviceRegistry.getRelayConfig().url,
      }
    },
  }
}
