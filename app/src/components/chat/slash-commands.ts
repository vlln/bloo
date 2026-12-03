import type { GatewayStatusSnapshot, GlobalScheduleItem, HeadContextSnapshot, MemoryCqrsSnapshot } from '@/lib/gateway'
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

const num = (n?: number) => (typeof n === 'number' ? n.toLocaleString() : '—')

export function usagePanel(words: Words, ctx: HeadContextSnapshot): LocalPanel {
  const u = ctx.tokenUsage
  const rows: LocalPanel['rows'] = u
    ? [
        { label: words.slashInput, value: num(u.uncachedInputTokens) },
        { label: words.slashCacheRead, value: num(u.cacheReadTokens) },
        { label: words.slashCacheWrite, value: num(u.cacheWriteTokens) },
        { label: words.slashOutput, value: num(u.outputTokens) },
      ]
    : []
  return { title: words.slashUsageTitle, rows, empty: words.slashNoData }
}

export function contextPanel(words: Words, ctx: HeadContextSnapshot): LocalPanel {
  const p = ctx.contextPressure
  const b = ctx.contextBreakdown
  const rows: LocalPanel['rows'] = []
  const used = p?.projectedTokens ?? p?.pressureTokens
  if (used !== undefined) {
    const pct = p?.contextWindow ? ` (${Math.round((used / p.contextWindow) * 100)}%)` : ''
    rows.push({ label: words.slashOccupancy, value: `${num(used)} / ${num(p?.contextWindow)}${pct}` })
  }
  if (b) {
    rows.push({ label: words.slashSystem, value: `≈ ${num(b.systemTokens)}` })
    rows.push({ label: words.slashTools, value: `≈ ${num(b.toolsTokens)}` })
    rows.push({ label: words.slashMessages, value: `≈ ${num(b.messageTokens)}` })
  }
  if (rows.length) {
    if (ctx.rotatedAt) rows.push({ label: words.slashWindowSince, value: new Date(ctx.rotatedAt).toLocaleString() })
    if (ctx.sessionId) rows.push({ label: words.slashSession, value: ctx.sessionId })
  }
  return { title: words.slashContextTitle, rows, empty: words.slashNoData }
}
