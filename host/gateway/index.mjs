// Standalone lightweight Gateway process: unified multi-channel/client ingress,
// dual-path routing (Path A -> HyperAgent, Path B -> Worker bypass), Outbox & HTTP server.
import { createServer } from 'node:http'
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { appendFileSync, createReadStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { dirname, extname, isAbsolute, join, resolve as resolvePath, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readEndpoint, removeEndpoint, writeEndpoint } from '../protocol/runtime-endpoints.mjs'
import { resolveWhaleRuntime } from '../protocol/whale-home.mjs'
import { createDiscoveryBridge } from './bridges.mjs'
import { handleAuthenticatedGatewayRoute } from './work-routes.mjs'
import { registerDesktopChannels } from './adapters/client-desktop.mjs'
import { createWebClientAdapter } from './adapters/client-web.mjs'
import { createFeishuChannelAdapter } from './adapters/channel-feishu.mjs'
import { createFeishuTransport } from './adapters/feishu-transport.mjs'
import { createFeishuSetup } from './feishu-setup.mjs'
import { createChannelRegistry } from './channel-registry.mjs'
import {
  createInboundEnvelope,
  createOutboundEnvelope,
  extractInboundText,
  normalizeChannelCapabilities,
} from '../protocol/envelope.mjs'
import { findQuotedMessage } from '../protocol/quote-reply.mjs'
import { executeSlashCommand, parseSlashCommand } from '../protocol/slash-commands.mjs'
import { wrapSystemReminder } from '../protocol/system-reminder.mjs'
import { createCardStore, degradeCardToText, normalizeCardRecord } from '../protocol/cards.mjs'
import { createDeviceRegistry } from '../protocol/device-registry.mjs'
import { createIdempotencyCache } from '../protocol/idempotency-cache.mjs'
import { createRelayTunnel } from './relay-tunnel.mjs'
import { resolveSticker } from './stickers.mjs'
import { GatewayOutbox } from './outbox.mjs'
import { sseFrame } from './sse-egress.mjs'
import { handleGatewayHistory, handleGatewayStream } from './stream-and-history.mjs'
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

function normalizeBodyGeometry(raw) {
  if (!raw || typeof raw !== 'object') return null
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null)
  const scale = typeof raw.scale === 'number' && Number.isFinite(raw.scale) && raw.scale > 0 ? raw.scale : null
  const dw = num(raw.displayPx?.width)
  const dh = num(raw.displayPx?.height)
  const wl = num(raw.workAreaPx?.left)
  const wt = num(raw.workAreaPx?.top)
  const ww = num(raw.workAreaPx?.width)
  const wh = num(raw.workAreaPx?.height)
  const fx = num(raw.petFootPx?.x)
  const fy = num(raw.petFootPx?.y)
  if (scale === null || dw === null || dh === null || dw <= 0 || dh <= 0) return null
  if (wl === null || wt === null || ww === null || wh === null || ww <= 0 || wh <= 0) return null
  if (fx === null || fy === null) return null
  return {
    displayPx: { width: dw, height: dh },
    workAreaPx: { left: wl, top: wt, width: ww, height: wh },
    scale,
    petFootPx: { x: fx, y: fy },
  }
}

