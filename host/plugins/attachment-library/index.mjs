// Standalone Cordis plugin: the 「文件」 source for what the owner sent her (attachments).
// A projection of HEAD's session chain, not a list kept anywhere: one entry each time he sent a
// file, with its name then, the channel and the message it came with - as in a chat app's file
// list. DSH stores content once (by sha256); two sends of one file share the read-only copy.
import { headChainIds, readHeadChain } from '../../lib/head-chain.mjs'
import { readSessionLog } from '../../lib/session-read.mjs'
import { messageAttachments } from '../../lib/session-text.mjs'
import { fileEntry, imageMime, readPreview } from '../../lib/file-preview.mjs'

export const name = 'whale-attachment-library'
export const manifestMeta = { internal: true }

const fail = (status, message) => Object.assign(new Error(message), { status })
const iso = (time) => (Number(time) > 0 ? new Date(Number(time)).toISOString() : null)

/**
 * Every attachment he sent in the given sessions (oldest session first, log order), newest first.
 * The id names that send: `<sessionId>~<seq>~<index in the message>`. `hostPath(kind, ref)`
 * resolves DSH's read-only copy; a reference it cannot resolve is skipped with a warning.
 */
export function projectAttachments(sessions, hostPath, warn = (m) => console.warn(m)) {
  const sends = []
  for (const { sessionId, events } of sessions) {
    let channel = null
    for (const event of events ?? []) {
      if (event?.type !== 'user/message') continue
      const source = event?.data?.source
      if (source?.kind === 'whale:inbound') {
        channel = source.channel || null
        continue
      }
      if (source?.kind && source.kind !== 'user') continue
      messageAttachments(event).forEach((att, index) => {
        let path
        try {
          path = hostPath(att.kind, att.ref)
        } catch (err) {
          warn(`[whale-girl] attachment ${att.ref.attachmentId} not resolvable: ${err?.message ?? err}`)
        }
        if (!path) return
        sends.push({
          id: `${sessionId}~${event.seq}~${index}`,
          name: att.name,
          ...(typeof att.ref.mediaType === 'string' ? { mime: att.ref.mediaType } : {}),
          path,
          at: iso(event.time),
          ...(channel ? { channel } : {}),
          ref: { sessionId, seq: event.seq },
        })
      })
      channel = null
    }
  }
  return sends.reverse()
}

export function createAttachmentSource({ readChain, getChainIds, readSession, hostPath }) {
  // Archived (rotated) sessions are immutable: cache their projected sends by sessionId so
  // repeated list() calls only re-read the active HEAD session, and populate `byId` so
  // thumbnail locate(id) / detail read(id) avoid N+1 full-chain disk scans.
  const archivedCache = new Map()
  const byId = new Map()
  let inflight = null

  const projectOne = (sessionId, events) => projectAttachments([{ sessionId, events }], hostPath).reverse()

  const collectFresh = async () => {
    let sends
    if (typeof getChainIds === 'function' && typeof readSession === 'function') {
      const { ids, currentSessionId } = getChainIds()
      const ordered = []
      for (const sessionId of ids) {
        if (sessionId !== currentSessionId && archivedCache.has(sessionId)) {
          ordered.push(...archivedCache.get(sessionId))
          continue
        }
        try {
          const events = await readSession(sessionId)
          const projected = projectOne(sessionId, events)
          if (sessionId !== currentSessionId) archivedCache.set(sessionId, projected)
          ordered.push(...projected)
        } catch (err) {
          console.warn(`[whale-girl] session ${sessionId} not readable: ${err?.message ?? err}`)
        }
      }
      sends = ordered.reverse()
    } else {
      sends = projectAttachments(await readChain(), hostPath)
    }
    for (const item of sends) byId.set(item.id, item)
    return sends
  }

  const collect = () => {
    if (!inflight) {
      inflight = collectFresh().finally(() => { inflight = null })
    }
    return inflight
  }

  const hint = (a) => ({ name: a.name, ...(a.mime ? { mime: a.mime } : {}) })
  const entry = (a) => fileEntry(a.id, a.path, { title: a.name, origin: 'received', addedAt: a.at }, hint(a))
  const find = async (id) => {
    const cached = byId.get(id)
    if (cached) return cached
    const sep = String(id).indexOf('~')
    if (sep > 0 && typeof readSession === 'function') {
      const sessionId = id.slice(0, sep)
      try {
        const events = await readSession(sessionId)
        for (const item of projectOne(sessionId, events)) byId.set(item.id, item)
        const hit = byId.get(id)
        if (hit) return hit
      } catch {
        // Fall through to 404.
      }
      throw fail(404, `No attachment "${id}"`)
    }
    const found = (await collect()).find((a) => a.id === id)
    if (!found) throw fail(404, `No attachment "${id}"`)
    return found
  }
  return {
    id: 'attachments',
    title: 'attachments',
    section: 'files',
    async list() {
      return (await collect()).flatMap((a) => {
        try {
          return [entry(a)]
        } catch {
          return []
        }
      })
    },
    async read(id) {
      const found = await find(id)
      const { at, channel, ref } = found
      return { ...entry(found), ...readPreview(found.path, hint(found)), origins: [{ at, ...(channel ? { channel } : {}), ref }] }
    },
    /** The copy to serve for a thumbnail, with the media type the store verified. */
    async locate(id) {
      const found = await find(id)
      return { absPath: found.path, mime: imageMime(found.path, hint(found)) }
    },
    async search(query) {
      const want = String(query || '').trim().toLowerCase()
      if (!want) return []
      return (await collect()).filter((a) => a.name.toLowerCase().includes(want)).slice(0, 20).map(entry)
    },
  }
}

export function apply(ctx) {
  let head = null
  let controller = null
  let attachments = null
  const readChain = () => readHeadChain(head, controller)
  const getChainIds = () => headChainIds(head)
  const readSession = async (sessionId) => (controller ? (await readSessionLog(controller, sessionId)).events : [])
  const hostPath = (kind, ref) => (kind === 'image' ? attachments?.imageHostPath?.(ref) : attachments?.fileHostPath?.(ref))
  if (typeof ctx.inject === 'function') {
    ctx.inject(['head'], (s) => { head = s.head; return () => { head = null } })
    ctx.inject(['sessionController'], (s) => { controller = s.sessionController; return () => { controller = null } })
    ctx.inject(['attachments'], (s) => { attachments = s.attachments; return () => { attachments = null } })
    ctx.inject(['librarySources'], (s) => s.librarySources.register(createAttachmentSource({ readChain, getChainIds, readSession, hostPath })))
  }
}
