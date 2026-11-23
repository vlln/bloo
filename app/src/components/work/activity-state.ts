export interface ActivityEntry {
  seq: number
  at: string | number
  kind: 'step' | 'tool_call' | 'tool_result' | 'stdout' | 'assistant' | 'status'
  text: string
  name?: string
  key?: string
}

export interface ActivityPage {
  runId: string
  running: boolean
  supported: boolean
  after: number
  reset: boolean
  entries: ActivityEntry[]
  error: string | null
  fallback: {
    text: string
    entryKey?: string
    outcome: string | null
    reason?: string | null
    artifacts: Array<{ path: string; label?: string; evidence?: {
      kind: string; files?: number; added?: number; removed?: number; passed?: number; failed?: number; skipped?: number
    } }>
  }
}

export function mergeActivity(previous: ActivityPage | null, next: ActivityPage): ActivityPage {
  const entries = next.reset || previous?.runId !== next.runId ? [] : [...(previous?.entries ?? [])]
  for (const entry of next.entries) {
    const index = entries.findIndex((old) => old.seq === entry.seq || (entry.key && old.key === entry.key))
    if (index !== -1) entries.splice(index, 1)
    entries.push(entry)
  }
  return { ...next, entries: entries.slice(-200) }
}

export function selectActivity(page: ActivityPage | null, error = false) {
  const stale = error || Boolean(page?.error)
  if (!page) return { state: 'nothing', reason: error ? 'unavailable' : 'loading', stale } as const
  if (page.running) return { state: 'live', reason: page.entries.length ? null : page.supported ? 'awaiting' : 'unsupported', stale } as const
  if (page.fallback.text || page.fallback.artifacts.length || page.entries.length) return { state: 'stopped-with-artifacts', reason: null, stale } as const
  return { state: 'nothing', reason: page.supported ? 'empty' : 'unsupported', stale } as const
}

export function selectActivityTail(page: ActivityPage | null): ActivityEntry[] {
  if (!page) return []
  if (page.running || !page.fallback.text) return page.entries
  const { text, entryKey } = page.fallback
  return page.entries.filter((entry) => entry.kind !== 'assistant'
    || (entryKey ? entry.key !== entryKey : entry.text !== text))
}
