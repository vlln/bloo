// Zero-dependency RFC 6455 WebSocket server upgrade and client connector for Node 20/22/24.
import { createHash, randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import https from 'node:https'

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const DEFAULT_MAX_PAYLOAD = 12 * 1024 * 1024

function computeAcceptKey(clientKey) {
  return createHash('sha1').update(`${clientKey}${WS_GUID}`).digest('base64')
}

function encodeFrame(opcode, payloadBuf, { mask = false } = {}) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf || '')
  const len = payload.length
  let headerLen = 2
  if (len >= 65536) headerLen += 8
  else if (len >= 126) headerLen += 2
  if (mask) headerLen += 4

  const frame = Buffer.allocUnsafe(headerLen + len)
  frame[0] = 0x80 | (opcode & 0x0f)
  let offset = 2
  const maskBit = mask ? 0x80 : 0x00
  if (len < 126) {
    frame[1] = maskBit | len
  } else if (len < 65536) {
    frame[1] = maskBit | 126
    frame.writeUInt16BE(len, 2)
    offset = 4
  } else {
    frame[1] = maskBit | 127
    frame.writeBigUInt64BE(BigInt(len), 2)
    offset = 10
  }

  if (mask) {
    const maskKey = randomBytes(4)
    maskKey.copy(frame, offset)
    offset += 4
    for (let i = 0; i < len; i += 1) {
      frame[offset + i] = payload[i] ^ maskKey[i & 3]
    }
  } else if (len > 0) {
    payload.copy(frame, offset)
  }
  return frame
}

class WsConnection extends EventEmitter {
  constructor(socket, { isClient = false, initialBuf = null, maxPayloadBytes = DEFAULT_MAX_PAYLOAD } = {}) {
    super()
    this.socket = socket
    this.isClient = isClient
    this.maxPayloadBytes = maxPayloadBytes
    this.closed = false
    this.readyState = 1 // OPEN
    this._buffer = initialBuf && initialBuf.length ? Buffer.from(initialBuf) : Buffer.alloc(0)
    this._fragOpcode = 0
    this._fragChunks = []
    this._fragSize = 0
    this.closeCode = 1005
    this.closeReason = ''

    socket.setNoDelay?.(true)
    socket.on('data', (chunk) => this._onData(chunk))
    socket.on('end', () => this._finishClose(1006, 'end'))
    socket.on('close', () => this._finishClose(this.closeCode || 1006, this.closeReason))
    socket.on('error', (err) => {
      if (!this.closed && this.listenerCount('error') > 0) {
        this.emit('error', err)
      }
      this._finishClose(1006, err?.message || 'error')
    })

    if (this._buffer.length > 0) {
      queueMicrotask(() => this._drainFrames())
    }
  }

  sendText(text) {
    if (this.closed || this.socket.destroyed) return false
    try {
      this.socket.write(encodeFrame(0x1, Buffer.from(String(text), 'utf8'), { mask: this.isClient }))
      return true
    } catch {
      return false
    }
  }

  sendJson(obj) {
    return this.sendText(JSON.stringify(obj))
  }

