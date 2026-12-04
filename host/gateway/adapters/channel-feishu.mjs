// Feishu ChannelAdapter: the owner's private chat is one more way to talk to HEAD.
// Inbound: the owner's p2p text messages become ordinary Gateway inbound envelopes
// (channel `im:feishu`), queued durably until the Gateway accepts them.
// Outbound: only what the agent sends here (channel_send / card_send) reaches Feishu;
// a reply to a quoted Feishu message threads under it, anything else is a new message.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInboundEnvelope, extractPlainText } from '../../protocol/envelope.mjs'
import { stripWhaleLinks } from '../../protocol/whale-uri.mjs'

export const FEISHU_CHANNEL_ID = 'im:feishu'
const SEEN_LIMIT = 500
const identifier = (value, prefix) => typeof value === 'string' && value.startsWith(prefix)
  && /^[\w-]{1,128}$/.test(value)
const hash = (value) => createHash('sha256').update(value).digest('hex')
const sameOwner = (a, b) => a?.openId === b.openId && a?.tenantKey === b.tenantKey

function payload(event, appId) {
  if ((event?.header?.app_id ?? event?.app_id) !== appId) return null
  return event.event ?? event
}

function loadState(dir, appId) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, 'feishu.json')
  let state
  try {
    state = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    state = { appId, owner: null }
  }
  if (state.appId !== appId) throw new Error('Feishu app does not match the existing channel state')
  // Older states also kept /task jobs and work cards; only the owner binding carries over.
  state = { appId, owner: state.owner ?? null, seen: Array.isArray(state.seen) ? state.seen : [], pending: state.pending ?? {} }
  return {
    get current() { return state },
    change(change) {
      const next = structuredClone(state)
      change(next)
      const temp = join(dir, `.feishu-${randomUUID()}`)
      try {
        writeFileSync(temp, JSON.stringify(next), { mode: 0o600, flag: 'wx', flush: true })
        renameSync(temp, path)
        state = next
      } finally {
        rmSync(temp, { force: true })
      }
    },
  }
}

