export function collectUserInputs(events, sessionId) {
  if (!sessionId) return []
  return events.flatMap(({ type, seq, time, data }) => {
    if (type !== 'user/message' || !['user', 'sdk', 'headless'].includes(data?.source?.kind)) return []
    const text = (data.content ?? []).filter((block) => block.type === 'text').map((block) => block.text).join('\n').trim()
    if (!text || /^(?:\u200b\u200b\[wg\]|<system-reminder|Current runtime context\.|Time sampled)/.test(text)) return []
    return [{ sessionId, seq, at: time, text }]
  })
}

export async function readReviewContext(controller, { sessionId, seq }) {
  const address = { kind: 'session', sessionId }
  const signal = AbortSignal.timeout(7_000)
  const events = new Map()
  let beforeSeq
  for (let i = 0; i < 5; i++) {
    const page = await controller.events({ address, maxMessages: 100, beforeSeq }, signal)
    const batch = (page?.records ?? []).map(({ event }) => event).filter(Boolean)
    for (const event of batch) if (event.seq > seq) events.set(event.seq, event)
    const inputs = () => collectUserInputs([...events.values()].sort((a, b) => a.seq - b.seq), sessionId)
    const oldest = Math.min(...batch.map((event) => event.seq))
    if (oldest <= seq || !page?.hasMore) return { inputs: inputs() }
    if (!batch.length || !(oldest < (beforeSeq ?? Infinity)) || i === 4) return { inputs: inputs(), incomplete: true }
    beforeSeq = oldest
  }
}
