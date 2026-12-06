import * as React from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, ArrowDown, Check, ChevronDown, ChevronRight, CircleHelp, Copy, FileText, PackageCheck, Plus, Quote, RefreshCw, SmilePlus, X } from 'lucide-react'
import type { ConfirmationCard, OutboundBlock, ReplyRef, RichCardRecord, TurnFact } from '@/lib/gateway'
import { apiUrl } from '@/lib/gateway'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { MarkdownText } from '@/components/chat/MarkdownText'
import { RichCard } from '@/components/chat/RichCard'
import { chatLocale, chatMessages, type ChatLocale } from '@/components/chat/chat-text'
import { MentionKindIcon, type MentionRef } from '@/components/chat/PromptComposer'
import { MentionText } from '@/components/chat/MentionText'
import type { LocalPanel } from '@/components/chat/slash-commands'
import { HostConfirmationCard } from '@/components/work/HostConfirmationCard'
import type { ConfirmationState } from '@/components/work/confirmation-flow'
import { useImeGuard } from '@/lib/ime'
import { cn } from '@/lib/utils'
import { EmojiPickerPanel } from './EmojiPicker'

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
  /** True while optimistic send is in-flight or failed. */
  sendState?: 'sending' | 'failed'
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

function artifactLink(pathOrUrl: string) {
  try {
    const parsed = new URL(pathOrUrl)
    if (['https:', 'http:'].includes(parsed.protocol) && !parsed.username && !parsed.password) return parsed.href
  } catch {
    // Not a web link.
  }
}

/** Consecutive same-turn messages from one role closer than this render as one cluster. */
// The fixed reaction strip: common emotional signals, same discipline as IM reactions.
export const REACTION_EMOJIS = ['👍', '❤️', '😂', '😮', '🙏'] as const

export const GROUP_GAP_MS = 5 * 60 * 1000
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

function scrollToMessage(id: string) {
  const el = document.getElementById(`msg-${id}`)
  if (!el) return false
  el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  return true
}

/** Independent quote footnote rendered directly below a bubble (WeChat-style), clickable to jump to the original message. */
function QuoteFootnote({
  sender,
  text,
  targetId,
  align,
  onJump,
}: {
  sender: string
  text: string
  targetId: string
  align: 'left' | 'right'
  onJump?: (id: string) => void
}) {
  const label = sender ? `${sender}: ${text}` : text
  const baseClass = cn(
    'mt-1.5 inline-flex max-w-[76%] sm:max-w-[520px] items-center text-[12px] leading-[1.45] text-[var(--text-muted)] transition-colors',
    align === 'right'
      ? 'border-r-2 border-[var(--border-strong)] pr-2.5 text-right'
      : 'border-l-2 border-[var(--border-strong)] pl-2.5 text-left',
  )
  if (!targetId) {
    return (
      <div className={baseClass} title={label}>
        <span className="truncate">{label}</span>
      </div>
    )
  }
  return (
    <button
      type="button"
      title={label}
      onClick={(e) => {
        e.stopPropagation()
        if (scrollToMessage(targetId)) onJump?.(targetId)
      }}
      className={cn(baseClass, 'cursor-pointer hover:text-[var(--text-secondary)] focus:outline-none')}
    >
      <span className="truncate">{label}</span>
    </button>
  )
}

interface MessageStreamProps {
  /** Scroll to and briefly highlight a message (whale://chat anchors); `nonce` re-triggers the same id. */
  jumpRequest?: { id: string; nonce: number } | null
  /** Application-level visibility of the chat surface; drives scroll restoration. */
  surfaceVisible?: boolean
  messages: ChatMessage[]
  connected: boolean
  busy?: boolean
  /** Transient problems keyed by subject (HEAD, a Worker, a channel): DSH's verdicts and
      delivery facts verbatim, a status rather than a transcript line; shown until cleared. */
  turnProblems?: Record<string, TurnFact>
  onDismissTurnProblem?: (key: string) => void
  /** The "doing" line under her name; shown inside the busy skeleton when she works. */
  doingText?: string
  personaName?: string
  highlightedCardId: string | null
  /** Bumped by the parent right after a send lands so the stream snaps to the bottom. */
  sentTick?: number
  /** First unread message id when returning from background/another view. */
  firstUnreadId?: string | null
  onAtBottomChange?: (atBottom: boolean) => void
  unreadCount?: number
  onClearUnread?: () => void
  /** Fired when the user actually views the unread region (at bottom, divider visible). */
  onUnreadSeen?: () => void
  onRetrySend?: (msg: ChatMessage) => void
  onRetryConnect: () => void
  onCardAction: (msg: ChatMessage, actionId: string, label: string, comment?: string) => void
  onConfirmationDecide?: (cardId: string, approve: boolean) => void
  onMentionClick?: (mention: MentionRef) => void
  onOpenFile?: (pathOrUrl: string) => void
  onRichCardOpen?: (target: string, title?: string) => void
  onRichCardSubmit?: (payload: {
    card_id: string
    action_id?: string
    label?: string
    values?: Record<string, unknown>
    summary?: string
  }) => Promise<{ ok: boolean; error?: string }>
  onQuoteMessage?: (msg: ChatMessage) => void
  onReactMessage?: (msg: ChatMessage, emoji: string) => void
  /** `${target}|${emoji}` keyed reactions hydrated from the gateway — the visible state of the owner's emoji signals. */
  reactions?: Record<string, { target: string; emoji: string; actor?: string }>
  /** Load one older page (cursor-based); resolves false when history is exhausted. */
  onLoadOlder?: () => Promise<boolean> | boolean
  hasOlder?: boolean
}

function problemTitle(problem: TurnFact, words: (typeof chatMessages)[ChatLocale]): string {
  if (problem.source === 'channel') {
    const channel = problem.channel || ''
    return words.channelUndelivered(words.channelNames[channel] || channel)
  }
  if (problem.source === 'worker') return words.workerUnfinished
  return problem.kind === 'error' || problem.kind === 'rejected' ? words.replyFailed : words.turnEndedEarly
}

