// Standalone lightweight Gateway process: unified multi-channel/client ingress,
// dual-path routing (Path A -> HyperAgent, Path B -> Worker bypass), Outbox & HTTP server.
import { createServer } from 'node:http'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createDiscoveryBridge } from './bridges.mjs'
import { registerDesktopChannels } from './adapters/client-desktop.mjs'
import { createWebClientAdapter } from './adapters/client-web.mjs'
import { createFeishuChannelAdapter } from './adapters/channel-feishu.mjs'
import { createFeishuTransport } from './adapters/feishu-transport.mjs'
import { createFeishuSetup } from './feishu-setup.mjs'
import {
  createInboundEnvelope,
  createOutboundEnvelope,
  extractInboundText,
  normalizeChannelCapabilities,
} from '../protocol/envelope.mjs'
import { findQuotedMessage } from '../protocol/quote-reply.mjs'
import { wrapSystemReminder } from '../protocol/system-reminder.mjs'
import { createCardStore, degradeCardToText, normalizeCardRecord } from '../protocol/cards.mjs'
import { resolveSticker } from './stickers.mjs'
import { GatewayOutbox } from './outbox.mjs'
import { sseFrame } from './sse-egress.mjs'
import { channelIdCandidates, normalizeChannelId } from './channel-tools.mjs'

function readJsonBody(req, limitBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limitBytes) {
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (!raw) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(raw))
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { statusCode: 400 }))
      }
    })
    req.on('error', reject)
  })
}

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type, authorization, x-whale-secret',
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    ...CORS_HEADERS,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(payload))
}

