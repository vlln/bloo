import * as React from 'react'
import { createPortal } from 'react-dom'
import { WarningCircle as AlertCircle, ArrowDown, ArrowUpRight, Check, CaretRight as ChevronRight, Question as CircleHelp, Clock, Copy, FileText, Package as PackageCheck, Plus, Quotes as Quote, SmileySticker as SmilePlus, Sparkle as Sparkles, Target, X } from '@phosphor-icons/react'
import whaleAvatarUrl from '@/assets/whale-avatar.png'
import type { TurnFact } from '@/lib/gateway'
import { GatewayVideo, useGatewayMediaUrl } from '@/lib/use-gateway-media'
import { Avatar } from '@/components/ui/avatar'
import { StatusDot } from '@/components/ui/status-dot'
import { Button, IconAction } from '@/components/ui/button'
import { FadeImage } from '@/components/ui/fade-image'
import { OverlayScrollbar } from '@/components/ui/overlay-scrollbar'
import { ImageLightbox } from '@/components/ui/reading-modal'
import { MarkdownText } from '@/components/chat/MarkdownText'
import { RichCard } from '@/components/chat/RichCard'
import { chatLocale, chatMessages } from '@/components/chat/chat-text'
import { MentionKindIcon, type MentionRef } from '@/components/chat/PromptComposer'
import { MentionText } from '@/components/chat/MentionText'
import { HostConfirmationCard } from '@/components/work/HostConfirmationCard'
import { useImeGuard } from '@/lib/ime'
import { canMarkUnreadSeen } from '@/lib/unread'
import { parseWhaleUri, useWhaleNav } from '@/lib/whale-nav'
import { cn } from '@/lib/utils'
import { EmojiPickerPanel } from './EmojiPicker'
import { FullPickerOverlay } from './FullPickerOverlay'
import { LocalPanelCard } from './LocalPanelCard'
import { TranscriptRow } from './TranscriptRow'
import { TurnProblemCards } from './TurnProblemCards'
import { REACTION_EMOJIS, groupMessages, shouldShowTimeDivider, stripMarkdownForExcerpt, type ChatMessage, type MessageGroup } from './message-model'

function artifactLink(pathOrUrl: string) {
  try {
    const parsed = new URL(pathOrUrl)
    if (['https:', 'http:'].includes(parsed.protocol) && !parsed.username && !parsed.password) return parsed.href
  } catch {
    // Not a web link.
  }
}