export function MessageStream({
  reactions,
  messages,
  connected,
  busy,
  turnProblems = {},
  onDismissTurnProblem,
  doingText,
  personaName,
  highlightedCardId,
  jumpRequest = null,
  surfaceVisible = true,
  sentTick = 0,
  firstUnreadId = null,
  onAtBottomChange,
  unreadCount = 0,
  onClearUnread,
  onUnreadSeen,
  onRetrySend,
  onRetryConnect,
  onCardAction,
  onConfirmationDecide,
  onMentionClick,
  onOpenFile,
  onRichCardOpen,
  onRichCardSubmit,
  onQuoteMessage,
  onReactMessage,
  onLoadOlder,
  hasOlder = false,
}: MessageStreamProps) {
  const scrollRef = React.useRef<HTMLDivElement | null>(null)
  const [atBottom, setAtBottom] = React.useState(true)
  const [hasNewBelow, setHasNewBelow] = React.useState(false)
  const [lightboxSrc, setLightboxSrc] = React.useState<string | null>(null)
  const [previewFile, setPreviewFile] = React.useState<{ name: string; pathOrUrl: string } | null>(null)
  const [commentCardId, setCommentCardId] = React.useState<string | null>(null)
  const [commentDraft, setCommentDraft] = React.useState('')
  const [copiedMsgId, setCopiedMsgId] = React.useState<string | null>(null)
  const [hoveredMsgId, setHoveredMsgId] = React.useState<string | null>(null)
  const [reactionPickerFor, setReactionPickerFor] = React.useState<string | null>(null)
  const [fullPickerFor, setFullPickerFor] = React.useState<string | null>(null)
  const [fullPickerAnchor, setFullPickerAnchor] = React.useState<HTMLElement | null>(null)
  React.useEffect(() => {
    if (!fullPickerFor) return
    const away = (e: MouseEvent) => {
      // Clicking inside the panel must not close it — pick buttons handle their own close.
      if ((e.target as HTMLElement | null)?.closest?.('[data-emoji-picker]')) return
      setFullPickerFor(null)
      setFullPickerAnchor(null)
    }
    window.addEventListener('mousedown', away)
    return () => window.removeEventListener('mousedown', away)
  }, [fullPickerFor])
  const reactionCloseTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const scheduleReactionClose = () => {
    if (reactionCloseTimer.current) clearTimeout(reactionCloseTimer.current)
    reactionCloseTimer.current = setTimeout(() => setReactionPickerFor(null), 300)
  }
  const cancelReactionClose = () => {
    if (reactionCloseTimer.current) {
      clearTimeout(reactionCloseTimer.current)
      reactionCloseTimer.current = null
    }
  }
  const [jumpedMsgId, setJumpedMsgId] = React.useState<string | null>(null)
  const jumpTimerRef = React.useRef<number | null>(null)
  const prevLenRef = React.useRef(messages.length)
  const commentIme = useImeGuard()
  const words = chatMessages[chatLocale()]

  const handleJumpHighlight = React.useCallback((id: string) => {
    setJumpedMsgId(id)
    if (jumpTimerRef.current) window.clearTimeout(jumpTimerRef.current)
    jumpTimerRef.current = window.setTimeout(() => setJumpedMsgId(null), 1300)
  }, [])

  React.useEffect(() => () => {
    if (jumpTimerRef.current) window.clearTimeout(jumpTimerRef.current)
  }, [])

  React.useEffect(() => {
    if (!jumpRequest) return
    const timer = window.setTimeout(() => {
      if (scrollToMessage(jumpRequest.id)) handleJumpHighlight(jumpRequest.id)
    }, 30)
    return () => window.clearTimeout(timer)
  }, [jumpRequest, handleJumpHighlight])

  const byId = React.useMemo(() => new Map(messages.map((msg) => [msg.id, msg])), [messages])
  const groups = React.useMemo(() => groupMessages(messages), [messages])

  const findMessageByExcerpt = (excerpt: string, beforeId: string): ChatMessage | null => {
    const needle = excerpt.replace(/\s+/g, ' ').trim().toLowerCase()
    if (!needle) return null
    const endIdx = messages.findIndex((m) => m.id === beforeId)
    const start = endIdx > 0 ? endIdx - 1 : messages.length - 1
    for (let i = start; i >= 0; i -= 1) {
      const candidate = messages[i]
      if (!candidate || candidate.role === 'system') continue
      const haystack = (candidate.card?.title || candidate.text || '').replace(/\s+/g, ' ').trim().toLowerCase()
      if (!haystack) continue
      if (haystack.includes(needle) || needle.includes(haystack.slice(0, 60))) return candidate
    }
    return null
  }

  const quotedFor = (msg: ChatMessage, fallbackExcerptRaw?: string) => {
    const rawExcerpt = (msg.replyTo?.excerpt || fallbackExcerptRaw || '').replace(/\s+/g, ' ').trim()
    if (!msg.replyTo && !rawExcerpt) return null
    const target = (msg.replyTo?.envelopeId ? byId.get(msg.replyTo.envelopeId) : undefined)
      ?? (rawExcerpt ? findMessageByExcerpt(rawExcerpt, msg.id) : null)
    const sender = target
      ? (target.role === 'user' ? words.you : personaName || words.replyPlaceholder)
      : (msg.replyTo ? (personaName || words.replyPlaceholder) : '')
    return {
      sender,
      text: target?.card?.title || target?.text?.replace(/\s+/g, ' ').trim() || rawExcerpt || words.quoteEmpty,
      targetId: target?.id || (msg.replyTo?.envelopeId && byId.has(msg.replyTo.envelopeId) ? msg.replyTo.envelopeId : ''),
    }
  }

  const copyMessageText = async (id: string, text: string) => {
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      setCopiedMsgId(id)
      window.setTimeout(() => setCopiedMsgId((cur) => (cur === id ? null : cur)), 1500)
    } catch {
      // Ignore clipboard permission errors.
    }
  }

  const formatTime = (iso: string) => {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ''
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  }

  // 消息间隔超过一天的分隔标签：跨天带日期，同一天只给时刻。
  const formatGapDivider = (prevIso: string | undefined, iso: string) => {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ''
    const prev = prevIso ? new Date(prevIso) : null
    const sameDay = prev && d.toDateString() === prev.toDateString()
    return sameDay
      ? formatTime(iso)
      : d.toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  }

  const scrollToBottom = React.useCallback((smooth = true) => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
    setHasNewBelow(false)
  }, [])

  React.useEffect(() => {
    const grew = messages.length > prevLenRef.current
    prevLenRef.current = messages.length
    if (!grew) return
    if (atBottom) {
      scrollToBottom(true)
    } else if (messages[messages.length - 1]?.role === 'assistant') {
      // Only her replies deserve the pill; his own sends scroll him down via `sentTick`.
      setHasNewBelow(true)
    }
  }, [messages, atBottom, scrollToBottom])

  React.useEffect(() => {
    if (busy && atBottom) scrollToBottom(true)
  }, [busy, atBottom, scrollToBottom])

  // Sending his own message always lands him at the newest line again.
  React.useEffect(() => {
    if (sentTick > 0) scrollToBottom(false)
  }, [sentTick, scrollToBottom])

  React.useEffect(() => {
    if (!lightboxSrc && !previewFile) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxSrc(null)
        setPreviewFile(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [lightboxSrc, previewFile])

  const loadingOlderRef = React.useRef(false)
  // Page-switch memory (owner acceptance 2026-12-05): the app shell hides the chat
  // surface with display:none instead of unmounting it, and the browser drops the
  // scroll position of a hidden scroller — returning to the page always landed at
  // the same fixed spot. Remember where he was on every scroll, restore when the
  // surface becomes visible again.
  // Content anchor, not pixel position (owner-confirmed semantics 2026-12-05):
  // "back where I was" means the same MESSAGE at the same offset inside the
  // viewport. A raw scrollTop drifts as older pages prepend and new messages
  // append; the anchor survives both.
  type ScrollAnchor = { id: string; offset: number; atBottom: boolean }
  const SCROLL_KEY = 'whale.chat.scroll-anchor.v1'
  const readStoredAnchor = (): ScrollAnchor | null => {
    try {
      const raw = window.localStorage.getItem(SCROLL_KEY)
      if (!raw) return null
      const parsed = JSON.parse(raw)
      if (typeof parsed?.atBottom !== 'boolean') return null
      return parsed
    } catch {
      return null
    }
  }
  const savedAnchorRef = React.useRef<ScrollAnchor | null>(readStoredAnchor())
  const captureAnchor = (el: HTMLDivElement) => {
    const atBottomNow = el.scrollHeight - el.scrollTop - el.clientHeight <= 80
    if (atBottomNow) {
      savedAnchorRef.current = { id: '', offset: 0, atBottom: true }
      try { window.localStorage.setItem(SCROLL_KEY, JSON.stringify(savedAnchorRef.current)) } catch { /* storage full or blocked: position memory degrades to session-only */ }
      return
    }
    const scrollerRect = el.getBoundingClientRect()
    const candidates = el.querySelectorAll<HTMLElement>('[id^="msg-"]')
    for (const node of candidates) {
      const rect = node.getBoundingClientRect()
      if (rect.bottom > scrollerRect.top) {
        savedAnchorRef.current = {
          id: node.id.slice(4),
          offset: rect.top - scrollerRect.top,
          atBottom: false,
        }
        try { window.localStorage.setItem(SCROLL_KEY, JSON.stringify(savedAnchorRef.current)) } catch { /* see above */ }
        return
      }
    }
  }
  const handleScroll = () => {
    const el = scrollRef.current
    if (!el) return
    if (el.clientHeight > 0) captureAnchor(el)
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight
    const nearBottom = distance <= 80
    setAtBottom(nearBottom)
    onAtBottomChange?.(nearBottom)
    if (nearBottom) {
      setHasNewBelow(false)
    }
    // Older-page prefetch near the top: anchor the scroll position to the first visible
    // message so prepending a page does not teleport the reader — the content under the
    // eyes stays exactly where it was.
    if (el.scrollTop < 120 && hasOlder && onLoadOlder && !loadingOlderRef.current) {
      loadingOlderRef.current = true
      const prevHeight = el.scrollHeight
      const prevTop = el.scrollTop
      Promise.resolve(onLoadOlder())
        .then((got) => {
          if (!got) return
          requestAnimationFrame(() => {
            const node = scrollRef.current
            if (!node) return
            node.scrollTop = prevTop + (node.scrollHeight - prevHeight)
          })
        })
        .finally(() => {
          loadingOlderRef.current = false
        })
    }
  }

  // Cold-start restoration (owner ruling 2026-12-05): a restart must land where the
  // reading left off — same semantics as a page switch, driven once hydration has
  // delivered the messages the anchor points into.
  const coldRestoredRef = React.useRef(false)
  React.useEffect(() => {
    if (coldRestoredRef.current || messages.length === 0) return
    coldRestoredRef.current = true
    const anchor = savedAnchorRef.current
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const node = scrollRef.current
        if (!node) return
        if (!anchor || anchor.atBottom) {
          node.scrollTop = node.scrollHeight
          return
        }
        const target = anchor.id ? document.getElementById(`msg-${anchor.id}`) : null
        if (!target) {
          node.scrollTop = node.scrollHeight
          return
        }
        const rect = target.getBoundingClientRect()
        const scrollerRect = node.getBoundingClientRect()
        node.scrollTop += (rect.top - scrollerRect.top) - anchor.offset
      })
    })
    // Only the first non-empty message set is hydration; later updates are live flow.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages.length])

  React.useEffect(() => {
    if (!surfaceVisible) return
    // Application-driven restoration (owner acceptance round 3): the view switch is
    // an application event, so it drives restoration directly — the previous
    // ResizeObserver watched the scroller's own box, whose size never changes
    // across a display:none toggle on an ANCESTOR, so restoration fired on luck
    // or not at all. Double rAF: first frame the hidden class is already gone,
    // second frame layout is final.
    const anchor = savedAnchorRef.current
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const node = scrollRef.current
        if (!node) return
        if (!anchor || anchor.atBottom) {
          node.scrollTop = node.scrollHeight
          return
        }
        const target = anchor.id ? document.getElementById(`msg-${anchor.id}`) : null
        if (!target) {
          node.scrollTop = node.scrollHeight
          return
        }
        const rect = target.getBoundingClientRect()
        const scrollerRect = node.getBoundingClientRect()
        node.scrollTop += (rect.top - scrollerRect.top) - anchor.offset
      })
    })
  }, [surfaceVisible])

  // The divider does not fade on a timer: report once the user has actually
  // viewed the unread region (scrolled to bottom with the divider rendered);
  // the parent clears it only after the user leaves the surface again.
  React.useEffect(() => {
    if (!firstUnreadId || !atBottom || !onUnreadSeen) return
    onUnreadSeen()
  }, [firstUnreadId, atBottom, onUnreadSeen])

  const metaRow = (msg: ChatMessage, copyText?: string, showTime = true) => {
    // An open picker pins its host row visible: the browse panel must stay on screen
    // while the user moves the pointer inside it (spec §10), which means leaving the
    // message body — hover-gated row opacity would make the open panel vanish.
    const visible = hoveredMsgId === msg.id || reactionPickerFor === msg.id || fullPickerFor === msg.id
    return (
      <div
        className={cn(
          'flex items-center gap-1 transition-opacity duration-150 text-[11px] text-[var(--text-secondary)]',
          // Stacking: an open picker extends beyond its host row (downward flip overlaps
          // the NEXT message bubble). z-index is scoped to the nearest positioned ancestor,
          // so the panel's own z-40 cannot beat later sibling bubbles — the rail itself must
          // carry the elevation whenever a picker is open.
          (reactionPickerFor === msg.id || fullPickerFor === msg.id) && 'relative z-40',
          visible ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none',
        )}
      >
        {showTime && msg.at && <span className="font-mono">{formatTime(msg.at)}</span>}
        {copyText && (
          <button
            type="button"
            onClick={() => void copyMessageText(msg.id, copyText)}
            aria-label={words.copy}
            className="inline-flex h-5 w-5 items-center justify-center rounded-full hover:bg-[var(--bg-pill)] hover:text-[var(--text-primary)] hover:shadow-[var(--shadow-ghost-lift)] active:shadow-none cursor-pointer transition-all"
          >
            {copiedMsgId === msg.id ? (
              <Check className="h-3 w-3 text-[var(--status-success)]" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
          </button>
        )}
        {onQuoteMessage && !msg.confirmation && !msg.sendState && (
          <button
            type="button"
            onClick={() => onQuoteMessage(msg)}
            aria-label={words.quote}
            title={words.quote}
            className="inline-flex h-5 w-5 items-center justify-center rounded-full hover:bg-[var(--bg-pill)] hover:text-[var(--text-primary)] hover:shadow-[var(--shadow-ghost-lift)] active:shadow-none cursor-pointer transition-all"
          >
            <Quote className="h-3 w-3" />
          </button>
        )}
        {onReactMessage && copyText && !msg.confirmation && !msg.sendState && (
          // Safe triangle (spec §8): trigger and picker share one hover container;
          // leaving it starts a 300ms close timer that re-entering cancels, and an
          // invisible bridge fills the geometric gap so no vacuum exists on the way up.
          <span data-react-anchor
            className="relative inline-flex items-center"
            onMouseEnter={() => cancelReactionClose()}
            onMouseLeave={() => scheduleReactionClose()}
          >
            <button
              type="button"
              onClick={() => setReactionPickerFor(reactionPickerFor === msg.id ? null : msg.id)}
              aria-label={words.react}
              title={words.react}
              className="inline-flex h-5 w-5 items-center justify-center rounded-full hover:bg-[var(--bg-pill)] hover:text-[var(--text-primary)] hover:shadow-[var(--shadow-ghost-lift)] active:shadow-none cursor-pointer transition-all"
            >
              <SmilePlus className="h-3 w-3" />
            </button>
            {reactionPickerFor === msg.id && fullPickerFor !== msg.id && (
              <>
                {/* invisible bridge: fills the mb-1 gap so the pointer never crosses vacuum */}
                <span className="absolute bottom-full left-0 h-1.5 w-full" aria-hidden="true" />
                <span
                  ref={(el) => {
                    // Collision clamp: the rail hangs outside the bubble and main clips overflow,
                    // so a naive left-0 popover gets truncated at the panel edge. Measure and
                    // shift the picker back into the visible region of the scroll container.
                    if (!el) return
                    const rect = el.getBoundingClientRect()
                    const viewport = el.closest('.scroll-hover')?.getBoundingClientRect()
                    if (!viewport) return
                    // Panel shadow bleeds ~10px past the rect — clamp with room for it,
                    // otherwise the picker body fits but its shadow gets visibly sheared.
                    const margin = 16
                    // Same direction flip as the full panel: a strip opening above a row
                    // that sits at the viewport top clips entirely.
                    const host = el.parentElement?.getBoundingClientRect()
                    const above = host ? host.top - viewport.top : 0
                    const flip = above < rect.height + 8 + margin
                    el.classList.toggle('bottom-full', !flip)
                    el.classList.toggle('mb-1', !flip)
                    el.classList.toggle('top-full', flip)
                    el.classList.toggle('mt-1', flip)
                    const r2 = el.getBoundingClientRect()
                    if (r2.right > viewport.right - margin) {
                      el.style.transform = `translateX(${viewport.right - margin - r2.right}px)`
                    } else if (r2.left < viewport.left + margin) {
                      el.style.transform = `translateX(${viewport.left + margin - r2.left}px)`
                    }
                  }}
                  className="absolute bottom-full mb-1 left-0 z-30 flex flex-nowrap items-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-0.5 py-0.5 shadow-[var(--shadow-panel)]">
                  {REACTION_EMOJIS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      aria-label={emoji}
                      onClick={() => {
                        setReactionPickerFor(null)
                        onReactMessage(msg, emoji)
                      }}
                      // Hit area independent of glyph size (spec §6): 24×24 minimum,
                      // the emoji itself stays 14px.
                      className="flex h-6 w-6 items-center justify-center rounded-full text-[14px] leading-none cursor-pointer transition-all hover:bg-[var(--bg-pill)] hover:shadow-[var(--shadow-ghost-lift)] active:shadow-none"
                    >
                      {emoji}
                    </button>
                  ))}
                  <button
                    type="button"
                    aria-label={words.reactMore}
                    title={words.reactMore}
                    onClick={(e) => {
                      e.stopPropagation()
                      setReactionPickerFor(null)
                      const opening = fullPickerFor !== msg.id
                      setFullPickerFor(opening ? msg.id : null)
                      setFullPickerAnchor(opening ? (e.currentTarget as HTMLElement).closest<HTMLElement>('[data-react-anchor]') : null)
                    }}
                    className="flex h-6 w-6 items-center justify-center rounded-full text-[13px] leading-none text-[var(--text-secondary)] cursor-pointer transition-all hover:bg-[var(--bg-pill)] hover:text-[var(--text-primary)] hover:shadow-[var(--shadow-ghost-lift)] active:shadow-none"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </span>
              </>
            )}
            {fullPickerFor === msg.id && createPortal(
              <FullPickerOverlay
                anchorEl={fullPickerAnchor}
              >
                <EmojiPickerPanel
                  locale={chatLocale()}
                  copy={{ groups: words.emojiGroups }}
                  onPick={(emoji) => {
                    setFullPickerFor(null)
                    onReactMessage(msg, emoji)
                  }}
                />
              </FullPickerOverlay>,
              document.body,
            )}
          </span>
        )}
      </div>
    )
  }

  // Reaction chips: persistent state of the message, not hover tooling. They pin to
  // the bubble's outer bottom corner, half-overlapping the edge — the IM convention
  // that makes ownership readable at a glance. Clicking one re-posts the same emoji,
  // which the gateway toggles off.
  const reactionChips = (msg: ChatMessage, side: 'left' | 'right') => {
    if (!reactions || !onReactMessage) return null
    const mine = Object.values(reactions).filter((r) => r.target === msg.id)
    if (!mine.length) return null
    return (
      <span
        className={cn(
          // Chips belong to the outer strip at the conversation-facing corner (owner's
          // ruling: right-identity messages carry them at bottom-LEFT, left-identity at
          // bottom-RIGHT) — half outside the bubble's bottom corner, clear of the rail
          // by vertical separation: rail hugs the top, chips hang off the bottom.
          'absolute bottom-0 z-10 flex translate-y-1/2 items-center gap-1',
          side === 'left' ? 'left-4' : 'right-4',
        )}
      >
        {mine.map((r) => (
          r.actor === 'agent' ? (
            // Her reaction chip is display-only: clicking it must not toggle the OWNER's
            // reaction — the two are independent slots on the same message.
            <span
              key={`${r.emoji}|${r.actor}`}
              aria-label={`${r.emoji}`}
              className="inline-flex h-[18px] items-center rounded-full border border-[var(--accent-primary)]/40 bg-[var(--bg-surface)] px-1 text-[12px] leading-none shadow-[var(--shadow-panel)]"
            >
              {r.emoji}
            </span>
          ) : (
            <button
              key={`${r.emoji}|${r.actor ?? 'user'}`}
              type="button"
              aria-label={`${r.emoji}`}
              onClick={(e) => {
                e.stopPropagation()
                onReactMessage(msg, r.emoji)
              }}
              className="inline-flex h-[18px] items-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-1 text-[12px] leading-none shadow-[var(--shadow-panel)] cursor-pointer transition-transform hover:scale-110 active:scale-95"
            >
              {r.emoji}
            </button>
          )
        ))}
      </span>
    )
  }

  const userBubble = (msg: ChatMessage, group: MessageGroup) => {
    const pos = group.messages.indexOf(msg)
    const isFirst = pos === 0
    const isLast = pos === group.messages.length - 1
    const mdQuoteMatch = /^>\s+([^\n]+)\n\n([\s\S]+)$/.exec(msg.text || '')
    const displayQuote = quotedFor(msg, mdQuoteMatch ? mdQuoteMatch[1] : undefined)
    const displayUserText = mdQuoteMatch ? mdQuoteMatch[2] : msg.text
    return (
      <div
        key={msg.id}
        id={`msg-${msg.id}`}
        className={cn('flex flex-col items-end animate-fade-up', isFirst ? '' : 'mt-2.5')}
        onMouseEnter={() => setHoveredMsgId(msg.id)}
      >
        <div className="relative flex w-full flex-col items-end">
        <div
          className={cn(
            'relative max-w-[76%] px-3.5 py-2 transition-shadow duration-200',
            isFirst && isLast ? 'rounded-[16px]'
              : isFirst ? 'rounded-[16px] rounded-br-[4px]'
              : isLast ? 'rounded-[16px] rounded-tr-[4px]'
              : 'rounded-[16px] rounded-r-[4px]',
            'bg-[var(--bg-user-bubble)]',
            'border border-[var(--border-subtle)] shadow-[var(--highlight-rim),var(--shadow-control)]',
            'text-[14px] leading-[1.6] text-[var(--text-primary)] whitespace-pre-wrap break-words',
            msg.sendState === 'sending' && 'opacity-70',
            jumpedMsgId === msg.id && 'ring-2 ring-[var(--accent-primary)]/50',
          )}
        >
          {/* 复制/引用放在气泡外侧左缘贴顶；发送失败显示红色重试图标。 */}
          <div className="absolute right-full top-1 mr-1.5 flex items-center gap-1.5 justify-end">
            {msg.sendState === 'failed' && onRetrySend && (
              <button
                type="button"
                onClick={() => onRetrySend(msg)}
                title={words.retry}
                aria-label={words.retry}
                className="text-[var(--status-danger)] hover:opacity-80 cursor-pointer"
              >
                <AlertCircle className="h-4 w-4" />
              </button>
            )}
            {metaRow(msg, displayUserText, false)}
          </div>
          {msg.mentions && msg.mentions.length > 0 && (
            <div className="flex flex-wrap gap-1 mb-1">
              {msg.mentions.map((m) => (
                <button
                  key={`${m.kind}-${m.id}`}
                  type="button"
                  onClick={() => onMentionClick?.(m)}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[11px] font-medium bg-[var(--accent-soft)] text-[var(--accent-primary)] hover:underline cursor-pointer"
                >
                  <MentionKindIcon kind={m.kind} className="h-3 w-3 text-current" />
                  {m.label}
                </button>
              ))}
            </div>
          )}
          <MentionText text={displayUserText} />
          {reactionChips(msg, 'left')}
        </div>
        {displayQuote && (
          <QuoteFootnote
            sender={displayQuote.sender}
            text={displayQuote.text}
            targetId={displayQuote.targetId}
            align="right"
            onJump={handleJumpHighlight}
          />
        )}
        </div>
      </div>
    )
  }

  const userGroup = (group: MessageGroup) => {
    const stamped = group.messages.find((msg) => msg.id === hoveredMsgId) ?? group.messages[group.messages.length - 1]
    return (
      <div className="group relative" onMouseLeave={() => setHoveredMsgId(null)}>
        {/* 组时间戳：整批气泡外侧左上角，hover 到哪条显示哪条的时间。 */}
        {stamped?.at && (
          <span className="pointer-events-none absolute left-0 bottom-full mb-1.5 font-mono text-[10px] leading-none text-[var(--text-muted)] opacity-0 group-hover:opacity-100 transition-opacity duration-150">
            {formatTime(stamped.at)}
          </span>
        )}
        {group.messages.map((msg) => userBubble(msg, group))}
      </div>
    )
  }

  const assistantItem = (msg: ChatMessage, embedded: boolean) => {
    if (msg.confirmation) {
      const { card } = msg.confirmation
      return (
        <div
          key={msg.id}
          id={`msg-${msg.id}`}
          className={cn('animate-fade-up', embedded ? '' : 'flex flex-col items-start', !embedded && 'px-0')}
        >
          <HostConfirmationCard
            state={msg.confirmation}
            assistant={personaName}
            at={formatTime(msg.at)}
            disabled={!connected || !onConfirmationDecide}
            highlighted={highlightedCardId === msg.id}
            embedded={embedded}
            onDecide={(approve) => onConfirmationDecide?.(card.cardId, approve)}
          />
        </div>
      )
    }

    const actionBlock = msg.blocks?.find((b) => b.type === 'action_group')
    const fileBlocks = msg.blocks?.filter((b) => b.type === 'file') ?? []
    const imageBlocks = msg.blocks?.filter((b) => b.type === 'image') ?? []
    const codeBlocks = msg.blocks?.filter((b) => b.type === 'code') ?? []
    const textBlocks = msg.blocks?.filter((b) => b.type === 'text') ?? []
    const bodyText =
      textBlocks.length > 0 ? textBlocks.map((b) => b.text).filter(Boolean).join('\n\n') : msg.text
    const isCommenting = commentCardId === msg.id
    const commentAction = msg.workCard === 'question' ? 'answer' : 'request_changes'

    return (
      <div
        key={msg.id}
        id={`msg-${msg.id}`}
        className="relative flex flex-col gap-2.5 animate-fade-up px-4 py-3"
        onMouseEnter={() => setHoveredMsgId(msg.id)}
      >
        {/* 卡片外侧右边缘的悬浮轨：上排复制/引用，下面动作按钮，
            都不进卡片内容流；打回/回答的意见输入框仍留在卡片内底部。
            消息时间戳在整组卡片外侧左上角（assistantGroup 渲染），不在这。 */}
        {((actionBlock?.actions && actionBlock.actions.length > 0 && !msg.resolvedLabel) || bodyText) && (
          <div className="absolute right-0 top-2 z-10 flex translate-x-[calc(100%+8px)] flex-col items-start gap-1.5">
            {bodyText && metaRow(msg, bodyText, false)}
            {actionBlock?.actions && !msg.resolvedLabel && actionBlock.actions.map((act) => {
              const needsComment = act.id === commentAction
              return (
                <Button
                  key={act.id}
                  size="sm"
                  variant={
                    act.style === 'primary'
                      ? 'primary'
                      : act.style === 'danger'
                        ? 'danger'
                        : 'secondary'
                  }
                  onClick={() => {
                    if (needsComment && !isCommenting) {
                      setCommentCardId(msg.id)
                      setCommentDraft('')
                      return
                    }
                    if (needsComment && !commentDraft.trim()) return
                    onCardAction(msg, act.id, act.label, needsComment ? commentDraft.trim() : undefined)
                    setCommentCardId(null)
                    setCommentDraft('')
                  }}
                >
                  {needsComment && isCommenting ? words.cardSubmit : act.label}
                </Button>
              )
            })}
          </div>
        )}
        {msg.workCard && (
          <header className="flex items-center gap-2.5">
            <span className={cn(
              'h-7 w-7 shrink-0 rounded-[8px] flex items-center justify-center border border-[var(--border-hairline)]',
              'bg-[var(--bg-pill)] text-[var(--text-secondary)]',
            )}>
              {msg.workCard === 'delivery' ? <PackageCheck className="h-3.5 w-3.5" /> : <CircleHelp className="h-3.5 w-3.5" />}
            </span>
            <h3 className="min-w-0 flex-1 text-[13px] font-semibold text-[var(--text-primary)]">
              {msg.workCard === 'delivery' ? words.cardDelivery : words.cardQuestion}
            </h3>
            {!msg.resolvedLabel && <Badge tone="warning" className="shrink-0">{msg.workCard === 'delivery' ? words.cardAwaitReview : words.cardAwaitAnswer}</Badge>}
          </header>
        )}

        {bodyText && <MarkdownText text={bodyText} className={msg.workCard ? 'text-[13px] text-[var(--text-body)]' : ''} />}

        {codeBlocks.map((block, bIdx) => (
          <MarkdownText
            key={bIdx}
            text={`\`\`\`${block.language || ''}\n${block.code || ''}\n\`\`\``}
            className="w-full"
          />
        ))}

        {imageBlocks.map((block, bIdx) => {
          // Served gateway urls (e.g. /gateway/file/<token>) render directly; bare
          // absolute paths cannot load inside the webview and fall back to the file row.
          const servedSrc = typeof (block as { url?: string }).url === 'string' && (block as { url?: string }).url!.startsWith('/')
            ? apiUrl((block as { url?: string }).url!)
            : null
          const src = servedSrc || block.pathOrUrl || null
          const isHttp = !!src && /^(https?:)?\//.test(src)
          // Stickers are expressions, not photographs: they float on the chat surface
          // with no frame at all (their own die-cut edge is the boundary). Ordinary
          // images keep a light frame that shrink-wraps the actual rendered size —
          // the 2026-12-05 acceptance defect was a fixed-width frame wider than the
          // image itself.
          const isSticker = (block as { sticker?: boolean }).sticker === true
          const imgEl = src && isHttp ? (
            <button
              type="button"
              onClick={() => setLightboxSrc(src)}
              className="block cursor-zoom-in"
            >
              <img
                src={src}
                alt={block.caption || ''}
                className={isSticker
                  ? 'block h-auto w-[200px] max-w-full transition-transform duration-150 hover:scale-[1.03]'
                  : 'block h-auto max-h-[260px] w-auto max-w-[360px] object-contain transition-transform duration-150 hover:scale-[1.01]'}
              />
            </button>
          ) : null
          if (isSticker) {
            return (
              <div key={bIdx} className="w-fit">
                {imgEl}
              </div>
            )
          }
          return (
          <figure
            key={bIdx}
            className="w-fit overflow-hidden rounded-[var(--radius-card)] border border-[var(--border-hairline)]"
          >
            {imgEl}
            {block.caption && (
              <figcaption className="px-3 py-1.5 text-[12px] text-[var(--text-secondary)]">
                {block.caption}
              </figcaption>
            )}
          </figure>
          )
        })}

        {fileBlocks.map((block, bIdx) => (
          <button
            key={bIdx}
            type="button"
            onClick={() => {
              if (!msg.workCard && onOpenFile && block.pathOrUrl) {
                onOpenFile(block.pathOrUrl)
              } else {
                setPreviewFile({
                  name: block.name || block.pathOrUrl || 'artifact',
                  pathOrUrl: block.pathOrUrl || '',
                })
              }
            }}
            className="w-full px-3 py-2 rounded-[8px] bg-[var(--bg-pill)] border border-dashed border-[var(--border-ticket)] hover:bg-[var(--bg-surface-hover)] flex items-center justify-between gap-2 text-[13px] cursor-pointer transition-colors"
          >
            <span className="flex items-center gap-2 min-w-0">
              <FileText className="h-4 w-4 text-[var(--text-secondary)] shrink-0" />
              <span className="min-w-0 text-left">
                <span className="block font-medium text-[var(--text-primary)] truncate">{block.name || block.pathOrUrl}</span>
                {block.caption && <span className="block text-[11px] text-[var(--text-secondary)]">{block.caption}</span>}
                {block.warning && <span className="block text-[11px] font-semibold text-[var(--text-primary)]">{block.warning}</span>}
              </span>
            </span>
            <ChevronRight className="h-3.5 w-3.5 text-[var(--text-secondary)] shrink-0" />
          </button>
        ))}

        {actionBlock?.actions && actionBlock.actions.length > 0 && (
          <div className="pt-2 border-t border-[var(--border-hairline)]">
            {msg.resolvedLabel ? (
              <div className="flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)]">
                <Check className="h-3.5 w-3.5 text-[var(--status-success)] shrink-0" />
                <span>{msg.resolvedLabel}</span>
              </div>
            ) : (
              isCommenting && (
                <input
                  type="text"
                  autoFocus
                  value={commentDraft}
                  placeholder={msg.workCard === 'question' ? words.cardAnswerPlaceholder : words.cardRevisePlaceholder}
                  onChange={(e) => setCommentDraft(e.target.value)}
                  onCompositionStart={commentIme.onCompositionStart}
                  onCompositionEnd={commentIme.onCompositionEnd}
                  onKeyDown={(e) => {
                    if (commentIme.guard(e.nativeEvent)) return
                    if (e.key === 'Enter' && commentDraft.trim()) {
                      onCardAction(msg, commentAction, msg.workCard === 'question' ? words.cardAnswer : words.cardSendBack, commentDraft.trim())
                      setCommentCardId(null)
                      setCommentDraft('')
                    } else if (e.key === 'Escape') {
                      setCommentCardId(null)
                      setCommentDraft('')
                    }
                  }}
                  className="w-full h-8 px-3 rounded-[9px] text-[12px] outline-none bg-[var(--bg-pill)] border border-[var(--border-hairline)] text-[var(--text-primary)] focus:border-[var(--accent-primary)]"
                />
              )
            )}
          </div>
        )}
      </div>
    )
  }

  const assistantGroup = (group: MessageGroup) => {
    const total = group.messages.length
    const stamped = group.messages.find((msg) => msg.id === hoveredMsgId) ?? group.messages[total - 1]
    return (
      // pr-[88px] 给气泡外侧右缘的悬浮轨（复制/引用/动作按钮）留位置；
      // 同组消息（含同轮富卡片与普通文字）保持各自独立容器，通过 4px 紧间距 + 左侧 4px 圆角收敛表达归属。
      <div className="group relative flex flex-col items-start gap-1.5 pr-[88px]" onMouseLeave={() => setHoveredMsgId(null)}>
        {stamped?.at && (
          <span className="pointer-events-none absolute left-0 bottom-full mb-1.5 font-mono text-[10px] leading-none text-[var(--text-muted)] opacity-0 group-hover:opacity-100 transition-opacity duration-150">
            {formatTime(stamped.at)}
          </span>
        )}
        {group.messages.map((msg, idx) => {
          const isFirst = idx === 0
          const isLast = idx === total - 1
          const radiusClass =
            total === 1
              ? 'rounded-[16px]'
              : isFirst
                ? 'rounded-[16px] rounded-bl-[4px]'
                : isLast
                  ? 'rounded-[16px] rounded-tl-[4px]'
                  : 'rounded-[16px] rounded-l-[4px]'
          if (msg.card) {
            return (
              <div
                key={msg.id}
                id={`msg-${msg.id}`}
                className="w-full max-w-[560px]"
                onMouseEnter={() => setHoveredMsgId(msg.id)}
              >
                <RichCard
                  card={msg.card}
                  disabled={!connected}
                  highlighted={highlightedCardId === msg.id}
                  onOpenTarget={(target, title) => {
                    if (onRichCardOpen) onRichCardOpen(target, title)
                    else onOpenFile?.(target)
                  }}
                  onSubmitAction={onRichCardSubmit}
                />
              </div>
            )
          }
          const hasCard = Boolean(msg.workCard || msg.confirmation)
          const assistantQuote = quotedFor(msg)
          // 票据与气泡分层：机制状态卡（确认卡、交付/提问卡）是独立的哑光票据面板——
          // 直角、强描边、无气泡尾部；只有她说的话才套圆角玻璃气泡。
          return (
            <div key={msg.id} className={cn('flex flex-col items-start', hasCard ? 'w-full max-w-[560px]' : 'max-w-[86%] sm:max-w-[560px]')}>
              <div
                className={cn(
                  'relative',
                  hasCard ? 'ticket-surface' : cn('glass-surface', radiusClass),
                  hasCard ? 'w-full' : 'w-fit max-w-full',
                  'transition-all duration-[var(--duration-panel)] ease-[var(--ease-panel)]',
                  highlightedCardId === msg.id && 'animate-card-pulse',
                  jumpedMsgId === msg.id && 'ring-2 ring-[var(--accent-primary)]/50',
                )}
              >
                {assistantItem(msg, false)}
                {reactionChips(msg, 'right')}
              </div>
              {assistantQuote && (
                <QuoteFootnote
                  sender={assistantQuote.sender}
                  text={assistantQuote.text}
                  targetId={assistantQuote.targetId}
                  align="left"
                  onJump={handleJumpHighlight}
                />
              )}
            </div>
          )
        })}
      </div>
    )
  }

  return (
    <div className="relative flex-1 min-h-0 flex flex-col">
      {!connected && (
        <div className="mx-auto mt-3 px-3.5 py-1.5 rounded-full glass-surface flex items-center gap-2.5 text-[12px] text-[var(--status-danger)] animate-fade-up">
          <span>{words.disconnected}</span>
          <Button size="sm" variant="ghost" className="h-6 px-2 text-[12px]" onClick={onRetryConnect}>
            <RefreshCw className="h-3 w-3" />
            {words.retry}
          </Button>
        </div>
      )}

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="scroll-hover flex-1 overflow-y-auto px-3 sm:px-5 pt-5 pb-36"
        // overflow-anchor:none is load-bearing (owner acceptance 2026-12-05): the
        // browser's native scroll anchoring re-anchors to the most salient element
        // when the surface is re-shown — the unread divider, which sits right after
        // the last user message, exactly the wrong spot he reported. Our own
        // save/restore is the only anchoring this scroller obeys.
        style={{ overflowAnchor: 'none' }}
      >
        <div className="mx-auto max-w-[680px] flex flex-col">
          {messages.length === 0 ? null : (
            groups.map((group, groupIndex) => {
              // 跨自然日或间隔 ≥ 30 分钟插一条居中时间分隔（同天只给时刻）。
              const prevGroup = groups[groupIndex - 1]
              const prevAt = prevGroup?.messages[prevGroup.messages.length - 1]?.at
              const firstAt = group.messages[0].at
              const divider = groupIndex > 0 && shouldShowTimeDivider(prevAt, firstAt) ? formatGapDivider(prevAt, firstAt) : ''
              const hasUnreadAnchor = Boolean(firstUnreadId && group.messages.some((m) => m.id === firstUnreadId))
              return (
              <div
                key={`${group.role}-${group.messages[0].id}`}
                className={cn('flex flex-col', groupIndex > 0 && 'mt-5')}
              >
                {divider && (
                  <p className="mb-3 text-center font-mono text-[11px] text-[var(--text-muted)]">{divider}</p>
                )}
                {hasUnreadAnchor && (
                  <div className="mb-3 flex items-center gap-3 select-none animate-fade-up" role="separator">
                    <span className="h-px flex-1 bg-[var(--accent-primary)]/35" />
                    <span className="text-[11px] font-medium text-[var(--accent-primary)]">
                      {words.newMessagesDivider}
                    </span>
                    <span className="h-px flex-1 bg-[var(--accent-primary)]/35" />
                  </div>
                )}
                {group.messages[0]?.transcript ? (
                  <TranscriptRow msg={group.messages[0]} personaName={personaName} />
                ) : group.role === 'system' && group.messages[0]?.panel ? (
                  <LocalPanelCard panel={group.messages[0].panel} />
                ) : group.role === 'system' ? (
                  <p className="py-1 text-center text-[11px] text-[var(--text-muted)] select-none animate-fade-up">
                    {group.messages[0]?.text}
                  </p>
                ) : group.role === 'user'
                  ? userGroup(group)
                  : assistantGroup(group)}
              </div>
              )
            })
          )}

          {Object.entries(turnProblems).map(([key, problem]) => (
            <div key={key} role="alert" className="mt-4 mx-auto w-fit max-w-[85%] animate-fade-up">
              <div className="flex items-start gap-2 rounded-[12px] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-3 py-2">
                <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-danger)]" />
                <div className="min-w-0 flex-1">
                  <span className="block text-[11.5px] font-medium text-[var(--status-danger)]">
                    {problemTitle(problem, words)}
                  </span>
                  {problem.source === 'worker' && problem.title && (
                    <span className="block text-[11px] leading-snug text-[var(--text-muted)] break-words">{problem.title}</span>
                  )}
                  <span className="block text-[11px] leading-snug text-[var(--text-secondary)] break-words">
                    {problem.message || problem.code || problem.kind}
                  </span>
                </div>
                {onDismissTurnProblem && (
                  <Button size="sm" variant="ghost" onClick={() => onDismissTurnProblem(key)}>{words.dismissProblem}</Button>
                )}
              </div>
            </div>
          ))}
          {busy && (
            <div
              role="status"
              aria-label={doingText || words.replying}
              title={doingText || words.replying}
              className="mt-4 inline-flex w-fit items-center gap-1.5 rounded-[16px] rounded-bl-[6px] glass-surface px-3.5 py-2.5 animate-fade-up"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--text-muted)] animate-breathe" />
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--text-muted)] animate-breathe [animation-delay:180ms]" />
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--text-muted)] animate-breathe [animation-delay:360ms]" />
            </div>
          )}
        </div>
      </div>

      {/* One pill, one job: carry you to the bottom. The label is the reason
          (unread count > fresh reply below > plain return) but the control never
          multiplies — 2026-12-05 acceptance: state flip-flop while scrolled up
          read as two interfering buttons. */}
      {(!atBottom || hasNewBelow) && messages.length > 0 && (
        <div className="absolute bottom-[104px] left-1/2 -translate-x-1/2 z-20">
          <Button
            size="sm"
            variant="secondary"
            className="rounded-full px-3 h-7 text-[12px]"
            onClick={() => {
              scrollToBottom(true)
              onClearUnread?.()
            }}
          >
            <ArrowDown className="h-3 w-3" />
            {unreadCount > 0 ? words.newMessagesCount(unreadCount) : hasNewBelow ? words.newReply : words.backToBottom}
          </Button>
        </div>
      )}

      {lightboxSrc && (
        <div
          onClick={() => setLightboxSrc(null)}
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-6 animate-fade-up"
        >
          <button
            type="button"
            aria-label={words.closePreview}
            onClick={() => setLightboxSrc(null)}
            className="btn-glass-surface absolute top-4 right-4 h-8 w-8 rounded-full flex items-center justify-center cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
          <img
            src={lightboxSrc}
            alt=""
            onClick={(e) => e.stopPropagation()}
            className="max-h-[86vh] max-w-[90vw] rounded-[var(--radius-card)] shadow-2xl object-contain"
          />
        </div>
      )}

      {previewFile && (
        <div
          onClick={() => setPreviewFile(null)}
          className="fixed inset-0 z-50 bg-black/35 backdrop-blur-xs flex items-center justify-center p-6 animate-fade-up"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[460px] glass-elevated rounded-[var(--radius-window)] p-4 space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <FileText className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                  {previewFile.name}
                </span>
              </div>
              <Button variant="ghost" size="icon" onClick={() => setPreviewFile(null)}>
                <X className="h-4 w-4" />
              </Button>
            </div>
            <div className="px-3 py-2.5 rounded-[var(--radius-control)] bg-[var(--bg-pill)] border border-[var(--border-hairline)] font-mono text-[12px] text-[var(--text-secondary)] break-all">
              {previewFile.pathOrUrl || previewFile.name}
            </div>
            {artifactLink(previewFile.pathOrUrl) && (
              <a className="inline-flex items-center gap-1 text-[12px] font-medium text-[var(--accent-primary)] hover:underline" href={artifactLink(previewFile.pathOrUrl)} target="_blank" rel="noopener noreferrer">{words.openLink}<ChevronRight className="h-3 w-3" /></a>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function LocalPanelCard({ panel }: { panel: LocalPanel }) {
  return (
    <section
      aria-label={panel.title}
      className="my-2 max-w-[520px] rounded-[12px] border border-dashed border-[var(--border-subtle)] px-3.5 py-2.5 animate-fade-up"
    >
      <h3 className="text-[12px] font-semibold text-[var(--text-primary)]">{panel.title}</h3>
      {panel.rows.length === 0 ? null : (
        <dl className="mt-1.5 space-y-1">
          {panel.rows.map((row, i) => (
            <div key={i} className="flex items-baseline justify-between gap-3 text-[12px]">
              <dt className="text-[var(--text-secondary)] truncate">{row.label}</dt>
              <dd className="text-[var(--text-primary)] text-right truncate">{row.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  )
}

/**
 * Passive transcript of a parallel channel conversation (owner ruling 2026-12-05):
 * the words are real but they were not spoken here. One collapsed episode marker in
 * the timeline; expanded it becomes an embedded document — left rail, quiet inset,
 * no card chrome — visually a marginalia appendix to the stream, not a bubble (not
 * spoken here) and not a ticket (her words, not the system's).
 */
function transcriptTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function TranscriptRow({ msg, personaName }: { msg: ChatMessage; personaName?: string }) {
  const [open, setOpen] = React.useState(false)
  const words = chatMessages[chatLocale()]
  const t = msg.transcript!
  const icon = t.channel === 'feishu' ? '✈' : t.channel === 'pet' ? '🫧' : '·'
  return (
    <div className="py-1 animate-fade-up">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="group flex w-full items-center gap-2 px-4 text-left cursor-pointer"
      >
        <span aria-hidden="true" className="text-[11px] text-[var(--text-muted)]">{icon}</span>
        <span className="text-[11px] text-[var(--text-muted)] group-hover:text-[var(--text-secondary)] transition-colors">
          {t.channel} · {words.transcriptLines(t.lines.length)}
        </span>
        <span className="h-px flex-1 bg-[var(--border-hairline)]" />
        <ChevronDown
          className={`h-3 w-3 text-[var(--text-muted)]/60 transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>
      {open && (
        <div className="mx-4 mt-1.5 border-l-2 border-[var(--border-hairline)] pl-3 space-y-2">
          {t.lines.map((line, i) => (
            <div key={i} className="text-[12px] leading-relaxed">
              {/* Speaker identity is the transcript's primary axis: the label carries
                  a hue per voice (her = accent, him = warm neutral) so who-said-what
                  survives markdown's own emphasis — which quiet mode keeps dampened. */}
              <div className={`text-[10px] font-medium mb-0.5 ${line.who === 'her' ? 'text-[var(--accent-primary)]' : 'text-[var(--text-primary)]'}`}>
                {line.who === 'her' ? (personaName || words.transcriptHer) : words.transcriptYou}
                <span className="ml-1.5 font-normal text-[var(--text-muted)] opacity-70">{transcriptTime(line.at)}</span>
              </div>
              <MarkdownText text={line.text} quiet className="text-[12px] leading-relaxed text-[var(--text-secondary)]" />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * Fixed-position picker overlay portaled to document.body. Inline absolute mounting loses
 * twice over: the stream container clips horizontal overflow (overflow-y implies overflow-x
 * hidden), and nested stacking contexts let later bubbles paint over the panel. Portaling is
 * the standard popover escape — position computed from the anchor each frame-ish, flipping
 * vertically when the space above does not fit. The content view never scrolls for a popup.
 */
function FullPickerOverlay({
  anchorEl,
  children,
}: {
  anchorEl: HTMLElement | null
  children: React.ReactNode
}) {
  const [pos, setPos] = React.useState<{ left: number; top: number } | null>(null)
  React.useEffect(() => {
    if (!anchorEl) return
    const panelWidth = 284
    const panelHeight = 300
    const margin = 12
    const update = () => {
      const rect = anchorEl.getBoundingClientRect()
      const above = rect.top
      const below = window.innerHeight - rect.bottom
      const openUp = above >= panelHeight + margin || above >= below
      const top = openUp ? rect.top - panelHeight - 6 : rect.bottom + 6
      let left = rect.left
      if (left + panelWidth > window.innerWidth - margin) left = window.innerWidth - margin - panelWidth
      if (left < margin) left = margin
      setPos({ left, top: Math.max(margin, top) })
    }
    update()
    window.addEventListener('resize', update)
    // capture scrolls from any ancestor container without scrolling anything ourselves
    window.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [anchorEl])
  if (!anchorEl || !pos) return null
  return (
    <div data-emoji-picker style={{ position: 'fixed', left: pos.left, top: pos.top, zIndex: 200 }}>
      {children}
    </div>
  )
}

