// Standalone Cordis plugin: ctx.feed (Slow-loop Asynchronous Feed · M5 §1).
// Stores entries under <DSH_HOME>/feed/ (entries.jsonl + state.json), exposes a narrow
// service contract (`ctx.feed`), and self-registers `/whale/feed*` via `ctx.whaleHttp`.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { wrapSystemReminder } from '../../protocol/context-injection.mjs'

export const name = 'whale-feed'
export const FEED_KINDS = Object.freeze(['thought', 'dream', 'proposal'])
export const PROPOSAL_STATUSES = Object.freeze(['pending', 'accepted', 'discarded'])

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

  let entries = readJsonl(entriesPath)
  let state = readState(statePath)

  function persistAll() {
    const payload = entries.map((e) => JSON.stringify(e)).join('\n') + (entries.length ? '\n' : '')
    atomicWrite(entriesPath, payload)
  }

  function persistState() {
    atomicWrite(statePath, `${JSON.stringify(state, null, 2)}\n`)
  }

  function computeUnreadCount() {
    if (!entries.length) return 0
    if (!state.readCursor) return entries.length
    const idx = entries.findIndex((e) => e.id === state.readCursor)
    if (idx < 0) return entries.length
    return Math.max(0, entries.length - 1 - idx)
  }

  function post(input = {}) {
    const kind = String(input.kind || '').trim()
    if (!FEED_KINDS.includes(kind)) {
      throw new Error(`Invalid feed kind "${kind}"; expected one of ${FEED_KINDS.join(', ')}`)
    }
    const body = String(input.body ?? '').trim()
    if (!body) throw new Error('Feed entry body is required')
    const author = String(input.author || 'whale').trim() || 'whale'
    const ms = now()
    const entry = {
      id: typeof input.id === 'string' && input.id.trim() ? input.id.trim() : makeEntryId(ms),
      ts: typeof input.ts === 'string' && input.ts.trim() ? input.ts.trim() : new Date(ms).toISOString(),
      author,
      kind,
      ...(input.title ? { title: String(input.title).trim() } : {}),
      body,
      ...(input.image ? { image: String(input.image).trim() } : {}),
      liked: Boolean(input.liked),
      comments: Array.isArray(input.comments) ? input.comments : [],
      refs: Array.isArray(input.refs) ? input.refs.map((r) => String(r).trim()).filter(Boolean) : [],
    }
    if (kind === 'proposal') {
      const p = input.proposal || {}
      if (!p.draftId || !p.targetKind || !p.targetName) {
        throw new Error('Proposal feed entry requires proposal.{draftId, targetKind, targetName}')
      }
      entry.proposal = {
        draftId: String(p.draftId),
        targetKind: String(p.targetKind),
        targetName: String(p.targetName),
        status: PROPOSAL_STATUSES.includes(p.status) ? p.status : 'pending',
        ...(p.resolvedAt ? { resolvedAt: String(p.resolvedAt) } : {}),
        ...(p.appliedPath ? { appliedPath: String(p.appliedPath) } : {}),
      }
    }
    mkdirSync(rootDir, { recursive: true })
    appendFileSync(entriesPath, `${JSON.stringify(entry)}\n`, 'utf8')
    entries.push(entry)
    onUpdate({ type: 'posted', entry, unreadCount: computeUnreadCount() })
    return entry
  }

  function list(opts = {}) {
    const limit = Math.min(100, Math.max(1, Number(opts.limit) || 30))
    const kind = opts.kind ? String(opts.kind).trim() : ''
    const before = opts.before ? String(opts.before).trim() : ''

    let filtered = kind ? entries.filter((e) => e.kind === kind) : entries
    // Newest first
    let desc = [...filtered].reverse()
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
    const targetId = entryId
      ? String(entryId).trim()
      : entries.length > 0
        ? entries[entries.length - 1].id
        : null
    if (!targetId) {
      return { ok: true, readCursor: state.readCursor, unreadCount: 0 }
    }
    const targetIdx = entries.findIndex((e) => e.id === targetId)
    if (targetIdx < 0) {
      throw new Error(`Feed entry not found: ${targetId}`)
    }
    const currentIdx = state.readCursor ? entries.findIndex((e) => e.id === state.readCursor) : -1
    if (targetIdx > currentIdx) {
      state = { readCursor: targetId, updatedAt: new Date(now()).toISOString() }
      persistState()
      onUpdate({ type: 'read', readCursor: state.readCursor, unreadCount: computeUnreadCount() })
    }
    return { ok: true, readCursor: state.readCursor, unreadCount: computeUnreadCount() }
  }

  function updateProposalStatus(entryId, patch = {}) {
    const entry = entries.find((e) => e.id === entryId)
    if (!entry) throw new Error(`Feed entry not found: ${entryId}`)
    if (entry.kind !== 'proposal' || !entry.proposal) {
      throw new Error(`Feed entry "${entryId}" is not a proposal`)
    }
    if (patch.status && !PROPOSAL_STATUSES.includes(patch.status)) {
      throw new Error(`Invalid proposal status: ${patch.status}`)
    }
    entry.proposal = {
      ...entry.proposal,
      ...(patch.status ? { status: patch.status } : {}),
      ...(patch.resolvedAt ? { resolvedAt: String(patch.resolvedAt) } : {}),
      ...(patch.appliedPath ? { appliedPath: String(patch.appliedPath) } : {}),
    }
    persistAll()
    onUpdate({ type: 'proposal', entry, unreadCount: computeUnreadCount() })
    return entry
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
        title: entry.title || '',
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
              title: entry.title || '',
              comment,
            },
          }
        : {}),
    })
    return { entry, comment }
  }

  function recentLiked(limit = 8) {
    return [...entries]
      .reverse()
      .filter((e) => Boolean(e.liked))
      .slice(0, limit)
      .map((e) => ({ id: e.id, kind: e.kind, title: e.title || '', excerpt: String(e.body || '').slice(0, 140) }))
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
    updateProposalStatus,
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

export async function handleFeedHttp(req, res, url, { feed, learning, readBody }) {
  if (!feed) return false
  if (req.method === 'GET' && url.pathname === '/whale/feed') {
    const limit = url.searchParams.get('limit')
    const before = url.searchParams.get('before')
    const kind = url.searchParams.get('kind')
    sendJson(res, 200, { ok: true, ...feed.list({ limit, before, kind }) })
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
  if (req.method === 'POST' && url.pathname === '/whale/feed/proposal') {
    try {
      const body = (await readBody(req)) || {}
      const entryId = String(body.entryId || '').trim()
      const decision = String(body.decision || '').trim()
      if (!entryId) {
        sendJson(res, 400, { ok: false, error: 'entryId is required' })
        return true
      }
      if (decision !== 'accept' && decision !== 'discard') {
        sendJson(res, 400, { ok: false, error: 'decision must be "accept" or "discard"' })
        return true
      }
      const entry = feed.get(entryId)
      if (!entry || entry.kind !== 'proposal' || !entry.proposal) {
        sendJson(res, 404, { ok: false, error: `Proposal entry not found: ${entryId}` })
        return true
      }
      if (!learning) {
        sendJson(res, 503, { ok: false, error: 'Learning service unavailable' })
        return true
      }
      const result = decision === 'accept'
        ? await learning.accept(entry.proposal.draftId)
        : await learning.discard(entry.proposal.draftId)
      const updated = feed.updateProposalStatus(entryId, {
        status: decision === 'accept' ? 'accepted' : 'discarded',
        resolvedAt: result.resolvedAt || new Date().toISOString(),
        ...(result.appliedPath ? { appliedPath: result.appliedPath } : {}),
      })
      sendJson(res, 200, { ok: true, entry: updated, draft: result })
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
    return true
  }
  return false
}

export function formatSurfaceEventReminder(ev) {
  if (!ev || ev.surface !== 'feed' || ev.kind !== 'comment' || !ev.comment?.body) return null
  const lines = [
    `[whale:surface feed comment] 用户在动态「${ev.title || ev.entryId}」（whale://feed/${ev.entryId}）下留言：`,
    ev.comment.body,
    `你可以用 channel_send(channel="feed", reply_to="${ev.entryId}", text="...") 直接在这条动态下回复留言，或用 no_reply() 静默记在心里。`,
  ]
  return wrapSystemReminder({
    kind: 'whale:surface',
    body: lines.join('\n'),
  })
}

export function apply(ctx, config = {}) {
  let headSvc = typeof ctx.get === 'function' ? ctx.get('head') : ctx.head
  let agentsSvc = typeof ctx.get === 'function' ? ctx.get('agents') : ctx.agents
  let controllerSvc = typeof ctx.get === 'function' ? ctx.get('sessionController') : ctx.sessionController

  const dispatchSurfaceEvent = async (ev) => {
    // Only active user comments wake HEAD (via agent.followup with source.kind='whale:surface',
    // never forging a user prompt); passive likes are injected via registerContextInjector.
    if (ev?.kind !== 'comment') return
    const sessionId = headSvc?.currentSessionId
    if (!sessionId) return
    const reminder = formatSurfaceEventReminder(ev)
    if (!reminder) return
    const signal = AbortSignal.timeout(30_000)
    try {
      let agent = agentsSvc?.get?.(sessionId)
      if (!agent && typeof controllerSvc?.resume === 'function') {
        await controllerSvc.resume({ sessionId }, signal).catch(() => {})
        agent = agentsSvc?.get?.(sessionId)
      }
      if (agent && typeof agent.followup === 'function') {
        agent.followup(createUserMessage({
          content: [{ type: 'text', text: reminder }],
          source: { kind: 'whale:surface' },
        }))
        return
      }
      if (typeof controllerSvc?.prompt === 'function') {
        await controllerSvc.prompt(
          {
            sessionId,
            requestId: `feed-cmt-${ev.comment.id}`,
            mode: 'queue',
            content: [{ type: 'text', text: reminder }],
          },
          signal,
        )
      }
    } catch (err) {
      ctx.logger?.warn?.(`[whale-feed] failed to route ${ev.kind} to HEAD: ${err instanceof Error ? err.message : String(err)}`)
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
    let learning = null
    ctx.inject(['head'], (scoped) => { headSvc = scoped.head; return () => { headSvc = null } })
    ctx.inject(['agents'], (scoped) => { agentsSvc = scoped.agents; return () => { agentsSvc = null } })
    ctx.inject(['sessionController'], (scoped) => { controllerSvc = scoped.sessionController; return () => { controllerSvc = null } })
    ctx.inject(['learning'], (scoped) => {
      learning = scoped.learning
      return () => { learning = null }
    })
    ctx.inject(['whaleHttp'], (scoped) => scoped.whaleHttp.register(
      (req, res, url, { readBody }) => handleFeedHttp(req, res, url, { feed: service, learning, readBody }),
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
            empty: 'No feed entries yet. Run Dream or Learning routines to generate real entries.',
            items: list.entries.map((e) => ({
              key: e.id,
              label: `[${e.kind}] ${e.title || e.id}`,
              meta: `${e.author} · ${String(e.ts || '').slice(0, 16).replace('T', ' ')}${e.proposal ? ` · ${e.proposal.status}` : ''}`,
              content: [
                e.title ? `# ${e.title}` : '',
                e.body,
                e.refs?.length ? `\nRefs:\n${e.refs.map((r) => `- ${r}`).join('\n')}` : '',
                e.proposal ? `\nProposal:\n- target: ${e.proposal.targetKind}/${e.proposal.targetName}\n- status: ${e.proposal.status}${e.proposal.appliedPath ? `\n- applied: ${e.proposal.appliedPath}` : ''}` : '',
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