function ChatMediaImageButton({
  rawUrl,
  alt,
  className,
  onPreview,
}: {
  rawUrl: string
  alt: string
  className: string
  onPreview: (resolvedSrc: string) => void
}) {
  const src = useGatewayMediaUrl(rawUrl)
  if (!src) return null
  return (
    <button type="button" onClick={() => onPreview(src)} className="block cursor-zoom-in">
      <FadeImage src={src} alt={alt} className={className} />
    </button>
  )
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
      data-tooltip={label}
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
  const atBottomRef = React.useRef(true)
  atBottomRef.current = atBottom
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
  const openWhaleNav = useWhaleNav()

  const handleJumpHighlight = React.useCallback((id: string) => {
    setJumpedMsgId(id)
    if (jumpTimerRef.current) window.clearTimeout(jumpTimerRef.current)
    jumpTimerRef.current = window.setTimeout(() => setJumpedMsgId(null), 1300)
  }, [])

  React.useEffect(() => () => {
    if (jumpTimerRef.current) window.clearTimeout(jumpTimerRef.current)
  }, [])

  const jumpRequestRef = React.useRef(jumpRequest)
  jumpRequestRef.current = jumpRequest

  React.useEffect(() => {
    if (!jumpRequest || !surfaceVisible) return
    let raf2 = 0
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        if (scrollToMessage(jumpRequest.id)) handleJumpHighlight(jumpRequest.id)
      })
    })
    return () => {
      cancelAnimationFrame(raf1)
      if (raf2) cancelAnimationFrame(raf2)
    }
  }, [jumpRequest, surfaceVisible, handleJumpHighlight])

  const byId = React.useMemo(() => new Map(messages.map((msg) => [msg.id, msg])), [messages])
  const groups = React.useMemo(() => groupMessages(messages), [messages])

  const quotedFor = (msg: ChatMessage) => {
    if (!msg.replyTo) return null
    const rawExcerpt = (msg.replyTo.excerpt || '').replace(/\s+/g, ' ').trim()
    const target = msg.replyTo.envelopeId ? byId.get(msg.replyTo.envelopeId) : undefined
    const sender = target
      ? (target.role === 'user' ? words.you : personaName || words.replyPlaceholder)
      : (personaName || words.replyPlaceholder)
    return {
      sender,
      text: stripMarkdownForExcerpt(target?.card?.title || target?.text || rawExcerpt) || words.quoteEmpty,
      targetId: target?.id || '',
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

  const [showWeekday, setShowWeekday] = React.useState(false)

  const formatTime = (iso: string) => {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ''
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }

  // 纯层次时间分隔：只看是否今天——今日 HH:MM，今年非今日 M/D HH:MM，非今年 YYYY/M/D HH:MM；点击切换星期。
  const formatGapDivider = (_prevIso: string | undefined, iso: string) => {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ''
    const hhmm = formatTime(iso)
    const wd = showWeekday ? `${words.weekdays[d.getDay()]} ` : ''
    const now = new Date()
    if (d.toDateString() === now.toDateString()) {
      return `${wd}${hhmm}`
    }
    if (d.getFullYear() === now.getFullYear()) {
      return `${wd}${d.getMonth() + 1}/${d.getDate()} ${hhmm}`
    }
    return `${wd}${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${hhmm}`
  }

  const scrollToBottom = React.useCallback((smooth = true) => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
    setHasNewBelow(false)
  }, [])

  const prevLastIdRef = React.useRef<string | undefined>(messages[messages.length - 1]?.id)

  React.useEffect(() => {
    const grew = messages.length > prevLenRef.current
    const last = messages[messages.length - 1]
    const appendedAtBottom = grew && last?.id !== prevLastIdRef.current
    prevLenRef.current = messages.length
    prevLastIdRef.current = last?.id
    if (!appendedAtBottom) return
    if (atBottom || last?.role === 'user' || last?.panel) {
      scrollToBottom(last?.role !== 'user' && !last?.panel)
    } else if (last?.role === 'assistant') {
      // Only her replies deserve the pill; his own sends always scroll him down.
      setHasNewBelow(true)
    }
  }, [messages, atBottom, scrollToBottom])

  React.useEffect(() => {
    if (busy && atBottom) scrollToBottom(true)
  }, [busy, atBottom, scrollToBottom])

  // Keep pinned to the bottom when window resizing re-wraps bubbles while already at bottom.
  React.useEffect(() => {
    const el = scrollRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      if (atBottomRef.current && surfaceVisible) {
        el.scrollTop = el.scrollHeight
      }
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [surfaceVisible])

  // Sending his own message always lands him at the newest line again (after layout settles).
  React.useEffect(() => {
    if (sentTick <= 0) return
    scrollToBottom(false)
    const raf = window.requestAnimationFrame(() => scrollToBottom(false))
    return () => window.cancelAnimationFrame(raf)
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
  const anchorTimerRef = React.useRef<number | null>(null)
  const pendingPrependRef = React.useRef<{ prevHeight: number; prevTop: number } | null>(null)
  const captureAnchor = React.useCallback((el: HTMLDivElement) => {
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
  }, [])
  React.useEffect(() => () => {
    if (anchorTimerRef.current !== null) {
      window.clearTimeout(anchorTimerRef.current)
      anchorTimerRef.current = null
    }
  }, [])

  // Compensate scrollTop synchronously before browser paint when an older page prepends,
  // eliminating the 1-frame jump/flicker caused by post-paint rAF adjustment.
  React.useLayoutEffect(() => {
    const pending = pendingPrependRef.current
    if (!pending) return
    const node = scrollRef.current
    if (!node) {
      pendingPrependRef.current = null
      return
    }
    const delta = node.scrollHeight - pending.prevHeight
    if (delta > 0) {
      node.scrollTop = pending.prevTop + delta
    }
    pendingPrependRef.current = null
  }, [messages])

  const handleScroll = () => {
    const el = scrollRef.current
    if (!el) return
    if (pendingPrependRef.current) {
      pendingPrependRef.current.prevTop = el.scrollTop
    }
    if (el.clientHeight > 0) {
      if (anchorTimerRef.current !== null) window.clearTimeout(anchorTimerRef.current)
      anchorTimerRef.current = window.setTimeout(() => {
        anchorTimerRef.current = null
        const node = scrollRef.current
        if (node && node.clientHeight > 0) captureAnchor(node)
      }, 160)
    }
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight
    const nearBottom = distance <= 80
    if (nearBottom !== atBottomRef.current) {
      atBottomRef.current = nearBottom
      setAtBottom(nearBottom)
      onAtBottomChange?.(nearBottom)
    }
    if (nearBottom) {
      setHasNewBelow(false)
    }
    // Older-page prefetch well before hitting the top wall (1.2× viewport or 600px) so
    // upward scrolling stays continuous without stopping at page boundaries.
    const prefetchMargin = Math.max(600, Math.round(el.clientHeight * 1.2))
    if (el.scrollTop < prefetchMargin && hasOlder && onLoadOlder && !loadingOlderRef.current) {
      loadingOlderRef.current = true
      pendingPrependRef.current = { prevHeight: el.scrollHeight, prevTop: el.scrollTop }
      Promise.resolve(onLoadOlder())
        .then((got) => {
          if (!got) pendingPrependRef.current = null
        })
        .catch(() => {
          pendingPrependRef.current = null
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
    // When returning to chat via an explicit message jump (e.g. "查看原消息"), let the
    // jumpRequest effect own scroll positioning instead of snapping back to the old anchor.
    if (jumpRequestRef.current) return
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
  // viewed the unread region (visible chat surface, window focused, at bottom);
  // the parent clears it only after the user leaves the surface again.
  React.useEffect(() => {
    if (!firstUnreadId || !surfaceVisible || !atBottom || !onUnreadSeen) return
    const check = () => {
      if (
        canMarkUnreadSeen({
          hasUnread: true,
          surfaceVisible,
          atBottom,
          documentHidden: document.hidden,
          windowFocused: document.hasFocus(),
        })
      ) {
        onUnreadSeen()
      }
    }
    check()
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [firstUnreadId, surfaceVisible, atBottom, onUnreadSeen])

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
        {showTime && msg.at && <span className="tabular-nums font-medium">{formatTime(msg.at)}</span>}
        {copyText && (
          <IconAction
            label={words.copy}
            onClick={() => void copyMessageText(msg.id, copyText)}
            className="h-5 w-5"
          >
            {copiedMsgId === msg.id ? (
              <Check className="h-3 w-3 text-[var(--status-success)]" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
          </IconAction>
        )}
        {onQuoteMessage && !msg.confirmation && !msg.sendState && (
          <IconAction
            label={words.quote}
            onClick={() => onQuoteMessage(msg)}
            className="h-5 w-5"
          >
            <Quote className="h-3 w-3" />
          </IconAction>
        )}
        {onReactMessage && (copyText || msg.card) && !msg.confirmation && !msg.sendState && (
          // Safe triangle (spec §8): trigger and picker share one hover container;
          // leaving it starts a 300ms close timer that re-entering cancels, and an
          // invisible bridge fills the geometric gap so no vacuum exists on the way up.
          <span data-react-anchor
            className="relative inline-flex items-center"
            onMouseEnter={() => cancelReactionClose()}
            onMouseLeave={() => scheduleReactionClose()}
          >
            <IconAction
              label={words.react}
              onClick={() => setReactionPickerFor(reactionPickerFor === msg.id ? null : msg.id)}
              className="h-5 w-5"
            >
              <SmilePlus className="h-3 w-3" />
            </IconAction>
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
                    const viewport = el.closest('.scroll-hover, .scroll-none')?.getBoundingClientRect()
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
                    <IconAction
                      key={emoji}
                      label={emoji}
                      onClick={() => {
                        setReactionPickerFor(null)
                        onReactMessage(msg, emoji)
                      }}
                      className="text-[14px] leading-none"
                    >
                      {emoji}
                    </IconAction>
                  ))}
                  <IconAction
                    label={words.reactMore}
                    onClick={(e) => {
                      e.stopPropagation()
                      setReactionPickerFor(null)
                      const opening = fullPickerFor !== msg.id
                      setFullPickerFor(opening ? msg.id : null)
                      setFullPickerAnchor(opening ? (e.currentTarget as HTMLElement).closest<HTMLElement>('[data-react-anchor]') : null)
                    }}
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </IconAction>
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
              className="inline-flex h-6 min-w-6 items-center justify-center rounded-full border border-[var(--accent-primary)]/35 bg-[var(--bg-surface)] px-1 text-[13px] leading-none shadow-[var(--shadow-panel)] ring-2 ring-[var(--bg-canvas)]"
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
              className="inline-flex h-6 min-w-6 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 text-[13px] leading-none shadow-[var(--shadow-panel)] ring-2 ring-[var(--bg-canvas)] cursor-pointer press-icon"
            >
              {r.emoji}
            </button>
          )
        ))}
      </span>
    )
  }

  // What he attached: images and videos inline (served copy or the paste itself),
  // other files as rows that open the read-only copy — like any IM.
  const userAttachments = (msg: ChatMessage) => {
    const blocks = (msg.blocks ?? []).filter((b) => b.type === 'image' || b.type === 'video' || b.type === 'file')
    if (!blocks.length) return null
    return (
      <div className="mt-1.5 flex flex-col items-end gap-1.5 whitespace-normal">
        {blocks.map((block, i) => {
          const rawUrl = block.url && (/^(\/|https?:|data:|blob:)/.test(block.url)) ? block.url : null
          if (block.type === 'video' && rawUrl) {
            return (
              <GatewayVideo
                key={i}
                controls
                preload="metadata"
                src={rawUrl}
                className="block max-h-[260px] max-w-[360px] rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-pill)]"
              />
            )
          }
          if (block.type === 'image' && rawUrl) {
            return (
              <ChatMediaImageButton
                key={i}
                rawUrl={rawUrl}
                alt={block.name || ''}
                className="block max-h-[200px] max-w-[260px] rounded-[12px] border border-[var(--border-hairline)]"
                onPreview={(resolved) => setLightboxSrc(resolved)}
              />
            )
          }
          return (
            <button
              key={i}
              type="button"
              disabled={!block.pathOrUrl}
              onClick={() => block.pathOrUrl && (onOpenFile ? onOpenFile(block.pathOrUrl) : setPreviewFile({ name: block.name || 'file', pathOrUrl: block.pathOrUrl }))}
              className="inline-flex max-w-full items-center gap-1.5 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-pill)] px-2 py-1 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer disabled:cursor-default"
            >
              <FileText className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{block.name || block.pathOrUrl}</span>
            </button>
          )
        })}
      </div>
    )
  }

  const userBubble = (msg: ChatMessage, group: MessageGroup) => {
    const pos = group.messages.indexOf(msg)
    const isFirst = pos === 0
    const isLast = pos === group.messages.length - 1
    const parsedQuoteUri = msg.replyTo?.envelopeId ? parseWhaleUri(msg.replyTo.envelopeId) : null
    const whaleRefQuote = parsedQuoteUri && (
      parsedQuoteUri.kind === 'matter' || parsedQuoteUri.kind === 'feed' || parsedQuoteUri.kind === 'files'
    )
      ? { uri: parsedQuoteUri.uri, kind: parsedQuoteUri.kind, title: msg.replyTo?.excerpt || parsedQuoteUri.uri }
      : null
    const displayQuote = whaleRefQuote ? null : quotedFor(msg)
    const displayUserText = msg.text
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
            'relative max-w-[84%] sm:max-w-[76%] px-3.5 py-2 transition-shadow duration-200',
            isFirst && isLast ? 'rounded-[16px]'
              : isFirst ? 'rounded-[16px] rounded-br-[4px]'
              : isLast ? 'rounded-[16px] rounded-tr-[4px]'
              : 'rounded-[16px] rounded-r-[4px]',
            // Attachments alone (an image, a file) show bare like any IM, not inside a bubble.
            displayUserText
              ? 'user-bubble-surface'
              : 'p-0',
            'text-[14px] leading-[1.6] text-[var(--text-primary)] whitespace-pre-wrap break-words',
            msg.sendState === 'sending' && 'opacity-70',
            msg.sendState === 'queued_offline' && 'opacity-80',
            jumpedMsgId === msg.id && 'ring-2 ring-[var(--accent-primary)]/50',
          )}
        >
          {/* 复制/引用放在气泡外侧左缘贴顶；发送失败显示红色重试图标；离线暂存显示时钟图标。 */}
          <div className="absolute right-full top-1 mr-1.5 flex items-center gap-1.5 justify-end">
            {msg.sendState === 'queued_offline' && (
              <span
                data-tooltip={words.queuedOfflineHint}
                aria-label={words.queuedOfflineHint}
                className="text-[var(--text-muted)]"
              >
                <Clock className="h-3.5 w-3.5" />
              </span>
            )}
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
          {displayUserText ? <MentionText text={displayUserText} /> : userAttachments(msg)}
          {reactionChips(msg, 'left')}
        </div>
        {displayUserText && userAttachments(msg)}
        {whaleRefQuote && (() => {
          const isFeed = whaleRefQuote.kind === 'feed'
          const isFile = whaleRefQuote.kind === 'files'
          return (
            <button
              type="button"
              onClick={() => openWhaleNav?.(whaleRefQuote.uri)}
              className="group/card mt-1.5 w-full max-w-[340px] ticket-surface px-3.5 py-3 text-left flex items-center gap-3 transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <span
                className={cn(
                  'h-10 w-10 shrink-0 rounded-[10px] flex items-center justify-center',
                  isFeed
                    ? 'bg-[var(--status-warning-soft)] text-[var(--nav-feed)]'
                    : isFile
                      ? 'bg-[var(--status-success-soft)] text-[var(--nav-files)]'
                      : 'bg-[var(--accent-soft)] text-[var(--accent-primary)]',
                )}
              >
                {isFeed
                  ? <Sparkles className="h-5 w-5 shrink-0" />
                  : isFile
                    ? <FileText className="h-5 w-5 shrink-0" />
                    : <Target className="h-5 w-5 shrink-0" />}
              </span>
              <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                <span className="truncate text-[14px] font-semibold leading-snug text-[var(--text-primary)]">
                  {whaleRefQuote.title}
                </span>
                <span className="truncate text-[12px] leading-snug text-[var(--text-secondary)]">
                  {isFeed ? words.quoteFeedLabel : isFile ? words.quoteFileLabel : words.quoteMatterLabel}
                </span>
              </div>
              <span className="h-7 w-7 shrink-0 rounded-full inline-flex items-center justify-center text-[var(--text-muted)] transition-colors group-hover/card:bg-[var(--bg-pill)] group-hover/card:text-[var(--text-primary)]">
                <ChevronRight className="h-4 w-4" />
              </span>
            </button>
          )
        })()}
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
        {/* 组时间戳：整批用户气泡外侧右上角，hover 到哪条显示哪条的时间。 */}
        {stamped?.at && (
          <span className="pointer-events-none absolute right-0 bottom-full mb-1.5 text-[11px] font-medium tabular-nums leading-none text-[var(--text-muted)] opacity-0 group-hover:opacity-100 transition-opacity duration-150">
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
    const videoBlocks = msg.blocks?.filter((b) => b.type === 'video') ?? []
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
                        ? 'destructive'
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
            {!msg.resolvedLabel && <StatusDot tone="warning">{msg.workCard === 'delivery' ? words.cardAwaitReview : words.cardAwaitAnswer}</StatusDot>}
          </header>
        )}

        {bodyText && <MarkdownText text={bodyText} className={msg.workCard ? 'text-[13px] text-[var(--text-body)]' : 'text-[var(--text-body)]'} />}

        {codeBlocks.map((block, bIdx) => (
          <MarkdownText
            key={bIdx}
            text={`\`\`\`${block.language || ''}\n${block.code || ''}\n\`\`\``}
            className="w-full"
          />
        ))}

        {imageBlocks.map((block, bIdx) => {
          // Served gateway urls (e.g. /gateway/file/<token>) resolve through GatewayTransport; bare
          // absolute paths cannot load inside the webview and fall back to the file row.
          const rawUrl = (typeof (block as { url?: string }).url === 'string' && (block as { url?: string }).url!.startsWith('/'))
            ? (block as { url?: string }).url!
            : (block.pathOrUrl || null)
          const isHttp = !!rawUrl && /^(https?:|data:|blob:)?\//i.test(rawUrl) || !!rawUrl && /^(data:|blob:)/i.test(rawUrl)
          // Stickers are expressions, not photographs: they float on the chat surface
          // with no frame at all (their own die-cut edge is the boundary). Ordinary
          // images keep a light frame that shrink-wraps the actual rendered size.
          const isSticker = (block as { sticker?: boolean }).sticker === true
          const imgEl = rawUrl && isHttp ? (
            <ChatMediaImageButton
              rawUrl={rawUrl}
              alt={block.caption || ''}
              className={isSticker
                ? 'block h-auto w-[200px] max-w-full transition-transform duration-150 hover:scale-[1.03]'
                : 'block h-auto max-h-[260px] w-auto max-w-[360px] object-contain transition-transform duration-150 hover:scale-[1.01]'}
              onPreview={(resolved) => setLightboxSrc(resolved)}
            />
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

        {videoBlocks.map((block, bIdx) => {
          const rawUrl = (typeof (block as { url?: string }).url === 'string' && (block as { url?: string }).url!.startsWith('/'))
            ? (block as { url?: string }).url!
            : (block.pathOrUrl || null)
          const isHttp = !!rawUrl && /^(https?:)?\//i.test(rawUrl)
          if (!isHttp || !rawUrl) return null
          return (
            <GatewayVideo
              key={bIdx}
              controls
              preload="metadata"
              src={rawUrl}
              className="block max-h-[320px] max-w-[420px] rounded-[var(--radius-card)] border border-[var(--border-hairline)] bg-[var(--bg-pill)]"
            />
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
            className="w-full px-3 py-2 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] flex items-center justify-between gap-2 text-[13px] cursor-pointer transition-colors"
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
          <span className="pointer-events-none absolute left-0 bottom-full mb-1.5 text-[11px] font-medium tabular-nums leading-none text-[var(--text-muted)] opacity-0 group-hover:opacity-100 transition-opacity duration-150">
            {formatTime(stamped.at)}
          </span>
        )}
        {group.messages.map((msg, idx) => {
          const isCardItem = (m?: typeof msg) => Boolean(m && (m.card || m.workCard || m.confirmation))
          const mergeTop = idx > 0 && !isCardItem(group.messages[idx - 1])
          const mergeBottom = idx < total - 1 && !isCardItem(group.messages[idx + 1])
          const radiusClass = cn(
            'rounded-[16px]',
            mergeTop && 'rounded-tl-[4px]',
            mergeBottom && 'rounded-bl-[4px]',
          )
          if (msg.card) {
            return (
              <div
                key={msg.id}
                id={`msg-${msg.id}`}
                className="relative w-fit max-w-full"
                onMouseEnter={() => setHoveredMsgId(msg.id)}
              >
                <div className="w-fit max-w-[min(560px,100%)]">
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
                <div className="absolute left-full top-1.5 ml-1.5 flex items-center gap-1.5">
                  {metaRow(msg, undefined, false)}
                </div>
                {reactionChips(msg, 'right')}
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
                  hasCard ? 'ticket-surface' : cn('assistant-bubble-surface glass-surface', radiusClass),
                  hasCard ? 'w-full' : 'w-fit max-w-full',
                  'transition-[box-shadow,border-color,background-color] duration-[var(--duration-panel)] ease-[var(--ease-panel)]',
                  highlightedCardId === msg.id && 'animate-card-pulse',
                  jumpedMsgId === msg.id && 'ring-2 ring-[var(--accent-primary)]/50',
                )}
              >
                {assistantItem(msg, hasCard)}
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
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="scroll-none flex-1 overflow-y-auto px-[clamp(12px,3vw,20px)] pt-[68px] pb-24"
        // overflow-anchor:none is load-bearing (owner acceptance 2026-12-05): the
        // browser's native scroll anchoring re-anchors to the most salient element
        // when the surface is re-shown — the unread divider, which sits right after
        // the last user message, exactly the wrong spot he reported. Our own
        // save/restore is the only anchoring this scroller obeys.
        style={{ overflowAnchor: 'none' }}
      >
        <div className="mx-auto max-w-[680px] flex flex-col">
          {messages.length === 0 ? (
            <div className="min-h-[55vh] flex flex-col items-center justify-center gap-2.5 text-center px-6 select-none animate-fade-up">
              <Avatar src={whaleAvatarUrl} size="lg" />
              <div className="text-[15px] font-medium text-[var(--text-primary)]">
                {connected ? words.emptyGreeting(personaName || words.defaultPersonaName) : words.emptyConnecting}
              </div>
              <div className="max-w-[260px] text-[12px] leading-relaxed text-[var(--text-secondary)]">
                {connected ? words.emptyHint : words.emptyConnectingHint}
              </div>
            </div>
          ) : (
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
                  <div className="mb-3 flex justify-center">
                    <button
                      type="button"
                      onClick={() => setShowWeekday((v) => !v)}
                      className="text-[11px] font-medium tabular-nums text-[var(--text-muted)] cursor-pointer select-none"
                    >
                      {divider}
                    </button>
                  </div>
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

          <TurnProblemCards problems={turnProblems} onDismiss={onDismissTurnProblem} />
          {busy && (
            <div
              role="status"
              aria-label={doingText || words.replying}
              title={doingText || words.replying}
              className="mt-4 inline-flex w-fit items-center gap-1.5 rounded-[16px] rounded-bl-[6px] assistant-bubble-surface px-3.5 py-2.5 animate-fade-up"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--text-muted)] animate-breathe" />
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--text-muted)] animate-breathe [animation-delay:180ms]" />
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--text-muted)] animate-breathe [animation-delay:360ms]" />
            </div>
          )}
        </div>
      </div>

      {/* Quiet circular chrome ↓ button: direction + position already convey "scroll to bottom".
          Only surfaces a tiny numeric count or subtle dot when fresh replies wait below. */}
      {(!atBottom || hasNewBelow) && messages.length > 0 && (
        <div className="absolute bottom-[76px] left-1/2 -translate-x-1/2 z-20 animate-fade-up">
          <div className="relative inline-flex">
            <Button
              variant="chrome"
              aria-label={unreadCount > 0 ? words.newMessagesCount(unreadCount) : hasNewBelow ? words.newReply : words.backToBottom}
              onClick={() => {
                scrollToBottom(true)
                onClearUnread?.()
              }}
            >
              <ArrowDown className="h-4 w-4" />
            </Button>
            {unreadCount > 0 ? (
              <span className="pointer-events-none absolute -right-1 -top-1 min-w-[16px] h-[16px] px-1 rounded-full bg-[var(--accent-primary)] text-white text-[10px] font-semibold leading-[16px] text-center tabular-nums">
                {unreadCount > 99 ? '99+' : unreadCount}
              </span>
            ) : hasNewBelow ? (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute right-0.5 top-0.5 h-2 w-2 rounded-full bg-[var(--accent-primary)]"
              />
            ) : null}
          </div>
        </div>
      )}

      {lightboxSrc && (
        <ImageLightbox
          src={lightboxSrc}
          closeLabel={words.closePreview}
          onClose={() => setLightboxSrc(null)}
        />
      )}

      {previewFile && (
        <div
          onClick={() => setPreviewFile(null)}
          className="fixed inset-0 z-50 bg-black/35 backdrop-blur-xs flex items-center justify-center p-6 animate-backdrop-in"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[460px] glass-elevated rounded-[var(--radius-window)] p-4 space-y-3 animate-sheet-in"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <FileText className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                  {previewFile.name}
                </span>
              </div>
              <IconAction size="md" label={words.closePreview} onClick={() => setPreviewFile(null)}>
                <X className="h-4 w-4" />
              </IconAction>
            </div>
            <div className="px-3 py-2.5 rounded-[var(--radius-control)] bg-[var(--bg-pill)] border border-[var(--border-hairline)] font-mono text-[12px] text-[var(--text-secondary)] break-all">
              {previewFile.pathOrUrl || previewFile.name}
            </div>
            {artifactLink(previewFile.pathOrUrl) && (
              <a className="inline-flex items-center gap-1 text-[12px] font-medium text-[var(--accent-primary)] hover:underline" href={artifactLink(previewFile.pathOrUrl)} target="_blank" rel="noopener noreferrer">{words.openLink}<ArrowUpRight className="h-3 w-3" /></a>
            )}
          </div>
        </div>
      )}
      <OverlayScrollbar scrollRef={scrollRef} topInset={56} bottomInset={84} />
    </div>
  )
}