export function createGateway(options = {}) {
  const workBridge = options.workBridge
  const outbox =
    options.outbox ??
    new GatewayOutbox({
      workspace: options.workspace || '',
      storagePrefix: 'gateway-',
      nowFn: options.nowFn,
    })

  let hyperAgent = options.hyperAgent || null
  let workerRouter = options.workerRouter || null
  let stateProvider = options.stateProvider || null
  let pausedAutonomous = false
  const channels = new Map()
  // Registered-file serving: image/file blocks with absolute local paths get a random
  // token mapped to that path; local clients render `/gateway/file/<token>` (loopback,
  // same trust posture as /gateway/history). Tokens are unguessable, the map is the
  // allowlist — no arbitrary path can ever be served through this route.
  const servedFiles = new Map()
  // `mime` is given when the path cannot tell it (a content-addressed copy has no extension).
  const registerServedFile = (absPath, mime) => {
    for (const [token, entry] of servedFiles) {
      if (entry.path === absPath) return token
    }
    const token = randomUUID()
    servedFiles.set(token, { path: absPath, ...(mime ? { mime } : {}) })
    return token
  }

  const bodySurfaces = new Map()
  // Reaction state lives ONLY in the session stream as kind="channel:reaction"
  // reminder attrs (2026-12-05 final ruling): the host folds the chain to answer
  // /whale/reactions, so this process keeps neither journal nor memory copy —
  // a second store is a second truth, and the toggle decision must never race one.
  const subscribers = new Set()
  const desktopConnections = new Map()
  const desktopPolls = new Map()
  const now = () => Number(options.nowFn?.() ?? Date.now())
  const desktopConnected = (id) => (desktopConnections.get(id) ?? 0) > 0
    || (desktopPolls.has(id) && now() - desktopPolls.get(id) < 30_000)
  // Single source of truth for chat history is dsh's HEAD session chain (no timeline.jsonl on disk).
  // Keep only a bounded in-memory buffer as fallback when running standalone without a host bridge.
  const timeline = []
  function recordTimeline(item) {
    if (!item || typeof item.id !== 'string') return
    timeline.push(item)
    if (timeline.length > 200) timeline.shift()
  }

  // Content-addressed quote resolver: checks in-memory timeline first, then falls back
  // to the host HEAD session chain (`/whale/talk/recent`) so quotes survive restarts & HEAD rotations.
  async function resolveQuotedMessage(quote, role) {
    const local = findQuotedMessage(timeline, quote, { role })
    if (local) return local
    if (typeof workBridge?.fetchWhale !== 'function') return null
    try {
      const upstream = await workBridge.fetchWhale('/whale/talk/recent?limit=200')
      if (!upstream?.ok) return null
      const data = await upstream.json()
      // The host names her `her`; quotes speak of `assistant`.
      const items = (Array.isArray(data?.items) ? data.items : [])
        .filter((m) => m?.kind === 'message' && (m.role === 'user' || m.role === 'her'))
        .map((m, idx) => ({
          id: String(m.id || `hist-${m.role === 'user' ? 'u' : 'a'}-${idx}`),
          role: m.role === 'her' ? 'assistant' : 'user',
          text: String(m.text || ''),
        }))
      return findQuotedMessage(items, quote, { role })
    } catch {
      return null
    }
  }
  const replyCursorPath = options.workspace ? join(options.workspace, '.host-reply-cursor.json') : ''
  let hostReplyCursor = Number(readJsonSafe(replyCursorPath, {}).seq) || 0
  let replySync = null
  let presenceSync = null
  let lastPresenceSyncSignature = ''
  let lastBodyCue = null
  const localCardStore = createCardStore(options.cardStorePath || (options.workspace ? join(options.workspace, 'cards.jsonl') : ''))
  let currentPresence = {
    personaName: '鲸鱼娘',
    coreState: 'idle',
    busy: false,
    running: false,
    dnd: false,
    activeTasks: 0,
    motionSlot: 'idle',
    pausedAutonomous: false,
    activity: 'idle',
    doing: null,
  }

  function readJsonSafe(filePath, fallback) {
    if (!filePath || !existsSync(filePath)) return fallback
    try {
      return JSON.parse(readFileSync(filePath, 'utf8'))
    } catch {
      return fallback
    }
  }

  function readLinesSafe(filePath, limit = 40) {
    if (!filePath || !existsSync(filePath)) return []
    try {
      return readFileSync(filePath, 'utf8')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('#'))
        .slice(-limit)
    } catch {
      return []
    }
  }

  function emitEvent(type, payload) {
    const event = { type, ...payload, at: payload?.at || new Date().toISOString() }
    if (type === 'card_upsert' && payload?.card) {
      for (const channel of channels.values()) {
        void channel.syncCard?.(payload.card)?.catch?.(() => {})
      }
    }
    for (const listener of subscribers) {
      try {
        listener(event)
      } catch {
        // Isolate subscriber errors.
      }
    }
    if (type !== 'presence' && typeof workBridge?.fetchWhale === 'function') {
      const domain = type.includes('approval')
        ? 'approval'
        : type.includes('pet') || type.includes('body')
          ? 'pet'
          : 'gateway'
      const source = type.includes('body') ? 'client' : 'gateway'
      const summary = type === 'inbound'
        ? `[${payload?.channelId || 'web'}] ${String(payload?.text || '').slice(0, 100)}`
        : type === 'outbound'
          ? `-> ${payload?.targetChannel || payload?.channelId || 'web'}: ${String(payload?.text || '').slice(0, 100)}`
          : type === 'approval_request'
            ? `present ${payload?.id || ''} (${payload?.tool || 'tool'})`
            : type === 'approval_resolved'
              ? `resolved ${payload?.id || ''} -> ${payload?.decision || ''}`
              : `${type}${payload?.kind ? ` (${payload.kind})` : ''}`
      void workBridge.fetchWhale('/whale/debug/event', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ source, domain, event: `gateway:${type}`, summary, data: payload, at: event.at }),
      }).catch(() => {})
    }
  }

  // `![x](sticker:<ref>)` inside text lifts to a first-class sticker image block at this
  // single choke point — markdown IS the sticker language (2026-12-05 design ruling:
  // no dedicated desktop sticker tool; she writes content, the mirror understands
  // the dialect). Unknown refs survive as literal text in main replies: honesty over
  // silent drops, and the outbox is an owner-visible surface.
  function liftStickerMarkdown(outbound) {
    const textBlocks = (outbound.blocks ?? []).filter((b) => b.type === 'text' && typeof b.text === 'string')
    let touched = false
    const additions = []
    for (const b of textBlocks) {
      const refs = []
      // whale://sticker/<id> is the canonical resource form; sticker:<ref> is the dialect
      // shorthand. Both mean the same thing — she references a resource, the mirror lifts it.
      b.text = b.text.replace(/!\[[^\]]*\]\((?:sticker:([^)\s]+)|whale:\/\/sticker\/([^)\s]+))\)/g, (whole, ref, whaleRef) => {
        refs.push(ref || whaleRef)
        return ''
      }).replace(/\n{3,}/g, '\n\n').trimEnd()
      if (refs.length) touched = true
      for (const ref of refs) {
        const hit = resolveSticker(ref)
        if (hit) additions.push({ type: 'image', pathOrUrl: hit.path, sticker: true, label: hit.label })
        else b.text += `${b.text ? '\n' : ''}![sticker](sticker:${ref})`  // unknown: restore literal, honestly visible
      }
    }
    // also scan the bare text field (records whose blocks were never built)
    if (!textBlocks.length && typeof outbound.text === 'string' && outbound.text.includes('sticker:')) {
      const refs = []
      outbound.text = outbound.text.replace(/!\[[^\]]*\]\((?:sticker:([^)\s]+)|whale:\/\/sticker\/([^)\s]+))\)/g, (whole, ref, whaleRef) => {
        refs.push(ref || whaleRef)
        return ''
      }).trimEnd()
      if (refs.length) touched = true
      for (const ref of refs) {
        const hit = resolveSticker(ref)
        if (hit) additions.push({ type: 'image', pathOrUrl: hit.path, sticker: true, label: hit.label })
        else outbound.text += `${outbound.text ? '\n' : ''}![sticker](sticker:${ref})`
      }
    }
    if (!touched) return outbound
    return {
      ...outbound,
      blocks: [...(outbound.blocks ?? []), ...additions],
    }
  }

  // Every image/file block on ANY outbound path (main replies, channel sends, cards)
  // gets its serving url here — previously only channel_send registered, which meant
  // stickers lifted from main replies carried a bare host path the webview cannot load.
  function serveMediaBlocks(outbound) {
    const blocks = outbound.blocks
    if (!Array.isArray(blocks) || !blocks.length) return outbound
    let changed = false
    const next = blocks.map((b) => {
      if ((b.type === 'image' || b.type === 'file') && typeof b.pathOrUrl === 'string' && b.pathOrUrl.startsWith('/') && !b.url) {
        changed = true
        return { ...b, url: `/gateway/file/${registerServedFile(b.pathOrUrl)}` }
      }
      return b
    })
    return changed ? { ...outbound, blocks: next } : outbound
  }

  /**
   * Whether something she addressed to another channel (Feishu, the pet) reached it,
   * relayed to the main window as a transient `turn_fact` with `source: 'channel'`. The
   * conversation channel is not reported: it is the window reading this stream.
   */
  function reportChannelFact(channelId, delivered, message = '') {
    const channel = normalizeChannelId(channelId)
    if (!channel || channel === 'desktop') return
    emitEvent('turn_fact', {
      fact: {
        source: 'channel',
        kind: delivered ? 'delivered' : 'undelivered',
        channel,
        ...(delivered ? {} : { message: String(message || '').slice(0, 1000) }),
        at: new Date().toISOString(),
      },
    })
  }

  async function deliverAndEmit(rawOutbound) {
    const result = await outbox.deliver(serveMediaBlocks(liftStickerMarkdown(rawOutbound)), channels)
    if (result?.delivered && typeof result.seq === 'number') {
      const record = outbox.records.find((r) => r.seq === result.seq)
      if (record) {
        recordTimeline({ kind: 'outbound', ...record })
        emitEvent('outbound', { item: record })
      }
    }
    if (rawOutbound?.targetChannelId && !result?.deduplicated) {
      reportChannelFact(rawOutbound.targetChannelId, Boolean(result?.delivered), result?.error || result?.reason)
    }
    return result
  }

  function syncHostReplies() {
    if (replySync) return replySync
    if (!hyperAgent?.readReplies || !channels.has('web')) return Promise.resolve()
    replySync = (async () => {
      let page = await hyperAgent.readReplies(hostReplyCursor)
      // Self-heal if host outbox was cleared/recreated while a larger legacy cursor remained on disk.
      if (Number.isSafeInteger(page?.maxSeq) && hostReplyCursor > page.maxSeq) {
        hostReplyCursor = 0
        if (replyCursorPath) {
          writeFileSync(`${replyCursorPath}.tmp`, JSON.stringify({ seq: 0 }))
          renameSync(`${replyCursorPath}.tmp`, replyCursorPath)
        }
        page = await hyperAgent.readReplies(0)
      }
      for (const entry of page.entries) {
        if (!Number.isSafeInteger(entry.seq) || entry.seq <= hostReplyCursor || typeof entry.id !== 'string'
          || typeof entry.text !== 'string' || !entry.text.trim()) throw new Error('Invalid host reply')
        // Canonical display identity (2026-12-05 ruling): the session-log anchor wins
        // over every other id because it is the only one the history projection can
        // reproduce — live SSE and replayed history must mint the SAME id or reactions
        // and quotes orphan across restarts.
        // COMPAT: entries without a ref (cards, non-log utterances) keep their
        // source-minted id; death condition: every outbox append passes its anchor.
        const canonical = entry.ref && typeof entry.ref.sessionId === 'string' && Number.isSafeInteger(entry.ref.seq)
          ? `uref-${entry.ref.sessionId}-${entry.ref.seq}`
          : String(entry.id)
        const result = await deliverAndEmit({
          id: canonical,
          form: entry.card ? 'card' : 'line',
          urgency: 'now',
          text: entry.text,
          ...(entry.replyTo ? { replyTo: entry.replyTo } : {}),
          ...(entry.ref ? { ref: entry.ref } : {}),
          ...(Array.isArray(entry.blocks) && entry.blocks.length ? { blocks: entry.blocks } : {}),
          ...(entry.card ? { card: entry.card } : {}),
        })
        if (entry.card) {
          emitEvent('card_upsert', { card: entry.card })
        }
        if (!result.delivered && !result.deduplicated) break
        hostReplyCursor = entry.seq
        if (replyCursorPath) {
          writeFileSync(`${replyCursorPath}.tmp`, JSON.stringify({ seq: hostReplyCursor }))
          renameSync(`${replyCursorPath}.tmp`, replyCursorPath)
        }
      }
    })().finally(() => { replySync = null })
    return replySync
  }

  /**
   * Turn facts (HEAD turns starting and ending, Worker turns ending, prompts DSH refused)
   * are DSH's own verdicts, relayed verbatim as SSE `turn_fact`. Transient by design: a
   * Gateway that (re)starts begins at the host's current cursor and never replays old
   * facts. When the host restarts (new `epoch`), clients get `turn_facts_reset` and the
   * new host's facts are relayed from its beginning.
   */
  let turnFactCursor = null
  let turnFactEpoch = null
  let turnFactSync = null
  function syncTurnFacts() {
    if (turnFactSync) return turnFactSync
    if (typeof workBridge?.turnFacts !== 'function') return Promise.resolve()
    turnFactSync = (async () => {
      let page = await workBridge.turnFacts(turnFactCursor ?? 0)
      const seq = Number(page?.seq) || 0
      const epoch = typeof page?.epoch === 'string' ? page.epoch : null
      if (turnFactCursor === null) {
        turnFactCursor = seq
        turnFactEpoch = epoch
        return
      }
      if (seq < turnFactCursor || (epoch && turnFactEpoch && epoch !== turnFactEpoch)) {
        // The host's sequence began again: whatever a client was waiting on is gone.
        turnFactCursor = 0
        turnFactEpoch = epoch
        emitEvent('turn_facts_reset', { epoch })
        page = await workBridge.turnFacts(0)
      }
      for (const fact of Array.isArray(page?.facts) ? page.facts : []) {
        if (!(fact?.seq > turnFactCursor)) continue
        turnFactCursor = fact.seq
        emitEvent('turn_fact', { fact })
      }
    })().finally(() => { turnFactSync = null })
    return turnFactSync
  }

  /**
   * Low-frequency presence poll: the host's /whale/presence carries busy/running and the
   * doingNow snapshot verbatim. Only state changes are merged and broadcast, so a quiet
   * host costs one GET per tick and no SSE spam.
   */
  function syncHostPresence() {
    if (presenceSync) return presenceSync
    if (typeof workBridge?.presence !== 'function') return Promise.resolve(false)
    presenceSync = (async () => {
      const snapshot = await workBridge.presence()
      if (!snapshot || typeof snapshot !== 'object') return false
      const doing = snapshot.doing && typeof snapshot.doing === 'object' ? snapshot.doing : null
      const activity = typeof snapshot.activity === 'string' && snapshot.activity
        ? snapshot.activity
        : (doing?.state ?? 'idle')
      const merged = {
        running: Boolean(snapshot.running),
        busy: Boolean(snapshot.busy),
        activity,
        doing,
        ...(Array.isArray(snapshot.workers) ? { workers: snapshot.workers } : {}),
        ...(doing && Number.isSafeInteger(doing.activeTasks) ? { activeTasks: doing.activeTasks } : {}),
      }
      const signature = JSON.stringify(merged)
      if (signature === lastPresenceSyncSignature) return false
      lastPresenceSyncSignature = signature
      await gateway.syncPresence(merged)
      return true
    })().finally(() => { presenceSync = null })
    return presenceSync
  }

  const gateway = {
    outbox,
    channels,

    subscribe(listener) {
      if (typeof listener !== 'function') throw new TypeError('subscribe requires a listener function')
      subscribers.add(listener)
      return () => subscribers.delete(listener)
    },

    setHyperAgent(client) {
      hyperAgent = client
    },

    setWorkerRouter(router) {
      workerRouter = router
    },

    async registerChannel(adapter) {
      if (!adapter || typeof adapter.id !== 'string' || !adapter.id.trim()) {
        throw new TypeError('ChannelAdapter requires a non-empty string id')
      }
      if (typeof adapter.deliver !== 'function') {
        throw new TypeError(`ChannelAdapter(${adapter.id}) must implement deliver()`)
      }
      const id = adapter.id.trim()
      const wrapped = {
        id,
        kind: adapter.kind || (id === 'web' || id === 'desktop' || id.startsWith('desktop:') || id === 'pet' ? 'local' : 'im'),
        capabilities: normalizeChannelCapabilities(adapter.capabilities),
        actionCapabilities: Array.isArray(adapter.actionCapabilities)
          ? adapter.actionCapabilities
          : (Array.isArray(adapter.capabilities) ? adapter.capabilities : undefined),
        getState: typeof adapter.getState === 'function' ? () => adapter.getState() : undefined,
        deliver: (envelope) => adapter.deliver(envelope),
        performAction: typeof adapter.performAction === 'function' ? (action, params) => adapter.performAction(action, params) : undefined,
        presentApproval: typeof adapter.presentApproval === 'function' ? (req) => adapter.presentApproval(req) : undefined,
        syncCard: typeof adapter.syncCard === 'function' ? (card) => adapter.syncCard(card) : undefined,
        stop: typeof adapter.stop === 'function' ? () => adapter.stop() : undefined,
        syncPresence: typeof adapter.syncPresence === 'function' ? (state) => adapter.syncPresence(state) : undefined,
        handleHttpRequest:
          typeof adapter.handleHttpRequest === 'function'
            ? (req, res) => adapter.handleHttpRequest(req, res, gateway)
            : undefined,
      }
      if (channels.has(id)) {
        await channels.get(id).stop?.().catch(() => {})
      }
      channels.set(id, wrapped)
      if (typeof adapter.start === 'function') {
        await adapter.start((rawEnvelope) => gateway.handleInbound(rawEnvelope), {
          handleCardAction: (input) => gateway.handleCardAction(input),
        })
      }
      return () => gateway.unregisterChannel(id)
    },

    async unregisterChannel(id) {
      const existing = channels.get(id)
      if (!existing) return false
      channels.delete(id)
      await existing.stop?.().catch(() => {})
      return true
    },

    listChannels() {
      return [...channels.values()].map((c) => ({
        id: c.id,
        capabilities: c.capabilities,
      }))
    },

    listChannelStates() {
      const p = gateway.getPresence()
      return [...channels.values()].map((c) => {
        const normId = normalizeChannelId(c.id)
        const state = c.getState ? c.getState() : { status: desktopConnected(c.id) || !c.id.startsWith('desktop:') ? 'online' : 'offline' }
        const focused = typeof state.focused === 'boolean'
          ? state.focused
          : (normId === 'desktop' ? Boolean(p?.focused || p?.activeSurface === 'desktop' || p?.activeSurface === 'web') : undefined)
        const defaultCaps = normId === 'pet'
          ? ['cue']
          : normId === 'feishu'
            ? ['react', 'reply_to', 'attachments', 'card:structured', 'card:interactive', 'card:update']
            : normId === 'desktop'
              ? ['reply_to', 'react', 'attachments', 'card:structured', 'card:interactive', 'card:update', 'card:html', 'card:app_nav']
              : undefined
        const caps = Array.isArray(c.actionCapabilities)
          ? c.actionCapabilities
          : Array.isArray(c.capabilities)
            ? c.capabilities
            : defaultCaps
        return {
          id: normId,
          rawId: c.id,
          kind: c.kind === 'web' || c.kind === 'desktop' ? 'local' : c.kind,
          status: state.status || 'online',
          ...(typeof focused === 'boolean' ? { focused } : {}),
          ...(Array.isArray(caps) && caps.length ? { capabilities: caps } : {}),
        }
      })
    },

    async sendToChannel({ channelId, text, quote, quoteRole, replyTo, attachments, sticker } = {}) {
      const requested = String(channelId || '').trim()
      if (!requested) return { delivered: false, error: 'channel is required' }
      const normRequested = normalizeChannelId(requested)
      const resolvedId = channelIdCandidates(requested).find((id) => channels.has(id))
      if (!resolvedId) {
        const error = `Channel not connected: ${normRequested}`
        reportChannelFact(normRequested, false, error)
        return { delivered: false, channel_id: normRequested, error }
      }
      let resolvedReplyTo = replyTo ? (typeof replyTo === 'string' ? { envelopeId: replyTo } : replyTo) : undefined
      if (typeof quote === 'string' && quote.trim()) {
        const match = await resolveQuotedMessage(quote, quoteRole)
        if (!match) {
          return {
            delivered: false,
            channel_id: normRequested,
            error: '未匹配到包含该片段的历史消息，请提供更准确的原文片段',
          }
        }
        resolvedReplyTo = { envelopeId: match.envelopeId, excerpt: match.excerpt }
      }
      let stickerHit = null
      if (typeof sticker === 'string' && sticker.trim()) {
        stickerHit = resolveSticker(sticker)
        if (!stickerHit) {
          return {
            delivered: false,
            channel_id: normRequested,
            error: `unknown sticker: ${sticker} (read host/gateway/assets/stickers/manifest.json for the catalog)`,
          }
        }
      }
      const blocks = []
      if (text) blocks.push({ type: 'text', text })
      // The sticker's label rides the block so imageless channels degrade to its
      // meaning. It is NOT mirrored as caption: a text block already carries the
      // words, and caption mirroring was the seq-133 duplication defect.
      if (stickerHit) blocks.push({ type: 'image', pathOrUrl: stickerHit.path, sticker: true, label: stickerHit.label })
      for (const p of Array.isArray(attachments) ? attachments : []) {
        if (typeof p === 'string' && p.trim()) {
          blocks.push({ type: 'file', pathOrUrl: p.trim(), name: p.trim().split('/').pop() || 'file' })
        }
      }
      for (const b of blocks) {
        if ((b.type === 'image' || b.type === 'file') && typeof b.pathOrUrl === 'string' && b.pathOrUrl.startsWith('/') && !b.url) {
          b.url = `/gateway/file/${registerServedFile(b.pathOrUrl)}`
        }
      }
      const hasRichBlocks = blocks.some((b) => b.type !== 'text') || blocks.length > 1
      const res = await deliverAndEmit(createOutboundEnvelope({
        targetChannelId: resolvedId,
        form: hasRichBlocks ? 'card' : 'line',
        urgency: 'now',
        text: text || '',
        ...(hasRichBlocks ? { blocks } : {}),
        ...(resolvedReplyTo ? { replyTo: resolvedReplyTo } : {}),
      }))
      return {
        delivered: Boolean(res?.delivered),
        channel_id: normRequested,
        ...(res?.messageId ? { message_id: res.messageId } : {}),
        ...(!res?.delivered && (res?.error || res?.reason) ? { error: res.error || res.reason } : {}),
      }
    },

    async performChannelAction({ channelId, action, params = {} } = {}) {
      const normId = normalizeChannelId(channelId)
      const resolvedId = channelIdCandidates(channelId).find((id) => channels.has(id))
      const adapter = resolvedId ? channels.get(resolvedId) : null
      if (!adapter) return { ok: false, reason: 'channel_not_found' }
      let resolvedParams = params && typeof params === 'object' ? { ...params } : {}
      if (typeof resolvedParams.quote === 'string' && resolvedParams.quote.trim()) {
        const match = await resolveQuotedMessage(
          resolvedParams.quote,
          resolvedParams.quote_role ?? resolvedParams.quoteRole,
        )
        if (!match) {
          return {
            ok: false,
            reason: '未匹配到包含该片段的历史消息，请提供更准确的原文片段',
          }
        }
        resolvedParams = {
          ...resolvedParams,
          message_id: match.envelopeId,
        }
      }
      // Agent-originated reaction on the desktop surface (2026-12-05 ruling): the same
      // stream-truth write path as the owner's — a channel:reaction reminder with
      // actor="agent" — so her reactions are projections of the same log, not a parallel
      // store. Quote resolution above already turned excerpt into message_id (the URI).
      if ((normId === 'desktop' || resolvedId === 'web' || normId === 'feishu') && action === 'react') {
        const targetId = String(resolvedParams.message_id ?? '').trim()
        const emoji = String(resolvedParams.emoji ?? '').trim()
        if (!targetId || !emoji) return { ok: false, reason: 'react needs quote (or message_id) and emoji' }
        if (typeof workBridge?.fetchWhale !== 'function') return { ok: false, reason: 'host unavailable' }
        // Unified write path (2026-12-05): the stream injection is the truth and her memory,
        // identical across channels — the platform mirror (feishu native reaction) is a
        // best-effort second step that never substitutes for the stream write.
        const channel = normId === 'feishu' ? 'im:feishu' : 'desktop'
        try {
          const upstream = await workBridge.fetchWhale('/whale/react', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ emoji, target: targetId, actor: 'agent', channel }),
          })
          const result = await upstream.json()
          if (!upstream.ok || !result?.ok) return { ok: false, reason: result?.error || 'host rejected' }
          if (normId !== 'feishu') {
            emitEvent('reaction', { target: result.target, emoji: result.emoji, action: result.action, actor: 'agent' })
            return result
          }
          // Feishu: mirror to the platform both ways — the delete is stateless by
          // derivation (list the platform's reactions of this type, remove the app's one),
          // so no reaction_id is ever tracked locally.
          if (typeof adapter.performAction === 'function') {
            const mirrored = await adapter.performAction(action, {
              ...resolvedParams,
              action_hint: result.action,
            }).catch(() => null)
            return { ...result, mirrored: Boolean(mirrored?.ok) }
          }
          return result
        } catch (err) {
          return { ok: false, reason: String(err?.message ?? err) }
        }
      }
      if (typeof adapter.performAction === 'function') {
        return adapter.performAction(action, resolvedParams)
      }
      if (normId === 'pet' && action === 'cue') {
        const { cue: name, category, mood, text, whisper, durationMs, priority } = resolvedParams
        const cue = await gateway.dispatchBodyCue({
          cue: name,
          category: category || 'emotion',
          whisper: whisper || text,
          durationMs,
          priority,
          ...(mood ? { params: { mood } } : {}),
        })
        return { ok: true, cue }
      }
      return { ok: false, reason: 'unsupported' }
    },

    async sendCard(rawSpec = {}) {
      const requested = String(rawSpec.channel || rawSpec.channelId || 'desktop').trim()
      const normRequested = normalizeChannelId(requested)
      const resolvedId = channelIdCandidates(requested).find((id) => channels.has(id))
      if (!resolvedId) {
        const error = `Channel not connected: ${normRequested}`
        reportChannelFact(normRequested, false, error)
        return { delivered: false, channel_id: normRequested, error }
      }
      let card
      try {
        const preparedSpec = { ...rawSpec, channel_id: normRequested }
        if (preparedSpec.mode === 'html' && !preparedSpec.html && typeof preparedSpec.html_path === 'string' && preparedSpec.html_path.trim()) {
          const targetPath = preparedSpec.html_path.trim()
          if (!/\.html?$/i.test(targetPath)) {
            throw new Error('html_path must point to a .html or .htm file')
          }
          if (!existsSync(targetPath)) {
            throw new Error(`html_path not found: ${targetPath}`)
          }
          const content = readFileSync(targetPath, 'utf8')
          if (content.length > 64000) {
            throw new Error('html_path content exceeds 64KB limit')
          }
          preparedSpec.html = content
        }
        const normalized = normalizeCardRecord(preparedSpec)
        if (typeof workBridge?.fetchWhale === 'function') {
          const res = await workBridge.fetchWhale('/whale/cards', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ card: normalized }),
          })
          if (res?.ok) {
            const data = await res.json()
            card = data?.card || normalized
          } else {
            card = localCardStore.upsert(normalized)
          }
        } else {
          card = localCardStore.upsert(normalized)
        }
      } catch (err) {
        return { delivered: false, channel_id: normRequested, error: String(err?.message ?? err) }
      }

      const channelMeta = gateway.listChannelStates().find((c) => c.id === normRequested)
      const caps = Array.isArray(channelMeta?.capabilities) ? channelMeta.capabilities : []
      const supportsCard = card.mode === 'html' ? caps.includes('card:html') : caps.includes('card:structured')
      const degraded = !supportsCard
      const fallbackText = degraded ? degradeCardToText(card) : card.summary
      const res = await deliverAndEmit(createOutboundEnvelope({
        id: card.card_id,
        targetChannelId: resolvedId,
        form: 'card',
        urgency: 'now',
        text: fallbackText,
        ...(degraded && card.mode === 'html' && card.html_path ? { attachments: [card.html_path] } : {}),
        card,
      }))
      emitEvent('card_upsert', { card })
      return {
        card_id: card.card_id,
        delivered: Boolean(res?.delivered),
        channel_id: normRequested,
        ...(degraded ? { degraded: true } : {}),
        ...(!res?.delivered && (res?.error || res?.reason) ? { error: res.error || res.reason } : {}),
      }
    },

    async updateCard({ card_id, patch = {} } = {}) {
      const id = String(card_id || '').trim()
      if (!id) return { ok: false, error: 'missing card_id' }
      let updated = null
      if (typeof workBridge?.fetchWhale === 'function') {
        try {
          const res = await workBridge.fetchWhale('/whale/cards', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ op: 'update', card_id: id, patch }),
          })
          if (res?.ok) {
            const data = await res.json()
            updated = data?.card ?? null
          }
        } catch {
          updated = null
        }
      }
      if (!updated) {
        updated = localCardStore.update(id, patch)
      }
      if (!updated) return { ok: false, card_id: id, error: `card_not_found: ${id}` }
      emitEvent('card_upsert', { card: updated })
      return { ok: true, card_id: updated.card_id, status: updated.status, card: updated }
    },

    async handleCardAction({ card_id, cardId, action_id, actionId, label, values, summary } = {}) {
      const id = String(card_id ?? cardId ?? '').trim()
      if (!id) return { ok: false, error: 'missing card_id' }
      let result = null
      if (typeof workBridge?.fetchWhale === 'function') {
        try {
          const res = await workBridge.fetchWhale('/whale/card-action', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              card_id: id,
              action_id: action_id ?? actionId,
              label,
              values,
              summary,
            }),
          })
          result = await res.json()
        } catch (err) {
          return { ok: false, error: String(err?.message ?? err) }
        }
      } else {
        result = localCardStore.resolve(id, {
          actionId: action_id ?? actionId,
          label,
          values,
          summary,
        })
      }
      if (result?.card) {
        emitEvent('card_upsert', { card: result.card })
      }
      return result ?? { ok: false, error: 'card_action_failed' }
    },

    /**
     * Dual-path inbound router:
     * - target.kind === 'worker' -> direct bypass to workerRouter (never wakes HyperAgent)
     * - target.kind === 'hyperagent' -> routed to HyperAgent PersistentAgent, reply sent back via Outbox
     */
    async handleInbound(rawEnvelope) {
      const envelope = createInboundEnvelope(rawEnvelope)

      if (envelope.target.kind === 'worker') {
        if (!workerRouter || typeof workerRouter.send !== 'function') {
          throw Object.assign(new Error('Worker direct router is not configured'), { statusCode: 501 })
        }
        const text = extractInboundText(envelope)
        const result = await workerRouter.send(envelope.target, text, {
          requestId: envelope.id,
          mode: envelope.replyTo ? 'followup' : 'steer',
          channelId: envelope.channelId,
          content: envelope.content,
        })
        return {
          routed: 'worker',
          envelopeId: envelope.id,
          workerId: envelope.target.workerId,
          ...(envelope.target.sessionId ? { sessionId: envelope.target.sessionId } : {}),
          result,
        }
      }

      if (!hyperAgent || typeof hyperAgent.submitInput !== 'function') {
        throw Object.assign(new Error('HyperAgent client is not configured'), { statusCode: 503 })
      }

      const inboundText = extractInboundText(envelope)
      const isCardActionReply = Boolean(envelope.replyTo?.actionId || envelope.replyTo?.taskId)
      let forwardEnvelope = envelope
      if (envelope.replyTo?.envelopeId && !envelope.replyTo.excerpt) {
        // COMPAT: pre-2026-12-05 outbound envelopes were re-namespaced as `host:<id>` at
        // delivery, so replyTo references written in that era may carry either form.
        // Death condition: when no outbox/timeline data older than v0.9.11 is in use
        // (or next major version), drop the prefixed alternative.
        const quoted = timeline.find(
          (item) => item.id === envelope.replyTo.envelopeId || item.id === `host:${envelope.replyTo.envelopeId}`,
        )
        const excerpt = typeof quoted?.text === 'string' ? quoted.text.replace(/\s+/g, ' ').trim().slice(0, 120) : ''
        if (excerpt) {
          forwardEnvelope = { ...envelope, replyTo: { ...envelope.replyTo, excerpt } }
        }
      }
      const reply = await hyperAgent.submitInput(forwardEnvelope)
      // Inbound surfaces only after the host confirms: reply.messageId is the
      // session-log anchor (uref-<sessionId>-<seq>) the history projection reproduces,
      // so live and replayed copies of this utterance share one identity and reactions
      // survive restarts. When the host cannot confirm, fall back to the transport id —
      // COMPAT: unconfirmed messages keep per-boot identity; death condition: the host
      // always returns messageId for accepted prompts.
      if (inboundText && envelope.triggerType === 'message' && !isCardActionReply) {
        const confirmedId = reply && typeof reply === 'object' && typeof reply.messageId === 'string' ? reply.messageId.trim() : ''
        const inboundRecord = {
          kind: 'inbound',
          id: confirmedId || envelope.id,
          text: inboundText,
          at: envelope.receivedAt,
          // Clients draw desktop words as bubbles; words from another channel fold
          // into that channel's transcript, which they take from the host projection.
          channel: normalizeChannelId(envelope.channelId),
          ...(envelope.replyTo ? { replyTo: envelope.replyTo } : {}),
        }
        recordTimeline(inboundRecord)
        emitEvent('inbound', { item: inboundRecord })
      }
      let delivery = null
      const isSilent = Boolean(reply && typeof reply === 'object' && reply.silent === true)
      const hasReplyContent = !isSilent && (
        typeof reply === 'string'
          ? reply.trim().length > 0
          : Boolean(reply && (reply.text || (Array.isArray(reply.blocks) && reply.blocks.length > 0)))
      )
      if (hasReplyContent) {
        const defaultReplyTo = { envelopeId: envelope.id }
        const outbound =
          typeof reply === 'string'
            ? createOutboundEnvelope({
                sourceChannelId: envelope.channelId,
                form: 'line',
                urgency: 'now',
                text: reply,
                replyTo: defaultReplyTo,
              })
            : createOutboundEnvelope({
                sourceChannelId: envelope.channelId,
                form: reply.form || 'line',
                urgency: reply.urgency || 'now',
                ...reply,
                replyTo: reply.replyTo || defaultReplyTo,
              })
        delivery = await deliverAndEmit(outbound)
      }

      return {
        routed: 'hyperagent',
        // The display identity is the host-confirmed log anchor when present; the
        // envelope id remains transport correlation only — it must never be what a
        // client renders or references.
        envelopeId: (reply && typeof reply === 'object' && typeof reply.messageId === 'string' && reply.messageId.trim())
          ? reply.messageId.trim()
          : envelope.id,
        // The host's turn-fact cursor before this prompt: the client's message is pending
        // until a newer HEAD turn fact arrives.
        ...(Number.isSafeInteger(reply?.factSeq) ? { factSeq: reply.factSeq } : {}),
        ...(typeof reply?.factEpoch === 'string' ? { factEpoch: reply.factEpoch } : {}),
        reply,
        delivery,
      }
    },

    /** Path B direct read bypass for live Worker / Sessionful inspection. */
    async readWorker(target, readOptions = {}) {
      if (!workerRouter || typeof workerRouter.read !== 'function') {
        throw Object.assign(new Error('Worker direct router is not configured'), { statusCode: 501 })
      }
      return workerRouter.read(target, readOptions)
    },

    /** Path B direct event stream subscription bypass. */
    subscribeWorker(target, onEvent) {
      if (!workerRouter || typeof workerRouter.subscribe !== 'function') {
        throw Object.assign(new Error('Worker direct subscribe is not configured'), { statusCode: 501 })
      }
      return workerRouter.subscribe(target, onEvent)
    },

    async publishOutbound(rawOutbound) {
      return deliverAndEmit(rawOutbound)
    },

    /** Northbound Cron trigger ingress: converts scheduled trigger into a standardized InboundEnvelope. */
    async triggerCron({ id, scheduleId = 'default', agentId = 'whale', taskId, text = '', goal = '', target } = {}) {
      if (pausedAutonomous) {
        return { paused: true, skipped: true, triggerType: 'cron', scheduleId }
      }
      const schedule = String(scheduleId || 'default').trim() || 'default'
      const bodyText = String(text || goal || `Cron 定时触发: ${schedule}`).trim()
      return gateway.handleInbound({
        id,
        triggerType: 'cron',
        scheduleId: schedule,
        agentId,
        ...(taskId ? { taskId } : {}),
        channelId: `cron:${schedule}`,
        senderId: `cron:${schedule}`,
        ...(target ? { target } : {}),
        text: bodyText,
      })
    },

    /** Northbound business/system event (E2A) ingress. */
    async emitEvent({ id, eventType = 'system', source = 'system', agentId = 'whale', taskId, text = '', payload, target } = {}) {
      if (pausedAutonomous) {
        return { paused: true, skipped: true, triggerType: 'event', eventType }
      }
      const evType = String(eventType || 'system').trim() || 'system'
      const evSource = String(source || evType).trim() || evType
      const summary = String(text || (payload ? JSON.stringify(payload) : `Event: ${evType}`)).trim()
      return gateway.handleInbound({
        id,
        triggerType: 'event',
        eventType: evType,
        agentId,
        ...(taskId ? { taskId } : {}),
        channelId: `event:${evSource}`,
        senderId: `event:${evSource}`,
        ...(target ? { target } : {}),
        text: summary,
      })
    },

    /**
     * Record a user message that reached the agent OUTSIDE the gateway (e.g. typed
     * into the dsh backend GUI directly into the session) into the local timeline,
     * so every surface sees complete conversations instead of orphaned replies.
     * Observation only: the message is recorded and broadcast, never re-submitted
     * to the agent — the host already delivered it.
     */
    async observeInbound({ id, text, at, channelId = 'backend', replyTo } = {}) {
      const cleanText = String(text || '').trim()
      if (!cleanText) return { observed: false, reason: 'empty' }
      const record = {
        kind: 'inbound',
        id: String(id || `obs_${randomUUID()}`),
        text: cleanText,
        at: at || new Date().toISOString(),
        channelId: String(channelId),
        observed: true,
        ...(replyTo ? { replyTo } : {}),
      }
      recordTimeline(record)
      emitEvent('inbound', { item: record })
      return { observed: true, id: record.id }
    },

    /** Push async Task progress/artifacts back to the originating conversation channel via Outbox. */
    async pushTaskProgress({
      id,
      taskId,
      ownerAgentId = 'whale',
      sourceChannelId,
      status = 'running',
      summary = '',
      artifacts = [],
      urgency = 'now',
    } = {}) {
      if (!taskId) throw new TypeError('pushTaskProgress requires taskId')
      const blocks = []
      const line = String(summary || `任务 ${taskId} 状态更新：${status}`).trim()
      if (line) blocks.push({ type: 'text', text: line })
      for (const item of Array.isArray(artifacts) ? artifacts : []) {
        const pathOrUrl = typeof item === 'string' ? item : String(item?.path ?? item?.url ?? '')
        if (pathOrUrl) {
          blocks.push({ type: 'file', pathOrUrl, name: pathOrUrl.split('/').pop() || 'artifact' })
        }
      }
      return deliverAndEmit(
        {
          id,
          taskId,
          sourceChannelId,
          form: blocks.length > 1 ? 'card' : 'line',
          urgency,
          blocks,
          refs: [`agent:${ownerAgentId}`, `task:${taskId}`, `status:${status}`],
        },
        {},
      )
    },

    /** Handle inline card action (approval / acceptance) and broadcast resolution to connected clients. */
    async submitCardAction({
      cardId,
      actionId,
      kind = 'approval',
      taskId,
      label = '',
      comment = '',
      channelId = 'web',
      senderId = 'owner',
      forwardToAgent = true,
    } = {}) {
      const normalizedCardId = String(cardId || '').trim()
      const normalizedActionId = String(actionId || '').trim()
      if (!normalizedCardId || !normalizedActionId) {
        throw new TypeError('submitCardAction requires cardId and actionId')
      }
      const action = {
        cardId: normalizedCardId,
        actionId: normalizedActionId,
        kind: String(kind || 'approval'),
        ...(taskId ? { taskId: String(taskId) } : {}),
        label: String(label || normalizedActionId),
        ...(comment ? { comment: String(comment) } : {}),
        at: new Date().toISOString(),
      }
      emitEvent('card_action', { action })

      let forwarded = null
      if (forwardToAgent && hyperAgent && typeof hyperAgent.submitInput === 'function') {
        const decisionText = comment
          ? `[卡片操作:${action.kind}] ${action.label} (${action.actionId}) - ${comment}`
          : `[卡片操作:${action.kind}] ${action.label} (${action.actionId})`
        forwarded = await gateway.handleInbound({
          channelId,
          senderId,
          replyTo: {
            envelopeId: normalizedCardId,
            ...(taskId ? { taskId: String(taskId) } : {}),
            actionId: normalizedActionId,
          },
          ...(taskId ? { taskId: String(taskId) } : {}),
          text: decisionText,
        })
      }
      return { ok: true, action, ...(forwarded ? { forwarded } : {}) }
    },


    async syncPresence(state = {}) {
      const merged = { ...currentPresence, ...state }
      if (merged.dnd) {
        merged.coreState = 'dnd'
      } else if (!state.coreState) {
        merged.coreState =
          merged.busy || merged.running
            ? 'working'
            : (merged.pendingApprovals || 0) > 0
              ? 'waiting_user'
              : 'idle'
      }
      currentPresence = merged
      emitEvent('presence', { presence: { ...currentPresence } })
      await Promise.allSettled(
        [...channels.values()].map((adapter) => adapter.syncPresence?.(currentPresence)).filter(Boolean),
      )
      return currentPresence
    },

    async setPausedAutonomous(paused) {
      pausedAutonomous = Boolean(paused)
      await gateway.syncPresence({ pausedAutonomous })
      return { pausedAutonomous }
    },

    async getWorkModeState() {
      if (typeof stateProvider === 'function') {
        const provided = await stateProvider()
        if (provided && typeof provided === 'object') {
          return {
            tasks: Array.isArray(provided.tasks) ? provided.tasks : [],
            facts: Array.isArray(provided.facts) ? provided.facts : [],
            dreams: Array.isArray(provided.dreams) ? provided.dreams : [],
            extensions: Array.isArray(provided.extensions) ? provided.extensions : [],
            runtime: {
              channels: gateway.listChannels(),
              presence: gateway.getPresence(),
              outboxSeq: outbox.seq,
              pausedAutonomous,
              ...(provided.runtime || {}),
            },
          }
        }
      }
      const ws = options.workspace || ''
      const tasksRaw = readJsonSafe(ws ? join(ws, 'tasks.json') : '', null)
      const tasks = Array.isArray(tasksRaw) ? tasksRaw : Array.isArray(tasksRaw?.tasks) ? tasksRaw.tasks : []
      const extRaw = readJsonSafe(ws ? join(ws, 'extensions.json') : '', null)
      const extensions = Array.isArray(extRaw) ? extRaw : Array.isArray(extRaw?.items) ? extRaw.items : []
      const workersRaw = readJsonSafe(ws ? join(ws, 'workers.json') : '', null)
      const workers = Array.isArray(workersRaw) ? workersRaw : Array.isArray(workersRaw?.workers) ? workersRaw.workers : []
      const surfaceMap = new Map()
      const describeSurface = (id, hasBody) => {
        if (id === 'web') {
          return { id, name: '主 Client', kind: 'desktop', status: 'online', current: true, detail: '对话与工作面板' }
        }
        if (id.startsWith('desktop:pet')) {
          return {
            id,
            name: '桌宠身体',
            kind: 'pet',
            status: desktopConnected(id) ? 'online' : 'offline',
            detail: hasBody ? 'BodySurface 已挂载' : '桌面陪伴',
          }
        }
        if (id === 'desktop:panel') {
          return { id, name: '桌面面板', kind: 'desktop', status: desktopConnected(id) ? 'online' : 'offline', detail: '快速面板' }
        }
        if (id.startsWith('im:')) {
          return { id, name: id.slice(3).toUpperCase(), kind: 'im', status: 'online', detail: 'IM 通道' }
        }
        return { id, name: id, kind: 'web', status: 'online' }
      }
      for (const ch of gateway.listChannels()) {
        surfaceMap.set(ch.id, describeSurface(ch.id, bodySurfaces.has(ch.id)))
      }
      for (const bs of bodySurfaces.values()) {
        surfaceMap.set(bs.surfaceId, describeSurface(bs.surfaceId, true))
      }
      const facts = [
        ...readLinesSafe(ws ? join(ws, 'USER.md') : '', 20),
        ...readLinesSafe(ws ? join(ws, 'MEMORY.md') : '', 20),
      ]
      const dreams = readLinesSafe(ws ? join(ws, 'DREAMS.md') : '', 30)
      return {
        tasks,
        facts,
        dreams,
        extensions,
        runtime: {
          channels: gateway.listChannels(),
          surfaces: [...surfaceMap.values()],
          workers,
          presence: gateway.getPresence(),
          outboxSeq: outbox.seq,
          pausedAutonomous,
        },
      }
    },

    getPresence() {
      return { ...currentPresence }
    },

    registerBodySurface({ surfaceId = 'desktop:pet', capabilities = {} } = {}) {
      const id = String(surfaceId || 'desktop:pet').trim() || 'desktop:pet'
      const normalized = {
        coreStates: Array.isArray(capabilities?.coreStates) && capabilities.coreStates.length
          ? capabilities.coreStates
          : ['idle', 'working', 'waiting_user', 'dnd'],
        extendedActivities: Array.isArray(capabilities?.extendedActivities) ? capabilities.extendedActivities : [],
        supportedMoods: Array.isArray(capabilities?.supportedMoods) ? capabilities.supportedMoods : [],
        supportsWhisper: Boolean(capabilities?.supportsWhisper),
        supportedCues: Array.isArray(capabilities?.supportedCues) ? capabilities.supportedCues : [],
        supportedInteractions: Array.isArray(capabilities?.supportedInteractions) ? capabilities.supportedInteractions : [],
        interactionZones: Array.isArray(capabilities?.interactionZones) ? capabilities.interactionZones : [],
      }
      const entry = {
        surfaceId: id,
        capabilities: normalized,
        implicit: false,
        updatedAt: new Date().toISOString(),
      }
      bodySurfaces.set(id, entry)
      emitEvent('body_surface', { surface: entry })
      return entry
    },

    /**
     * Implicit registration: a desktop stream client connecting without prior explicit
     * registration is accepted and recorded with minimal default capabilities.
     * Registration is a capability report, not a hard prerequisite — an explicit
     * registerBodySurface() call later replaces this entry and its metadata wins.
     * Gateway restarts wipe the in-memory map, so rejecting unknown surfaces here
     * would strand SSE clients (EventSource does not reconnect after HTTP errors).
     */
    ensureImplicitBodySurface(surfaceId) {
      const id = String(surfaceId || '').trim()
      if (!id) return null
      const existing = bodySurfaces.get(id)
      if (existing) {
        return existing
      }
      const entry = {
        surfaceId: id,
        capabilities: {
          coreStates: ['idle', 'working', 'waiting_user', 'dnd'],
          extendedActivities: [],
          supportedMoods: [],
          supportsWhisper: false,
          supportedCues: [],
          supportedInteractions: [],
          interactionZones: [],
        },
        implicit: true,
        updatedAt: new Date().toISOString(),
      }
      bodySurfaces.set(id, entry)
      emitEvent('body_surface', { surface: entry })
      return entry
    },

    isDesktopConnected(id) {
      return desktopConnected(id)
    },

    getBodyCapabilities() {
      const result = [...bodySurfaces.values()]
      for (const adapter of channels.values()) {
        if (adapter.capabilities?.body && !bodySurfaces.has(adapter.id)) {
          result.push({
            surfaceId: adapter.id,
            capabilities: adapter.capabilities.body,
            updatedAt: null,
          })
        }
      }
      return result
    },

    async dispatchBodyCue(rawCue = {}) {
      const cue = String(rawCue?.cue || '').trim()
      const category = String(rawCue?.category || 'ack').trim() || 'ack'
      const fallbackCue = rawCue?.fallbackCue ? String(rawCue.fallbackCue).trim() : undefined
      const surfaces = gateway.getBodyCapabilities()
      let resolvedCue = cue || null
      if (surfaces.length > 0) {
        const allCues = surfaces.flatMap((s) => s.capabilities?.supportedCues || [])
        if (allCues.length > 0) {
          const exact = allCues.find((c) => c.name === cue)
          const fb = !exact && fallbackCue ? allCues.find((c) => c.name === fallbackCue) : null
          const byCat = !exact && !fb ? allCues.find((c) => c.category === category) : null
          resolvedCue = exact?.name || fb?.name || byCat?.name || null
        }
      }
      const normalized = {
        id: `cue-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        cue: cue || category,
        resolvedCue,
        category,
        ...(fallbackCue ? { fallbackCue } : {}),
        ...(rawCue?.whisper ? { whisper: String(rawCue.whisper).slice(0, 120) } : {}),
        ...(rawCue?.taskId ? { taskId: String(rawCue.taskId) } : {}),
        priority: rawCue?.priority === 'high' || rawCue?.priority === 'low' ? rawCue.priority : 'normal',
        durationMs: typeof rawCue?.durationMs === 'number' && rawCue.durationMs > 0 ? rawCue.durationMs : 2600,
        ...(rawCue?.params && typeof rawCue.params === 'object' ? { params: rawCue.params } : {}),
        at: new Date().toISOString(),
      }
      lastBodyCue = normalized
      emitEvent('body_cue', { cue: normalized })
      return normalized
    },

    async handleBodyInteraction(rawEvent = {}) {
      const kind = String(rawEvent?.kind || 'tap').trim() || 'tap'
      const tier = rawEvent?.tier === 'reflex' || rawEvent?.tier === 'surface' || rawEvent?.tier === 'agent'
        ? rawEvent.tier
        : kind === 'activate' || kind === 'bubble_click'
          ? 'surface'
          : kind === 'file_drop' || kind === 'utterance' || kind === 'pet' || kind === 'poke'
            ? 'agent'
            : 'reflex'
      const interaction = {
        kind,
        tier,
        ...(rawEvent?.surfaceId ? { surfaceId: String(rawEvent.surfaceId) } : {}),
        ...(rawEvent?.zone ? { zone: String(rawEvent.zone) } : {}),
        ...(typeof rawEvent?.count === 'number' ? { count: rawEvent.count } : {}),
        ...(typeof rawEvent?.durationMs === 'number' ? { durationMs: rawEvent.durationMs } : {}),
        ...(rawEvent?.payload && typeof rawEvent.payload === 'object' ? { payload: rawEvent.payload } : {}),
        at: new Date().toISOString(),
      }
      emitEvent('body_interaction', { interaction })

      if (tier === 'reflex') {
        return { ok: true, handled: 'reflex', interaction }
      }

      if (tier === 'surface') {
        if (kind === 'activate' || kind === 'bubble_click') {
          emitEvent('surface_focus', {
            target: 'main',
            taskId: interaction.payload?.taskId || null,
            source: interaction.surfaceId || 'desktop:pet',
          })
        } else if (kind === 'dnd_toggle') {
          await gateway.syncPresence({ dnd: !currentPresence.dnd })
        }
        return { ok: true, handled: 'surface', interaction }
      }

      // tier === 'agent'
      if (kind === 'pet') {
        await gateway.syncPresence({ mood: 'happy' })
      }

      if (kind === 'utterance' && interaction.payload?.text && hyperAgent && typeof hyperAgent.submitInput === 'function') {
        const inboundResult = await gateway.handleInbound({
          channelId: interaction.surfaceId || 'desktop:pet',
          content: [{ type: 'text', text: String(interaction.payload.text) }],
        })
        return { ok: true, handled: 'agent_inbound', interaction, inbound: inboundResult }
      }

      if (kind === 'file_drop' && Array.isArray(interaction.payload?.files) && interaction.payload.files.length > 0 && hyperAgent && typeof hyperAgent.submitInput === 'function') {
        const files = interaction.payload.files.map((f) => String(f)).join(', ')
        const inboundResult = await gateway.handleInbound({
          channelId: interaction.surfaceId || 'desktop:pet',
          content: [{ type: 'text', text: `请帮我看看这些拖给你的文件：${files}` }],
        })
        return { ok: true, handled: 'agent_inbound', interaction, inbound: inboundResult }
      }

      if ((kind === 'pet' || kind === 'poke') && hyperAgent && typeof hyperAgent.submitInput === 'function') {
        const personaName = currentPresence.personaName || '鲸鱼娘'
        const noticeText = kind === 'pet' ? `你摸了摸${personaName}` : `你戳了戳${personaName}`
        emitEvent('inbound', {
          record: {
            id: `sys-pet-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            kind: 'system',
            channelId: interaction.surfaceId || 'desktop:pet',
            text: noticeText,
            at: interaction.at,
          },
        })
        const surface = interaction.surfaceId || 'desktop:pet'
        const summary = kind === 'pet'
          ? wrapSystemReminder({
              kind: 'channel:event',
              body: `[channel:event ${surface} pet] The owner petted you on the ${interaction.zone || 'head'} for ${interaction.durationMs || 1500}ms. Affectionate touch; punctuation, not a message.`,
            })
          : wrapSystemReminder({
              kind: 'channel:event',
              body: `[channel:event ${surface} poke] The owner poked you on the ${interaction.zone || 'body'} ${interaction.count || 3} times. Attention-seeking touch; punctuation, not a message.`,
            })
        const inboundResult = await gateway.handleInbound({
          channelId: interaction.surfaceId || 'desktop:pet',
          triggerType: 'event',
          content: [{ type: 'text', text: summary }],
        })
        return { ok: true, handled: 'agent_inbound', interaction, inbound: inboundResult }
      }

      return { ok: true, handled: 'recorded', interaction }
    },

    getLastBodyCue() {
      return lastBodyCue
    },

    startServer({ port = 0, host = '127.0.0.1', dataDir = '', secret = '', onWhaleImage, onWhaleRecent, feishuSetup } = {}) {
      const sseClients = new Set()
      const server = createServer((req, res) => {
        void (async () => {
          const url = new URL(req.url ?? '/', `http://${host}`)

          if (secret && url.pathname.startsWith('/whale/')) {
            const provided = url.searchParams.get('k') || req.headers['x-whale-secret'] || ''
            if (provided !== secret) {
              res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
              res.end('forbidden')
              return
            }
          }

          if (req.method === 'GET' && ['/whale/talk/recent', '/whale/presence'].includes(url.pathname)) {
            const id = url.searchParams.get('surfaceId') || 'desktop:pet'
            if (id.startsWith('desktop:') && channels.has(id)) desktopPolls.set(id, now())
          }
          if (req.method === 'GET' && url.pathname === '/whale/talk/recent' && typeof onWhaleRecent === 'function') {
            const handled = await onWhaleRecent(req, res, url)
            if (handled === true || res.writableEnded) return
          }

          for (const adapter of channels.values()) {
            if (typeof adapter.handleHttpRequest === 'function') {
              const handled = await adapter.handleHttpRequest(req, res, gateway)
              if (handled === true || res.writableEnded) return
            }
          }

          if (req.method === 'GET' && url.pathname === '/whale/talk/image' && typeof onWhaleImage === 'function') {
            await onWhaleImage(req, res, url)
            return
          }

          if (req.method === 'GET' && url.pathname.startsWith('/gateway/file/')) {
            const token = decodeURIComponent(url.pathname.slice('/gateway/file/'.length))
            const entry = /^[0-9a-f-]{36}$/.test(token) ? servedFiles.get(token) : null
            if (!entry || !existsSync(entry.path)) {
              res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
              res.end('not found')
              return
            }
            const ext = entry.path.toLowerCase().split('.').pop()
            const mime = entry.mime || { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }[ext] || 'application/octet-stream'
            const data = readFileSync(entry.path)
            res.writeHead(200, {
              ...CORS_HEADERS,
              'content-type': mime,
              'cache-control': 'public, max-age=86400, immutable',
              'content-length': String(data.length),
            })
            res.end(data)
            return
          }

          if (req.method === 'OPTIONS') {
            res.writeHead(204, { ...CORS_HEADERS, 'cache-control': 'no-store' })
            res.end()
            return
          }

          if (url.pathname === '/gateway/channels/feishu/setup') {
            if (!secret || !feishuSetup) return sendJson(res, 503, { error: '此 Gateway 不支持网页配置飞书' })
            const supplied = Buffer.from(String(req.headers.authorization || ''))
            const expected = Buffer.from(`Bearer ${secret}`)
            if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
              return sendJson(res, 403, { error: '工作面板访问密钥无效' })
            }
            if (req.method === 'GET') return sendJson(res, 200, feishuSetup.status())
            if (req.method !== 'POST') return sendJson(res, 405, { error: '无效的请求方法' })
            const input = await readJsonBody(req, 2048).catch(() => null)
            try {
              if (input?.op === 'connect') return sendJson(res, 200, await feishuSetup.configure(input))
              if (input?.op === 'scan') return sendJson(res, 202, feishuSetup.startScan(input))
              if (input?.op === 'cancel_scan') return sendJson(res, 200, feishuSetup.cancelScan())
              if (input?.op === 'reconnect') return sendJson(res, 200, await feishuSetup.reconnect())
              if (input?.op === 'pair') return sendJson(res, 200, feishuSetup.pair())
            } catch (error) {
              return sendJson(res, error.statusCode ?? 502, {
                error: error.statusCode ? error.message : '飞书操作失败，请重试',
              })
            }
            return sendJson(res, 400, { error: '无效的飞书设置操作' })
          }

          if (['/gateway/preview', '/gateway/channels', '/gateway/send', '/gateway/action', '/gateway/cards/send', '/gateway/cards/update', '/gateway/persona', '/gateway/schedules', '/gateway/schedules/action', '/gateway/workers', '/gateway/workers/cancel', '/gateway/routines/toggle', '/gateway/head/context', '/gateway/agents', '/gateway/agents/detail', '/gateway/skills/read', '/gateway/goals', '/gateway/goals/detail', '/gateway/goals/status', '/gateway/artifacts', '/gateway/artifacts/read', '/gateway/library/sources', '/gateway/library/list', '/gateway/library/read', '/gateway/library/search', '/gateway/library/thumb', '/gateway/vault', '/gateway/model-auth', '/gateway/memory/cqrs', '/gateway/memory/cqrs/file', '/gateway/work', '/gateway/work/actions', '/gateway/work/receipts', '/gateway/work/memory', '/gateway/work/files', '/gateway/work/settings', '/gateway/work/confirmations', '/gateway/work/usages', '/gateway/work/activity', '/gateway/work/activity/artifact', '/gateway/work/connections'].includes(url.pathname)) {
            if (!secret) return sendJson(res, 503, { ok: false, error: 'Authenticated gateway unavailable' })
            const supplied = Buffer.from(String(req.headers.authorization || ''))
            const expected = Buffer.from(`Bearer ${secret}`)
            if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
              return sendJson(res, 403, { ok: false, error: 'Work access denied' })
            }
            if (req.method === 'POST' && url.pathname === '/gateway/preview') {
              // A local image the window wants to show (an attachment before it is sent):
              // served through the same token allowlist as every other local file.
              const body = await readJsonBody(req, 8 * 1024)
              const path = String(body?.path || '')
              if (!isAbsolute(path) || !/\.(png|jpe?g|webp|gif)$/i.test(path) || !existsSync(path)) {
                return sendJson(res, 400, { ok: false, error: 'not a local image' })
              }
              return sendJson(res, 200, { ok: true, url: `/gateway/file/${registerServedFile(path)}` })
            }
            if (req.method === 'GET' && url.pathname === '/gateway/channels') {
              return sendJson(res, 200, { ok: true, channels: gateway.listChannelStates() })
            }
            if (req.method === 'POST' && url.pathname === '/gateway/send') {
              const body = await readJsonBody(req, 256 * 1024)
              return sendJson(res, 200, await gateway.sendToChannel(body))
            }
            if (req.method === 'POST' && url.pathname === '/gateway/action') {
              const body = await readJsonBody(req, 64 * 1024)
              return sendJson(res, 200, await gateway.performChannelAction(body))
            }
            if (req.method === 'POST' && url.pathname === '/gateway/cards/send') {
              const body = await readJsonBody(req, 512 * 1024)
              return sendJson(res, 200, await gateway.sendCard(body))
            }
            if (req.method === 'POST' && url.pathname === '/gateway/cards/update') {
              const body = await readJsonBody(req, 512 * 1024)
              return sendJson(res, 200, await gateway.updateCard(body))
            }
            if (!workBridge) return sendJson(res, 503, { ok: false, error: 'Authenticated work gateway unavailable' })
            if (url.pathname.startsWith('/gateway/work/activity')) {
              if (req.method !== 'GET') return sendJson(res, 405, { error: 'Invalid activity method' })
              const taskId = url.searchParams.get('taskId')
              const runId = url.searchParams.get('runId')
              const after = Number(url.searchParams.get('after') ?? 0)
              if (![taskId, runId].every((id) => typeof id === 'string' && /^[\w-]{1,160}$/.test(id)) || !Number.isSafeInteger(after) || after < 0) return sendJson(res, 400, { error: 'Invalid activity reference' })
              if (!workBridge.activity) return sendJson(res, 503, { error: 'Activity host unavailable' })
              if (url.pathname.endsWith('/artifact')) {
                const index = url.searchParams.get('index')
                if (!/^\d{1,2}$/.test(index ?? '')) return sendJson(res, 400, { error: 'Invalid artifact index' })
                return sendJson(res, 200, await workBridge.activityArtifact(taskId, runId, index))
              }
              return sendJson(res, 200, await workBridge.activity(taskId, runId, after))
            }
            if (req.method === 'GET' && url.pathname === '/gateway/work/settings') {
              if (!workBridge.readSettings) return sendJson(res, 503, { ok: false, error: 'Work settings unavailable' })
              return sendJson(res, 200, await workBridge.readSettings())
            }
            if (req.method === 'POST' && url.pathname === '/gateway/work/settings' && workBridge.changeSettings) {
              return sendJson(res, 200, await workBridge.changeSettings(await readJsonBody(req, 64 * 1024)))
            }
            if (url.pathname === '/gateway/work/confirmations') {
              if (req.method === 'GET' && workBridge.readConfirmations) return sendJson(res, 200, await workBridge.readConfirmations())
              if (req.method === 'POST' && workBridge.decideConfirmation) {
                return sendJson(res, 200, await workBridge.decideConfirmation(await readJsonBody(req, 64 * 1024)))
              }
              return sendJson(res, 503, { ok: false, error: 'Confirmations unavailable' })
            }
            if (url.pathname === '/gateway/work/usages') {
              if (req.method === 'GET' && workBridge.readUsages) return sendJson(res, 200, await workBridge.readUsages())
              if (req.method === 'POST' && workBridge.changeUsage) {
                return sendJson(res, 200, await workBridge.changeUsage(await readJsonBody(req, 64 * 1024)))
              }
              return sendJson(res, 503, { ok: false, error: 'Usages unavailable' })
            }
            if (url.pathname === '/gateway/work/files') {
              if (req.method === 'GET' && workBridge.readFiles) return sendJson(res, 200, await workBridge.readFiles())
              if (req.method === 'POST' && workBridge.writeFile) {
                return sendJson(res, 200, await workBridge.writeFile(await readJsonBody(req, 512 * 1024)))
              }
              return sendJson(res, 503, { ok: false, error: 'Files unavailable' })
            }
            if (url.pathname === '/gateway/persona') {
              if (req.method === 'GET' && workBridge.readPersona) {
                return sendJson(res, 200, await workBridge.readPersona())
              }
              if (req.method === 'POST' && workBridge.writePersona) {
                return sendJson(res, 200, await workBridge.writePersona(await readJsonBody(req, 256 * 1024)))
              }
              return sendJson(res, 503, { ok: false, error: 'Persona unavailable' })
            }
            if (req.method === 'GET' && url.pathname === '/gateway/schedules') {
              if (!workBridge.readSchedules) return sendJson(res, 503, { ok: false, error: 'Schedules unavailable' })
              return sendJson(res, 200, await workBridge.readSchedules())
            }
            if (req.method === 'POST' && url.pathname === '/gateway/schedules/action') {
              if (!workBridge.actOnSchedule) return sendJson(res, 503, { ok: false, error: 'Schedules unavailable' })
              return sendJson(res, 200, await workBridge.actOnSchedule(await readJsonBody(req, 32 * 1024)))
            }
            if (req.method === 'GET' && url.pathname === '/gateway/workers') {
              if (!workBridge.readWorkers) return sendJson(res, 503, { ok: false, error: 'Workers unavailable' })
              return sendJson(res, 200, await workBridge.readWorkers(Number(url.searchParams.get('limit') || 20)))
            }
            if (req.method === 'GET' && url.pathname === '/gateway/skills/read') {
              if (!workBridge.readSkill) return sendJson(res, 503, { ok: false, error: 'Skills unavailable' })
              return sendJson(res, 200, await workBridge.readSkill(url.searchParams.get('name') || ''))
            }
            if (req.method === 'GET' && url.pathname === '/gateway/agents') {
              if (!workBridge.readAgents) return sendJson(res, 503, { ok: false, error: 'Agents unavailable' })
              return sendJson(res, 200, await workBridge.readAgents())
            }
            if (req.method === 'GET' && url.pathname === '/gateway/agents/detail') {
              if (!workBridge.readAgentDetail) return sendJson(res, 503, { ok: false, error: 'Agents unavailable' })
              return sendJson(res, 200, await workBridge.readAgentDetail(url.searchParams.get('id') || ''))
            }
            if (req.method === 'GET' && url.pathname === '/gateway/head/context') {
              if (!workBridge.readHeadContext) return sendJson(res, 503, { ok: false, error: 'HEAD context unavailable' })
              return sendJson(res, 200, await workBridge.readHeadContext())
            }
            if (req.method === 'POST' && url.pathname === '/gateway/routines/toggle') {
              if (!workBridge.toggleRoutine) return sendJson(res, 503, { ok: false, error: 'Routines unavailable' })
              return sendJson(res, 200, await workBridge.toggleRoutine(await readJsonBody(req, 4 * 1024)))
            }
            if (req.method === 'POST' && url.pathname === '/gateway/workers/cancel') {
              if (!workBridge.cancelWorker) return sendJson(res, 503, { ok: false, error: 'Workers unavailable' })
              const result = await workBridge.cancelWorker(await readJsonBody(req, 16 * 1024))
              void syncHostPresence().catch(() => {})
              return sendJson(res, 200, result)
            }
            if (req.method === 'GET' && url.pathname === '/gateway/goals') {
              if (!workBridge.readGoals) return sendJson(res, 503, { ok: false, error: 'Goals unavailable' })
              return sendJson(res, 200, await workBridge.readGoals(url.searchParams.get('status') || 'all'))
            }
            if (req.method === 'GET' && url.pathname === '/gateway/goals/detail') {
              if (!workBridge.readGoalDetail) return sendJson(res, 503, { ok: false, error: 'Goals unavailable' })
              return sendJson(res, 200, await workBridge.readGoalDetail(url.searchParams.get('id') || ''))
            }
            if (req.method === 'POST' && url.pathname === '/gateway/goals/status') {
              if (!workBridge.updateGoalStatus) return sendJson(res, 503, { ok: false, error: 'Goals unavailable' })
              return sendJson(res, 200, await workBridge.updateGoalStatus(await readJsonBody(req, 64 * 1024)))
            }
            if (req.method === 'GET' && url.pathname === '/gateway/artifacts') {
              if (!workBridge.readArtifacts) return sendJson(res, 503, { ok: false, error: 'Artifacts unavailable' })
              return sendJson(res, 200, await workBridge.readArtifacts(url.searchParams.get('goal') || undefined, Number(url.searchParams.get('limit') || 30)))
            }
            if (req.method === 'GET' && url.pathname === '/gateway/artifacts/read') {
              if (!workBridge.readArtifactContent) return sendJson(res, 503, { ok: false, error: 'Artifacts unavailable' })
              return sendJson(res, 200, await workBridge.readArtifactContent(url.searchParams.get('path') || ''))
            }
            if (req.method === 'POST' && url.pathname === '/gateway/library/thumb') {
              // A card picture: only a file a registered library source names, and only an image.
              if (!workBridge.readLibrary) return sendJson(res, 503, { ok: false, error: 'Library unavailable' })
              const body = await readJsonBody(req, 8 * 1024)
              const located = await workBridge.readLibrary('locate', { source: String(body?.source || ''), path: String(body?.path || '') })
              if (!located?.mime || !located.absPath || !existsSync(located.absPath)) return sendJson(res, 400, { ok: false, error: 'not an image in the library' })
              return sendJson(res, 200, { ok: true, url: `/gateway/file/${registerServedFile(located.absPath, located.mime)}` })
            }
            if (req.method === 'GET' && url.pathname.startsWith('/gateway/library/')) {
              if (!workBridge.readLibrary) return sendJson(res, 503, { ok: false, error: 'Library unavailable' })
              return sendJson(res, 200, await workBridge.readLibrary(url.pathname.slice('/gateway/library/'.length), Object.fromEntries(url.searchParams)))
            }
            if (url.pathname === '/gateway/vault') {
              if (req.method === 'GET' && workBridge.readVault) return sendJson(res, 200, await workBridge.readVault())
              if (req.method === 'POST' && workBridge.updateVault) return sendJson(res, 200, await workBridge.updateVault(await readJsonBody(req, 16 * 1024)))
              return sendJson(res, 503, { ok: false, error: 'Note library unavailable' })
            }
            if (url.pathname === '/gateway/model-auth') {
              if (req.method === 'GET' && workBridge.readModelAuth) {
                return sendJson(res, 200, await workBridge.readModelAuth())
              }
              if (req.method === 'POST' && workBridge.updateModelAuth) {
                return sendJson(res, 200, await workBridge.updateModelAuth(await readJsonBody(req, 64 * 1024)))
              }
              return sendJson(res, 503, { ok: false, error: 'Model auth unavailable' })
            }
            if (req.method === 'GET' && url.pathname === '/gateway/memory/cqrs') {
              if (!workBridge.readMemoryCqrs) return sendJson(res, 503, { ok: false, error: 'CQRS memory unavailable' })
              return sendJson(res, 200, await workBridge.readMemoryCqrs())
            }
            if (url.pathname === '/gateway/memory/cqrs/file') {
              if (req.method === 'GET' && workBridge.readMemoryCqrsFile) {
                return sendJson(res, 200, await workBridge.readMemoryCqrsFile(url.searchParams.get('path') || ''))
              }
              if (req.method === 'POST' && workBridge.writeMemoryCqrsFile) {
                return sendJson(res, 200, await workBridge.writeMemoryCqrsFile(await readJsonBody(req, 512 * 1024)))
              }
              return sendJson(res, 503, { ok: false, error: 'CQRS memory file unavailable' })
            }
            if (url.pathname === '/gateway/work/memory') {
              if (req.method === 'GET') return sendJson(res, 200, await workBridge.readMemory())
              if (req.method === 'POST') return sendJson(res, 200, await workBridge.changeMemory(await readJsonBody(req, 64 * 1024)))
            }
            if (req.method === 'GET' && url.pathname === '/gateway/work') {
              const after = Number(url.searchParams.get('after') ?? 0)
              if (!Number.isSafeInteger(after) || after < 0) {
                return sendJson(res, 400, { ok: false, error: 'Invalid work cursor' })
              }
              return sendJson(res, 200, await workBridge.read(after))
            }
            if (req.method === 'POST' && url.pathname === '/gateway/work/actions') {
              const input = await readJsonBody(req, 64 * 1024)
              if (!input || typeof input !== 'object' || Array.isArray(input)) {
                return sendJson(res, 400, { ok: false, error: 'Invalid action body' })
              }
              const { taskId, cardId, actionId, comment } = input
              return sendJson(res, 200, await workBridge.act({ taskId, cardId, actionId, comment }))
            }
            if (req.method === 'POST' && url.pathname === '/gateway/work/connections') {
              if (!workBridge.connectionsAction) return sendJson(res, 503, { ok: false, error: 'Connections unavailable' })
              const input = await readJsonBody(req, 64 * 1024)
              if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.action !== 'string' || !input.action) {
                return sendJson(res, 400, { ok: false, error: 'Invalid connections action' })
              }
              return sendJson(res, 200, await workBridge.connectionsAction(input))
            }
            if (req.method === 'POST' && url.pathname === '/gateway/work/receipts') {
              const input = await readJsonBody(req, 64 * 1024)
              if (!Array.isArray(input?.receipts) || !input.receipts.length || input.receipts.length > 100) {
                return sendJson(res, 400, { ok: false, error: 'Invalid delivery receipts' })
              }
              return sendJson(res, 200, await workBridge.receive(input.receipts))
            }
            return sendJson(res, 405, { ok: false, error: 'Invalid work method' })
          }

          if (req.method === 'GET' && url.pathname === '/gateway/health') {
            sendJson(res, 200, {
              ok: true,
              channels: gateway.listChannels(),
              presence: gateway.getPresence(),
              outboxSeq: outbox.seq,
            })
            return
          }

          if (req.method === 'GET' && url.pathname === '/gateway/status') {
            let workers = []
            let routines = []
            let skills = []
            let hostUrl = null
            if (dataDir) {
              try {
                const uiPath = join(dataDir, 'ui.json')
                if (existsSync(uiPath)) {
                  const uiInfo = JSON.parse(readFileSync(uiPath, 'utf8'))
                  hostUrl = uiInfo?.url || uiInfo?.origin || null
                }
              } catch {
                // Best-effort host URL discovery.
              }
            }
            if (workBridge?.getSnapshot) {
              try {
                const snap = await workBridge.getSnapshot()
                const all = Array.isArray(snap?.tasks) ? snap.tasks : Array.isArray(snap?.workers) ? snap.workers : []
                workers = all.filter((w) => w?.running === true || w?.status === 'running')
              } catch {
                // Best-effort worker snapshot.
              }
            }
            if (workBridge?.readSystemSummary) {
              try {
                const summary = await workBridge.readSystemSummary()
                if (Array.isArray(summary?.routines)) routines = summary.routines
                if (Array.isArray(summary?.skills)) skills = summary.skills
                if (Array.isArray(summary?.workers) && summary.workers.length > 0) {
                  workers = summary.workers
                }
              } catch {
                // Best-effort system summary.
              }
            }
            sendJson(res, 200, {
              ok: true,
              channels: gateway.listChannelStates(),
              workers,
              routines,
              skills,
              ...(hostUrl ? { hostUrl } : {}),
            })
            return
          }

          if (req.method === 'POST' && url.pathname === '/gateway/approval/present') {
            const body = await readJsonBody(req)
            const payload = {
              id: String(body?.id || ''),
              tool: body?.tool || '',
              summary: body?.summary || '',
              reason: body?.reason || '',
              createdAt: new Date().toISOString(),
            }
            emitEvent('approval_request', payload)
            sendJson(res, 200, { ok: true, presented: true, approval: payload })
            return
          }

          if (req.method === 'POST' && url.pathname.startsWith('/gateway/approval/')) {
            const approvalId = decodeURIComponent(url.pathname.slice('/gateway/approval/'.length))
            const body = await readJsonBody(req)
            let forwarded = null
            if (workBridge?.resolveApproval) {
              forwarded = await workBridge.resolveApproval(approvalId, body).catch(() => null)
            } else if (workBridge?.handleConfirmation) {
              forwarded = await workBridge.handleConfirmation({ id: approvalId, ...body }).catch(() => null)
            }
            emitEvent('approval_resolved', { id: approvalId, decision: body?.decision || 'allowed-once' })
            sendJson(res, 200, { ok: true, approvalId, decision: body?.decision || 'allowed-once', ...(forwarded ? { result: forwarded } : {}) })
            return
          }

          if (req.method === 'GET' && url.pathname === '/gateway/state') {
            const state = await gateway.getWorkModeState()
            sendJson(res, 200, { ok: true, ...state })
            return
          }

          if (req.method === 'POST' && url.pathname === '/gateway/pause') {
            const body = await readJsonBody(req)
            const result = await gateway.setPausedAutonomous(body?.paused)
            sendJson(res, 200, { ok: true, ...result })
            return
          }

          // Speaking as the owner (a message, or touching/talking to the pet) needs the work
          // key: without it any web page in a browser could talk to her in his name.
          if (secret && req.method === 'POST' && (url.pathname === '/gateway/inbound' || url.pathname === '/gateway/body/interaction')) {
            const supplied = Buffer.from(String(req.headers.authorization || ''))
            const expected = Buffer.from(`Bearer ${secret}`)
            if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
              return sendJson(res, 403, { ok: false, error: 'Work access denied' })
            }
          }

          if (req.method === 'POST' && url.pathname === '/gateway/inbound') {
            const body = await readJsonBody(req)
            const result = await gateway.handleInbound(body)
            sendJson(res, 200, { ok: true, ...result })
            return
          }

          if (req.method === 'GET' && url.pathname === '/gateway/reactions') {
            // Pure proxy: the host folds the session chain — the only truth — into
            // reaction state. This process is a pipe, not a store (§1.1).
            if (typeof workBridge?.fetchWhale === 'function') {
              try {
                const upstream = await workBridge.fetchWhale('/whale/reactions')
                if (upstream.ok) {
                  sendJson(res, 200, await upstream.json())
                  return
                }
              } catch {
                // fall through to empty
              }
            }
            sendJson(res, 200, { reactions: {} })
            return
          }

          if (req.method === 'POST' && url.pathname === '/gateway/react') {
            // Pipe, not store: the toggle decision and the injection both belong to the
            // host, which folds the session stream for the current state. The gateway
            // relays the verdict as an SSE reaction event so surfaces update instantly
            // instead of waiting for the next hydration.
            const body = await readJsonBody(req, 16 * 1024)
            if (typeof workBridge?.fetchWhale !== 'function') {
              sendJson(res, 503, { ok: false, error: 'host unavailable' })
              return
            }
            try {
              const upstream = await workBridge.fetchWhale('/whale/react', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  emoji: body?.emoji,
                  target: body?.target,
                  actor: 'user',
                  channel: body?.channelId || 'desktop',
                }),
              })
              const result = await upstream.json()
              if (result?.ok && result.target && result.emoji) {
                emitEvent('reaction', { target: result.target, emoji: result.emoji, action: result.action })
              }
              sendJson(res, upstream.ok ? 200 : upstream.status, result)
            } catch (err) {
              sendJson(res, 503, { ok: false, error: String(err?.message ?? err) })
            }
            return
          }

          if (req.method === 'POST' && url.pathname === '/gateway/observe') {
            // Host-side projection of user messages that bypassed the gateway
            // (backend GUI direct session writes). Never routes to the agent.
            const body = await readJsonBody(req)
            const result = await gateway.observeInbound(body)
            sendJson(res, 200, { ok: true, ...result })
            return
          }

          if (req.method === 'POST' && url.pathname === '/gateway/outbound') {
            const body = await readJsonBody(req)
            const result = await gateway.publishOutbound(body)
            sendJson(res, 200, { ok: true, ...result })
            return
          }

          if (req.method === 'POST' && url.pathname === '/gateway/cron') {
            const body = await readJsonBody(req)
            const result = await gateway.triggerCron(body)
            sendJson(res, 200, { ok: true, ...result })
            return
          }

          if (req.method === 'POST' && url.pathname === '/gateway/events') {
            const body = await readJsonBody(req)
            const result = await gateway.emitEvent(body)
            sendJson(res, 200, { ok: true, ...result })
            return
          }

          if (req.method === 'POST' && url.pathname === '/gateway/tasks/progress') {
            const body = await readJsonBody(req)
            const result = await gateway.pushTaskProgress(body)
            sendJson(res, 200, { ok: true, ...result })
            return
          }

          if (req.method === 'POST' && url.pathname === '/gateway/actions') {
            const body = await readJsonBody(req)
            const result = await gateway.submitCardAction(body)
            sendJson(res, 200, result)
            return
          }

          if (req.method === 'POST' && url.pathname === '/gateway/presence') {
            const body = await readJsonBody(req)
            const presence = await gateway.syncPresence(body)
            sendJson(res, 200, { ok: true, presence })
            return
          }

          if (req.method === 'GET' && url.pathname === '/gateway/body/capabilities') {
            sendJson(res, 200, { ok: true, surfaces: gateway.getBodyCapabilities() })
            return
          }

          if (req.method === 'POST' && url.pathname === '/gateway/body/register') {
            const body = await readJsonBody(req)
            const surface = gateway.registerBodySurface(body)
            sendJson(res, 200, { ok: true, surface })
            return
          }

          if (req.method === 'POST' && url.pathname === '/gateway/body/cue') {
            const body = await readJsonBody(req)
            const cue = await gateway.dispatchBodyCue(body)
            sendJson(res, 200, { ok: true, cue })
            return
          }

          if (req.method === 'POST' && url.pathname === '/gateway/body/interaction') {
            const body = await readJsonBody(req)
            const result = await gateway.handleBodyInteraction(body)
            sendJson(res, 200, result)
            return
          }

          if (req.method === 'GET' && url.pathname === '/gateway/stream') {
            const channelId = url.searchParams.get('channelId') || url.searchParams.get('channel') || 'web'
            const desktop = channelId.startsWith('desktop:')
            const isPetStream = channelId === 'desktop:pet' || channelId === 'pet'
            if (desktop && !channels.has(channelId) && !bodySurfaces.has(channelId)) {
              // Unknown desktop surface: accept the stream as implicit registration
              // (capability report is no longer a hard prerequisite). The client is
              // expected to follow up with an explicit /gateway/body/register call
              // whose richer metadata then replaces this minimal entry.
              gateway.ensureImplicitBodySurface(channelId)
            }
            if (desktop) desktopConnections.set(channelId, (desktopConnections.get(channelId) ?? 0) + 1)
            res.writeHead(200, {
              ...CORS_HEADERS,
              'content-type': 'text/event-stream; charset=utf-8',
              'cache-control': 'no-cache, no-transform',
              connection: 'keep-alive',
            })
            const writeEvent = (event, data, id) => {
              if (res.writableEnded) return
              if (id !== undefined) res.write(`id: ${id}\n`)
              res.write(`event: ${event}\n`)
              res.write(`data: ${JSON.stringify(data)}\n\n`)
            }
            writeEvent('ready', {
              ok: true,
              presence: gateway.getPresence(),
              outboxSeq: outbox.seq,
              channels: gateway.listChannels(),
            })
            // Pet streams never replay the backlog: a whisper bubble is a moment, not a
            // document — it lives for seconds and then is gone. Replaying days-old bubbles
            // at every startup made stale lines like a night greeting reappear as if fresh.
            if (!isPetStream && url.searchParams.has('after')) {
              const after = Number(url.searchParams.get('after') ?? '0') || 0
              for (const item of outbox.readAfter(after).items) {
                const frame = sseFrame({ type: 'outbound', item }, { isPet: isPetStream })
                if (frame) writeEvent('outbound', frame.data, frame.id)
              }
            }
            const stream = { isPet: isPetStream }
            const unsubscribe = gateway.subscribe((ev) => {
              const frame = sseFrame(ev, stream)
              if (frame) writeEvent(ev.type, frame.data, frame.id)
            })
            const keepalive = setInterval(() => {
              if (!res.writableEnded) res.write(': keepalive\n\n')
            }, 15_000)
            keepalive.unref?.()
            let closed = false
            const closeClient = () => {
              if (closed) return
              closed = true
              if (desktop) {
                const remaining = (desktopConnections.get(channelId) ?? 1) - 1
                if (remaining) desktopConnections.set(channelId, remaining)
                else desktopConnections.delete(channelId)
              }
              clearInterval(keepalive)
              unsubscribe()
              sseClients.delete(closeClient)
              if (!res.writableEnded) res.end()
            }
            sseClients.add(closeClient)
            req.on('close', closeClient)
            res.on('close', closeClient)
            return
          }

          if (req.method === 'POST' && url.pathname === '/gateway/card-action') {
            const body = await readJsonBody(req, 128 * 1024)
            const result = await gateway.handleCardAction(body)
            return sendJson(res, result?.ok ? 200 : (result?.alreadySettled ? 409 : 400), result)
          }

          if (req.method === 'POST' && url.pathname === '/gateway/card-state') {
            const body = await readJsonBody(req, 64 * 1024)
            const cardId = String(body?.card_id ?? body?.cardId ?? '').trim()
            const state = body?.state
            if (!cardId || !state || typeof state !== 'object' || Array.isArray(state)) {
              return sendJson(res, 400, { ok: false, error: 'card_id and object state are required' })
            }
            const result = await gateway.updateCard({ card_id: cardId, patch: { state } })
            return sendJson(res, result?.ok ? 200 : 400, result)
          }

          if (req.method === 'GET' && url.pathname === '/gateway/history') {
            if (typeof workBridge?.fetchWhale === 'function') {
              try {
                const limit = url.searchParams.get('limit') || '50'
                const cursor = url.searchParams.get('cursor') || ''
                const upstream = await workBridge.fetchWhale(`/whale/talk/recent?limit=${encodeURIComponent(limit)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
                if (upstream.ok) {
                  const data = await upstream.json()
                  const anchor = (m) => (m?.ref && typeof m.ref.sessionId === 'string' && Number.isSafeInteger(m.ref.seq)
                    ? { ref: { sessionId: m.ref.sessionId, seq: m.ref.seq } }
                    : {})
                  // One ordered timeline from the host: messages and channel episodes in stream
                  // order. Items keep that order; the client renders them as given.
                  const items = (Array.isArray(data?.items) ? data.items : []).map((m, idx) => (m?.kind === 'transcript'
                    ? {
                        kind: 'transcript',
                        id: String(m.id),
                        channelId: m.channel,
                        channel: m.channel,
                        startAt: m.startAt,
                        endAt: m.endAt,
                        at: m.startAt,
                        lines: m.lines,
                        ...anchor(m),
                      }
                    : { ...(
                    m.role === 'system'
                      ? {
                          kind: 'system',
                          id: String(m.id || `hist-s-${idx}`),
                          channelId: 'desktop:pet',
                          text: String(m.text || ''),
                          at: m.at || new Date().toISOString(),
                        }
                      : m.role === 'user'
                        ? {
                            kind: 'inbound',
                            id: String(m.id || `hist-u-${idx}`),
                            channelId: 'web',
                            text: String(m.text || ''),
                            at: m.at || new Date().toISOString(),
                            ...(m.replyTo ? { replyTo: m.replyTo } : {}),
                            // What he attached: read-only copies in DSH's attachment store,
                            // served to the window like any local file block.
                            ...(Array.isArray(m.attachments) && m.attachments.length ? {
                              blocks: m.attachments.map((a) => ({
                                type: a.kind === 'image' ? 'image' : 'file',
                                name: String(a.name || ''),
                                pathOrUrl: String(a.path),
                                url: `/gateway/file/${registerServedFile(String(a.path))}`,
                              })),
                            } : {}),
                          }
                        : {
                            kind: 'outbound',
                            id: String(m.id || `hist-a-${idx}`),
                            channelId: 'web',
                            targetChannel: 'web',
                            text: String(m.text || ''),
                            at: m.at || new Date().toISOString(),
                            proactive: Boolean(m.proactive),
                            ...(m.turnId ? { turnId: String(m.turnId) } : {}),
                            ...(Array.isArray(m.blocks) && m.blocks.length ? { envelope: { blocks: m.blocks } } : {}),
                            ...(m.card ? { card: m.card } : {}),
                            ...(m.replyTo ? { replyTo: m.replyTo } : {}),
                          }
                  ), ...anchor(m) }))
                  sendJson(res, 200, { ok: true, items, outboxSeq: outbox.seq, source: 'dsh_head', hasMore: Boolean(data?.hasMore), nextCursor: data?.nextCursor ?? null })
                  return
                }
              } catch {
                // Fall back to local timeline when host bridge is unavailable.
              }
            }
            sendJson(res, 200, { ok: true, items: timeline, outboxSeq: outbox.seq })
            return
          }

          if (req.method === 'GET' && url.pathname === '/gateway/outbox') {
            const after = Number(url.searchParams.get('after') ?? '0') || 0
            sendJson(res, 200, { ok: true, ...outbox.readAfter(after) })
            return
          }

          const workerReadMatch = /^\/gateway\/workers\/([^/]+)\/read$/.exec(url.pathname)
          if (req.method === 'GET' && workerReadMatch) {
            const workerId = decodeURIComponent(workerReadMatch[1])
            const sessionId = url.searchParams.get('sessionId') || undefined
            const afterSeq = url.searchParams.has('afterSeq') ? Number(url.searchParams.get('afterSeq')) : undefined
            const offset = url.searchParams.has('offset') ? Number(url.searchParams.get('offset')) : undefined
            const data = await gateway.readWorker(
              { workerId, ...(sessionId ? { sessionId } : {}) },
              {
                ...(Number.isFinite(afterSeq) ? { afterSeq } : {}),
                ...(Number.isFinite(offset) ? { offset } : {}),
              },
            )
            sendJson(res, 200, { ok: true, workerId, ...(sessionId ? { sessionId } : {}), ...data })
            return
          }

          const workerSendMatch = /^\/gateway\/workers\/([^/]+)\/send$/.exec(url.pathname)
          if (req.method === 'POST' && workerSendMatch) {
            const workerId = decodeURIComponent(workerSendMatch[1])
            const body = await readJsonBody(req)
            const result = await gateway.handleInbound({
              ...body,
              target: {
                kind: 'worker',
                workerId,
                ...(body?.sessionId ? { sessionId: body.sessionId } : {}),
              },
            })
            sendJson(res, 200, { ok: true, ...result })
            return
          }

          sendJson(res, 404, { ok: false, error: 'not-found' })
        })().catch((error) => {
          if (res.writableEnded) return
          const status = Number(error?.statusCode) || (error instanceof TypeError ? 400 : 500)
          sendJson(res, status, { ok: false, error: String(error?.message ?? error), ...(typeof error?.code === 'string' ? { code: error.code } : {}) })
        })
      })

      return new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, host, () => {
          server.removeListener('error', reject)
          const addr = server.address()
          const resolvedPort = typeof addr === 'object' && addr ? addr.port : port
          const origin = `http://${host}:${resolvedPort}`
          const infoPath = dataDir ? join(dataDir, 'gateway.json') : ''
          if (infoPath) {
            try {
              mkdirSync(dataDir, { recursive: true })
              writeFileSync(
                infoPath,
                `${JSON.stringify({ origin, url: origin, port: resolvedPort, ...(secret ? { secret } : {}), pid: process.pid }, null, 2)}\n`,
              )
            } catch {
              // Non-fatal if discovery file cannot be written.
            }
          }
          const pollTick = () => {
            void syncHostReplies().catch(() => {})
            void syncHostPresence().catch(() => {})
            void syncTurnFacts().catch(() => {})
          }
          const replyTimer = setInterval(pollTick, Math.max(10, options.replyPollMs ?? 1_000))
          replyTimer.unref?.()
          pollTick()
          resolve({
            server,
            host,
            port: resolvedPort,
            url: origin,
            close: async () => {
              clearInterval(replyTimer)
              await replySync?.catch(() => {})
              await presenceSync?.catch(() => {})
              return new Promise((done) => {
                if (infoPath) {
                  try {
                    const current = JSON.parse(readFileSync(infoPath, 'utf8'))
                    if (current?.pid === process.pid) rmSync(infoPath, { force: true })
                  } catch {
                    // Ignore cleanup errors.
                  }
                }
                for (const closeClient of [...sseClients]) {
                  closeClient()
                }
                server.close(() => { void outbox.tail.finally(() => { outbox.close?.(); done() }) })
                server.closeAllConnections?.()
              })
            },
          })
        })
      })
    },
  }

  return gateway
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  const flag = (name, fallback = '') => {
    const idx = args.indexOf(name)
    return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : fallback
  }
  const port = Number(flag('--port', process.env.WHALE_GATEWAY_PORT || '0')) || 0
  const host = flag('--host', process.env.WHALE_GATEWAY_HOST || '127.0.0.1')
  const dataDir = flag('--data-dir', process.env.WHALE_HOME || '')
  const secret = flag('--secret', process.env.WHALE_GATEWAY_SECRET || '')
  const hostOrigin = flag('--host-url', process.env.WHALE_HYPERAGENT_URL || '')
  const hostSecret = flag('--host-secret', process.env.WHALE_HYPERAGENT_SECRET || '')
  const bridge = (dataDir || hostOrigin)
    ? createDiscoveryBridge({ dataDir, baseUrl: hostOrigin, secret: hostSecret })
    : null
  const gw = createGateway({
    workspace: dataDir,
    ...(bridge ? { hyperAgent: bridge.hyperAgent, workerRouter: bridge.workerRouter, workBridge: bridge.work } : {}),
  })
  await registerDesktopChannels(gw)
  await gw.registerChannel(createWebClientAdapter({ id: 'web' }))
  const appId = process.env.WHALE_FEISHU_APP_ID
  const appSecret = process.env.WHALE_FEISHU_APP_SECRET
  const feishuSetup = !appId && !appSecret && dataDir && bridge && secret && ['127.0.0.1', '::1', 'localhost'].includes(host)
    ? createFeishuSetup({ dataDir: join(dataDir, 'channels'), registerChannel: gw.registerChannel })
    : undefined
  let stopFeishu
  if (appId || appSecret) {
    if (!appId || !appSecret || !dataDir || !bridge || !/^cli_[a-f0-9]{16}$/i.test(appId)) {
      throw new Error('Feishu requires valid WHALE_FEISHU_APP_ID, WHALE_FEISHU_APP_SECRET and --data-dir')
    }
    const transport = await createFeishuTransport({ appId, appSecret })
    stopFeishu = await gw.registerChannel(createFeishuChannelAdapter({
      appId, dataDir: join(dataDir, 'channels'), transport,
      pairCode: process.env.WHALE_FEISHU_PAIR_CODE,
    }))
  }
  await feishuSetup?.restore()
  const started = await gw.startServer({
    port,
    host,
    dataDir,
    secret,
    feishuSetup,
    ...(bridge
      ? {
          onWhaleRecent: async (_req, res, url) => {
            try {
              const upstream = await bridge.fetchWhale(`${url.pathname}${url.search}`)
              if (upstream.ok) {
                const body = await upstream.text()
                res.writeHead(200, {
                  'content-type': 'application/json; charset=utf-8',
                  'cache-control': 'no-store',
                })
                res.end(body)
                return true
              }
            } catch {
              // Fall back to in-memory desktop adapter recent messages when host is offline.
            }
            return false
          },
          onWhaleImage: async (_req, res, url) => {
            const upstream = await bridge.fetchWhale(`${url.pathname}${url.search}`)
            const buf = Buffer.from(await upstream.arrayBuffer())
            res.writeHead(upstream.status, {
              'content-type': upstream.headers.get('content-type') || 'application/octet-stream',
              'cache-control': 'no-store',
            })
            res.end(buf)
          },
        }
      : {}),
  })
  process.stdout.write(`${JSON.stringify({ ok: true, url: started.url, port: started.port })}\n`)
  const shutdown = () => {
    void Promise.all([started.close(), stopFeishu?.(), feishuSetup?.stop()]).finally(() => process.exit(0))
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}
