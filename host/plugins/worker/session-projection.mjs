// A Worker as its DSH session tells it. The session log is the truth; the runtime's
// in-memory records are only a cache of it, rebuilt from here after a host restart.

export const WORKER_SESSION_PREFIX = 'whale-worker-'

// Assistant messages carry `data.message.content`; user messages carry `data.content`.
const textOf = (event) => {
  const content = event?.data?.message?.content ?? event?.data?.content
  if (!Array.isArray(content)) return ''
  return content
    .filter((p) => p?.type === 'text' && typeof p.text === 'string')
    .map((p) => p.text)
    .join('\n')
    .trim()
}
// DSH records its own injected context as user messages too; only `source.kind === 'user'` is the task.
const isTask = (event) => event?.type === 'user/message' && (!event?.data?.source?.kind || event.data.source.kind === 'user')
const iso = (time) => (Number.isFinite(Number(time)) && Number(time) > 0 ? new Date(Number(time)).toISOString() : null)

/** `whale-worker-<stamp>-<suffix>` → `wrk_<suffix>`, the id the runtime hands out. */
export function workerIdFromSession(sessionId) {
  const sid = String(sessionId || '')
  if (!sid.startsWith(WORKER_SESSION_PREFIX)) return ''
  const suffix = sid.split('-').pop()
  return suffix ? `wrk_${suffix}` : ''
}

/** DSH's `turn/end` reason, as a Worker status. */
export function workerStatusFromReason(kind) {
  if (!kind || kind === 'completed') return 'done'
  if (kind === 'interrupted' || kind === 'aborted' || kind === 'cancelled') return 'interrupted'
  return 'failed'
}

/**
 * Rebuild a runtime record from a Worker session log. A turn that started and never
 * ended, in a session no live agent owns, was cut off by a host restart: `interrupted`.
 */
export function workerRecordFromSession(sessionId, events = [], { running = false } = {}) {
  const workerId = workerIdFromSession(sessionId)
  if (!workerId) return null
  let prompt = ''
  let result = ''
  let lastStart = -1
  let lastEnd = null
  events.forEach((event, i) => {
    if (isTask(event) && !prompt) prompt = textOf(event)
    if (event?.type === 'assistant/message') result = textOf(event) || result
    if (event?.type === 'turn/start') lastStart = i
    if (event?.type === 'turn/end' || event?.type === 'turn/error') lastEnd = { i, event }
  })
  const open = lastStart >= 0 && (!lastEnd || lastEnd.i < lastStart)
  let status
  if (running) status = 'running'
  else if (open || !lastEnd) status = 'interrupted'
  else if (lastEnd.event.type === 'turn/error') status = 'failed'
  else status = workerStatusFromReason(lastEnd.event?.data?.reason?.kind)
  return {
    worker_id: workerId,
    id: workerId,
    sessionId,
    driver: 'local',
    owner: { kind: 'head' },
    status,
    running: status === 'running',
    seen_status: 'seen',
    created_at: iso(events[0]?.time),
    completed_at: status === 'running' ? null : iso((lastEnd?.event ?? events.at(-1))?.time),
    prompt,
    prompt_preview: prompt.replace(/\s+/g, ' ').slice(0, 120),
    result_preview: result ? result.slice(0, 500) : null,
  }
}

const MAX_TRANSCRIPT = 200
const clip = (text, limit) => (text.length > limit ? `${text.slice(0, limit)}…` : text)

/** What the Worker did, read-only: the task it was given, its words and the tools it called. */
export function workerTranscript(events = []) {
  const out = []
  for (const event of events) {
    const at = iso(event?.time)
    if (isTask(event)) {
      const text = textOf(event)
      if (text) out.push({ kind: 'task', text: clip(text, 8_000), at })
    } else if (event?.type === 'assistant/message') {
      const text = textOf(event)
      if (text) out.push({ kind: 'assistant', text: clip(text, 8_000), at })
    } else if (event?.type === 'tool/call') {
      const name = String(event?.data?.name || '').trim()
      if (name) out.push({ kind: 'tool', name, at })
    } else if (event?.type === 'turn/end' || event?.type === 'turn/error') {
      const kind = event.type === 'turn/error' ? 'error' : String(event?.data?.reason?.kind || 'completed')
      out.push({ kind: 'end', reason: kind, at })
    }
  }
  return out.slice(-MAX_TRANSCRIPT)
}
