// A Worker as its DSH session tells it. The session log is the truth; the runtime's
// in-memory records are only a cache of it, rebuilt from here after a host restart.

export const WORKER_SESSION_PREFIX = 'whale-worker-'
/** A preset whose id starts with this is a Worker type (docs/3-architecture/hyperagent-runtime.md §2.2). */
export const WORKER_TYPE_PREFIX = 'worker-'
export const DEFAULT_WORKER_TYPE = 'worker-general'

/** Worker types among the registry's presets, in their declared order; broken ones are left out. */
export function workerTypes(presets = []) {
  return presets
    .filter((p) => typeof p?.id === 'string' && p.id.startsWith(WORKER_TYPE_PREFIX) && !p.broken)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map((p) => ({ id: p.id, name: p.name || p.id, description: p.description || '' }))
}

/**
 * The type she asked for: an exact id, the id without its `worker-` prefix, or a unique
 * prefix of either. Omitted means the default. Unknown or ambiguous names the choices.
 */
export function resolveWorkerType(raw, types) {
  const want = String(raw || '').trim().toLowerCase()
  const listed = () => types.map((t) => `${t.id} (${t.name})`).join(', ') || '(none installed)'
  if (!want) {
    const fallback = types.find((t) => t.id === DEFAULT_WORKER_TYPE) ?? types[0]
    if (!fallback) throw new Error('No Worker type is installed.')
    return fallback
  }
  const exact = types.find((t) => t.id === want || t.id === `${WORKER_TYPE_PREFIX}${want}`)
  if (exact) return exact
  const matches = types.filter((t) => t.id.startsWith(want) || t.id.startsWith(`${WORKER_TYPE_PREFIX}${want}`))
  if (matches.length === 1) return matches[0]
  throw new Error(`${matches.length ? 'Ambiguous' : 'Unknown'} Worker type "${raw}". Available: ${listed()}`)
}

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

const WORKER_TITLE_PREFIX_RE = /^(?:定时|主动|目标|对话)\s*·\s*/

/** Strip the DSH session list owner prefix (`对话 · 早报采集` -> `早报采集`). */
function stripWorkerTitlePrefix(raw) {
  const s = String(raw || '').replace(/\s+/g, ' ').trim()
  if (!s) return ''
  return s.replace(WORKER_TITLE_PREFIX_RE, '').trim()
}

/**
 * Rebuild a runtime record from a Worker session log. A turn that started and never
 * ended, in a session no live agent owns, was cut off by a host restart: `interrupted`.
 */
export function workerRecordFromSession(sessionId, events = [], { running = false, type = '', typeName = '', title = '' } = {}) {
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
  const cleanTitle = stripWorkerTitlePrefix(title).slice(0, 60)
  return {
    worker_id: workerId,
    id: workerId,
    sessionId,
    driver: 'local',
    type,
    type_name: typeName || type || '',
    owner: { kind: 'head' },
    status,
    running: status === 'running',
    seen_status: 'seen',
    created_at: iso(events[0]?.time),
    completed_at: status === 'running' ? null : iso((lastEnd?.event ?? events.at(-1))?.time),
    ...(cleanTitle ? { title: cleanTitle } : {}),
    prompt,
    prompt_preview: cleanTitle || prompt.replace(/\s+/g, ' ').slice(0, 120),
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
