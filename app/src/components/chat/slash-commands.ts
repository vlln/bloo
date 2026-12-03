import type { GatewayStatusSnapshot, GlobalScheduleItem, MemoryCqrsSnapshot } from '@/lib/gateway'
import type { chatMessages } from './chat-text'

type Words = (typeof chatMessages)[keyof typeof chatMessages]

/** Read-only, local-only result of a `/` command: never sent to the model, never persisted. */
export interface LocalPanel {
  title: string
  rows: Array<{ label: string; value: string }>
  empty?: string
}

const when = (at?: string | null) => (at ? new Date(at).toLocaleString() : '')

export function activityPanel(words: Words, status: GatewayStatusSnapshot | null, schedules: GlobalScheduleItem[]): LocalPanel {
  const rows: LocalPanel['rows'] = []
  for (const w of status?.workers ?? []) {
    rows.push({ label: `${words.slashWorker} · ${w.name || w.id}`, value: [w.status, w.currentTask].filter(Boolean).join(' · ') })
  }
  for (const r of status?.routines ?? []) {
    rows.push({ label: `${words.slashRoutine} · ${r.name}`, value: r.running ? words.slashRunning : [r.lastStatus, when(r.lastRunAt)].filter(Boolean).join(' · ') })
  }
  for (const s of schedules.filter((x) => x.active ?? x.enabled ?? true)) {
    rows.push({ label: `${words.slashSchedule} · ${s.title || s.name || s.id}`, value: [s.goal_title, when(s.nextRunAt || s.next_run_at)].filter(Boolean).join(' · ') })
  }
  return { title: words.slashActivityTitle, rows, empty: words.slashActivityEmpty }
}

export function memoryPanel(words: Words, status: GatewayStatusSnapshot | null, memory: MemoryCqrsSnapshot | null): LocalPanel {
  const rows: LocalPanel['rows'] = []
  for (const r of (status?.routines ?? []).filter((x) => x.name.startsWith('memory:'))) {
    rows.push({ label: r.name, value: r.running ? words.slashRunning : [r.lastStatus, when(r.lastRunAt)].filter(Boolean).join(' · ') || words.slashNever })
  }
  if (memory) {
    rows.push({ label: words.slashHotLines, value: `${memory.hot.lines}${memory.hot.overLimit ? ` (${words.slashOverLimit})` : ''}` })
    rows.push({ label: words.slashNotes, value: String(memory.notes.length) })
    rows.push({ label: words.slashTopics, value: String(memory.topics.length) })
  }
  return { title: words.slashMemoryTitle, rows }
}

export function skillsPanel(words: Words, status: GatewayStatusSnapshot | null): LocalPanel {
  return {
    title: words.slashSkillsTitle,
    rows: (status?.skills ?? []).map((s) => ({ label: s.name, value: s.description })),
    empty: words.slashSkillsEmpty,
  }
}