  ping(data = '') {
    if (this.closed || this.socket.destroyed) return false
    try {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data))
      this.socket.write(encodeFrame(0x9, buf.subarray(0, 125), { mask: this.isClient }))
      return true
    } catch {
      return false
    }
  }

  close(code = 1000, reason = '') {
    if (this.closed) return
    this.closeCode = code
    this.closeReason = String(reason || '')
    try {
      const reasonBuf = Buffer.from(this.closeReason, 'utf8').subarray(0, 123)
      const payload = Buffer.allocUnsafe(2 + reasonBuf.length)
      payload.writeUInt16BE(code, 0)
      reasonBuf.copy(payload, 2)
      if (!this.socket.destroyed) {
        this.socket.write(encodeFrame(0x8, payload, { mask: this.isClient }))
        this.socket.end()
      }
    } catch {
      try { this.socket.destroy() } catch { /* ignore */ }
    }
    this._finishClose(code, this.closeReason)
  }

  _finishClose(code, reason) {
    if (this.closed) return
    this.closed = true
    this.readyState = 3 // CLOSED
    this.closeCode = code
    this.closeReason = String(reason || '')
    this._buffer = Buffer.alloc(0)
    this._fragChunks = []
    this._fragSize = 0
    this.emit('close', code, this.closeReason)
  }

  _onData(chunk) {
    if (this.closed) return
    this._buffer = this._buffer.length === 0 ? chunk : Buffer.concat([this._buffer, chunk])
    this._drainFrames()
  }

  _drainFrames() {
    while (!this.closed && this._buffer.length >= 2) {
      const b0 = this._buffer[0]
      const b1 = this._buffer[1]
      const fin = (b0 & 0x80) !== 0
      const opcode = b0 & 0x0f
      const masked = (b1 & 0x80) !== 0
      let payloadLen = b1 & 0x7f
      let offset = 2

      if (payloadLen === 126) {
        if (this._buffer.length < 4) return
        payloadLen = this._buffer.readUInt16BE(2)
        offset = 4
      } else if (payloadLen === 127) {
        if (this._buffer.length < 10) return
        const bigLen = this._buffer.readBigUInt64BE(2)
        if (bigLen > BigInt(this.maxPayloadBytes)) {
          this.close(1009, 'payload too large')
          return
        }
        payloadLen = Number(bigLen)
        offset = 10
      }

      if (payloadLen > this.maxPayloadBytes) {
        this.close(1009, 'payload too large')
        return
      }

      const maskLen = masked ? 4 : 0
      const totalLen = offset + maskLen + payloadLen
      if (this._buffer.length < totalLen) return

      const maskKey = masked ? this._buffer.subarray(offset, offset + 4) : null
      const dataStart = offset + maskLen
      const payload = Buffer.from(this._buffer.subarray(dataStart, totalLen))
      this._buffer = this._buffer.subarray(totalLen)

      if (masked && maskKey) {
        for (let i = 0; i < payload.length; i += 1) {
          payload[i] ^= maskKey[i & 3]
        }
      }

      if (opcode === 0x8) {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000
        const reason = payload.length > 2 ? payload.subarray(2).toString('utf8') : ''
        this.close(code, reason)
        return
      }
      if (opcode === 0x9) {
        if (!this.socket.destroyed) {
          this.socket.write(encodeFrame(0xa, payload.subarray(0, 125), { mask: this.isClient }))
        }
        continue
      }
      if (opcode === 0xa) {
        this.emit('pong', payload)
        continue
      }

      if (opcode === 0x0) {
        if (!this._fragOpcode) continue
        this._fragSize += payload.length
        if (this._fragSize > this.maxPayloadBytes) {
          this.close(1009, 'payload too large')
          return
        }
        this._fragChunks.push(payload)
        if (fin) {
          const full = Buffer.concat(this._fragChunks)
          const op = this._fragOpcode
          this._fragOpcode = 0
          this._fragChunks = []
          this._fragSize = 0
          if (op === 0x1) this.emit('message', full.toString('utf8'))
        }
        continue
      }

      if (opcode === 0x1 || opcode === 0x2) {
        if (fin) {
          if (opcode === 0x1) this.emit('message', payload.toString('utf8'))
        } else {
          this._fragOpcode = opcode
          this._fragChunks = [payload]
          this._fragSize = payload.length
        }
      }
    }
  }
}

export function upgradeToWebSocket(req, socket, head, opts = {}) {
  const upgrade = String(req.headers.upgrade || '').toLowerCase()
  const key = String(req.headers['sec-websocket-key'] || '').trim()
  if (upgrade !== 'websocket' || !key) {
    socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
    socket.destroy()
    return null
  }
  const accept = computeAcceptKey(key)
  socket.write([
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${accept}`,
    '\r\n',
  ].join('\r\n'))
  return new WsConnection(socket, {
    isClient: false,
    initialBuf: head,
    maxPayloadBytes: opts.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD,
  })
}

export function connectWebSocket(wsUrl, opts = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(wsUrl)
    const isSecure = parsed.protocol === 'wss:' || parsed.protocol === 'https:'
    const mod = isSecure ? https : http
    const key = randomBytes(16).toString('base64')
    const expectedAccept = computeAcceptKey(key)
    const timeoutMs = opts.timeoutMs ?? 10_000

    let settled = false
    const fail = (err) => {
      if (settled) return
      settled = true
      reject(err)
    }

    const req = mod.request({
      hostname: parsed.hostname,
      port: parsed.port || (isSecure ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method: 'GET',
      headers: {
        ...opts.headers,
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': key,
      },
      timeout: timeoutMs,
    })

    req.on('timeout', () => {
      req.destroy()
      fail(new Error('WebSocket handshake timeout'))
    })
    req.on('error', fail)
    req.on('response', (res) => {
      res.resume()
      fail(new Error(`Unexpected HTTP status ${res.statusCode} during WebSocket upgrade`))
    })
    req.on('upgrade', (res, socket, head) => {
      const accept = String(res.headers['sec-websocket-accept'] || '').trim()
      if (accept !== expectedAccept) {
        socket.destroy()
        fail(new Error('Invalid Sec-WebSocket-Accept'))
        return
      }
      if (settled) {
        socket.destroy()
        return
      }
      settled = true
      resolve(new WsConnection(socket, {
        isClient: true,
        initialBuf: head,
        maxPayloadBytes: opts.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD,
      }))
    })
    req.end()
  })
}
