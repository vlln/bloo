import * as React from 'react'
import {
  fetchArtifacts,
  fetchGoals,
  fetchLibrarySources,
  fetchMemoryCqrs,
  type ArtifactRecord,
  type GatewayStatusSnapshot,
  type GoalItem,
  type LibrarySearchHit,
  type LibrarySource,
  type MemoryCqrsSnapshot,
} from '@/lib/gateway'
import { formatWhaleUri } from '@/lib/whale-nav'
import type { MentionRef } from './PromptComposer'

export interface MentionSources {
  goals: GoalItem[]
  memory: MemoryCqrsSnapshot | null
  artifacts: ArtifactRecord[]
  workers: GatewayStatusSnapshot['workers']
  skills: NonNullable<GatewayStatusSnapshot['skills']>
  /** Registered library sources (mounted note libraries), for routing their paths. */
  sources: LibrarySource[]
}

const RECENT_NOTES = 7
const RECENT_FINISHED_WORKERS = 2

const isActiveWorker = (status?: string) => status === 'running' || status === 'busy'

/** `@` candidates: tool-domain objects carry whale:// handles, files carry absolute paths. */
export function buildMentionCandidates({ goals, memory, artifacts, workers, skills }: MentionSources, hotLabel: string): MentionRef[] {
  const out: MentionRef[] = []
  for (const g of [...goals].sort((a, b) => Number(a.status === 'done') - Number(b.status === 'done'))) {
    out.push({ id: g.goal_id, kind: 'goal', label: g.title || g.slug, detail: g.current_state, target: formatWhaleUri('goal', [g.goal_id]) })
  }
  const activeWorkers = workers.filter((w) => isActiveWorker(w.status))
  const recentFinishedWorkers = workers.filter((w) => !isActiveWorker(w.status)).slice(0, RECENT_FINISHED_WORKERS)
  for (const w of [...activeWorkers, ...recentFinishedWorkers]) {
    out.push({ id: w.id, kind: 'worker', label: w.name || w.id, detail: w.currentTask, target: formatWhaleUri('worker', [w.id]) })
  }
  for (const s of skills) {
    // Skills are files the model reads directly; virtual skills without a path stay a plain @name.
    out.push({ id: s.id, kind: 'skill', label: s.name, detail: s.description, ...(s.path ? { target: s.path } : {}) })
  }
  if (memory?.hot?.path) out.push({ id: 'memory:hot', kind: 'file', label: hotLabel, target: memory.hot.path })
  for (const t of memory?.topics ?? []) {
    out.push({ id: `memory:${t.name}`, kind: 'file', label: t.name.replace(/\.md$/i, ''), target: t.path })
  }
  for (const n of [...(memory?.notes ?? [])].sort((a, b) => b.name.localeCompare(a.name)).slice(0, RECENT_NOTES)) {
    out.push({ id: `memory:${n.name}`, kind: 'file', label: n.name.replace(/\.md$/i, ''), target: n.path })
  }
  for (const a of artifacts) {
    out.push({ id: a.artifact_id, kind: 'file', label: a.title || a.name, detail: a.goal_title, target: a.path })
  }
  return out
}

/** Note-library files found for the current `@` query: absolute paths, read directly by her. */
export function libraryHitCandidates(hits: LibrarySearchHit[], sources: LibrarySource[]): MentionRef[] {
  // Deliverables already are candidates of their own; library hits add notes and attachments.
  return hits.filter((h) => h.source !== 'artifacts').map((h) => ({
    id: `${h.source}:${h.path}`,
    kind: 'file' as const,
    label: h.name.replace(/\.md$/i, ''),
    detail: [sources.find((s) => s.id === h.source)?.title, h.path].filter(Boolean).join(' · '),
    target: h.absPath,
  }))
}

export function useMentionSources(connected: boolean, refreshTick: number, status: GatewayStatusSnapshot | null) {
  const [loaded, setLoaded] = React.useState<Pick<MentionSources, 'goals' | 'memory' | 'artifacts' | 'sources'>>({ goals: [], memory: null, artifacts: [], sources: [] })
  React.useEffect(() => {
    if (!connected) return
    const controller = new AbortController()
    void Promise.allSettled([
      fetchGoals('all', controller.signal),
      fetchMemoryCqrs(controller.signal),
      fetchArtifacts(undefined, 50, controller.signal),
      fetchLibrarySources(controller.signal),
    ]).then(([goals, memory, artifacts, sources]) => {
      if (controller.signal.aborted) return
      setLoaded((prev) => ({
        goals: goals.status === 'fulfilled' ? goals.value.goals ?? [] : prev.goals,
        memory: memory.status === 'fulfilled' ? memory.value : prev.memory,
        artifacts: artifacts.status === 'fulfilled' ? artifacts.value.artifacts ?? [] : prev.artifacts,
        sources: sources.status === 'fulfilled' ? sources.value : prev.sources,
      }))
    })
    return () => controller.abort()
  }, [connected, refreshTick])
  return React.useMemo<MentionSources>(
    () => ({ ...loaded, workers: status?.workers ?? [], skills: status?.skills ?? [] }),
    [loaded, status?.workers, status?.skills],
  )
}