export function createFeishuChannelAdapter({
  appId, pairCode = '', dataDir, transport, authorizedOpenId, retryMs = 10_000, warn = console.warn,
}) {
  if (!identifier(appId, 'cli_') || !dataDir || !transport) {
    throw new Error('Feishu requires an app ID, a data directory and a transport')
  }
  if (pairCode && !/^[a-zA-Z0-9_-]{24,128}$/.test(pairCode)) throw new Error('Use a random Feishu pairing code (24–128 characters)')
  let pairDigest = pairCode && Buffer.from(hash(pairCode), 'hex')
  let pairExpiresAt = pairCode ? Infinity : 0
  const db = loadState(dataDir, appId)
  let onInbound, timer, flushing

  async function confirm(messageId, text) {
    try {
      await transport.reply({ rootId: messageId, group: false, id: hash(`${appId}:notice:${messageId}`).slice(0, 48), text })
    } catch {
      warn('Feishu notice could not be sent')
    }
  }

  async function flush() {
    if (!onInbound) return
    flushing ??= (async () => {
      for (const [key, item] of Object.entries(db.current.pending)) {
        try {
          await onInbound(createInboundEnvelope({ id: `feishu:${item.messageId}`, channelId: FEISHU_CHANNEL_ID, senderId: item.openId, text: item.text }))
          db.change((next) => { delete next.pending[key] })
        } catch {
          warn('Feishu message not accepted yet; will retry')
          return
        }
      }
    })().finally(() => { flushing = undefined })
    return flushing
  }

  async function onMessage(raw) {
    const event = payload(raw, appId)
    const { sender, message } = event ?? {}
    const openId = sender?.sender_id?.open_id
    const tenantKey = sender?.tenant_key
    const { chat_id: chatId, message_id: messageId, chat_type: type } = message ?? {}
    if (sender?.sender_type !== 'user' || message?.message_type !== 'text' || type !== 'p2p'
      || !identifier(tenantKey, '') || !identifier(openId, 'ou_') || !identifier(chatId, 'oc_')
      || !identifier(messageId, 'om_')) return
    let text
    try { text = JSON.parse(message.content)?.text } catch { return }
    if (typeof text !== 'string' || !(text = text.trim()) || text.length > 8_000) return
    const key = hash(JSON.stringify([tenantKey, messageId]))
    if (db.current.seen.includes(key)) return
    const remember = (next) => {
      next.seen.push(key)
      if (next.seen.length > SEEN_LIMIT) next.seen.splice(0, next.seen.length - SEEN_LIMIT)
    }

    if (!db.current.owner) {
      const bind = /^\/bind\s+([a-zA-Z0-9_-]{24,128})$/.exec(text)
      const paired = bind && pairDigest && Date.now() < pairExpiresAt && timingSafeEqual(pairDigest, Buffer.from(hash(bind[1]), 'hex'))
      if (!paired && openId !== authorizedOpenId) return
      db.change((next) => { next.owner = { appId, tenantKey, openId }; remember(next) })
      pairDigest = undefined
      pairExpiresAt = 0
      if (paired) {
        await confirm(messageId, '绑定成功，直接发消息就能和她聊。')
        return
      }
    } else if (!sameOwner(db.current.owner, { openId, tenantKey })) {
      return
    } else {
      db.change(remember)
    }
    if (text.startsWith('/')) return
    db.change((next) => { next.pending[key] = { messageId, openId, text } })
    await flush()
  }

  return {
    id: FEISHU_CHANNEL_ID,
    platform: 'feishu',
    capabilities: { forms: ['line'], blocks: ['text'], canAsk: false, canInterrupt: true, streaming: false },
    // What channel_list tells her this channel can do: text, optionally as a reply to a quoted message.
    actionCapabilities: ['reply_to'],
    setupStatus() {
      return {
        messageReceived: Boolean(db.current.owner),
        identityAuthorized: Boolean(authorizedOpenId && (!db.current.owner || db.current.owner.openId === authorizedOpenId)),
        pairExpiresAt: Number.isFinite(pairExpiresAt) && pairExpiresAt > Date.now() ? pairExpiresAt : null,
      }
    },
    newPairCode() {
      if (db.current.owner) throw Object.assign(new Error('已绑定飞书身份'), { statusCode: 409 })
      if (authorizedOpenId) throw Object.assign(new Error('飞书身份已通过授权确认，无需配对码'), { statusCode: 409 })
      const code = randomBytes(24).toString('base64url')
      pairDigest = Buffer.from(hash(code), 'hex')
      pairExpiresAt = Date.now() + 10 * 60_000
      return code
    },
    getState() {
      return { status: transport.connectionState?.() === 'connected' && db.current.owner ? 'online' : 'offline' }
    },
    /** Send what the agent addressed to Feishu to the owner's private chat. */
    async deliver(envelope) {
      const owner = db.current.owner
      const text = stripWhaleLinks(extractPlainText(envelope)).trim()
      if (!owner || !text) return { delivered: false }
      const id = hash(`${appId}:out:${envelope.id}`).slice(0, 48)
      const quoted = /^feishu:(om_[\w-]+)$/.exec(String(envelope.replyTo?.envelopeId ?? ''))?.[1]
      const sent = quoted
        ? await transport.reply({ rootId: quoted, group: false, id, text })
        : await transport.send({ openId: owner.openId, id, text })
      return { delivered: true, externalId: sent.externalId }
    },
    async start(handler) {
      onInbound = handler
      await transport.start({ onMessage })
      if (retryMs > 0) {
        timer = setInterval(() => {
          if (Object.keys(db.current.pending).length) void flush()
        }, retryMs)
        timer.unref()
      }
      await flush()
    },
    async stop() {
      clearInterval(timer)
      onInbound = undefined
      await transport.stop()
      await flushing
    },
  }
}
