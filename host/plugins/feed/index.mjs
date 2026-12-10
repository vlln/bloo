// Standalone Cordis plugin: ctx.feed (Slow-loop Asynchronous Feed · M5 §1).
// Stores entries under <DSH_HOME>/feed/ (entries.jsonl + state.json), exposes a narrow
// service contract (`ctx.feed`), and self-registers `/whale/feed*` via `ctx.whaleHttp`.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'

export const name = 'whale-feed'
export const FEED_MEDIA_KINDS = Object.freeze(['image', 'video'])

function normalizeMedia(rawMedia, legacyImage) {
  const list = []
  if (Array.isArray(rawMedia)) {
    for (const item of rawMedia) {
      if (!item || typeof item !== 'object') continue
      const url = String(item.url || '').trim()
      if (!url) continue
      const kind = item.kind === 'video' ? 'video' : 'image'
      const alt = item.alt ? String(item.alt).trim() : ''
      list.push({ kind, url, ...(alt ? { alt } : {}) })
    }
  }
  // COMPAT: pre-0.13 FeedEntry stored a single `image` string instead of `media[]`;
  // remove when v1.0 drops legacy entries.jsonl records.
  if (list.length === 0 && typeof legacyImage === 'string' && legacyImage.trim()) {
    list.push({ kind: 'image', url: legacyImage.trim() })
  }
  return list
}

function hydrateEntry(raw) {
  const media = normalizeMedia(raw.media, raw.image)
  return {
    ...raw,
    ...(media.length > 0 ? { media } : {}),
  }
}

function defaultFeedRoot(config = {}) {
  if (config.rootDir) return resolve(config.rootDir)
  const dshHome = config.dshHome || process.env.DSH_HOME || join(homedir(), '.dsh')
  return resolve(join(dshHome, 'feed'))
}

function atomicWrite(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  writeFileSync(tmp, content, 'utf8')
  renameSync(tmp, filePath)
}

function makeEntryId(ms) {
  return `fd_${ms.toString(36)}_${randomBytes(3).toString('hex')}`
}

function readJsonl(filePath) {
  if (!existsSync(filePath)) return []
  const raw = readFileSync(filePath, 'utf8')
  const out = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed)
      if (parsed && typeof parsed === 'object' && typeof parsed.id === 'string') out.push(parsed)
    } catch {
      // Skip torn trailing line without crashing startup.
    }
  }
  return out
}

function readState(filePath) {
  if (!existsSync(filePath)) return { readCursor: null, updatedAt: null }
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    return {
      readCursor: typeof parsed?.readCursor === 'string' ? parsed.readCursor : null,
      updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : null,
    }
  } catch {
    return { readCursor: null, updatedAt: null }
  }
}

