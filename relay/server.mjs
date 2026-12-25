// Thin zero-knowledge E2EE Relay server (forwards encrypted frames + holds 7-day offline inbox).
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { upgradeToWebSocket } from '../host/protocol/ws-codec.mjs'
import { createRelayStore } from './store.mjs'

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, OPTIONS',
  'access-control-allow-headers': 'content-type, authorization',
}

const PAIR_CONN_WINDOW_MS = 60_000
const MAX_PAIR_CONNS_PER_IP = 10
const HEARTBEAT_MS = 25_000

function sendJson(res, status, payload) {
  res.writeHead(status, {
    ...CORS_HEADERS,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(payload))
}

function parseJson(raw) {
  try {
    return JSON.parse(String(raw || ''))
  } catch {
    return null
  }
}

function extractClientIp(req, trustProxy) {
  if (trustProxy) {
    const forwarded = String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || '').split(',')[0].trim()
    if (forwarded) return forwarded
  }
  return String(req.socket?.remoteAddress || 'unknown').trim() || 'unknown'
}

export function createRelayServer({
  dataDir = '',
  nowFn = Date.now,
  maxPayloadBytes = 12 * 1024 * 1024,
  trustProxy = process.env.BLOO_RELAY_TRUST_PROXY === '1',
} = {}) {
  const store = createRelayStore({ dataDir, nowFn })
  const now = () => Number(nowFn())

  const liveBrains = new Map() // brainId -> WsConnection
  const liveDevices = new Map() // brainId -> Map<deviceId, Set<WsConnection>>
  const pendingPairs = new Map() // `${brainId}::${streamId}` -> { ws, timer }
  const pairAttemptsByIp = new Map() // ip -> number[] timestamps

  function prunePairAttempts(cutoff) {
    for (const [k, timestamps] of pairAttemptsByIp) {
      const kept = timestamps.filter((ts) => ts > cutoff)
      if (kept.length) pairAttemptsByIp.set(k, kept)
      else pairAttemptsByIp.delete(k)
    }
  }

  function allowPairAttempt(ip) {
    const key = String(ip || 'unknown')
    const nowMs = now()
    const cutoff = nowMs - PAIR_CONN_WINDOW_MS
    if (pairAttemptsByIp.size > 512) prunePairAttempts(cutoff)
    const list = (pairAttemptsByIp.get(key) ?? []).filter((ts) => ts > cutoff)
    if (list.length >= MAX_PAIR_CONNS_PER_IP) return false
    list.push(nowMs)
    pairAttemptsByIp.set(key, list)
    return true
  }

  function getDeviceSockets(brainId, deviceId) {
    return liveDevices.get(brainId)?.get(deviceId) ?? null
  }

  function addDeviceSocket(brainId, deviceId, ws) {
    let byDevice = liveDevices.get(brainId)
    if (!byDevice) {
      byDevice = new Map()
      liveDevices.set(brainId, byDevice)
    }
    let set = byDevice.get(deviceId)
    if (!set) {
      set = new Set()
      byDevice.set(deviceId, set)
    }
    set.add(ws)
  }

  function removeDeviceSocket(brainId, deviceId, ws) {
    const byDevice = liveDevices.get(brainId)
    if (!byDevice) return
    const set = byDevice.get(deviceId)
    if (!set) return
    set.delete(ws)
    if (!set.size) byDevice.delete(deviceId)
    if (!byDevice.size) liveDevices.delete(brainId)
  }

  function broadcastBrainPresence(brainId, brainOnline) {
    const byDevice = liveDevices.get(brainId)
    if (!byDevice) return
    const msg = JSON.stringify({ kind: 'brain_presence', brainOnline })
    for (const set of byDevice.values()) {
      for (const ws of set) ws.sendText(msg)
    }
  }

  function flushInboxToBrain(brainId, brainWs) {
    const items = store.listInbox(brainId)
    for (const item of items) {
      brainWs.sendJson({
        ...item.frame,
        kind: 'inbox_deliver',
        queuedAt: item.queuedAt,
      })
    }
  }

  function pruneRevokedDeviceSockets(brainId, allowedDevicesMap) {
    const byDevice = liveDevices.get(brainId)
    if (!byDevice) return
    const allowed = new Set(Object.keys(allowedDevicesMap || {}))
    for (const [deviceId, set] of [...byDevice.entries()]) {
      if (allowed.has(deviceId)) continue
      for (const ws of [...set]) {
        ws.sendJson({ kind: 'auth_error', code: 'DEVICE_REVOKED', error: '设备已被移除' })
        ws.close(4403, 'device revoked')
      }
      byDevice.delete(deviceId)
    }
    if (!byDevice.size) liveDevices.delete(brainId)
  }

  function handleBrainSocket(ws) {
    let authedBrainId = ''
    const authTimer = setTimeout(() => {
      if (!authedBrainId) ws.close(4401, 'auth timeout')
    }, 5_000)
    authTimer.unref?.()

    ws.on('message', (raw) => {
      const msg = parseJson(raw)
      if (!msg || typeof msg !== 'object') return

      if (!authedBrainId) {
        if (msg.kind !== 'hello_brain') {
          ws.close(4401, 'expected hello_brain')
          return
        }
        const check = store.verifyOrRegisterBrain(msg.brainId, msg.brainSecret)
        if (!check.ok) {
          ws.sendJson({ kind: 'auth_error', code: check.code, error: 'Brain authentication failed' })
          ws.close(4403, 'forbidden')
          return
        }
        clearTimeout(authTimer)
        authedBrainId = check.brainId
        if (msg.devices && typeof msg.devices === 'object') {
          store.syncBrainDevices(authedBrainId, msg.devices)
          pruneRevokedDeviceSockets(authedBrainId, msg.devices)
        }
        const prev = liveBrains.get(authedBrainId)
        if (prev && prev !== ws) prev.close(4000, 'replaced')
        liveBrains.set(authedBrainId, ws)
        ws.sendJson({ kind: 'brain_ready', ok: true, brainId: authedBrainId })
        broadcastBrainPresence(authedBrainId, true)
        flushInboxToBrain(authedBrainId, ws)
        return
      }

      if (msg.kind === 'brain_sync_devices') {
        store.syncBrainDevices(authedBrainId, msg.devices || {})
        pruneRevokedDeviceSockets(authedBrainId, msg.devices || {})
        return
      }

      if (msg.kind === 'pair_res' || msg.kind === 'pair_error') {
        const pairKey = `${authedBrainId}::${String(msg.streamId || '')}`
        const entry = pendingPairs.get(pairKey)
        if (entry) {
          pendingPairs.delete(pairKey)
          clearTimeout(entry.timer)
          entry.ws.sendJson(msg)
          entry.ws.close(1000, 'done')
        }
        return
      }

      if (msg.kind === 'inbox_ack') {
        const deviceId = String(msg.deviceId || '')
        const clientMsgId = String(msg.clientMsgId || '')
        store.ackInbox(authedBrainId, deviceId, clientMsgId)
        const sockets = getDeviceSockets(authedBrainId, deviceId)
        if (sockets) {
          for (const dws of sockets) {
            dws.sendJson({ kind: 'inbox_flushed', clientMsgId })
          }
        }
        return
      }

      if (msg.kind === 'rpc_res' || msg.kind === 'stream_event' || msg.kind === 'stream_close') {
        const deviceId = String(msg.deviceId || '')
        const sockets = getDeviceSockets(authedBrainId, deviceId)
        if (!sockets) return
        const out = JSON.stringify({ ...msg, brainId: authedBrainId })
        for (const dws of sockets) dws.sendText(out)
      }
    })

    ws.on('close', () => {
      clearTimeout(authTimer)
      if (authedBrainId && liveBrains.get(authedBrainId) === ws) {
        liveBrains.delete(authedBrainId)
        broadcastBrainPresence(authedBrainId, false)
      }
    })
  }

  function handlePairSocket(ws, req) {
    const ip = extractClientIp(req, trustProxy)
    if (!allowPairAttempt(ip)) {
      ws.sendJson({ kind: 'pair_error', code: 'PAIR_RATE_LIMITED', error: '尝试过于频繁，请稍后再试' })
      ws.close(4429, 'rate limited')
      return
    }
    let forwarded = false
    let pairKey = ''
    const timer = setTimeout(() => {
      if (pairKey) pendingPairs.delete(pairKey)
      ws.sendJson({ kind: 'pair_error', code: 'PAIR_TIMEOUT', error: '配对超时，请重试' })
      ws.close(4408, 'timeout')
    }, 10_000)
    timer.unref?.()

    ws.on('message', (raw) => {
      if (forwarded) return
      const msg = parseJson(raw)
      if (!msg || msg.kind !== 'pair_req') return
      forwarded = true
      const brainId = String(msg.brainId || '').trim().toLowerCase()
      const brainWs = liveBrains.get(brainId)
      if (!brainWs) {
        clearTimeout(timer)
        ws.sendJson({ kind: 'pair_error', code: 'BRAIN_OFFLINE', error: '电脑当前未在线，请先在电脑端打开 Bloo' })
        ws.close(4404, 'brain offline')
        return
      }
      const streamId = String(msg.streamId || randomUUID())
      const nextPairKey = `${brainId}::${streamId}`
      if (pendingPairs.has(nextPairKey)) {
        clearTimeout(timer)
        ws.sendJson({ kind: 'pair_error', streamId, code: 'PAIR_STREAM_CONFLICT', error: '配对请求冲突，请重试' })
        ws.close(4409, 'stream conflict')
        return
      }
      pairKey = nextPairKey
      pendingPairs.set(pairKey, { ws, timer })
      brainWs.sendJson({
        v: 1,
        kind: 'pair_req',
        brainId,
        streamId,
        devicePub: String(msg.devicePub || ''),
        iv: String(msg.iv || ''),
        ct: String(msg.ct || ''),
        callerKey: ip,
      })
    })

    ws.on('close', () => {
      clearTimeout(timer)
      if (pairKey) pendingPairs.delete(pairKey)
    })
  }

  function handleDeviceSocket(ws) {
    let authedBrainId = ''
    let authedDeviceId = ''
    const authTimer = setTimeout(() => {
      if (!authedDeviceId) ws.close(4401, 'auth timeout')
    }, 5_000)
    authTimer.unref?.()

    ws.on('message', (raw) => {
      const msg = parseJson(raw)
      if (!msg || typeof msg !== 'object') return

      if (!authedDeviceId) {
        if (msg.kind !== 'hello_device') {
          ws.close(4401, 'expected hello_device')
          return
        }
        const check = store.verifyDeviceRelayAuth(msg.brainId, msg.deviceId, msg.relayAuthToken)
        if (!check.ok) {
          ws.sendJson({ kind: 'auth_error', code: check.code, error: '设备未授权或已被移除' })
          ws.close(4403, 'forbidden')
          return
        }
        clearTimeout(authTimer)
        authedBrainId = check.brainId
        authedDeviceId = check.deviceId
        addDeviceSocket(authedBrainId, authedDeviceId, ws)
        ws.sendJson({
          kind: 'relay_ready',
          ok: true,
          brainOnline: liveBrains.has(authedBrainId),
        })
        return
      }

      if (msg.kind === 'ping') {
        ws.sendJson({ kind: 'pong', brainOnline: liveBrains.has(authedBrainId) })
        return
      }

      // Stamp verified brainId & deviceId so a device can never spoof another device.
      const stamped = {
        ...msg,
        brainId: authedBrainId,
        deviceId: authedDeviceId,
      }
      const brainWs = liveBrains.get(authedBrainId)

      if (msg.kind === 'inbox_push') {
        const queued = store.enqueueInbox(authedBrainId, authedDeviceId, stamped)
        if (!queued.ok) {
          ws.sendJson({ kind: 'inbox_error', clientMsgId: stamped.clientMsgId, code: queued.code })
          return
        }
        if (brainWs) {
          brainWs.sendJson({ ...stamped, kind: 'inbox_deliver', queuedAt: queued.queuedAt })
        }
        ws.sendJson({
          kind: 'inbox_queued',
          clientMsgId: stamped.clientMsgId,
          queuedAt: queued.queuedAt,
          deduplicated: queued.deduplicated,
          ...(brainWs ? { deliveredDirect: true } : {}),
        })
        return
      }

      if (msg.kind === 'rpc_req' || msg.kind === 'stream_open' || msg.kind === 'stream_close') {
        if (!brainWs) {
          if (msg.kind === 'rpc_req') {
            ws.sendJson({
              kind: 'rpc_offline',
              streamId: String(msg.streamId || ''),
              code: 'BRAIN_OFFLINE',
              error: '电脑当前不在线',
            })
          }
          return
        }
        brainWs.sendJson(stamped)
      }
    })

    ws.on('close', () => {
      clearTimeout(authTimer)
      if (authedBrainId && authedDeviceId) {
        removeDeviceSocket(authedBrainId, authedDeviceId, ws)
      }
    })
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { ...CORS_HEADERS, 'cache-control': 'no-store' })
      res.end()
      return
    }
    if (req.method === 'GET' && (url.pathname === '/health' || url.pathname === '/bloo-relay/health')) {
      sendJson(res, 200, {
        ok: true,
        service: 'bloo-relay',
        v: 1,
        onlineBrains: liveBrains.size,
      })
      return
    }
    sendJson(res, 404, { ok: false, error: 'not-found' })
  })

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (url.pathname !== '/ws' && url.pathname !== '/bloo-relay/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }
    const ws = upgradeToWebSocket(req, socket, head, { maxPayloadBytes })
    if (!ws) return
    const role = String(url.searchParams.get('role') || '').trim()
    if (role === 'brain') handleBrainSocket(ws)
    else if (role === 'pair') handlePairSocket(ws, req)
    else if (role === 'device') handleDeviceSocket(ws)
    else ws.close(4400, 'invalid role')
  })

  const heartbeat = setInterval(() => {
    for (const ws of liveBrains.values()) ws.ping()
    for (const byDevice of liveDevices.values()) {
      for (const set of byDevice.values()) {
        for (const ws of set) ws.ping()
      }
    }
  }, HEARTBEAT_MS)
  heartbeat.unref?.()

  return {
    server,
    store,
    async start({ host = '127.0.0.1', port = 0 } = {}) {
      return new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, host, () => {
          server.removeListener('error', reject)
          const addr = server.address()
          const resolvedPort = typeof addr === 'object' && addr ? addr.port : port
          resolve({
            host,
            port: resolvedPort,
            url: `http://${host}:${resolvedPort}`,
            wsUrl: `ws://${host}:${resolvedPort}/ws`,
            close: async () => {
              clearInterval(heartbeat)
              for (const ws of liveBrains.values()) ws.close(1001, 'shutdown')
              for (const byDevice of liveDevices.values()) {
                for (const set of byDevice.values()) {
                  for (const ws of set) ws.close(1001, 'shutdown')
                }
              }
              await new Promise((done) => {
                server.close(() => done())
                server.closeAllConnections?.()
              })
            },
          })
        })
      })
    },
  }
}
