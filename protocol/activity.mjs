export const MAX_ACTIVITY_ENTRIES = 200
export const activityId = (id) => typeof id === 'string' && /^[\w-]{1,160}$/.test(id)
const short = (value, limit = 2_000) => (typeof value === 'string' ? value : JSON.stringify(value) ?? '').slice(0, limit)
export const activityText = (value) => typeof value === 'string' ? value
  : Array.isArray(value) ? value.filter((part) => part?.type === 'text').map((part) => part.text ?? '').join('\n') : ''

export function cliActivity(parsed, raw) {
  if (!parsed) return [{ kind: 'stdout', text: String(raw) }]
  const content = parsed.message?.content ?? parsed.content
  if (Array.isArray(content)) return content.flatMap((part) => {
    if (part.type === 'text') return [{ kind: 'assistant', text: part.text }]
    if (part.type === 'tool_use') return [{ kind: 'tool_call', name: part.name, text: short(part.input) }]
    if (part.type === 'tool_result') return [{ kind: 'tool_result', text: activityText(part.content) }]
    return []
  })
  const item = parsed.item
  if (item?.type === 'agent_message') return [{ kind: 'assistant', text: item.text, key: item.id }]
  if (item?.type === 'command_execution') return [
    { kind: 'tool_call', name: 'shell', text: item.command, key: item.id ? `call:${item.id}` : undefined },
    ...(item.aggregated_output ? [{ kind: 'stdout', text: item.aggregated_output, key: item.id ? `output:${item.id}` : undefined }] : []),
  ]
  return []
}

export function appendActivity(work, events) {
  const log = work.activity ??= { seq: 0, entries: [], seen: [], durableSeq: -1 }
  for (const event of events) {
    if (event.type === 'worker/activity_error') { log.error = 'stream_unavailable'; continue }
    if (event.type === 'worker/activity_ready') { log.error = null; continue }
    const sourceId = event.activity?.sourceId ?? (Number.isSafeInteger(event.seq) ? `event:${event.seq}` : null)
    const sourceSeq = event.sourceSeq ?? event.seq
    if (sourceId && log.seen.includes(sourceId)) continue
    if (Number.isSafeInteger(sourceSeq) && sourceSeq <= log.durableSeq) continue
    if (event.type === 'worker/turn_completed') {
      if (event.text) work.lastOutput = String(event.text).slice(-16_000)
      work.lastOutcome = event.outcome ?? (event.final === false ? 'error' : 'completed')
      work.lastStopReason = short(event.reason ?? work.lastOutcome, 200)
    }
    let entry = event.activity
    if (!entry && event.type === 'worker/progress' && event.summary) entry = { kind: 'step', text: event.summary }
    if (!entry && event.type === 'worker/started') entry = { kind: 'status', text: 'started' }
    if (!entry && event.type === 'worker/turn_completed') entry = { kind: event.text ? 'assistant' : 'status', text: event.text || event.reason || event.outcome || 'completed' }
    if (!entry && ['worker/interrupted', 'worker/blocked'].includes(event.type)) entry = { kind: 'status', text: event.prompt || event.reason || event.type }
    if ((event.kind ?? event.type)?.replace(/^worker\//, '') === 'screen_frame' && typeof event.path === 'string') {
      work.artifactRefs ??= []
      if (!work.artifactRefs.some((ref) => ref.path === event.path)) work.artifactRefs.push({ path: short(event.path, 1_000), label: 'Screenshot' })
    }
    if (entry && ['step', 'tool_call', 'tool_result', 'stdout', 'assistant', 'status'].includes(entry.kind)) {
      const previous = entry.key ? log.entries.find((item) => item.key === entry.key)
        : ['assistant', 'tool_call'].includes(entry.kind) && Number.isInteger(event.turn)
          ? log.entries.findLast((item) => item.key && item.kind === entry.kind && item.turn === event.turn
            && (event.step === undefined || item.step === event.step) && (!entry.name || !item.name || entry.name === item.name)
            && item.text === short(entry.text ?? '')) : null
      if (!previous?.final || !entry.streaming) {
        if (previous) log.entries = log.entries.filter((item) => item !== previous)
        const text = short(entry.append && previous ? previous.text + entry.text : entry.text ?? '')
        const key = entry.key ?? previous?.key
        const name = entry.name ?? previous?.name
        log.entries.push({ seq: ++log.seq, at: event.at ?? new Date().toISOString(), kind: entry.kind, text,
          ...(name ? { name: short(name, 100) } : {}), ...(key ? { key: short(key, 200) } : {}),
          ...(Number.isInteger(event.turn) ? { turn: event.turn } : {}),
          ...(Number.isInteger(event.step ?? previous?.step) ? { step: event.step ?? previous.step } : {}),
          ...(entry.final || previous?.final || event.type === 'worker/turn_completed' ? { final: true } : {}) })
        log.entries = log.entries.slice(-MAX_ACTIVITY_ENTRIES)
        log.error = null
      }
    }
    if (sourceId) log.seen = [...log.seen, sourceId].slice(-400)
    if (Number.isSafeInteger(sourceSeq)) log.durableSeq = sourceSeq
  }
}

export function activityPage(work, task, after = 0, supported = false) {
  const log = work.activity ?? { seq: 0, entries: [] }
  const turns = work.pending ?? []
  const last = [...turns].reverse().find((turn) => turn.text)
  const refs = [...(work.artifactRefs ?? []), ...(task.artifactRefs ?? []), ...(work.artifacts ?? []).map((path) => ({ path }))]
  const artifacts = refs.filter((ref, index) => ref.path && refs.findIndex((other) => other.path === ref.path) === index)
    .slice(-50).map(({ path, label, evidence }) => ({ path, ...(label ? { label } : {}), ...(evidence ? { evidence } : {}) }))
  return { runId: work.id, running: work.active !== false && work.running === true, supported,
    after: log.seq, reset: after > log.seq || (after > 0 && after < (log.entries[0]?.seq ?? 0) - 1),
    entries: log.entries.filter((entry) => after > log.seq || entry.seq > after), error: log.error ?? null,
    fallback: { text: last?.text ?? work.lastOutput ?? work.handoffSummary ?? task.handoffSummary ?? '', artifacts,
      outcome: work.lastOutcome ?? last?.outcome ?? null, reason: work.lastStopReason ?? null } }
}
