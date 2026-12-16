import type { HeadContextSnapshot } from '@/lib/gateway'
import { formatShortTime } from '@/lib/format-time'
import { detectLocale } from '@/lib/locale'
import type { chatMessages } from './chat-text'

type Words = (typeof chatMessages)[keyof typeof chatMessages]

/** Read-only, local-only result of a `/` command: never sent to the model, never persisted. */
export interface LocalPanel {
  title: string
  rows: Array<{ label: string; value: string }>
  empty?: string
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
    if (ctx.rotatedAt) rows.push({ label: words.slashWindowSince, value: formatShortTime(ctx.rotatedAt, detectLocale()) })
    if (ctx.sessionId) rows.push({ label: words.slashSession, value: ctx.sessionId })
  }
  return { title: words.slashContextTitle, rows, empty: words.slashNoData }
}
