import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { extractInboundText } from '../../protocol/envelope.mjs'
import { appendRotatingLog } from '../../protocol/durable-log.mjs'
import { createImChannelAdapter } from './channel-im.mjs'
import { feishuCard } from './feishu-card.mjs'

const identifier = (value, prefix) => typeof value === 'string' && value.startsWith(prefix)
  && /^[\w-]{1,128}$/.test(value)
const hash = (value) => createHash('sha256').update(value).digest('hex')
const toast = (content, type = 'info') => ({ toast: { type, content } })
const safeAction = (value) => typeof value === 'string' && /^(accept|request_changes|answer|opt-[1-4])$/.test(value)
  ? value : 'unknown'
const sameOwner = (a, b) => a?.openId === b.openId && a?.tenantKey === b.tenantKey
const setupCard = (id) => ({
  schema: '2.0', config: { update_multi: true },
  body: { elements: [{ tag: 'button', type: 'primary', text: { tag: 'plain_text', content: '确认连接' },
    behaviors: [{ type: 'callback', value: { setup_id: id } }] }] },
})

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
    state = { appId, owner: null, messages: {}, cards: {} }
  }
  if (state.appId !== appId) throw new Error('Feishu app does not match the existing channel state')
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
  appId, pairCode = '', groupIds = [], dataDir, transport, workBridge,
  projectEvidence = async (work) => work,
  verifySetup = false, authorizedOpenId, pollMs = 2_000, retryMs = 10_000, warn = console.warn,
  audit = (entry) => appendRotatingLog(join(dataDir, 'feishu-callbacks.jsonl'), `${JSON.stringify(entry)}\n`,
    { maxBytes: 1024 * 1024, backups: 2 }),
}) {
  if (!identifier(appId, 'cli_') || !dataDir || !transport || !workBridge?.feishu) {
    throw new Error('Feishu requires an app ID, workspace and authenticated Work bridge')
  }
  if (pairCode && !/^[a-zA-Z0-9_-]{24,128}$/.test(pairCode)) throw new Error('Use a random Feishu pairing code (24–128 characters)')
  let pairDigest = pairCode && Buffer.from(hash(pairCode), 'hex')
  let pairExpiresAt = pairCode ? Infinity : 0
  const groups = new Set(groupIds)
  const db = loadState(dataDir, appId)
  const allowed = (route) => (!route.group || groups.has(route.chatId)) && sameOwner(db.current.owner, route)
  const im = createImChannelAdapter({
    id: 'im:feishu', platform: 'feishu', capabilities: { canAsk: true }, recordSent: false,
    transport: { send: ({ envelope: { rootId, group, id, card }, text }) => transport.reply({ rootId, group, id, card, text }) },
  })
  let running, timer, starting, botOpenId, resolvingBot
  const failures = new Map()

  function resolveBot() {
    if (botOpenId) return botOpenId
    resolvingBot ??= Promise.resolve().then(() => transport.getBotOpenId()).then((openId) => {
      if (!identifier(openId, 'ou_')) throw new Error('Feishu bot identity unavailable')
      botOpenId = openId
      return openId
    }).finally(() => { resolvingBot = undefined })
    return resolvingBot
  }

  async function onMessage(raw) {
    const event = payload(raw, appId)
    const { sender, message } = event ?? {}
    const openId = sender?.sender_id?.open_id
    const tenantKey = sender?.tenant_key
    const { chat_id: chatId, message_id: messageId, chat_type: type } = message ?? {}
    const group = type === 'group'
    if (sender?.sender_type !== 'user' || message?.message_type !== 'text' || !(group || type === 'p2p')
      || !identifier(tenantKey, '') || !identifier(openId, 'ou_') || !identifier(chatId, 'oc_')
      || !identifier(messageId, 'om_') || (group && !groups.has(chatId))) return
    let text
    try { text = JSON.parse(message.content)?.text } catch { return }
    if (typeof text !== 'string') return
    text = text.trim()
    if (group) {
      const leading = /^(?<key>@_user_\d+)\s*/.exec(text)
      const mention = leading && message.mentions?.find(({ key }) => key === leading.groups.key)
      if (!mention || !sameOwner(db.current.owner, { openId, tenantKey })) return
      if (mention.id?.open_id !== await resolveBot()) return
      text = text.slice(leading[0].length)
    }
    const rootId = group ? message.root_id || message.parent_id || messageId : messageId
    if (!identifier(rootId, 'om_')) return
    const route = { appId, tenantKey, openId, chatId, messageId, rootId, group }
    const key = hash(JSON.stringify([tenantKey, messageId]))
    if (db.current.messages[key]) return
    if (verifySetup && !group && !db.current.owner && openId === authorizedOpenId) {
      db.change((next) => { next.owner = { appId, tenantKey, openId } })
    }
    const bind = /^\/bind\s+([a-zA-Z0-9_-]{24,128})$/.exec(text)
    if (bind && !group && !db.current.owner && pairDigest && Date.now() < pairExpiresAt
      && timingSafeEqual(pairDigest, Buffer.from(hash(bind[1]), 'hex'))) {
      db.change((next) => {
        next.owner = { appId, tenantKey, openId }
        next.messages[key] = verifySetup ? { route, setup: true } : { route, reply: '绑定成功。用 /task 加任务内容交办。' }
      })
      pairDigest = undefined
      pairExpiresAt = 0
      return
    }
    if (!allowed(route)) return
    if (verifySetup && !db.current.setupCallbackVerified) {
      if (!group && text === '/verify') {
        db.change((next) => { next.messages[key] = { route, setup: true } })
        return
      }
      if (db.current.owner.openId !== authorizedOpenId) return
    }
    const slashTask = /^\/task\s+([\s\S]+)$/.exec(text)?.[1].trim()
    const body = slashTask ?? (!text.startsWith('/') ? text.trim() : '')
    if (body && body.length <= 8_000) db.change((next) => { next.messages[key] = { route, task: body } })
  }

  function auditCallback(callbackId, stage, cardId, record, action, outcome, response) {
    try {
      void Promise.resolve(audit({ event: 'feishu.card_callback', at: new Date().toISOString(), callbackId, stage, cardId, kind: record?.kind,
        deliveryVersion: record?.kind === 'delivery' ? record.deliveryVersion ?? null : undefined,
        action, outcome, ...(response && { response: response.toast }) }))
        .catch(() => warn('Feishu callback audit failed'))
    } catch {
      warn('Feishu callback audit failed')
    }
  }

  function onAction(raw) {
    const callbackId = randomUUID()
    const event = payload(raw, appId)
    const { action } = event ?? {}
    const setupId = action?.value?.setup_id
    const setup = verifySetup && typeof setupId === 'string' && /^[a-f0-9]{64}$/.test(setupId)
    const op = setup ? 'confirm_setup' : safeAction(action?.value?.op)
    let cardId, record
    const respond = (outcome, content, type) => {
      const response = toast(content, type)
      auditCallback(callbackId, 'response', cardId, record, op, outcome, response)
      return response
    }
    try {
      if (setup) {
        const setupMessage = db.current.messages[setupId]
        if (!setupMessage?.setup || !canAct(setupMessage, event)) return respond('unauthorized', '无权确认此连接', 'error')
        const verified = db.current.setupCallbackVerified
        if (!verified) db.change((next) => { next.setupCallbackVerified = true })
        return respond(verified ? 'deduplicated' : 'applied', '连接已确认，可以用 /task 交办', 'success')
      }
      const id = action?.value?.card_id
      const card = typeof id === 'string' && Object.hasOwn(db.current.cards, id) ? db.current.cards[id] : null
      if (!card || !canAct(card, event)) return respond('unauthorized', '无权操作这张卡片', 'error')
      cardId = id
      record = card
      if (record.status !== 'open' || record.action?.done) {
        const outcome = record.status === op ? 'deduplicated' : 'stale'
        return respond(outcome, '操作已处理或卡片已过期')
      }
      if (record.action) {
        return respond(record.action.actionId === op ? 'deduplicated' : 'pending_conflict', '操作已收到，等待处理')
      }
      const comment = typeof action?.form_value?.comment === 'string' ? action.form_value.comment.trim() : ''
      const valid = record.kind === 'delivery' ? op === 'accept' || (op === 'request_changes' && comment)
        : (op === 'answer' && comment) || record.options.includes(op)
      if (!valid || comment.length > 16_000) return respond('invalid', '请填写有效的答复或修改意见', 'error')
      db.change((next) => {
        next.cards[cardId].action = { actionId: op, comment, callbackId }
        if (verifySetup) next.setupCallbackVerified = true
      })
      return respond('queued', '操作已收到，等待处理', 'success')
    } catch {
      return respond('error', '操作未收到，请重试', 'error')
    }
  }

  function canAct(record, { host, operator, context, action }) {
    return Boolean(record.externalId && allowed(record.route) && host === 'im_message' && action?.tag === 'button'
      && operator?.open_id === record.route.openId && operator?.tenant_key === record.route.tenantKey
      && context?.open_chat_id === record.route.chatId && context?.open_message_id === record.externalId)
  }

  async function attempt(key, fn) {
    if ((failures.get(key) ?? 0) > Date.now()) return
    try {
      await fn()
      failures.delete(key)
    } catch (error) {
      const code = error?.code ?? error?.statusCode
      if (!failures.has(key)) warn(`Feishu operation will retry (${key.split(':')[0]}${Number.isSafeInteger(code) ? ` ${code}` : ''})`)
      failures.set(key, Date.now() + retryMs)
    }
  }

  async function post(collection, key, record, body, status) {
    if (record.attemptedAt && Date.now() - record.attemptedAt >= 59 * 60_000) {
      if (!record.held) {
        db.change((next) => { next[collection][key].held = true })
        warn('Feishu reply not confirmed before deduplication expired; held to avoid sending twice')
      }
      return
    }
    if (!record.attemptedAt) {
      db.change((next) => Object.assign(next[collection][key], { attemptedAt: Date.now(), body, statusAtSend: status }))
    } else {
      body = record.body
    }
    const reply = await im.deliver({
      ...record.route, id: hash(`${appId}:${collection}:${key}`).slice(0, 48),
      ...(typeof body === 'string' ? { blocks: [{ type: 'text', text: body }] } : { card: body }),
    })
    if (!identifier(reply?.externalId, 'om_')) throw new Error('Feishu reply ID unavailable')
    db.change((next) => {
      const posted = next[collection][key]
      posted.externalId = reply.externalId
      posted.rendered = posted.statusAtSend
      delete posted.body
      delete posted.statusAtSend
      delete posted.task
      delete posted.reply
    })
  }

  async function flushActions() {
    for (const [id, record] of Object.entries(db.current.cards)) {
      if (!allowed(record.route) || !record.action || record.action.done) continue
      await attempt(`action:${id}`, async () => {
        let status, outcome
        try {
          const result = await workBridge.feishu.act({ channel: record.route, taskId: record.taskId, cardId: id,
            actionId: record.action.actionId, comment: record.action.comment })
          status = result.decision.actionId
          outcome = result.replayed ? 'deduplicated' : 'applied'
        } catch (error) {
          if (![404, 409].includes(error.statusCode)) throw error
          status = 'superseded'
          outcome = 'stale'
        }
        db.change((next) => {
          next.cards[id].action = { done: true }
          next.cards[id].status = status
        })
        if (record.action.callbackId) auditCallback(record.action.callbackId, 'host', id, record,
          safeAction(record.action.actionId), outcome)
      })
    }
  }

  async function flushMessages() {
    for (const [key, record] of Object.entries(db.current.messages)) {
      if (!allowed(record.route) || record.externalId || record.held) continue
      await attempt(`message:${key}`, async () => {
        if (record.setup) {
          await post('messages', key, record, setupCard(key))
          return
        }
        if (!record.reply) {
          const dispatched = await im.receiveExternalMessage({
            id: key, senderId: record.route.openId, text: record.task,
            replyTo: { envelopeId: record.route.rootId },
          })
          db.change((next) => {
            next.messages[key].reply = dispatched.accepted
              ? `已交办 · ${dispatched.taskId}` : dispatched.queued
                ? `已排队 · ${dispatched.taskId}。无需重复交办。`
                : `派发未确认 · ${dispatched.taskId}。系统会对账，请勿重复交办。`
            delete next.messages[key].task
          })
        }
        const next = db.current.messages[key]
        await post('messages', key, next, next.reply)
      })
    }
  }

  async function syncCards() {
    const { events } = await projectEvidence(await workBridge.feishu.cards(db.current.owner))
    const current = new Map(events.filter((event) => allowed(event.sourceChannel)).map((event) => [event.id, event]))
    for (const [id, card] of current) {
      const status = card.decision?.actionId ?? 'open'
      const record = db.current.cards[id]
      const deliveryVersion = card.kind === 'delivery' && Number.isSafeInteger(card.deliveryVersion)
        ? card.deliveryVersion : undefined
      if (!record && (status === 'open' || card.kind === 'delivery')) {
        db.change((next) => {
          next.cards[id] = { taskId: card.taskId, kind: card.kind, route: card.sourceChannel,
            options: (card.options ?? []).map((_, index) => `opt-${index + 1}`), status,
            ...(deliveryVersion !== undefined && { deliveryVersion }) }
        })
      } else if (record && deliveryVersion !== undefined && record.deliveryVersion !== deliveryVersion) {
        db.change((next) => { next.cards[id].deliveryVersion = deliveryVersion })
      }
    }
    for (const [id, record] of Object.entries(db.current.cards)) {
      if (!allowed(record.route)) continue
      const card = current.get(id)
      const status = card ? card.decision?.actionId ?? 'open' : record.status === 'open' ? 'superseded' : record.status
      const renderKey = status === 'open' && card?.answerHint ? 'open:follow-up-hint' : status
      if (record.status !== status) db.change((next) => { next.cards[id].status = status })
      await attempt(`card:${id}`, async () => {
        if (!record.externalId && card && !record.held && (status === 'open' || card.kind === 'delivery')) {
          await post('cards', id, record, feishuCard(card, status), renderKey)
        } else if (record.externalId && record.rendered !== renderKey) {
          await transport.update(record.externalId, feishuCard(card ?? { kind: record.kind }, status))
          db.change((next) => { next.cards[id].rendered = renderKey })
        }
        if (card?.deliveryReceipt && db.current.cards[id].externalId) {
          await workBridge.receive([{ taskId: card.taskId, cardId: id }])
        }
      })
    }
  }

  function sync() {
    if (!db.current.owner) return Promise.resolve()
    running ??= (async () => {
      await flushActions()
      await attempt('work', syncCards)
      await flushMessages()
    })().finally(() => { running = undefined })
    return running
  }

  return {
    ...im,
    setupStatus() {
      return { messageReceived: Boolean(db.current.owner), callbackReceived: Boolean(db.current.setupCallbackVerified),
        identityAuthorized: Boolean(authorizedOpenId && (!db.current.owner || db.current.owner.openId === authorizedOpenId)),
        pairExpiresAt: Number.isFinite(pairExpiresAt) && pairExpiresAt > Date.now() ? pairExpiresAt : null }
    },
    newPairCode() {
      if (db.current.owner) throw Object.assign(new Error('已绑定飞书身份'), { statusCode: 409 })
      if (authorizedOpenId) throw Object.assign(new Error('飞书身份已通过授权确认，无需配对码'), { statusCode: 409 })
      const code = randomBytes(24).toString('base64url')
      pairDigest = Buffer.from(hash(code), 'hex')
      pairExpiresAt = Date.now() + 10 * 60_000
      return code
    },
    // Feishu never receives unscoped Gateway broadcasts or fallback traffic.
    deliver: async () => ({ delivered: false }),
    receiveExternalMessage: undefined,
    async start() {
      starting = true
      await im.start((envelope) => {
        const job = db.current.messages[envelope.id]
        return workBridge.feishu.dispatch({ channel: job.route, text: extractInboundText(envelope) })
      })
      await transport.start({ onMessage, onAction })
      if (starting && pollMs > 0) {
        const tick = () => void sync().catch(() => warn('Feishu sync failed; will retry'))
        timer = setInterval(tick, pollMs)
        timer.unref()
        tick()
      }
    },
    sync,
    async stop() {
      starting = false
      clearInterval(timer)
      await transport.stop()
      await running
      await im.stop()
    },
  }
}