export function createGateway(options = {}) {
  const workBridge = options.workBridge
  const runtimeDir = options.runtimeDir || (options.workspace ? resolveWhaleRuntime({ dataDir: options.workspace }) : '')
  const outbox =
    options.outbox ??
    new GatewayOutbox({
      workspace: runtimeDir,
      storagePrefix: 'gateway-',
      nowFn: options.nowFn,
    })

  let hyperAgent = options.hyperAgent || null
  let workerRouter = options.workerRouter || null
  let stateProvider = options.stateProvider || null
  let pausedAutonomous = false
  const channels = new Map()
  // Registered-file serving: image/file blocks with absolute local paths get a random
  // token mapped to that path; clients render `/gateway/file/<token>`. Tokens are
  // unguessable, the map is the allowlist — no arbitrary path can ever be served.
  const MAX_SERVED_FILES = 2_000
  const servedFiles = new Map()
  const servedPathToToken = new Map()
  const registerServedFile = (absPath, mime) => {
    const existing = servedPathToToken.get(absPath)
    if (existing && servedFiles.has(existing)) {
      const entry = servedFiles.get(existing)
      if (mime && !entry.mime) entry.mime = mime
      servedFiles.delete(existing)
      servedFiles.set(existing, entry)
      return existing
    }
    const token = randomUUID()
    servedFiles.set(token, { path: absPath, ...(mime ? { mime } : {}) })
    servedPathToToken.set(absPath, token)
    while (servedFiles.size > MAX_SERVED_FILES) {
      const oldestToken = servedFiles.keys().next().value
      if (!oldestToken) break
      const oldest = servedFiles.get(oldestToken)
      servedFiles.delete(oldestToken)
      if (oldest && servedPathToToken.get(oldest.path) === oldestToken) {
        servedPathToToken.delete(oldest.path)
      }
    }
    return token
  }
  const GATEWAY_DIR = dirname(fileURLToPath(import.meta.url))
  const STATIC_MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.avif': 'image/avif',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.wasm': 'application/wasm',
    '.vrm': 'application/octet-stream',
    '.mp4': 'video/mp4',
    '.m4v': 'video/mp4',
    '.mov': 'video/quicktime',
    '.webm': 'video/webm',
    '.avi': 'video/x-msvideo',
    '.mkv': 'video/x-matroska',
    '.txt': 'text/plain; charset=utf-8',
  }
  const hashPayload = (value) => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value ?? null)).digest('hex')
  const listLanIpv4s = () => {
    const out = []
    const ifaces = networkInterfaces()
    for (const entries of Object.values(ifaces)) {
      for (const entry of entries ?? []) {
        if (entry && entry.family === 'IPv4' && !entry.internal && entry.address) {
          out.push(entry.address)
        }
      }
    }
    return [...new Set(out)]
  }
  const resolveDefaultWebRoot = (explicit) => {
    const candidates = [
      explicit || '',
      process.env.WHALE_WEB_ROOT || '',
      join(GATEWAY_DIR, '..', 'web'),
      join(GATEWAY_DIR, '..', '..', 'app', 'dist'),
    ].filter(Boolean)
    for (const dir of candidates) {
      if (existsSync(join(dir, 'index.html'))) return resolvePath(dir)
    }
    return ''
  }
  const serveStreamWithRange = (req, res, filePath, mime, cacheControl) => {
    let st
    try {
      st = statSync(filePath)
      if (!st.isFile()) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('not found')
        return
      }
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('not found')
      return
    }
    const size = st.size
    const baseHeaders = {
      ...CORS_HEADERS,
      'content-type': mime,
      'cache-control': cacheControl,
      'accept-ranges': 'bytes',
    }
    const rangeHeader = String(req.headers.range || '').trim()
    if (rangeHeader) {
      const m = rangeHeader.match(/^bytes=(\d*)-(\d*)$/)
      if (!m || (!m[1] && !m[2])) {
        res.writeHead(416, { ...baseHeaders, 'content-range': `bytes */${size}` })
        res.end()
        return
      }
      const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]))
      const end = m[2] && m[1] ? Math.min(size - 1, Number(m[2])) : (size - 1)
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= size || end < start) {
        res.writeHead(416, { ...baseHeaders, 'content-range': `bytes */${size}` })
        res.end()
        return
      }
      res.writeHead(206, {
        ...baseHeaders,
        'content-range': `bytes ${start}-${end}/${size}`,
        'content-length': String(end - start + 1),
      })
      if (req.method === 'HEAD') { res.end(); return }
      createReadStream(filePath, { start, end }).pipe(res)
      return
    }
    res.writeHead(200, {
      ...baseHeaders,
      'content-length': String(size),
    })
    if (req.method === 'HEAD') { res.end(); return }
    createReadStream(filePath).pipe(res)
  }

  const bodySurfaces = new Map()
  const pendingInputs = new Map()
  const confirmedInputs = new Map()
  // Reaction state lives ONLY in the session stream as kind="channel:reaction"
  // reminder attrs (2026-12-05 final ruling): the host folds the chain to answer
  // /whale/reactions, so this process keeps neither journal nor memory copy —
  // a second store is a second truth, and the toggle decision must never race one.
  const subscribers = new Set()
  const desktopConnections = new Map()
  const desktopPolls = new Map()
  const mobileConnections = new Map()
  const deviceStreams = new Map()
  const deviceRegistry = options.deviceRegistry ?? createDeviceRegistry({ runtimeDir, nowFn: options.nowFn })
  const idempotency = options.idempotency ?? createIdempotencyCache({ nowFn: options.nowFn })
  const now = () => Number(options.nowFn?.() ?? Date.now())
  const desktopConnected = (id) => (desktopConnections.get(id) ?? 0) > 0
    || (desktopPolls.has(id) && now() - desktopPolls.get(id) < 30_000)
  const mobileConnected = () => {
    for (const count of mobileConnections.values()) {
      if (count > 0) return true
    }
    return false
  }
  const isLoopbackAddress = (addr) => {
    const raw = String(addr || '').trim()
    return !raw || raw === '127.0.0.1' || raw === '::1' || raw === '::ffff:127.0.0.1'
  }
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
  let hostReplyCursor = Number(outbox.getCursor?.('host_reply_cursor', 0)) || 0
  let replySync = null
  let presenceSync = null
  let lastPresenceSyncSignature = ''
  let lastBodyCue = null
  const cueResults = new Map()
  const localCardStore = createCardStore(options.cardStorePath || (options.workspace ? join(options.workspace, 'cards', 'cards.jsonl') : ''))
  let currentPresence = {
    personaName: '蓝莓鲸',
    coreState: 'idle',
    busy: false,
    running: false,
    dnd: false,
    activeTasks: 0,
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
        outbox.setCursor?.('host_reply_cursor', 0)
        page = await hyperAgent.readReplies(0)
      }
      for (const entry of page.entries) {
        if (!Number.isSafeInteger(entry.seq) || entry.seq <= hostReplyCursor || typeof entry.id !== 'string'
          || typeof entry.text !== 'string' || !entry.text.trim()) throw new Error('Invalid host reply')
        // Canonical display identity (2026-12-05 ruling): the session-log anchor wins
        // over every other id because it is the only one the history projection can
        // reproduce — live SSE and replayed history must mint the SAME id or reactions
        // and quotes orphan across restarts.
        // COMPAT(remove-by: 1.0.0): entries without a ref (cards, non-log utterances) keep their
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
        outbox.setCursor?.('host_reply_cursor', hostReplyCursor)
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
      const states = [...channels.values()].map((c) => {
        const normId = normalizeChannelId(c.id)
        const state = c.getState ? c.getState() : { status: desktopConnected(c.id) || !c.id.startsWith('desktop:') ? 'online' : 'offline' }
        const focused = typeof state.focused === 'boolean'
          ? state.focused
          : (normId === 'desktop' ? Boolean(p?.focused || p?.activeSurface === 'desktop' || p?.activeSurface === 'web') : undefined)
        const defaultCaps = normId === 'pet'
          ? ['cue', 'cue_status']
          : normId === 'feishu'
            ? ['react', 'reply_to', 'attachments', 'card:structured', 'card:interactive', 'card:update']
            : (normId === 'desktop' || normId === 'mobile')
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
      return states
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
      if (normId === 'pet' && action === 'cue_status') {
        const { id } = resolvedParams
        const receipt = cueResults.get(id)
        if (!receipt) return { ok: false, reason: 'unknown_cue' }
        // Timeout describes missing evidence. A late surface receipt still counts.
        const status = Date.now() >= receipt.deadline ? 'unconfirmed' : receipt.status
        return { ok: true, id, status }
      }
      if (normId === 'pet' && action === 'cue') {
        const { cue: name, category, text, whisper, durationMs, ...rest } = resolvedParams
        const hasExtraParams = Object.keys(rest).length > 0
        const cue = await gateway.dispatchBodyCue({
          cue: name,
          category: category || 'emotion',
          whisper: whisper || text,
          durationMs,
          ...(hasExtraParams ? { params: rest } : {}),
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

    async handleCardAction({ card_id, cardId, action_id, actionId, label, values, summary, clientMsgId } = {}, meta = {}) {
      const id = String(card_id ?? cardId ?? '').trim()
      if (!id) return { ok: false, error: 'missing card_id' }
      const fingerprint = hashPayload({ id, action_id: action_id ?? actionId ?? null, label: label ?? null, values: values ?? null, summary: summary ?? null })
      return idempotency.run(clientMsgId ? `card:${clientMsgId}` : '', async () => {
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
      }, { actorId: meta.actorId || 'local', fingerprint })
    },

    /**
     * Dual-path inbound router:
     * - target.kind === 'worker' -> direct bypass to workerRouter (never wakes HyperAgent)
     * - target.kind === 'hyperagent' -> routed to HyperAgent PersistentAgent, reply sent back via Outbox
     */
    async handleInbound(rawEnvelope, meta = {}) {
      const clientMsgId = typeof rawEnvelope?.clientMsgId === 'string' && rawEnvelope.clientMsgId.trim()
        ? rawEnvelope.clientMsgId.trim()
        : ''
      if (rawEnvelope?.clientMsgId !== undefined && rawEnvelope?.clientMsgId !== null && rawEnvelope?.clientMsgId !== '' && typeof rawEnvelope.clientMsgId !== 'string') {
        throw Object.assign(new Error('Invalid clientMsgId'), { statusCode: 400, code: 'INVALID_CLIENT_MSG_ID' })
      }
      const fingerprint = clientMsgId
        ? hashPayload({
            channelId: rawEnvelope?.channelId ?? null,
            target: rawEnvelope?.target ?? null,
            text: rawEnvelope?.text ?? null,
            content: rawEnvelope?.content ?? null,
            replyTo: rawEnvelope?.replyTo ?? null,
            files: rawEnvelope?.files ?? null,
          })
        : ''
      return idempotency.run(clientMsgId ? `inbound:${clientMsgId}` : '', async () => {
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
      if (!isCardActionReply && parseSlashCommand(inboundText)) {
        const cmdResult = await executeSlashCommand({
          text: inboundText,
          fetchModelAuth: typeof workBridge?.fetchWhale === 'function'
            ? async () => {
                const resp = await workBridge.fetchWhale('/whale/model-auth')
                const json = await resp.json()
                if (!resp.ok || json?.ok === false) throw new Error(json?.error || `HTTP ${resp.status}`)
                return json
              }
            : null,
          selectModel: typeof workBridge?.fetchWhale === 'function'
            ? async ({ provider, model }) => {
                const resp = await workBridge.fetchWhale('/whale/model-auth', {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ action: 'select_model', provider, model }),
                })
                const json = await resp.json()
                if (!resp.ok || json?.ok === false) throw new Error(json?.error || `HTTP ${resp.status}`)
                return json
              }
            : null,
        })
        if (cmdResult.handled) {
          const targetChannel = envelope.channelId || 'desktop'
          await gateway.sendToChannel({ channel: targetChannel, text: cmdResult.replyText, urgency: 'now' }).catch(() => {})
          return {
            routed: 'slash-command',
            command: cmdResult.command,
            envelopeId: envelope.id,
            replyText: cmdResult.replyText,
          }
        }
      }
      let forwardEnvelope = envelope
      if (envelope.replyTo?.envelopeId && !envelope.replyTo.excerpt) {
        // COMPAT(remove-by: 1.0.0): pre-2026-12-05 outbound envelopes were re-namespaced as `host:<id>` at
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
      // COMPAT(remove-by: 1.0.0): unconfirmed messages keep per-boot identity; death condition: the host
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
        ...(clientMsgId ? { clientMsgId } : {}),
        ...(Number.isSafeInteger(reply?.factSeq) ? { factSeq: reply.factSeq } : {}),
        ...(typeof reply?.factEpoch === 'string' ? { factEpoch: reply.factEpoch } : {}),
        reply,
        delivery,
      }
      }, { actorId: meta.actorId || 'local', fingerprint })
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

    registerBodySurface({ surfaceId = 'desktop:pet', capabilities = {}, geometry } = {}) {
      const id = String(surfaceId || 'desktop:pet').trim() || 'desktop:pet'
      const existing = bodySurfaces.get(id)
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
      const nextGeometry = normalizeBodyGeometry(geometry) ?? existing?.geometry ?? null
      const entry = {
        surfaceId: id,
        capabilities: normalized,
        ...(nextGeometry ? { geometry: nextGeometry } : {}),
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
        durationMs: typeof rawCue?.durationMs === 'number' && rawCue.durationMs > 0 ? rawCue.durationMs : 2600,
        ...(rawCue?.params && typeof rawCue.params === 'object' ? { params: rawCue.params } : {}),
        at: new Date().toISOString(),
      }
      lastBodyCue = normalized
      const point = resolvedCue === 'point_at'
      const ttl = normalized.params?.ttl_ms
      const startWindow = Number.isFinite(ttl) ? Math.max(0, ttl) : point ? 2000 : 30000
      // Allow a second for the surface's expiry/cancellation to arrive.
      cueResults.set(normalized.id, { resolvedCue, status: 'pending', deadline: Date.now() + startWindow + 1000 })
      if (cueResults.size > 256) cueResults.delete(cueResults.keys().next().value)
      emitEvent('body_cue', { cue: normalized })
      return normalized
    },

    async handleBodyInteraction(rawEvent = {}) {
      const { operationId, kind, payload, surfaceId = 'desktop:pet', tier = 'agent' } = rawEvent
      if (tier !== 'agent' || !['utterance', 'file_drop'].includes(kind) || operationId === undefined)
        return gateway.routeBodyInteraction(rawEvent)
      if (typeof operationId !== 'string' || !operationId.trim() || operationId.length > 128)
        throw Object.assign(new Error('Invalid operationId'), { statusCode: 400 })

      // Keep text and file paths out of the receipt store. A retry can arrive
      // before submitInput returns, or after the HTTP response was lost.
      const id = JSON.stringify([surfaceId, operationId])
      const fingerprint = createHash('sha256').update(JSON.stringify([kind, payload])).digest('hex')
      const prior = pendingInputs.get(id) ?? confirmedInputs.get(id) ?? outbox.store?.petReceipt(id)
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          throw Object.assign(new Error('operationId reused for different input'), { statusCode: 409 })
        if (prior.promise) return prior.promise
        return { ok: true, handled: 'agent_inbound', inbound: { envelopeId: prior.envelopeId } }
      }
      const promise = Promise.resolve().then(() => gateway.routeBodyInteraction(rawEvent))
      pendingInputs.set(id, { fingerprint, promise })
      try {
        const result = await promise
        if (result.handled === 'agent_inbound') {
          const { envelopeId } = result.inbound
          confirmedInputs.set(id, { fingerprint, envelopeId })
          if (confirmedInputs.size > 1000) confirmedInputs.delete(confirmedInputs.keys().next().value)
          try {
            outbox.store?.recordPetReceipt(id, fingerprint, envelopeId)
          } catch (error) {
            console.error('[gateway] could not persist confirmed Pet receipt', error)
          }
        }
        return result
      } finally {
        pendingInputs.delete(id)
      }
    },

    async routeBodyInteraction(rawEvent) {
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
      if (tier === 'reflex' && kind === 'cue_result' && interaction.surfaceId === 'desktop:pet') {
        const { id, status } = interaction.payload?.ext ?? {}
        const receipt = cueResults.get(id)
        if (receipt && receipt.deadline !== Infinity) {
          // Separate POSTs can arrive out of order. Never regress or reopen a final result.
          const pending = receipt.status === 'pending'
          const point = receipt.resolvedCue === 'point_at'
          const listen = receipt.resolvedCue === 'listen_prone'
          const start = pending && ['started', 'expired'].includes(status)
          const approach = point && status === 'approaching' && receipt.status !== status
          const end = status === 'cancelled' || (listen && status === 'ready') ||
            (point && ['pointed', 'unreachable'].includes(status))
          if (start || approach || end) {
            receipt.status = status
            const awaitingFrame = approach || ((point || listen) && status === 'started')
            receipt.deadline = awaitingFrame ? Date.now() + 60000 : Infinity
          }
        }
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
        const personaName = currentPresence.personaName || '蓝莓鲸'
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
        const surface = String(interaction.surfaceId || 'pet').replace(/^desktop:pet$/, 'pet')
        const summary = kind === 'pet'
          ? wrapSystemReminder({
              from: `channel/${surface}`,
              type: 'touch',
              attrs: { action: 'pet', zone: interaction.zone || 'head', duration_ms: interaction.durationMs || 1500 },
            })
          : wrapSystemReminder({
              from: `channel/${surface}`,
              type: 'touch',
              attrs: { action: 'poke', zone: interaction.zone || 'body', count: interaction.count || 3 },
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

    startServer({ port = 0, host = '127.0.0.1', dataDir = '', runtimeDir: serverRuntimeDir = '', secret = '', webRoot: explicitWebRoot = '', relayUrl: explicitRelayUrl = '', onWhaleImage, onWhaleRecent, feishuSetup, channelRegistry } = {}) {
      const effectiveRuntimeDir = serverRuntimeDir || runtimeDir || (dataDir ? resolveWhaleRuntime({ dataDir }) : '')
      const effectiveWebRoot = resolveDefaultWebRoot(explicitWebRoot || options.webRoot)
      const sseClients = new Set()
      let lanServer = null
      let lanPort = 0
      let relayTunnel = null
      let primaryResolvedPort = port
      const primaryIsWildcard = host === '0.0.0.0' || host === '::'
      const getLocalOrigin = () => `http://${primaryIsWildcard ? '127.0.0.1' : host}:${primaryResolvedPort}`
      relayTunnel = createRelayTunnel({
        deviceRegistry,
        getLocalOrigin,
      })
      const currentLanUrls = (primaryPort) => {
        const activePort = primaryIsWildcard ? primaryPort : lanPort
        if (!activePort) return []
        return listLanIpv4s().map((ip) => `http://${ip}:${activePort}`)
      }
      const ensureLanServer = async (primaryPort) => {
        if (primaryIsWildcard) {
          return { enabled: true, port: primaryPort, urls: currentLanUrls(primaryPort) }
        }
        if (!secret) {
          return { enabled: false, port: 0, urls: [] }
        }
        if (lanServer && lanPort > 0) {
          return { enabled: true, port: lanPort, urls: currentLanUrls(primaryPort) }
        }
        const preferredPort = deviceRegistry.getLanConfig().port || 0
        const tryListen = (targetPort) => new Promise((resolveListen, rejectListen) => {
          const s = createServer(handleHttp)
          s.once('error', rejectListen)
          s.listen(targetPort, '0.0.0.0', () => {
            s.removeListener('error', rejectListen)
            resolveListen(s)
          })
        })
        let startedLan = null
        try {
          startedLan = await tryListen(preferredPort)
        } catch {
          if (preferredPort !== 0) {
            try { startedLan = await tryListen(0) } catch { startedLan = null }
          }
        }
        if (!startedLan) {
          return { enabled: false, port: 0, urls: [] }
        }
        lanServer = startedLan
        const addr = lanServer.address()
        lanPort = typeof addr === 'object' && addr ? addr.port : 0
        deviceRegistry.setLanConfig({ enabled: true, port: lanPort })
        return { enabled: true, port: lanPort, urls: currentLanUrls(primaryPort) }
      }
      const stopLanServer = async () => {
        if (!lanServer) return
        const s = lanServer
        lanServer = null
        lanPort = 0
        deviceRegistry.setLanConfig({ enabled: false })
        await new Promise((done) => {
          s.close(() => done())
          s.closeAllConnections?.()
        })
      }
      const verifyAuth = (req, { ownerOnly = false } = {}) => {
        const resAuth = deviceRegistry.verifyBearerHeader(req.headers.authorization, secret)
        if (!resAuth.ok) return { ok: false }
        if (ownerOnly && resAuth.kind !== 'owner') return { ok: false, forbidden: 'owner_required' }
        return resAuth
      }
      const handleHttp = (req, res) => {
        void (async () => {
          const url = new URL(req.url ?? '/', `http://${host}`)
          const isOptions = req.method === 'OPTIONS'
          const isApiRoute = url.pathname.startsWith('/gateway/') || url.pathname.startsWith('/whale/')
          const isPublicDeviceRoute = (req.method === 'GET' && url.pathname === '/gateway/health')
            || (req.method === 'POST' && url.pathname === '/gateway/devices/pair')
          const callerIsLoopback = isLoopbackAddress(req.socket?.remoteAddress)
          const reqAuth = req.headers.authorization ? verifyAuth(req) : null
          // Fail closed for every non-loopback caller when no secret is configured.
          if (!isOptions && !callerIsLoopback && !secret) {
            sendJson(res, 403, { ok: false, error: 'Work access denied' })
            return
          }
          // Reject invalid/revoked Bearer tokens even on loopback routes so revocation takes immediate effect.
          if (!isOptions && !isPublicDeviceRoute && req.headers.authorization && !reqAuth?.ok) {
            sendJson(res, 403, { ok: false, error: 'Work access denied' })
            return
          }
          // Non-loopback callers must authenticate on every API route except health & pairing redemption.
          if (!isOptions && !isPublicDeviceRoute && isApiRoute && !callerIsLoopback && !reqAuth?.ok) {
            sendJson(res, 403, { ok: false, error: 'Work access denied' })
            return
          }
          // Static web client hosting for mobile/LAN browser access (non-API GET/HEAD).
          if (!isApiRoute && (req.method === 'GET' || req.method === 'HEAD') && effectiveWebRoot) {
            let decodedPath = '/'
            try { decodedPath = decodeURIComponent(url.pathname) } catch { decodedPath = '/' }
            const cleanRel = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '')
            let candidate = resolvePath(effectiveWebRoot, cleanRel)
            const insideRoot = candidate === effectiveWebRoot || candidate.startsWith(effectiveWebRoot + sep)
            if (insideRoot && (!existsSync(candidate) || statSync(candidate).isDirectory())) {
              if (!extname(cleanRel)) candidate = join(effectiveWebRoot, 'index.html')
            }
            if ((candidate === effectiveWebRoot || candidate.startsWith(effectiveWebRoot + sep)) && existsSync(candidate) && statSync(candidate).isFile()) {
              const ext = extname(candidate).toLowerCase()
              const mime = STATIC_MIME[ext] || 'application/octet-stream'
              const cache = ext === '.html' ? 'no-cache' : 'public, max-age=3600'
              serveStreamWithRange(req, res, candidate, mime, cache)
              return
            }
          }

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

          if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname.startsWith('/gateway/file/')) {
            const token = decodeURIComponent(url.pathname.slice('/gateway/file/'.length))
            const entry = /^[0-9a-f-]{36}$/.test(token) ? servedFiles.get(token) : null
            if (!entry) {
              res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
              res.end('not found')
              return
            }
            const ext = extname(entry.path).toLowerCase()
            const mime = entry.mime || STATIC_MIME[ext] || 'application/octet-stream'
            serveStreamWithRange(req, res, entry.path, mime, 'public, max-age=86400, immutable')
            return
          }

          if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname.startsWith('/gateway/feed-media/')) {
            const filename = decodeURIComponent(url.pathname.slice('/gateway/feed-media/'.length))
            const safe = /^[a-zA-Z0-9._-]+$/.test(filename) && !filename.includes('..')
            const mediaPath = safe && options.workspace ? join(options.workspace, 'feed', 'media', filename) : ''
            if (!mediaPath) {
              res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
              res.end('not found')
              return
            }
            const ext = extname(filename).toLowerCase()
            const mime = STATIC_MIME[ext] || 'application/octet-stream'
            serveStreamWithRange(req, res, mediaPath, mime, 'public, max-age=86400, immutable')
            return
          }

          if (req.method === 'OPTIONS') {
            res.writeHead(204, { ...CORS_HEADERS, 'cache-control': 'no-store' })
            res.end()
            return
          }

          if (url.pathname === '/gateway/channels/feishu/setup') {
            if (!secret || !feishuSetup) return sendJson(res, 503, { error: '此 Gateway 不支持网页配置飞书' })
            if (!verifyAuth(req, { ownerOnly: true }).ok) {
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

          if (req.method === 'POST' && url.pathname === '/gateway/devices/pair-ticket') {
            if (secret && !verifyAuth(req, { ownerOnly: true }).ok) {
              return sendJson(res, 403, { ok: false, error: 'Work access denied' })
            }
            const body = await readJsonBody(req, 4 * 1024).catch(() => ({}))
            const lan = options.disableLanAutoStart
              ? { enabled: Boolean(lanServer || primaryIsWildcard), port: primaryIsWildcard ? primaryResolvedPort : lanPort, urls: currentLanUrls(primaryResolvedPort) }
              : await ensureLanServer(primaryResolvedPort)
            const requestedRelayUrl = typeof body?.relayUrl === 'string' && body.relayUrl.trim() ? body.relayUrl.trim() : (explicitRelayUrl || '')
            if (Boolean(options.enableRelayAutoStart || explicitRelayUrl || body?.enableRelay || body?.relayUrl)) {
              relayTunnel.start(requestedRelayUrl ? { url: requestedRelayUrl } : {})
            }
            const relayStatus = relayTunnel.status()
            const ticket = deviceRegistry.issuePairingTicket({
              ttlMs: body?.ttlMs,
              lanUrl: lan.urls[0] || '',
              relayUrl: requestedRelayUrl || relayStatus.url,
            })
            return sendJson(res, 200, {
              ok: true,
              ...ticket,
              lanEnabled: lan.enabled,
              lanPort: lan.port,
              lanUrls: lan.urls,
              relayEnabled: relayStatus.enabled,
              relayConnected: relayStatus.connected,
            })
          }

          if (req.method === 'POST' && url.pathname === '/gateway/devices/pair') {
            const body = await readJsonBody(req, 16 * 1024)
            try {
              if (body?.encrypted && body?.devicePub && body?.iv && body?.ct) {
                const redeemed = await deviceRegistry.redeemEncryptedPairing({
                  devicePub: body.devicePub,
                  iv: body.iv,
                  ct: body.ct,
                  streamId: body.streamId || '',
                  callerKey: String(req.socket?.remoteAddress || 'unknown'),
                })
                relayTunnel.syncDevices()
                return sendJson(res, 200, { ok: true, responseFrame: redeemed.responseFrame })
              }
              const redeemed = deviceRegistry.redeemPairingTicket({
                pairCode: body?.pairCode,
                name: body?.name,
                platform: body?.platform,
                callerKey: String(req.socket?.remoteAddress || 'unknown'),
              })
              return sendJson(res, 200, { ok: true, ...redeemed })
            } catch (err) {
              return sendJson(res, err?.statusCode ?? 403, {
                ok: false,
                code: err?.code || 'PAIR_CODE_INVALID',
                error: err?.message || '配对码无效或已过期',
              })
            }
          }

          if (req.method === 'GET' && url.pathname === '/gateway/devices') {
            if (secret && !verifyAuth(req).ok) {
              return sendJson(res, 403, { ok: false, error: 'Work access denied' })
            }
            const relayStatus = relayTunnel.status()
            return sendJson(res, 200, {
              ok: true,
              brainId: deviceRegistry.getBrainId(),
              brainFingerprint: deviceRegistry.getBrainFingerprint(),
              devices: deviceRegistry.listDevices(),
              lanEnabled: Boolean(lanServer || primaryIsWildcard),
              lanPort: primaryIsWildcard ? primaryResolvedPort : lanPort,
              lanUrls: currentLanUrls(primaryResolvedPort),
              relayEnabled: relayStatus.enabled,
              relayConnected: relayStatus.connected,
              relayUrl: relayStatus.url,
            })
          }

          if (req.method === 'POST' && url.pathname === '/gateway/devices/relay') {
            if (secret && !verifyAuth(req, { ownerOnly: true }).ok) {
              return sendJson(res, 403, { ok: false, error: 'Work access denied' })
            }
            const body = await readJsonBody(req, 4 * 1024).catch(() => ({}))
            const nextStatus = body?.enabled === false
              ? relayTunnel.stop()
              : relayTunnel.start({ url: typeof body?.relayUrl === 'string' && body.relayUrl.trim() ? body.relayUrl.trim() : undefined })
            return sendJson(res, 200, {
              ok: true,
              relayEnabled: nextStatus.enabled,
              relayConnected: nextStatus.connected,
              relayUrl: nextStatus.url,
            })
          }

          if (req.method === 'POST' && url.pathname === '/gateway/devices/lan') {
            if (secret && !verifyAuth(req, { ownerOnly: true }).ok) {
              return sendJson(res, 403, { ok: false, error: 'Work access denied' })
            }
            const body = await readJsonBody(req, 4 * 1024).catch(() => ({}))
            const enabled = Boolean(body?.enabled)
            if (enabled) {
              const lan = await ensureLanServer(primaryResolvedPort)
              return sendJson(res, 200, { ok: true, lanEnabled: lan.enabled, lanPort: lan.port, lanUrls: lan.urls })
            }
            await stopLanServer()
            return sendJson(res, 200, { ok: true, lanEnabled: false, lanPort: 0, lanUrls: [] })
          }

          if (req.method === 'POST' && url.pathname === '/gateway/devices/revoke') {
            if (secret && !verifyAuth(req, { ownerOnly: true }).ok) {
              return sendJson(res, 403, { ok: false, error: 'Work access denied' })
            }
            const body = await readJsonBody(req, 4 * 1024)
            const deviceId = String(body?.deviceId || '').trim()
            if (!deviceId) return sendJson(res, 400, { ok: false, error: 'Missing deviceId' })
            const revoked = deviceRegistry.revokeDevice(deviceId)
            const streams = deviceStreams.get(deviceId)
            if (streams) {
              for (const close of [...streams]) close()
              deviceStreams.delete(deviceId)
            }
            if (revoked) relayTunnel.notifyDeviceRevoked(deviceId)
            return sendJson(res, revoked ? 200 : 404, {
              ok: revoked,
              ...(revoked ? { devices: deviceRegistry.listDevices() } : { error: 'Device not found' }),
            })
          }

          if (await handleAuthenticatedGatewayRoute(req, res, url, {
            secret,
            verifyAuth,
            gateway,
            channelRegistry,
            workBridge,
            readJsonBody,
            sendJson,
            registerServedFile,
            syncHostPresence,
          })) {
            return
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
            if (reqAuth?.kind !== 'device' && effectiveRuntimeDir) {
              const uiInfo = readEndpoint(effectiveRuntimeDir, 'host')
              hostUrl = uiInfo?.url || uiInfo?.origin || null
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
            const petGeometry = bodySurfaces.get('desktop:pet')?.geometry ?? null
            sendJson(res, 200, {
              ok: true,
              channels: gateway.listChannelStates(),
              workers,
              routines,
              skills,
              ...(petGeometry ? { petGeometry } : {}),
              ...(hostUrl ? { hostUrl } : {}),
            })
            return
          }

          const OWNER_ONLY_POST_PATHS = new Set([
            '/gateway/approval/present',
            '/gateway/outbound',
            '/gateway/observe',
            '/gateway/cron',
            '/gateway/events',
            '/gateway/tasks/progress',
            '/gateway/pause',
            '/gateway/card-state',
            '/gateway/presence',
            '/gateway/body/register',
            '/gateway/body/cue',
          ])
          if (req.method === 'POST' && OWNER_ONLY_POST_PATHS.has(url.pathname)) {
            if (reqAuth?.kind === 'device' || (secret && !verifyAuth(req, { ownerOnly: true }).ok)) {
              return sendJson(res, 403, { ok: false, code: 'OWNER_ONLY', error: 'Owner access required' })
            }
          }

          if (secret && req.method === 'POST' && (
            url.pathname.startsWith('/gateway/approval/')
            || url.pathname === '/gateway/inbound'
            || url.pathname === '/gateway/body/interaction'
            || url.pathname === '/gateway/react'
            || url.pathname === '/gateway/actions'
            || url.pathname === '/gateway/card-action'
          )) {
            if (!verifyAuth(req).ok) {
              return sendJson(res, 403, { ok: false, error: 'Work access denied' })
            }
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

          if (req.method === 'POST' && url.pathname === '/gateway/inbound') {
            const body = await readJsonBody(req)
            const result = await gateway.handleInbound(body, { actorId: reqAuth?.actorId || 'local' })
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
              const clientMsgId = typeof body?.clientMsgId === 'string' && body.clientMsgId.trim() ? body.clientMsgId.trim() : ''
              const fingerprint = clientMsgId ? hashPayload({ emoji: body?.emoji ?? null, target: body?.target ?? null, channelId: body?.channelId ?? null }) : ''
              const outcome = await idempotency.run(clientMsgId ? `react:${clientMsgId}` : '', async () => {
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
                return { status: upstream.ok ? 200 : upstream.status, result }
              }, {
                actorId: reqAuth?.actorId || 'local',
                fingerprint,
                isFailure: (o) => o.status >= 400 || o.result?.ok === false,
              })
              sendJson(res, outcome.status, outcome.deduplicated ? { ...outcome.result, deduplicated: true } : outcome.result)
            } catch (err) {
              sendJson(res, Number(err?.statusCode) || 503, { ok: false, error: String(err?.message ?? err) })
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
            const clientMsgId = typeof body?.clientMsgId === 'string' && body.clientMsgId.trim() ? body.clientMsgId.trim() : ''
            const fingerprint = clientMsgId ? hashPayload({ cardId: body?.cardId ?? null, actionId: body?.actionId ?? null, kind: body?.kind ?? null, taskId: body?.taskId ?? null, label: body?.label ?? null, comment: body?.comment ?? null }) : ''
            const result = await idempotency.run(clientMsgId ? `action:${clientMsgId}` : '', () => gateway.submitCardAction(body), {
              actorId: reqAuth?.actorId || 'local',
              fingerprint,
            })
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
            handleGatewayStream(req, res, url, {
              CORS_HEADERS,
              channels,
              bodySurfaces,
              desktopConnections,
              mobileConnections,
              deviceId: reqAuth?.kind === 'device' ? reqAuth.actorId : '',
              deviceStreams,
              sseClients,
              gateway,
              outbox,
            })
            return
          }

          if (req.method === 'POST' && url.pathname === '/gateway/card-action') {
            const body = await readJsonBody(req, 128 * 1024)
            const result = await gateway.handleCardAction(body, { actorId: reqAuth?.actorId || 'local' })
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
            await handleGatewayHistory(res, url, {
              workBridge,
              registerServedFile,
              timeline,
              outbox,
              sendJson,
            })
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
      }
      const server = createServer(handleHttp)

      return new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, host, () => {
          server.removeListener('error', reject)
          const addr = server.address()
          const resolvedPort = typeof addr === 'object' && addr ? addr.port : port
          primaryResolvedPort = resolvedPort
          const origin = `http://${host}:${resolvedPort}`
          if (secret && !primaryIsWildcard && !options.disableLanAutoStart && (deviceRegistry.getLanConfig().enabled || deviceRegistry.listDevices().length > 0)) {
            void ensureLanServer(resolvedPort).catch(() => {})
          }
          if (secret && (explicitRelayUrl || options.enableRelayAutoStart) && (explicitRelayUrl || deviceRegistry.getRelayConfig().enabled || deviceRegistry.getRelaySyncMap() && Object.keys(deviceRegistry.getRelaySyncMap()).length > 0)) {
            relayTunnel.start(explicitRelayUrl ? { url: explicitRelayUrl } : {})
          }
          if (effectiveRuntimeDir) {
            try {
              writeEndpoint(effectiveRuntimeDir, 'gateway', {
                origin,
                url: origin,
                port: resolvedPort,
                ...(secret ? { secret } : {}),
              })
            } catch {
              // Non-fatal if discovery file cannot be written.
            }
          }
          const pollTick = () => {
            void syncHostReplies().catch(() => {})
            void syncHostPresence().catch(() => {})
            void syncTurnFacts().catch(() => {})
          }
          // Prefer push over polling: when Host exposes `GET /whale/events` SSE, react
          // immediately to `outbox` / `turn_fact` / `presence` events and demote the timer
          // to a slow 15s reconciliation safety net.
          let hostStreamConnected = false
          let lastReconcileAt = 0
          const hostStreamAbort = new AbortController()
          if (typeof workBridge?.openEventStream === 'function') {
            void (async () => {
              let backoffMs = 500
              while (!hostStreamAbort.signal.aborted) {
                try {
                  const res = await workBridge.openEventStream(hostStreamAbort.signal)
                  if (!res?.ok || !res.body) throw new Error(`HTTP ${res?.status ?? 0}`)
                  hostStreamConnected = true
                  backoffMs = 500
                  lastReconcileAt = Date.now()
                  pollTick()
                  const reader = res.body.getReader()
                  const decoder = new TextDecoder()
                  let buf = ''
                  while (!hostStreamAbort.signal.aborted) {
                    const { done, value } = await reader.read()
                    if (done) break
                    buf += decoder.decode(value, { stream: true })
                    let idx
                    while ((idx = buf.indexOf('\n\n')) >= 0) {
                      const block = buf.slice(0, idx)
                      buf = buf.slice(idx + 2)
                      const evLine = block.split('\n').find((l) => l.startsWith('event:'))
                      const evName = evLine ? evLine.slice('event:'.length).trim() : ''
                      if (evName === 'outbox') void syncHostReplies().catch(() => {})
                      else if (evName === 'turn_fact') void syncTurnFacts().catch(() => {})
                      else if (evName === 'presence') void syncHostPresence().catch(() => {})
                    }
                  }
                } catch {
                  // Reconnect with bounded backoff; pollTick covers the gap while disconnected.
                } finally {
                  hostStreamConnected = false
                }
                if (hostStreamAbort.signal.aborted) break
                await new Promise((r) => {
                  const t = setTimeout(r, backoffMs)
                  t.unref?.()
                })
                backoffMs = Math.min(backoffMs * 2, 10_000)
              }
            })()
          }
          const replyTimer = setInterval(() => {
            if (hostStreamConnected) {
              if (Date.now() - lastReconcileAt < 15_000) return
              lastReconcileAt = Date.now()
            }
            pollTick()
          }, Math.max(10, options.replyPollMs ?? 1_000))
          replyTimer.unref?.()
          pollTick()
          resolve({
            server,
            host,
            port: resolvedPort,
            url: origin,
            close: async () => {
              hostStreamAbort.abort()
              clearInterval(replyTimer)
              relayTunnel.close()
              await replySync?.catch(() => {})
              await presenceSync?.catch(() => {})
              return new Promise((done) => {
                if (effectiveRuntimeDir) {
                  try {
                    const current = readEndpoint(effectiveRuntimeDir, 'gateway')
                    if (current?.pid === process.pid) removeEndpoint(effectiveRuntimeDir, 'gateway')
                  } catch {
                    // Ignore cleanup errors.
                  }
                }
                for (const closeClient of [...sseClients]) {
                  closeClient()
                }
                const lanToClose = lanServer
                lanServer = null
                lanPort = 0
                const finishPrimary = () => {
                  server.close(() => { void outbox.tail.finally(() => { outbox.close?.(); done() }) })
                  server.closeAllConnections?.()
                }
                if (lanToClose) {
                  lanToClose.close(() => finishPrimary())
                  lanToClose.closeAllConnections?.()
                } else {
                  finishPrimary()
                }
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
  const runtimeDir = flag('--runtime-dir', resolveWhaleRuntime({ dataDir: dataDir || undefined }))
  const secret = flag('--secret', process.env.WHALE_GATEWAY_SECRET || '')
  const webRoot = flag('--web-root', process.env.WHALE_WEB_ROOT || '')
  const relayUrl = flag('--relay-url', process.env.WHALE_RELAY_URL || '')
  const hostOrigin = flag('--host-url', process.env.WHALE_HYPERAGENT_URL || '')
  const hostSecret = flag('--host-secret', process.env.WHALE_HYPERAGENT_SECRET || '')
  const bridge = (dataDir || hostOrigin)
    ? createDiscoveryBridge({ dataDir, runtimeDir, baseUrl: hostOrigin, secret: hostSecret })
    : null
  const gw = createGateway({
    workspace: dataDir,
    runtimeDir,
    enableRelayAutoStart: true,
    ...(webRoot ? { webRoot } : {}),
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
  const channelRegistry = createChannelRegistry({
    runtimeDir,
    dataDir,
    registerChannel: gw.registerChannel,
    unregisterChannel: gw.unregisterChannel,
  })
  await channelRegistry.reconcile().catch(() => {})
  const started = await gw.startServer({
    port,
    host,
    dataDir,
    runtimeDir,
    secret,
    ...(relayUrl ? { relayUrl } : {}),
    feishuSetup,
    channelRegistry,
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
    void Promise.all([started.close(), channelRegistry.stop(), stopFeishu?.(), feishuSetup?.stop()]).finally(() => process.exit(0))
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}
