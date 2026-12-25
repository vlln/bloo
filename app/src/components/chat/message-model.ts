// What the conversation stream is made of, and how messages cluster into groups and
// time dividers. No rendering here: the stream component and App share this model.
import type { ConfirmationCard, OutboundBlock, OutgoingAttachment, ReplyRef, RichCardRecord } from '@/lib/gateway'
import type { MentionRef } from '@/components/chat/PromptComposer'
import type { LocalPanel } from '@/components/chat/slash-commands'
import type { ConfirmationState } from '@/components/work/confirmation-flow'

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  text: string
  mentions?: MentionRef[]
  blocks?: OutboundBlock[]
  taskId?: string
  form?: string
  at: string
  /** The envelope this message answers, when the host recorded one. */
  replyTo?: ReplyRef
  /** True when the assistant spoke proactively (scheduled / event wake, no user line in turn). */
  proactive?: boolean
  /** Host turn identifier used to prevent merging replies across distinct turns. */
  turnId?: string
  pendingCard?: boolean
  resolvedLabel?: string
  workCard?: 'delivery' | 'question'
  /** Host confirmation rendered as an in-chat card instead of a text bubble. */
  confirmation?: ConfirmationState<ConfirmationCard>
  /** Standalone rich interactive card (artifact, list, progress, decision/form). */
  card?: RichCardRecord
  /** True while optimistic send is in-flight, queued offline, or failed. */
  sendState?: 'sending' | 'queued_offline' | 'failed'
  /** Attachments of a local echo, kept so a failed send can be retried with them. */
  outgoing?: OutgoingAttachment[]
  /** Local-only `/` command result; rendered as a muted card, never sent or persisted. */
  panel?: LocalPanel
  /** Source event in her HEAD session chain, for whale://chat/<sessionId>#seq:<n> anchors. */
  ref?: MessageRef
  /** Passive transcript of a parallel channel conversation (2026-12-05 owner ruling):
      never a bubble — it did not happen here — never a ticket either, because the
      words are hers, not the system's. Renders as a collapsed timeline marker. */
  transcript?: {
    channel: string
    startAt: string
    endAt: string
    lines: Array<{ who: 'her' | 'owner'; text: string; at: string }>
  }
}

export interface MessageRef {
  sessionId: string
  seq: number
}

/** The loaded message an anchor points at: same session, the last message at or before that seq. */
export function findAnchoredMessage(messages: ChatMessage[], sessionId: string, seq: number): ChatMessage | null {
  let best: ChatMessage | null = null
  for (const m of messages) {
    if (m.ref?.sessionId !== sessionId || m.ref.seq > seq) continue
    if (!best || (best.ref && m.ref.seq > best.ref.seq)) best = m
  }
  return best
}

// The fixed reaction strip: common emotional signals, same discipline as IM reactions.
export const REACTION_EMOJIS = ['👍', '❤️', '😂', '😮', '🙏'] as const

/** Consecutive same-role messages closer than 1 minute cluster into one rounded group (iMessage rhythm). */
export const GROUP_GAP_MS = 60 * 1000
/** Minimum gap to insert a centered timestamp divider between clusters (or any cross-day boundary). */
export const TIME_DIVIDER_GAP_MS = 30 * 60 * 1000

export interface MessageGroup {
  role: 'user' | 'assistant' | 'system'
  messages: ChatMessage[]
}

function isSameCalendarDay(aIso?: string, bIso?: string): boolean {
  if (!aIso || !bIso) return true
  const a = new Date(aIso)
  const b = new Date(bIso)
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return true
  return a.toDateString() === b.toDateString()
}

export function shouldShowTimeDivider(prevIso: string | undefined, currIso: string): boolean {
  if (!prevIso) return false
  const prevMs = new Date(prevIso).getTime()
  const currMs = new Date(currIso).getTime()
  if (Number.isNaN(prevMs) || Number.isNaN(currMs)) return false
  if (!isSameCalendarDay(prevIso, currIso)) return true
  return Math.abs(currMs - prevMs) >= TIME_DIVIDER_GAP_MS
}

function canMergeMessages(prev: ChatMessage, next: ChatMessage): boolean {
  if (prev.role !== next.role || prev.role === 'system') return false
  if (!isSameCalendarDay(prev.at, next.at)) return false
  const gap = Math.abs(new Date(next.at).getTime() - new Date(prev.at).getTime())
  if (!Number.isFinite(gap) || gap > GROUP_GAP_MS) return false
  // Explicit quote replies, approval/work cards, or different tasks break clusters;
  // same-turn rich cards & text share a tight 4px radius-clustered visual group.
  if (prev.replyTo || next.replyTo) return false
  if (prev.workCard || next.workCard || prev.confirmation || next.confirmation) return false
  if ((prev.taskId || '') !== (next.taskId || '')) return false
  // 2026-12-05 owner ruling: merge by role adjacency, ignoring turnId/proactive. Two of her
  // lines in a row read as one cluster whether they came from the same turn or not — the
  // time gap already expresses interruption, and splitting by turn internals makes the
  // stream depend on session-log mechanics that differ between live SSE and replay.
  return true
}

/** Split the stream into same-role clusters; system notices, cross-turn/proactive replies, quotes and cards break merges. */
export function groupMessages(messages: ChatMessage[]): MessageGroup[] {
  const groups: MessageGroup[] = []
  for (const msg of messages) {
    if (msg.role === 'system' || msg.transcript) {
      groups.push({ role: 'system', messages: [msg] })
      continue
    }
    const prev = groups[groups.length - 1]
    const prevMsg = prev?.messages[prev.messages.length - 1]
    if (prev && prevMsg && canMergeMessages(prevMsg, msg)) prev.messages.push(msg)
    else groups.push({ role: msg.role, messages: [msg] })
  }
  return groups
}

/**
 * Strip Markdown syntax into a clean single-line plain-text excerpt for quote previews
 * and footnotes so raw syntax (`**bold**`, `[label](url)`, `` `code` ``, `# heading`) never leaks.
 */
export function stripMarkdownForExcerpt(raw: string): string {
  if (!raw) return ''
  return raw
    .replace(/@\[([^\]\n]+)\]\([^)\n]+\)/g, '@$1')
    .replace(/!\[([^\]\n]*)\]\([^)\n]+\)/g, '$1')
    .replace(/\[([^\]\n]+)\]\([^)\n]+\)/g, '$1')
    .replace(/```[^\n]*\n?([\s\S]*?)```/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/(\*\*|__)([^\n]+?)\1/g, '$2')
    .replace(/~~([^\n]+?)~~/g, '$1')
    .replace(/(^|[\s(])([*_])([^\s*_][^\n]*?)\2(?=$|[\s).,!?])/g, '$1$3')
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+\.\s+)/gm, '')
    .replace(/\s+/g, ' ')
    .replace(/[（(\[【{<]+$/g, '')
    .trim()
}
