// Standalone Cordis plugin: the 「文件」 source for what the owner sent her (attachments).
// A projection of HEAD's session chain, not a list kept anywhere: each attachment cited in his
// messages, once per content (DSH stores by sha256), with every time it was received, the
// channel it came through and the message it came with. Copies are DSH's read-only ones.
import { readSessionLog } from '../../lib/session-read.mjs'
import { messageAttachments } from '../../lib/session-text.mjs'
import { fileEntry, readPreview } from '../../lib/file-preview.mjs'

export const name = 'whale-attachment-library'

const fail = (status, message) => Object.assign(new Error(message), { status })
const iso = (time) => (Number(time) > 0 ? new Date(Number(time)).toISOString() : null)

/**
 * Attachments received in the given sessions (oldest session first, log order).
 * `hostPath(kind, ref)` resolves DSH's read-only copy; a reference it cannot resolve is skipped.
 */
export function projectAttachments(sessions, hostPath, warn = (m) => console.warn(m)) {
  const byId = new Map()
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
      for (const att of messageAttachments(event)) {
        const id = String(att.ref.attachmentId)
        let path
        try {
          path = hostPath(att.kind, att.ref)
        } catch (err) {
          warn(`[whale-girl] attachment ${id} not resolvable: ${err?.message ?? err}`)
        }
        if (!path) continue
        const origin = { at: iso(event.time), ...(channel ? { channel } : {}), ref: { sessionId, seq: event.seq } }
        const known = byId.get(id)
        if (known) known.origins.push(origin)
        else byId.set(id, { id, name: att.name, path, origins: [origin] })
      }
      channel = null
    }
  }
  return [...byId.values()]
    .map((a) => ({ ...a, lastAt: a.origins.map((o) => o.at).filter(Boolean).sort().at(-1) ?? null }))
    .sort((a, b) => String(b.lastAt).localeCompare(String(a.lastAt)))
}

export function createAttachmentSource({ readChain, hostPath }) {
  const collect = async () => projectAttachments(await readChain(), hostPath)
  const entry = (a) => fileEntry(a.id, a.path, { title: a.name, origin: 'received', addedAt: a.lastAt, received: a.origins.length })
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
      return { ...entry(found), ...readPreview(found.path), origins: found.origins }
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