export function createFeedService(options = {}) {
  const rootDir = defaultFeedRoot(options)
  const entriesPath = join(rootDir, 'entries.jsonl')
  const statePath = join(rootDir, 'state.json')
  const prefsPath = join(rootDir, 'preferences.md')
  const now = () => Number(options.now?.() ?? Date.now())
  const onUpdate = typeof options.onUpdate === 'function' ? options.onUpdate : () => {}

  let entries = readJsonl(entriesPath).map(hydrateEntry)
  let state = readState(statePath)

  function visibleEntries() {
    // COMPAT: pre-0.13 learning proposals were stored in entries.jsonl with kind='proposal';
    // filter them out of the Moments feed. Remove when v1.0 drops legacy entries.jsonl records.
    return entries.filter((e) => e.kind !== 'proposal')
  }

  function persistAll() {
    const payload = entries.map((e) => JSON.stringify(e)).join('\n') + (entries.length ? '\n' : '')
    atomicWrite(entriesPath, payload)
  }

  function persistState() {
    atomicWrite(statePath, `${JSON.stringify(state, null, 2)}\n`)
  }

  function computeUnreadCount() {
    const visible = visibleEntries()
    if (!visible.length) return 0
    if (!state.readCursor) return visible.length
    const idx = visible.findIndex((e) => e.id === state.readCursor)
    if (idx < 0) return visible.length
    return Math.max(0, visible.length - 1 - idx)
  }

  function post(input = {}) {
    const body = String(input.body ?? '').trim()
    const media = normalizeMedia(input.media, input.image)
    const card = input.card && typeof input.card === 'object' ? input.card : null
    if (!body && media.length === 0 && !card) {
      throw new Error('Feed entry requires non-empty body, media, or card')
    }
    const author = String(input.author || 'whale').trim() || 'whale'
    const ms = now()
    const entry = {
      id: typeof input.id === 'string' && input.id.trim() ? input.id.trim() : makeEntryId(ms),
      ts: typeof input.ts === 'string' && input.ts.trim() ? input.ts.trim() : new Date(ms).toISOString(),
      author,
      body,
      ...(media.length > 0 ? { media } : {}),
      ...(card ? { card } : {}),
      liked: Boolean(input.liked),
      comments: Array.isArray(input.comments) ? input.comments : [],
    }
    mkdirSync(rootDir, { recursive: true })
    appendFileSync(entriesPath, `${JSON.stringify(entry)}\n`, 'utf8')
    entries.push(entry)
    onUpdate({ type: 'posted', entry, unreadCount: computeUnreadCount() })
    return entry
  }

  function list(opts = {}) {
    const limit = Math.min(100, Math.max(1, Number(opts.limit) || 30))
    const before = opts.before ? String(opts.before).trim() : ''

    // Newest first, excluding legacy proposal rows.
    let desc = [...visibleEntries()].reverse()
    if (before) {
      const at = desc.findIndex((e) => e.id === before)
      desc = at >= 0 ? desc.slice(at + 1) : []
    }
    const page = desc.slice(0, limit)
    const hasMore = desc.length > limit
    const nextCursor = hasMore && page.length > 0 ? page[page.length - 1].id : null
    return {
      entries: page,
      unreadCount: computeUnreadCount(),
      readCursor: state.readCursor,
      nextCursor,
    }
  }

  function get(id) {
    return entries.find((e) => e.id === id) || null
  }

  function markRead(entryId) {
    const visible = visibleEntries()
    const targetId = entryId
      ? String(entryId).trim()
      : visible.length > 0
        ? visible[visible.length - 1].id
        : null
    if (!targetId) {
      return { ok: true, readCursor: state.readCursor, unreadCount: 0 }
    }
    const targetIdx = visible.findIndex((e) => e.id === targetId)
    if (targetIdx < 0) {
      throw new Error(`Feed entry not found: ${targetId}`)
    }
    const currentIdx = state.readCursor ? visible.findIndex((e) => e.id === state.readCursor) : -1
    if (targetIdx > currentIdx) {
      state = { readCursor: targetId, updatedAt: new Date(now()).toISOString() }
      persistState()
      onUpdate({ type: 'read', readCursor: state.readCursor, unreadCount: computeUnreadCount() })
    }
    return { ok: true, readCursor: state.readCursor, unreadCount: computeUnreadCount() }
  }

  function toggleLike(entryId, liked) {
    const entry = entries.find((e) => e.id === entryId)
    if (!entry) throw new Error(`Feed entry not found: ${entryId}`)
    entry.liked = typeof liked === 'boolean' ? liked : !Boolean(entry.liked)
    persistAll()
    onUpdate({
      type: 'liked',
      entry,
      unreadCount: computeUnreadCount(),
      surfaceEvent: {
        surface: 'feed',
        kind: 'reaction',
        reaction: 'like',
        active: entry.liked,
        entryId: entry.id,
        title: entry.title || String(entry.body || '').slice(0, 32),
      },
    })
    return entry
  }

  function addComment(entryId, { author = 'owner', body } = {}) {
    const entry = entries.find((e) => e.id === entryId)
    if (!entry) throw new Error(`Feed entry not found: ${entryId}`)
    const text = String(body ?? '').trim()
    if (!text) throw new Error('Comment body is required')
    const who = author === 'whale' ? 'whale' : 'owner'
    const ms = now()
    const comment = {
      id: `cmt_${ms.toString(36)}_${randomBytes(2).toString('hex')}`,
      ts: new Date(ms).toISOString(),
      author: who,
      body: text,
    }
    if (!Array.isArray(entry.comments)) entry.comments = []
    entry.comments.push(comment)
    persistAll()
    onUpdate({
      type: 'commented',
      entry,
      comment,
      unreadCount: computeUnreadCount(),
      ...(who === 'owner'
        ? {
            surfaceEvent: {
              surface: 'feed',
              kind: 'comment',
              entryId: entry.id,
              title: entry.title || String(entry.body || '').slice(0, 32),
              comment,
            },
          }
        : {}),
    })
    return { entry, comment }
  }

  function recentLiked(limit = 8) {
    return [...visibleEntries()]
      .reverse()
      .filter((e) => Boolean(e.liked))
      .slice(0, limit)
      .map((e) => ({ id: e.id, excerpt: String(e.body || '').slice(0, 140) }))
  }

  function getPreferences() {
    const content = existsSync(prefsPath) ? readFileSync(prefsPath, 'utf8') : ''
    return { content, path: prefsPath }
  }

  function setPreferences(content) {
    const text = String(content ?? '').trim()
    atomicWrite(prefsPath, text ? `${text}\n` : '')
    return { content: text, path: prefsPath }
  }

  return {
    rootDir,
    post,
    list,
    get,
    markRead,
    toggleLike,
    addComment,
    recentLiked,
    getPreferences,
    setPreferences,
    unreadCount: computeUnreadCount,
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  })
  res.end(body)
}

