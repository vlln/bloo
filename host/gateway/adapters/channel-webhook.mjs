// Built-in generic & preset Webhook ChannelAdapter (`adapter: "webhook"`).
// - Presets (`config.preset`):
//   - `generic` (default): POST JSON `{ channelId, id, text, form, urgency, at }`
//   - `bark`: iOS Bark push (`{ title, body, group, level }`)
//   - `ntfy`: ntfy.sh plain-text push with `Title` & `Priority` headers
//   - `telegram`: Telegram Bot API `sendMessage` (`secrets.botToken` + `config.chatId`)
// - Inbound (optional): handles `POST /gateway/channels/<id>/inbound` when `inboundToken` secret is present.
import { timingSafeEqual } from 'node:crypto'

const SUPPORTED_PRESETS = new Set(['generic', 'bark', 'ntfy', 'telegram'])

function safeTokenEqual(a, b) {
  const ba = Buffer.from(String(a || ''))
  const bb = Buffer.from(String(b || ''))
  return ba.length > 0 && ba.length === bb.length && timingSafeEqual(ba, bb)
}

export function createWebhookChannelAdapter({
  id,
  name = '',
  config = {},
  secrets = {},
  fetchImpl = globalThis.fetch,
} = {}) {
  const preset = SUPPORTED_PRESETS.has(String(config?.preset || 'generic').toLowerCase())
    ? String(config?.preset || 'generic').toLowerCase()
    : 'generic'
  const rawUrl = String(config?.url || '').trim()
  const url = preset === 'telegram' && !rawUrl && secrets.botToken
    ? `https://api.telegram.org/bot${secrets.botToken}/sendMessage`
    : rawUrl
  if (!/^https?:\/\//i.test(url)) {
    throw new Error(
      preset === 'telegram'
        ? `Telegram channel "${id}" requires secrets.botToken (or an explicit http(s):// config.url)`
        : `Webhook channel "${id}" requires an http(s):// config.url`,
    )
  }
  if (preset === 'telegram' && !String(config?.chatId || '').trim()) {
    throw new Error(`Telegram channel "${id}" requires config.chatId`)
  }
  const method = String(config?.method || 'POST').toUpperCase()
  const timeoutMs = Math.max(1000, Math.min(30_000, Number(config?.timeoutMs || 10_000)))
  let inboundHandler = null

  return {
    id,
    kind: 'webhook',
    preset,
    name: name || id,
    capabilities: ['text', ...(secrets.inboundToken ? ['inbound'] : [])],

    start({ onInbound } = {}) {
      inboundHandler = typeof onInbound === 'function' ? onInbound : null
    },

    stop() {
      inboundHandler = null
    },

    async send(outbound) {
      const headers = {}
      if (config?.headers && typeof config.headers === 'object') {
        for (const [k, v] of Object.entries(config.headers)) {
          if (typeof v === 'string') headers[k] = v
        }
      }
      if (secrets.bearerToken) {
        headers.authorization = `Bearer ${secrets.bearerToken}`
      } else if (config?.authHeader && secrets.authToken) {
        headers[String(config.authHeader)] = String(secrets.authToken)
      }

      const text = String(outbound?.text || '')
      const urgency = outbound?.urgency || 'now'
      let body
      if (preset === 'bark') {
        headers['content-type'] = 'application/json; charset=utf-8'
        body = JSON.stringify({
          title: String(config?.title || name || '蓝莓鲸'),
          body: text,
          group: String(config?.group || 'Bloo'),
          level: urgency === 'interrupt' ? 'timeSensitive' : 'active',
        })
      } else if (preset === 'ntfy') {
        headers['content-type'] = 'text/plain; charset=utf-8'
        headers.Title = String(config?.title || name || 'Bloo')
        headers.Priority = urgency === 'interrupt' ? 'high' : 'default'
        body = text
      } else if (preset === 'telegram') {
        headers['content-type'] = 'application/json; charset=utf-8'
        body = JSON.stringify({
          chat_id: String(config.chatId).trim(),
          text,
        })
      } else {
        headers['content-type'] = 'application/json; charset=utf-8'
        body = JSON.stringify({
          channelId: id,
          id: outbound?.id || '',
          text,
          form: outbound?.form || 'line',
          urgency,
          at: outbound?.at || new Date().toISOString(),
        })
      }
      const resp = await fetchImpl(url, {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!resp.ok) {
        throw new Error(`Webhook "${id}" HTTP ${resp.status}`)
      }
      return { delivered: true, status: resp.status }
    },

    async handleHttpRequest(req, res, reqUrl) {
      const expectedPath = `/gateway/channels/${encodeURIComponent(id)}/inbound`
      if (req.method !== 'POST' || reqUrl.pathname !== expectedPath) return false
      if (!secrets.inboundToken) {
        res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, error: 'Inbound webhook not enabled' }))
        return true
      }
      const auth = String(req.headers.authorization || '')
      const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
      const supplied = bearer || String(req.headers['x-webhook-token'] || '').trim()
      if (!safeTokenEqual(supplied, secrets.inboundToken)) {
        res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, error: 'Invalid webhook token' }))
        return true
      }
      const chunks = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > 128 * 1024) {
          res.writeHead(413, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, error: 'Payload too large' }))
          return true
        }
        chunks.push(chunk)
      }
      let body = {}
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') } catch { body = {} }
      const text = String(body?.text || body?.message || '').trim()
      if (!text) {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, error: 'Missing text' }))
        return true
      }
      if (inboundHandler) {
        await inboundHandler({
          channelId: id,
          senderId: String(body?.senderId || 'webhook'),
          text,
          target: { kind: 'hyperagent' },
        })
      }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ ok: true, accepted: true }))
      return true
    },
  }
}
