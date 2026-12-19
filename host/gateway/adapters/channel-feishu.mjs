// Feishu ChannelAdapter: the owner's private chat is one more way to talk to HEAD.
// Inbound: the owner's p2p text messages become ordinary Gateway inbound envelopes
// (channel `im:feishu`), queued durably until the Gateway accepts them.
// Outbound: only what the agent sends here (channel_send / card_send) reaches Feishu;
// a reply to a quoted Feishu message threads under it, anything else is a new message.
// Cards render natively; their buttons call back as the same card action the desktop
// sends, and every later change to the CardRecord re-renders the Feishu copy in place.
// Reactions (channel_action react) add an emoji to a quoted Feishu message.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInboundEnvelope, extractPlainText } from '../../protocol/envelope.mjs'
import { composeReactionInjection } from '../../protocol/reactions.mjs'
import { stripWhaleLinks } from '../../protocol/whale-uri.mjs'
import { feishuCardFromRecord } from './feishu-card.mjs'

export const FEISHU_CHANNEL_ID = 'im:feishu'
const SEEN_LIMIT = 500
const identifier = (value, prefix) => typeof value === 'string' && value.startsWith(prefix)
  && /^[\w-]{1,128}$/.test(value)
const hash = (value) => createHash('sha256').update(value).digest('hex')
const sameOwner = (a, b) => a?.openId === b.openId && a?.tenantKey === b.tenantKey
const toast = (content, type = 'info') => ({ toast: { type, content } })
const feishuMessageId = (envelopeId) => /^feishu:(om_[\w-]+)$/.exec(String(envelopeId ?? ''))?.[1]
/** Common emoji to Feishu `emoji_type`; an `emoji_type` name itself (e.g. "THUMBSUP") passes through. */
const EMOJI_TYPES = {
  '👍': 'THUMBSUP', '👌': 'OK', '🙏': 'THANKS', '👏': 'APPLAUSE', '✅': 'DONE', '😊': 'SMILE', '😄': 'SMILE',
  '😂': 'LAUGH', '💪': 'MUSCLE', '🤔': 'THINKING', '😭': 'SOB', '👋': 'WAVE', '❤️': 'FINGERHEART', '❤': 'FINGERHEART',
}
const emojiType = (value) => {
  const raw = String(value ?? '').trim()
  return EMOJI_TYPES[raw] ?? (/^[A-Za-z]{2,32}$/.test(raw) ? raw.toUpperCase() : null)
}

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
  state = { appId, owner: state.owner ?? null, seen: Array.isArray(state.seen) ? state.seen : [], pending: state.pending ?? {},
    cards: state.cards && typeof state.cards === 'object' && !Array.isArray(state.cards) && Object.values(state.cards).every((c) => typeof c?.messageId === 'string') ? state.cards : {} }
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
  let onInbound, onCardAction, timer, flushing
  const liveCards = new Map()

  function rememberCard(card, messageId) {
    liveCards.set(card.card_id, card)
    const rendered = JSON.stringify(feishuCardFromRecord(card))
    db.change((next) => {
      next.cards[card.card_id] = { messageId, rendered }
      const ids = Object.keys(next.cards)
      for (const id of ids.slice(0, Math.max(0, ids.length - 200))) delete next.cards[id]
    })
  }

  async function onAction(raw) {
    const event = payload(raw, appId)
    const { operator, context, action } = event ?? {}
    const cardId = action?.value?.card_id
    const actionId = action?.value?.action_id
    const sent = typeof cardId === 'string' && Object.hasOwn(db.current.cards, cardId) ? db.current.cards[cardId] : null
    if (!sent || !db.current.owner || operator?.open_id !== db.current.owner.openId || operator?.tenant_key !== db.current.owner.tenantKey
      || context?.open_message_id !== sent.messageId || typeof actionId !== 'string' || !onCardAction) {
      return toast('无权操作这张卡片', 'error')
    }
    const label = liveCards.get(cardId)?.actions?.find((a) => a.id === actionId)?.label
    const values = action.form_value && typeof action.form_value === 'object'
      ? Object.fromEntries(Object.entries(action.form_value).filter(([k]) => !k.startsWith('submit_')))
      : undefined
    try {
      const result = await onCardAction({ card_id: cardId, action_id: actionId, ...(label ? { label } : {}), ...(values && Object.keys(values).length ? { values } : {}) })
      if (result?.ok) return toast('已提交', 'success')
      return toast(result?.alreadySettled ? '这张卡片已经处理过了' : '提交失败，请重试', result?.alreadySettled ? 'info' : 'error')
    } catch {
      return toast('提交失败，请重试', 'error')
    }
  }

  // Inbound reaction events (im.message.reaction.created_v1 / deleted_v1) are the owner's
  // non-verbal feedback channel. Only the owner's reactions count (same trust discipline as
  // card actions); they reach HEAD as channel events, never as user messages — a reaction is
  // punctuation, not a sentence. The event carries no message body: Feishu does not include it
  // and fetching would need another scope; correlation by message id is enough for the agent.
  async function onReaction(raw) {
    const event = payload(raw, appId)
    if (!event || !db.current.owner) return
    const operator = event.operator ?? event.user_id
    if (operator?.open_id !== db.current.owner.openId || operator?.tenant_key !== db.current.owner.tenantKey) return
    const messageId = typeof event.message_id === 'string' ? event.message_id : null
    const emoji = event.reaction_type?.emoji_type
    if (!messageId || !emoji || !onInbound) return
    const added = (raw?.header?.event_type ?? raw?.event_type) !== 'im.message.reaction.deleted_v1'
    // Unified reaction shape (2026-12-05 orthogonality ruling): the same structured reminder
    // as the desktop surface — kind carries the event type, channel carries the channel id.
    // Native reaction events report their final state, so no fold/toggle is needed here.
    const summary = composeReactionInjection({
      target: `feishu:${messageId}`,
      emoji,
      action: added ? 'added' : 'removed',
      actor: 'user',
      channel: FEISHU_CHANNEL_ID,
    })
    try {
      await onInbound({
        channelId: FEISHU_CHANNEL_ID,
        triggerType: 'event',
        content: [{ type: 'text', text: summary }],
      })
    } catch {
      warn('Feishu reaction event was not accepted')
    }
  }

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
    if (text.startsWith('/') && !/^\/model(?:\s|$)/i.test(text)) return
    db.change((next) => { next.pending[key] = { messageId, openId, text } })
    await flush()
  }

  const targetOpenId = () => db.current.owner?.openId ?? (identifier(authorizedOpenId, 'ou_') ? authorizedOpenId : null)

  return {
    id: FEISHU_CHANNEL_ID,
    platform: 'feishu',
    capabilities: { forms: ['line', 'card'], blocks: ['text', 'image', 'file'], canAsk: false, canInterrupt: true, streaming: false },
    // What channel_list tells her this channel can do.
    actionCapabilities: ['reply_to', 'react', 'card:structured', 'card:interactive', 'card:update'],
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
      return { status: transport.connectionState?.() === 'connected' && Boolean(targetOpenId()) ? 'online' : 'offline' }
    },
    /** Send what the agent addressed to Feishu to the owner's private chat. */
    async deliver(envelope) {
      const openId = targetOpenId()
      const text = stripWhaleLinks(extractPlainText(envelope)).trim()
      const imageBlocks = (envelope.blocks ?? []).filter((b) => b.type === 'image' && typeof b.pathOrUrl === 'string')
      const fileBlocks = (envelope.blocks ?? []).filter((b) => b.type === 'file' && typeof b.pathOrUrl === 'string')
      if (!openId || (!text && imageBlocks.length === 0 && fileBlocks.length === 0)) return { delivered: false }
      const id = hash(`${appId}:out:${envelope.id}`).slice(0, 48)
      const card = envelope.card?.card_id && envelope.card.mode !== 'html' ? envelope.card : null
      const quoted = feishuMessageId(envelope.replyTo?.envelopeId)
      let lastExternalId = null
      // Text/card first — unchanged behavior; sticker-only envelopes skip this leg.
      if (text || card) {
        const content = card ? { card: feishuCardFromRecord(card) } : { text }
        const sent = quoted
          ? await transport.reply({ rootId: quoted, group: false, id, ...content })
          : await transport.send({ openId, id, ...content })
        if (card) rememberCard(card, sent.externalId)
        lastExternalId = sent.externalId
      }
      // Images (stickers) upload and send as native image messages — the cross-channel
      // honest rendering; Feishu's own sticker store cannot hold custom images.
      for (const [index, block] of imageBlocks.entries()) {
        let bytes
        try {
          bytes = readFileSync(block.pathOrUrl)
        } catch {
          warn(`Feishu image skipped: unreadable ${block.pathOrUrl}`)
          continue
        }
        const imageKey = await transport.uploadImage(bytes, block.pathOrUrl.split('/').pop() || 'image.png')
        const sent = await transport.sendImage({
          openId,
          rootId: quoted && index === 0 && !text ? quoted : undefined,
          id: hash(`${appId}:out:${envelope.id}:img${index}`).slice(0, 48),
          imageKey,
        })
        lastExternalId = sent.externalId
      }
      // Files ride native file messages — same upload-then-send shape as images.
      for (const [index, block] of fileBlocks.entries()) {
        let bytes
        try {
          bytes = readFileSync(block.pathOrUrl)
        } catch {
          warn(`Feishu file skipped: unreadable ${block.pathOrUrl}`)
          continue
        }
        const fileName = block.name || block.pathOrUrl.split('/').pop() || 'file'
        // Feishu file_type is one of opus/mp4/pdf/doc/xls/ppt/stream; map by extension,
        // 'stream' is the honest fallback for everything else.
        const ext = (fileName.split('.').pop() || '').toLowerCase()
        const fileType = { opus: 'opus', mp4: 'mp4', pdf: 'pdf', doc: 'doc', docx: 'doc', xls: 'xls', xlsx: 'xls', ppt: 'ppt', pptx: 'ppt' }[ext] || 'stream'
        const fileKey = await transport.uploadFile(bytes, fileName, fileType)
        const sent = await transport.sendFile({
          openId,
          rootId: quoted && index === 0 && !text && imageBlocks.length === 0 ? quoted : undefined,
          id: hash(`${appId}:out:${envelope.id}:file${index}`).slice(0, 48),
          fileKey,
        })
        lastExternalId = sent.externalId
      }
      return { delivered: Boolean(lastExternalId), externalId: lastExternalId ?? undefined }
    },
    /** Re-render a card this channel sent whenever its CardRecord changes (e.g. settled on the desktop). */
    async syncCard(card) {
      const sent = card?.card_id ? db.current.cards[card.card_id] : null
      if (!sent) return
      const rendered = JSON.stringify(feishuCardFromRecord(card))
      liveCards.set(card.card_id, card)
      if (rendered === sent.rendered) return
      await transport.update(sent.messageId, JSON.parse(rendered))
      db.change((next) => { next.cards[card.card_id].rendered = rendered })
    },
    async performAction(action, params = {}) {
      if (action !== 'react') return { ok: false, reason: 'unsupported' }
      const messageId = feishuMessageId(params.message_id) ?? (identifier(params.message_id, 'om_') ? params.message_id : null)
      if (!messageId) return { ok: false, reason: 'react needs quote (or message_id) pointing at a Feishu message' }
      const type = emojiType(params.emoji ?? params.emoji_type)
      if (!type) return { ok: false, reason: 'unknown emoji; use one like 👍 or a Feishu emoji_type such as THUMBSUP' }
      if (params.action_hint === 'removed') {
        const out = await transport.unreact(messageId, type).catch((err) => ({ removed: false, reason: String(err?.message ?? err) }))
        return { ok: Boolean(out?.removed), ...(out?.removed ? {} : { reason: out?.reason || 'nothing to remove on platform' }) }
      }
      await transport.react(messageId, type)
      return { ok: true }
    },
    async start(handler, context = {}) {
      onInbound = handler
      onCardAction = context.handleCardAction
      await transport.start({ onMessage, onAction, onReaction })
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
      onCardAction = undefined
      await transport.stop()
      await flushing
    },
  }
}