export async function handleFeedHttp(req, res, url, { feed, readBody }) {
  if (!feed) return false
  if (req.method === 'GET' && url.pathname === '/whale/feed') {
    const limit = url.searchParams.get('limit')
    const before = url.searchParams.get('before')
    sendJson(res, 200, { ok: true, ...feed.list({ limit, before }) })
    return true
  }
  if (req.method === 'POST' && url.pathname === '/whale/feed/read') {
    try {
      const body = (await readBody(req)) || {}
      sendJson(res, 200, feed.markRead(body.entryId))
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
    return true
  }
  if (req.method === 'POST' && url.pathname === '/whale/feed/like') {
    try {
      const body = (await readBody(req)) || {}
      const entryId = String(body.entryId || '').trim()
      if (!entryId) {
        sendJson(res, 400, { ok: false, error: 'entryId is required' })
        return true
      }
      const entry = feed.toggleLike(entryId, typeof body.liked === 'boolean' ? body.liked : undefined)
      sendJson(res, 200, { ok: true, entry })
    } catch (err) {
      sendJson(res, 404, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
    return true
  }
  if (req.method === 'POST' && url.pathname === '/whale/feed/comment') {
    try {
      const body = (await readBody(req)) || {}
      const entryId = String(body.entryId || '').trim()
      const text = String(body.body || '').trim()
      if (!entryId || !text) {
        sendJson(res, 400, { ok: false, error: 'entryId and body are required' })
        return true
      }
      const result = feed.addComment(entryId, { author: 'owner', body: text })
      sendJson(res, 200, { ok: true, ...result })
    } catch (err) {
      sendJson(res, 404, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
    return true
  }
  if (req.method === 'GET' && url.pathname === '/whale/feed/preferences') {
    sendJson(res, 200, { ok: true, ...feed.getPreferences() })
    return true
  }
  if (req.method === 'POST' && url.pathname === '/whale/feed/preferences') {
    try {
      const body = (await readBody(req)) || {}
      sendJson(res, 200, { ok: true, ...feed.setPreferences(body.content) })
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
    return true
  }
  return false
}

export function apply(ctx, config = {}) {
  let headSvc = typeof ctx.get === 'function' ? ctx.get('head') : ctx.head
  let controllerSvc = typeof ctx.get === 'function' ? ctx.get('sessionController') : ctx.sessionController

  const dispatchSurfaceEvent = async (ev) => {
    // Active user comments enter HEAD through the exact same `whale:inbound` + pure user
    // prompt pipeline as desktop/pet/feishu; passive likes go via registerContextInjector.
    if (ev?.kind !== 'comment' || !ev.comment?.body) return
    const sessionId = headSvc?.currentSessionId
    if (!sessionId || typeof controllerSvc?.prompt !== 'function') return
    const signal = AbortSignal.timeout(30_000)
    const requestId = `gw-feed:${ev.comment.id}`
    try {
      headSvc?.noteInbound?.(requestId, 'feed', {
        target: `whale://feed/${ev.entryId}`,
        ...(ev.title ? { title: ev.title } : {}),
      })
      if (typeof controllerSvc.resume === 'function') {
        await controllerSvc.resume({ sessionId }, signal).catch(() => {})
      }
      await controllerSvc.prompt(
        {
          sessionId,
          requestId,
          mode: 'queue',
          content: [{ type: 'text', text: ev.comment.body }],
        },
        signal,
      )
    } catch (err) {
      ctx.logger?.warn?.(`[whale-feed] failed to route comment to HEAD: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  if (typeof ctx.on === 'function') {
    ctx.on('whale/surface-event', dispatchSurfaceEvent)
  }

  const service = createFeedService({
    ...config,
    onUpdate: (detail) => {
      try {
        ctx.emit?.('whale/feed-updated', detail)
        if (detail.surfaceEvent) {
          if (typeof ctx.emit === 'function') {
            ctx.emit('whale/surface-event', detail.surfaceEvent)
          } else {
            dispatchSurfaceEvent(detail.surfaceEvent)
          }
        }
      } catch (err) {
        ctx.logger?.warn?.(`[whale-feed] onUpdate error: ${err instanceof Error ? err.message : String(err)}`)
      }
    },
  })
  if (typeof ctx.provide === 'function') ctx.provide('feed', service)
  else ctx.feed = service

  if (typeof ctx.inject === 'function') {
    ctx.inject(['head'], (scoped) => { headSvc = scoped.head; return () => { headSvc = null } })
    ctx.inject(['sessionController'], (scoped) => { controllerSvc = scoped.sessionController; return () => { controllerSvc = null } })
    ctx.inject(['whaleHttp'], (scoped) => scoped.whaleHttp.register(
      (req, res, url, { readBody }) => handleFeedHttp(req, res, url, { feed: service, readBody }),
    ))
    ctx.inject(['debugRegistry'], (scoped) => scoped.debugRegistry.register({
      id: 'feed',
      title: 'Feed',
      order: 50,
      snapshot: () => {
        const list = service.list({ limit: 30 })
        return {
          unreadCount: list.unreadCount,
          readCursor: list.readCursor,
          browser: {
            title: `Feed Entries (${list.entries.length} · ${list.unreadCount} unread)`,
            empty: 'No feed entries yet.',
            items: list.entries.map((e) => ({
              key: e.id,
              label: (e.body || e.card?.title || e.id).slice(0, 48),
              meta: `${e.author} · ${String(e.ts || '').slice(0, 16).replace('T', ' ')}`,
              content: [
                e.body,
                e.media?.length ? `Media: ${e.media.map((m) => `${m.kind}:${m.url}`).join(', ')}` : '',
                e.card ? `Card: ${e.card.title || e.card.card_id}` : '',
              ].filter(Boolean).join('\n\n'),
            })),
          },
        }
      },
      actions: [
        {
          id: 'feed.mark-read',
          label: 'Mark all read',
          run: () => service.markRead(),
        },
      ],
    }))
  }
  return service
}
