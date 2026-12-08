// HEAD's session chain as log events, oldest session first: the one place projections over
// her conversation (attachments, deliveries) read it from.
import { readSessionLog } from './session-read.mjs'

/** Oldest-first session ids in HEAD's chain, plus the active currentSessionId. */
export function headChainIds(head) {
  if (!head) return { ids: [], currentSessionId: null }
  const snap = head.snapshot?.() ?? {}
  const currentSessionId = snap.currentSessionId || null
  const ids = [...new Set([...(snap.chain ?? []).map((e) => e.sessionId), currentSessionId].filter(Boolean))].reverse()
  return { ids, currentSessionId }
}

/** @returns {Promise<Array<{ sessionId: string, events: any[] }>>} unreadable sessions are skipped with a warning. */
export async function readHeadChain(head, controller) {
  if (!head || !controller) return []
  const { ids } = headChainIds(head)
  const sessions = []
  for (const sessionId of ids) {
    try {
      sessions.push({ sessionId, events: (await readSessionLog(controller, sessionId)).events })
    } catch (err) {
      console.warn(`[whale-girl] session ${sessionId} not readable: ${err?.message ?? err}`)
    }
  }
  return sessions
}

/**
 * Where an artifact was delivered in the conversation: the tool result that returned it
 * (the 「已交付」 message the history projects from it). Null when not in the chain.
 */
export function findDelivery(sessions, artifactId) {
  for (const { sessionId, events } of sessions) {
    for (const event of events ?? []) {
      if (event?.type !== 'tool/result') continue
      const raw = event?.data?.message?.content
      const text = typeof raw === 'string' ? raw : Array.isArray(raw) ? raw.map((p) => p?.text || '').join('') : ''
      if (!text.includes(artifactId)) continue
      try {
        if (JSON.parse(text)?.artifact_id === artifactId) return { sessionId, seq: event.seq }
      } catch {
        // Not a JSON tool result; keep looking.
      }
    }
  }
  return null
}
