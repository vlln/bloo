// Standalone Cordis plugin: the 「文件」 source for what the owner sent her (attachments).
// A projection of HEAD's session chain, not a list kept anywhere: one entry each time he sent a
// file, with its name then, the channel and the message it came with - as in a chat app's file
// list. DSH stores content once (by sha256); two sends of one file share the read-only copy.
import { readSessionLog } from '../../lib/session-read.mjs'
import { messageAttachments } from '../../lib/session-text.mjs'
import { fileEntry, readPreview } from '../../lib/file-preview.mjs'

export const name = 'whale-attachment-library'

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

export function createAttachmentSource({ readChain, hostPath }) {
  const collect = async () => projectAttachments(await readChain(), hostPath)
  const entry = (a) => fileEntry(a.id, a.path, { title: a.name, origin: 'received', addedAt: a.at })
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
      const found = (await collect()).find((a) => a.id === id)
      if (!found) throw fail(404, `No attachment "${id}"`)
      const { at, channel, ref } = found
      return { ...entry(found), ...readPreview(found.path), origins: [{ at, ...(channel ? { channel } : {}), ref }] }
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
  const readChain = async () => {
    if (!head || !controller) return []
    const snap = head.snapshot?.() ?? {}
    const ids = [...new Set([...(snap.chain ?? []).map((e) => e.sessionId), snap.currentSessionId].filter(Boolean))].reverse()
    const sessions = []
    for (const sessionId of ids) {
      try {
        sessions.push({ sessionId, events: (await readSessionLog(controller, sessionId)).events })
      } catch (err) {
        console.warn(`[whale-girl] attachments: session ${sessionId} not readable: ${err?.message ?? err}`)
      }
    }
    return sessions
  }
  const hostPath = (kind, ref) => (kind === 'image' ? attachments?.imageHostPath?.(ref) : attachments?.fileHostPath?.(ref))
  if (typeof ctx.inject === 'function') {
    ctx.inject(['head'], (s) => { head = s.head; return () => { head = null } })
    ctx.inject(['sessionController'], (s) => { controller = s.sessionController; return () => { controller = null } })
    ctx.inject(['attachments'], (s) => { attachments = s.attachments; return () => { attachments = null } })
    ctx.inject(['librarySources'], (s) => s.librarySources.register(createAttachmentSource({ readChain, hostPath })))
  }
}
