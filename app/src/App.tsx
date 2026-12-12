import * as React from 'react'
import { ChevronLeft } from 'lucide-react'
import { TopBar } from '@/components/chat/TopBar'
import { MessageStream } from '@/components/chat/MessageStream'
import { findAnchoredMessage, type ChatMessage } from '@/components/chat/message-model'
import { PromptComposer, type AttachmentDraft, type MentionRef } from '@/components/chat/PromptComposer'
import { PrimaryNav, type PrimaryView } from '@/components/nav/PrimaryNav'
import { navLocale, navMessages } from '@/components/nav/nav-text'
import { Button } from '@/components/ui/button'
import { FeedView } from '@/components/feed/FeedView'
import { feedLocale, feedMessages } from '@/components/feed/feed-text'
import { fetchFeed, type FeedEntry } from '@/lib/growth-api'
import { DEFAULT_MEMORY_PATH, MemoryView, memoryAddressToPath } from '@/components/memory/MemoryView'
import { NotesView, notesAddressToSelection, type NotesSelection } from '@/components/library/NotesView'
import { FilesView, LibraryFilePreviewModal, filesAddressToSelection, type FilesSelection } from '@/components/library/FilesView'
import { dispatchClosePopovers } from '@/components/ui/popover-menu'
import { AgentInfoPanel, type RecentArtifactItem } from '@/components/agent/AgentInfoPanel'
import { MattersView } from '@/components/matters/MattersView'
import { mattersLocale, mattersMessages } from '@/components/matters/matters-text'
import { SettingsView, type ColorMode, type SettingsCategory } from '@/components/settings/SettingsView'
import { DeepSeekAuthModal } from '@/components/settings/DeepSeekAuthModal'
import { SetupScreen } from '@/components/setup/SetupScreen'
import { ToastStack, type ToastItem } from '@/components/ui/toast'
import { TooltipHost } from '@/components/ui/tooltip-host'
import { ArtifactPreviewModal } from '@/components/library/ArtifactPreviewModal'
import { isOpenConfirmation, setConfirmationStatus } from '@/components/work/confirmation-flow'
import {
  connectGatewayStream,
  fetchReactions,
  fetchArtifacts,
  fetchGatewayHistory,
  fetchGatewayStatus,
  fetchAgents,
  fetchLibraryList,
  searchLibrary,
  fetchHeadContext,
  fetchMemoryCqrs,
  fetchModelAuth,
  focusMainWindow,
  initGatewayDiscovery,
  isTauriRuntime,
  openPathWithSystem,
  saveWorkKey,
  postReaction,
  sendInboundMessage,
  submitCardAction,
  submitGatewayApproval,
  submitRichCardAction,
  syncTrayDnd,
  updateGatewayPresence,
  type ArtifactRecord,
  type ConfirmationCard,
  type CoreAgentState,
  type GatewayStatusSnapshot,
  type LibraryFileEntry,
  type ModelAuthSnapshot,
  type OutgoingAttachment,
  type PresenceState,
  type ReplyRef,
  type RichCardRecord,
} from '@/lib/gateway'
import { attachmentEchoBlocks, historyItemToMessage, isConversationInbound, isConversationOutbound, mergeTimelineTail, outboundToChatMessage, prependTimelinePage } from '@/lib/timeline'
import { applyTurnFact, dismissTurnProblem, isHeadFact, settlesPending, type PendingMark, type TurnProblems } from '@/lib/turn-facts'
import { applyThemePalette, readThemePalette, type ThemePalette } from '@/lib/theme'
import { readUiPrefs, writeUiPrefs } from '@/lib/ui-prefs'
import { cn } from '@/lib/utils'
import { AgentsView, HEAD_AGENT_ID, workerAgentId } from '@/components/agents/AgentsView'
import { resolveLocalOpen } from '@/lib/open-target'
import { SkillPreviewModal } from '@/components/skills/SkillPreviewModal'
import { formatWhaleUri, isWhaleUri, parseWhaleUri, WhaleNavProvider, type WhaleAddress } from '@/lib/whale-nav'
import { buildMentionCandidates, libraryHitCandidates, useMentionSources } from '@/components/chat/mention-candidates'
import { activityPanel, contextPanel, memoryPanel, skillsPanel, usagePanel, type LocalPanel } from '@/components/chat/slash-commands'
import { chatLocale, chatMessages } from '@/components/chat/chat-text'


function confirmationMessage(card: ConfirmationCard, id: string, at: string): ChatMessage {
  return { id, role: 'assistant', text: '', at, confirmation: { card, status: 'pending' } }
}

export function App() {
  const isTauri = isTauriRuntime()
  const initialPrefs = React.useMemo(() => readUiPrefs(), [])
  const [booted, setBooted] = React.useState(!isTauri)
  const [colorMode, setColorMode] = React.useState<ColorMode>(initialPrefs.colorMode)
  const [palette, setPalette] = React.useState<ThemePalette>(() => readThemePalette())

  // L1 / L2 / L3 Navigation & Continuity
  const [primaryView, setPrimaryView] = React.useState<PrimaryView>('chat')
  const [returnView, setReturnView] = React.useState<PrimaryView | null>(null)
  const navWords = navMessages[navLocale()]
  const selectPrimaryView = React.useCallback((view: PrimaryView) => {
    dispatchClosePopovers()
    setReturnView(null)
    setPrimaryView(view)
  }, [])
  const jumpToView = React.useCallback((target: PrimaryView) => {
    dispatchClosePopovers()
    setPrimaryView((cur) => {
      if (target !== cur) setReturnView(cur)
      return target
    })
  }, [])
  const handleReturnView = React.useCallback(() => {
    setReturnView((origin) => {
      if (origin) setPrimaryView(origin)
      return null
    })
  }, [])
  const [feedUnreadCount, setFeedUnreadCount] = React.useState(0)
  const [focusFeedId, setFocusFeedId] = React.useState<string | null>(null)
  // Lazy-mount each L1 view on first visit and keep it mounted with `hidden` so switching
  // tabs is instant (no remount flash / thumbnail refetch / scroll loss).
  const [visitedViews, setVisitedViews] = React.useState<Set<PrimaryView>>(() => new Set(['chat']))
  React.useEffect(() => {
    setVisitedViews((prev) => (prev.has(primaryView) ? prev : new Set(prev).add(primaryView)))
  }, [primaryView])
  const isViewMounted = (view: PrimaryView) => primaryView === view || visitedViews.has(view)
  const [selectedAgentId, setSelectedAgentId] = React.useState<string>(HEAD_AGENT_ID)
  const [chatJump, setChatJump] = React.useState<{ id: string; nonce: number } | null>(null)
  const [skillPreview, setSkillPreview] = React.useState<string | null>(null)
  // One-shot navigation requests: once the user leaves that view, a later remount must not replay them.
  React.useEffect(() => {
    if (primaryView !== 'chat') setChatJump(null)
  }, [primaryView])
  const [focusMatter, setFocusMatter] = React.useState<{ id: string; title?: string; nonce: number } | null>(null)
  const [memoryPath, setMemoryPath] = React.useState<string>(DEFAULT_MEMORY_PATH)
  const [notesSelection, setNotesSelection] = React.useState<NotesSelection | null>(null)
  const [filesSelection, setFilesSelection] = React.useState<FilesSelection | null>(null)
  const [recentFilePreview, setRecentFilePreview] = React.useState<FilesSelection | null>(null)
  // ⌘5 opens 「笔记」 only while a note library is mounted (the shortcut handler reads this).
  const notesMountedRef = React.useRef(false)
  const [settingsCategory, setSettingsCategory] = React.useState<SettingsCategory>('appearance')
  const [sidebarCollapsed, setSidebarCollapsed] = React.useState(false)
  const [inspectorOpen, setInspectorOpen] = React.useState(initialPrefs.inspectorOpen)
  const [inspectorWidth, setInspectorWidth] = React.useState(initialPrefs.inspectorWidth)
  const [resizingInspector, setResizingInspector] = React.useState(false)
  const [narrowWindow, setNarrowWindow] = React.useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 860 : false,
  )

  // Live Runtime State
  const [connected, setConnected] = React.useState(false)
  const [dnd, setDnd] = React.useState(false)
  const [presence, setPresence] = React.useState<PresenceState>({
    personaName: chatMessages[chatLocale()].defaultPersonaName,
    busy: false,
    running: false,
    activeTasks: 0,
    motionSlot: 'idle',
  })
  const [gatewayStatus, setGatewayStatus] = React.useState<GatewayStatusSnapshot | null>(null)
  // Owner emoji reactions keyed `${target}|${emoji}` — server-owned state hydrated at
  // boot and kept live by SSE, so a reaction survives restart and shows immediately.
  const [reactions, setReactions] = React.useState<Record<string, { target: string; emoji: string; actor?: string; at?: string }>>({})
  // Hydration must follow the connection, not the mount: at boot the gateway is still
  // coming up, so a mount-time fetch returns empty and — since SSE only forwards
  // incremental reaction events, never replaying the map — the visible state was lost
  // until the next click even though the journal replayed perfectly server-side.
  // Refetch on every (re)connect; merge rather than replace so optimistic SSE state
  // is never clobbered by a stale snapshot mid-flight.
  React.useEffect(() => {
    if (!connected) return
    void fetchReactions()
      .then((r: Record<string, { target: string; emoji: string; at?: string }>) => {
        setReactions((prev) => ({ ...r, ...prev }))
      })
      .catch(() => {})
  }, [connected])
  const [messages, setMessages] = React.useState<ChatMessage[]>([])
  const historyCursorRef = React.useRef<string | null>(null)
  const [historyHasMore, setHistoryHasMore] = React.useState(false)
  const [sending, setSending] = React.useState(false)
  // Whether she is replying comes from DSH's turn facts, not from guessing: a message the
  // host accepted is pending until a newer HEAD turn fact arrives; `started` marks the
  // HEAD turn active until its `turn/end`. Problems (HEAD, Worker, channel) are the latest
  // abnormal fact per subject, cleared by a later settling fact or by dismissing it.
  // Transient presentation state only: the session log is the record; a reload forgets it.
  const [pendingReply, setPendingReply] = React.useState<PendingMark | null>(null)
  const [headTurnActive, setHeadTurnActive] = React.useState(false)
  const lastHeadFactRef = React.useRef<PendingMark | null>(null)
  const [turnProblems, setTurnProblems] = React.useState<TurnProblems>({})
  const [sentTick, setSentTick] = React.useState(0)
  const [quoteTarget, setQuoteTarget] = React.useState<ChatMessage | null>(null)
  const [quotedRef, setQuotedRef] = React.useState<{ uri: string; kind: 'matter' | 'feed' | 'files' | 'memory'; title: string } | null>(null)
  const [highlightedCardId, setHighlightedCardId] = React.useState<string | null>(null)
  const [firstUnreadId, setFirstUnreadId] = React.useState<string | null>(null)
  const chatAtBottomRef = React.useRef(true)
  const [unreadCount, setUnreadCount] = React.useState(0)
  // True once the user has actually viewed the unread region (chat view, focused,
  // scrolled to it). The divider survives until they leave again afterwards.
  const unreadSeenRef = React.useRef(false)
  const [toasts, setToasts] = React.useState<ToastItem[]>([])
  const [reconnectTick, setReconnectTick] = React.useState(0)
  const [statusRefreshTick, setStatusRefreshTick] = React.useState(0)
  const [dataSyncTick, setDataSyncTick] = React.useState(0)
  React.useEffect(() => {
    if (!connected) return
    const ctrl = new AbortController()
    fetchFeed({ limit: 1 }, ctrl.signal)
      .then((res) => setFeedUnreadCount(res.unreadCount ?? 0))
      .catch(() => {})
    return () => ctrl.abort()
  }, [connected, dataSyncTick])
  const [artifacts, setArtifacts] = React.useState<ArtifactRecord[]>([])
  const [previewArtifact, setPreviewArtifact] = React.useState<{ path: string; title?: string; source?: 'artifact' | 'matter' } | null>(null)
  const [modelAuth, setModelAuth] = React.useState<ModelAuthSnapshot | null>(null)
  const [modelAuthOpen, setModelAuthOpen] = React.useState(false)
  const autoPromptedAuthRef = React.useRef(false)

  const seenIdsRef = React.useRef<Set<string>>(new Set())
  const lastSeqRef = React.useRef<number>(0)
  const lastFocusSyncRef = React.useRef<number>(0)
  const routinesSigRef = React.useRef<string>('')
  const inputRef = React.useRef<HTMLDivElement | null>(null)
  const primaryViewRef = React.useRef<PrimaryView>(primaryView)
  primaryViewRef.current = primaryView

  const bumpDataSync = React.useCallback(() => {
    setDataSyncTick((n) => n + 1)
  }, [])

  React.useEffect(() => {
    void syncTrayDnd(dnd)
  }, [dnd])

  // Color Mode (light / dark / system)
  React.useEffect(() => {
    const apply = () => {
      const dark = colorMode === 'dark' || (colorMode === 'system' && (window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false))
      document.documentElement.classList.toggle('dark', dark)
    }
    apply()
    writeUiPrefs({ colorMode })
    if (colorMode !== 'system') return
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)')
    if (!mq) return
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [colorMode])

  React.useEffect(() => {
    applyThemePalette(palette)
  }, [palette])

  React.useEffect(() => {
    writeUiPrefs({ inspectorOpen, inspectorWidth })
  }, [inspectorOpen, inspectorWidth])

  React.useEffect(() => {
    const onResize = () => setNarrowWindow(window.innerWidth < 860)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const pushToast = React.useCallback((label: string, onUndo?: () => void) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    setToasts((prev) => [...prev.slice(-2), { id, label, onUndo }])
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id))
    }, 3500)
  }, [])

  const clearUnread = React.useCallback(() => {
    unreadSeenRef.current = false
    setFirstUnreadId(null)
    setUnreadCount(0)
  }, [])

  const markUnreadSeen = React.useCallback(() => {
    unreadSeenRef.current = true
  }, [])

  // Once the user has read up to the divider, clear it when they leave the
  // chat surface again (switch view or the window loses focus/visibility).
  React.useEffect(() => {
    if (!firstUnreadId) return
    const clearIfSeenAndAway = () => {
      if (!unreadSeenRef.current) return
      if (primaryViewRef.current !== 'chat' || document.hidden || !document.hasFocus()) {
        clearUnread()
      }
    }
    const onVis = () => clearIfSeenAndAway()
    const onBlur = () => clearIfSeenAndAway()
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('blur', onBlur)
    const timer = window.setInterval(clearIfSeenAndAway, 1000)
    return () => {
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('blur', onBlur)
      window.clearInterval(timer)
    }
  }, [firstUnreadId, clearUnread])

  // Gateway History + SSE Stream
  React.useEffect(() => {
    if (!booted) return
    let cancelled = false
    let closeStream: (() => void) | undefined
    const hydrateHistory = async () => {
      try {
        const history = await fetchGatewayHistory()
        if (cancelled) return false
        historyCursorRef.current = history.nextCursor ?? null
        setHistoryHasMore(Boolean(history.hasMore))
        if (typeof history.outboxSeq === 'number') {
          lastSeqRef.current = Math.max(lastSeqRef.current, history.outboxSeq)
        }
        const hydrated = (history.items || []).map(historyItemToMessage)
        for (const m of hydrated) seenIdsRef.current.add(m.id)
        if (hydrated.length > 0) {
          setMessages((prev) => mergeTimelineTail(prev, hydrated))
          return true
        }
        return false
      } catch {
        return false
      }
    }

    // Words on another channel are not live bubbles: their place on the timeline (a fold)
    // comes from the host projection, fetched shortly after the channel activity and
    // again when the HEAD turn that produced it ends.
    let tailTimer: number | undefined
    let channelActivity = false
    const refreshTimelineTail = () => {
      window.clearTimeout(tailTimer)
      tailTimer = window.setTimeout(async () => {
        try {
          const page = await fetchGatewayHistory()
          if (cancelled) return
          const items = (page.items || []).map(historyItemToMessage)
          for (const m of items) seenIdsRef.current.add(m.id)
          setMessages((prev) => mergeTimelineTail(prev, items))
        } catch {
          // The next channel event or turn end fetches again.
        }
      }, 400)
    }
    const noteChannelActivity = () => {
      channelActivity = true
      refreshTimelineTail()
    }

    void initGatewayDiscovery()
      .then(async () => {
        if (cancelled) return
        const loaded = await hydrateHistory()
        if (cancelled) return
        closeStream = connectGatewayStream({
          afterSeq: lastSeqRef.current,
          onReady: (data) => {
            setConnected(true)
            // A (re)connected stream may have missed facts: trust presence until new ones arrive.
            setPendingReply(null)
            setHeadTurnActive(false)
            if (data.presence) {
              setPresence(data.presence)
              if (typeof data.presence.dnd === 'boolean') setDnd(data.presence.dnd)
            }
            if (!loaded && seenIdsRef.current.size === 0) {
              void hydrateHistory().then((ok) => {
                if (!ok && !cancelled) {
                  window.setTimeout(() => {
                    if (!cancelled && seenIdsRef.current.size === 0) void hydrateHistory()
                  }, 1500)
                }
              })
            }
          },
          onPresence: (next) => {
            setPresence((prev) => {
              if ((prev.busy || prev.running) && !next.busy && !next.running) bumpDataSync()
              return next
            })
            if (typeof next.dnd === 'boolean') setDnd(next.dnd)
          },
          onTurnFact: (fact) => {
            if (isHeadFact(fact) && typeof fact.seq === 'number') {
              lastHeadFactRef.current = { seq: fact.seq, epoch: fact.epoch }
              setPendingReply((mark) => (mark && settlesPending(fact, mark) ? null : mark))
            }
            if (fact.source === 'turn') setHeadTurnActive(fact.kind === 'started')
            if (fact.source === 'turn' && fact.kind !== 'started' && channelActivity) {
              channelActivity = false
              refreshTimelineTail()
            }
            setTurnProblems((prev) => applyTurnFact(prev, fact))
          },
          onTurnFactsReset: () => {
            lastHeadFactRef.current = null
            setPendingReply(null)
            setHeadTurnActive(false)
          },
          onReaction: (reaction) => {
            setReactions((prev) => {
              const next = { ...prev }
              const key = `${reaction.target}|${reaction.emoji}|${reaction.actor ?? 'user'}`
              if (reaction.action === 'added') next[key] = { target: reaction.target, emoji: reaction.emoji, actor: reaction.actor ?? 'user' }
              else delete next[key]
              return next
            })
          },
          onInbound: (record) => {
            if (record?.kind === 'inbound' && !isConversationInbound(record)) {
              noteChannelActivity()
              return
            }
            if (!record?.id || seenIdsRef.current.has(record.id)) return
            seenIdsRef.current.add(record.id)
            if ((record as { kind?: string }).kind === 'system') {
              setMessages((prev) => [...prev, { id: record.id, role: 'system', text: record.text, at: record.at }])
              return
            }
            setMessages((prev) => {
              if (prev.some((m) => m.id === record.id)) return prev
              const nowMs = Date.now()
              const pendingIdx = prev.findIndex((m) => {
                if (m.role !== 'user' || !(m.id.startsWith('user-') || m.id.startsWith('local-'))) return false
                const age = nowMs - Date.parse(m.at)
                if (!Number.isFinite(age) || age > 15_000) return false
                return m.text.trim() === record.text.trim()
              })
              if (pendingIdx >= 0) {
                return prev.map((m, idx) => (idx === pendingIdx ? { ...m, id: record.id, sendState: undefined } : m))
              }
              return [
                ...prev,
                { id: record.id, role: 'user', text: record.text, at: record.at, replyTo: record.replyTo },
              ]
            })
          },
          onOutbound: (record) => {
            if (typeof record.seq === 'number') {
              lastSeqRef.current = Math.max(lastSeqRef.current, record.seq)
            }
            if (!isConversationOutbound(record)) {
              noteChannelActivity()
              return
            }
            const msgId = record.id || `out-${record.seq}`
            if (seenIdsRef.current.has(msgId)) return
            seenIdsRef.current.add(msgId)
            const msg = outboundToChatMessage(record)
            setMessages((prev) => {
              const cardId = msg.card?.card_id
              if (cardId) {
                const existingIdx = prev.findIndex((m) => m.id === cardId || m.card?.card_id === cardId)
                if (existingIdx >= 0) {
                  return prev.map((m, idx) => (idx === existingIdx ? { ...m, card: msg.card, text: msg.text || m.text } : m))
                }
              }
              return [...prev, msg]
            })
            bumpDataSync()
            // Mark unread when the new line is genuinely unseen: another L1 view,
            // hidden/unfocused window — or the chat is open but scrolled up. The
            // scrolled-up case was invisible before 2026-12-05, which made the
            // unread count and the floating pill argue about reality.
            const away = primaryViewRef.current !== 'chat' || document.hidden || !document.hasFocus() || !chatAtBottomRef.current
            if (away) {
              setFirstUnreadId((cur) => cur ?? msgId)
              setUnreadCount((n) => n + 1)
            }
          },
          onCardUpsert: (card: RichCardRecord) => {
            if (!card?.card_id) return
            seenIdsRef.current.add(card.card_id)
            setMessages((prev) => {
              const idx = prev.findIndex((m) => m.id === card.card_id || m.card?.card_id === card.card_id)
              if (idx >= 0) {
                return prev.map((m, i) => (i === idx ? { ...m, card, text: card.summary || m.text } : m))
              }
              return [
                ...prev,
                {
                  id: card.card_id,
                  role: 'assistant',
                  text: card.summary || card.title,
                  at: card.created_at || new Date().toISOString(),
                  card,
                },
              ]
            })
            bumpDataSync()
          },
          onSurfaceFocus: (focus) => {
            if (focus.target === 'main') {
              void focusMainWindow()
              setPrimaryView('chat')
            }
          },
          onApprovalRequest: (req) => {
            if (!req?.id) return
            const msgId = `appr-${req.id}`
            if (seenIdsRef.current.has(msgId)) return
            seenIdsRef.current.add(msgId)
            const at = req.createdAt || new Date().toISOString()
            const card: ConfirmationCard = {
              cardId: `approval:${req.id}`,
              tool: req.tool || 'approval',
              detail: req.summary || req.reason || chatMessages[chatLocale()].approvalDetail,
              raisedAt: at,
            }
            setMessages((prev) => [...prev, confirmationMessage(card, msgId, at)])
          },
          onApprovalResolved: (res) => {
            if (!res?.id) return
            const approved = res.decision === 'allowed-once' || res.decision === 'approved'
            setMessages((prev) => setConfirmationStatus(prev, `approval:${res.id}`, {
              status: approved ? 'approved' : 'rejected',
              decidedAt: new Date().toISOString(),
            }))
          },
          onError: () => {
            setConnected(false)
          },
        })
      })
    return () => {
      cancelled = true
      window.clearTimeout(tailTimer)
      closeStream?.()
    }
  }, [booted, reconnectTick])

  // Lightweight M2 /gateway/status poll (channels + workers only; zero 0.x /gateway/work polling)
  React.useEffect(() => {
    if (!booted || !connected) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const snap = await fetchGatewayStatus(controller.signal)
        if (!controller.signal.aborted) {
          setGatewayStatus(snap)
          const sig = (snap.routines ?? [])
            .map((r) => `${r.name}:${r.lastRunAt ?? ''}:${r.running ? '1' : '0'}`)
            .join('|')
          if (routinesSigRef.current && sig !== routinesSigRef.current) {
            bumpDataSync()
          }
          routinesSigRef.current = sig
        }
      } catch {
        // Keep last known status snapshot.
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, 8000)
      }
    }
    void poll()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [booted, connected, statusRefreshTick, bumpDataSync])

  // Silent auto-sync when window regains focus (replaces manual refresh buttons).
  React.useEffect(() => {
    if (!booted || !connected) return
    const syncOnFocus = () => {
      if (document.hidden) return
      const now = Date.now()
      if (now - lastFocusSyncRef.current < 3000) return
      lastFocusSyncRef.current = now
      bumpDataSync()
    }
    window.addEventListener('focus', syncOnFocus)
    document.addEventListener('visibilitychange', syncOnFocus)
    return () => {
      window.removeEventListener('focus', syncOnFocus)
      document.removeEventListener('visibilitychange', syncOnFocus)
    }
  }, [booted, connected, bumpDataSync])

  // Global macOS Shortcuts (⌘1, ⌘2, ⌘3, ⌘,, ⌘., Esc)
  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey) {
        if (e.key === '1') {
          e.preventDefault()
          selectPrimaryView('chat')
          return
        }
        if (e.key === '2') {
          e.preventDefault()
          selectPrimaryView('feed')
          return
        }
        if (e.key === '3') {
          e.preventDefault()
          selectPrimaryView('goals')
          return
        }
        if (e.key === '4') {
          e.preventDefault()
          selectPrimaryView('files')
          return
        }
        if (e.key === '5') {
          e.preventDefault()
          selectPrimaryView('memory')
          return
        }
        if (e.key === '6') {
          e.preventDefault()
          selectPrimaryView('agents')
          return
        }
        if (e.key === ',') {
          e.preventDefault()
          selectPrimaryView('settings')
          return
        }
        if (e.key === '[') {
          if (returnView) {
            e.preventDefault()
            handleReturnView()
          }
          return
        }
        if (e.key === '.') {
          e.preventDefault()
          if (primaryViewRef.current === 'chat') setInspectorOpen((v) => !v)
          return
        }
      }
      if (e.key === 'Escape') {
        if (quoteTarget || quotedRef) {
          setQuoteTarget(null)
          setQuotedRef(null)
          return
        }
        if (narrowWindow && inspectorOpen) {
          setInspectorOpen(false)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [quoteTarget, quotedRef, narrowWindow, inspectorOpen, returnView, selectPrimaryView, handleReturnView])

  const pendingCards = React.useMemo(
    () => messages.filter((m) => (m.confirmation ? isOpenConfirmation(m.confirmation) : m.pendingCard && !m.resolvedLabel)),
    [messages],
  )

  // Check DeepSeek login / API key status on boot and auto-open auth modal once if unconfigured.
  React.useEffect(() => {
    if (!booted || !connected) return
    const controller = new AbortController()
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    const probe = async (attempt: number) => {
      try {
        const snap = await fetchModelAuth(controller.signal)
        if (controller.signal.aborted) return
        setModelAuth(snap)
        if (!snap.ready && !autoPromptedAuthRef.current) {
          autoPromptedAuthRef.current = true
          setModelAuthOpen(true)
        }
      } catch {
        if (!controller.signal.aborted && attempt < 2) {
          retryTimer = setTimeout(() => void probe(attempt + 1), 1500)
        }
      }
    }
    void probe(0)
    return () => {
      controller.abort()
      if (retryTimer) clearTimeout(retryTimer)
    }
  }, [booted, connected, statusRefreshTick])

  // Sync delivered artifacts from host for right-rail & inline preview lookup.
  React.useEffect(() => {
    if (!booted || !connected) return
    const controller = new AbortController()
    void fetchArtifacts(undefined, 20, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setArtifacts(res.artifacts ?? [])
      })
      .catch(() => {
        // Best-effort artifacts fetch.
      })
    return () => controller.abort()
  }, [booted, connected, dataSyncTick])

  const [recentFiles, setRecentFiles] = React.useState<RecentArtifactItem[]>([])

  // One older page per call, prepended. The cursor is opaque — the host walks
  // the session chain; the client only remembers where the oldest page ended.
  const handleLoadOlder = React.useCallback(async (): Promise<boolean> => {
    const cursor = historyCursorRef.current
    if (!cursor) return false
    try {
      const page = await fetchGatewayHistory(cursor)
      historyCursorRef.current = page.nextCursor ?? null
      setHistoryHasMore(Boolean(page.hasMore))
      const older = (page.items || []).map(historyItemToMessage)
      if (!older.length) return false
      for (const m of older) seenIdsRef.current.add(m.id)
      setMessages((prev) => prependTimelinePage(prev, older))
      return true
    } catch {
      return false
    }
  }, [])

  const handleJumpToPending = () => {
    setPrimaryView('chat')
    const target = pendingCards[0]
    if (!target) return
    window.setTimeout(() => {
      const el = document.getElementById(`msg-${target.id}`)
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      setHighlightedCardId(target.id)
      window.setTimeout(() => setHighlightedCardId(null), 650)
    }, 30)
  }

  const dispatchMessage = async (
    localId: string,
    text: string,
    replyTo?: ReplyRef,
    attachments: OutgoingAttachment[] = [],
  ) => {
    setSending(true)
    setSentTick((tick) => tick + 1)
    clearUnread()
    try {
      const { envelopeId, factSeq, factEpoch } = await sendInboundMessage({
        text: text.trim(),
        ...(attachments.length ? { attachments } : {}),
        ...(replyTo ? { replyTo } : {}),
      })
      if (envelopeId && envelopeId !== localId) {
        setMessages((prev) => prev.map((msg) => (msg.id === localId ? { ...msg, id: envelopeId, sendState: undefined } : msg)))
        seenIdsRef.current.add(localId)
        seenIdsRef.current.add(envelopeId)
      } else {
        setMessages((prev) => prev.map((msg) => (msg.id === localId ? { ...msg, sendState: undefined } : msg)))
      }
      if (typeof factSeq === 'number') {
        const mark = { seq: factSeq, epoch: factEpoch }
        const last = lastHeadFactRef.current
        // The turn may already have started (or ended) before this response arrived.
        if (!(last && last.epoch === mark.epoch && last.seq > mark.seq)) setPendingReply(mark)
      }
    } catch {
      setMessages((prev) => prev.map((msg) => (msg.id === localId ? { ...msg, sendState: 'failed' } : msg)))
      pushToast(chatMessages[chatLocale()].sendFailed)
    } finally {
      setSending(false)
    }
  }

  const handleSend = async (
    text: string,
    files: AttachmentDraft[],
    _mentions: MentionRef[] = [],
    replyTo?: ReplyRef,
  ) => {
    const localId = `user-${Date.now()}`
    const isRefQuote = Boolean(
      replyTo?.envelopeId?.startsWith('whale://matter/') || replyTo?.envelopeId?.startsWith('whale://feed/'),
    )
    const safeTitle = (replyTo?.excerpt || '').replace(/[\[\]\n]/g, ' ').trim()
    const effectiveText = isRefQuote
      ? `> [${safeTitle}](${replyTo!.envelopeId})\n\n${text.trim()}`
      : text.trim()
    const effectiveReplyTo = isRefQuote ? undefined : replyTo
    // Attachments ride with the message into DSH's attachment store; the echo shows them
    // as the replay will (file rows, pasted images inline).
    const outgoing: OutgoingAttachment[] = files.map(({ id: _id, preview: _preview, ...a }) => a)
    setMessages((prev) => [
      ...prev,
      {
        id: localId,
        role: 'user',
        text: effectiveText,
        at: new Date().toISOString(),
        replyTo: effectiveReplyTo,
        sendState: 'sending',
        ...(outgoing.length ? { blocks: attachmentEchoBlocks(files), outgoing } : {}),
      },
    ])
    setQuoteTarget(null)
    setQuotedRef(null)
    await dispatchMessage(localId, effectiveText, effectiveReplyTo, outgoing)
  }

  const handleRetrySend = (msg: ChatMessage) => {
    setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, sendState: 'sending' } : m)))
    void dispatchMessage(msg.id, msg.text, msg.replyTo, msg.outgoing)
  }

  const handleConfirmation = async (cardId: string, approve: boolean) => {
    setMessages((prev) => setConfirmationStatus(prev, cardId, { status: approve ? 'approving' : 'rejecting' }))
    try {
      const approvalId = cardId.startsWith('approval:') ? cardId.slice('approval:'.length) : cardId
      await submitGatewayApproval(approvalId, approve)
      setMessages((prev) => setConfirmationStatus(prev, cardId, {
        status: approve ? 'approved' : 'rejected',
        decidedAt: new Date().toISOString(),
      }))
    } catch (error) {
      const status = (error as { status?: number }).status
      setMessages((prev) => setConfirmationStatus(prev, cardId, status === 409
        ? { status: 'gone', decidedAt: new Date().toISOString() }
        : { status: 'pending', error: error instanceof Error ? error.message : chatMessages[chatLocale()].notSynced }))
    }
  }

  const handleCardAction = async (msg: ChatMessage, actionId: string, label: string, comment?: string) => {
    try {
      await submitCardAction({
        cardId: msg.id,
        taskId: msg.taskId,
        actionId,
        kind: msg.workCard === 'delivery' ? 'acceptance' : 'approval',
        label,
        comment,
      })
      setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, resolvedLabel: label } : m)))
      pushToast(label)
    } catch {
      pushToast(chatMessages[chatLocale()].notSynced)
    }
  }

  const handleToggleDnd = () => {
    const next = !dnd
    setDnd(next)
    void updateGatewayPresence({ dnd: next }).catch(() => {
      setDnd(!next)
      pushToast(chatMessages[chatLocale()].dndFailed)
    })
  }

  const handleOpenExternalPath = (pathOrUrl: string) => {
    void openPathWithSystem(pathOrUrl).then((outcome) => {
      if (outcome === 'copied') pushToast(chatMessages[chatLocale()].pathCopied)
    })
  }

  const handleOpenPath = (pathOrUrl: string, titleHint?: string) => {
    const route = resolveLocalOpen(pathOrUrl, {
      artifactPaths: [...artifacts.map((a) => a.path), ...mentionSources.artifacts.map((a) => a.path)],
      memoryRoot: mentionSources.memory?.hot?.rootDir,
      skills: gatewayStatus?.skills ?? [],
      sources: mentionSources.sources,
    })
    if (route.kind === 'source') {
      setNotesSelection({ source: route.source, path: route.path })
      jumpToView('notes')
      return
    }
    if (route.kind === 'skill') {
      setSkillPreview(route.name)
      return
    }
    if (route.kind === 'preview') {
      setPreviewArtifact({ path: pathOrUrl, title: titleHint || artifacts.find((a) => a.path === pathOrUrl)?.title })
      return
    }
    if (route.kind === 'memory') {
      setMemoryPath(route.path)
      jumpToView('memory')
      return
    }
    handleOpenExternalPath(pathOrUrl)
  }

  const navigateWhale = (address: WhaleAddress): boolean => {
    const { kind, id } = address
    if (kind === 'sticker') {
      // Stickers are expressions, not destinations: the reference renders inline as the
      // image itself, so a stray plain-text link has nowhere meaningful to navigate.
      // Report handled rather than crying "target missing" at her own expression.
      return true
    }
    if (kind === 'chat') {
      jumpToView('chat')
      const seq = address.anchor ? Number(address.anchor.slice('seq:'.length)) : NaN
      if (id && Number.isSafeInteger(seq)) {
        const hit = findAnchoredMessage(messages, id, seq)
        if (hit) {
          setChatJump({ id: hit.id, nonce: Date.now() })
        } else {
          void (async () => {
            let merged = messages
            const fetchedPages: ChatMessage[][] = []
            let found: ChatMessage | null = null
            for (let i = 0; i < 10; i += 1) {
              const cursor = historyCursorRef.current
              if (!cursor) break
              try {
                const page = await fetchGatewayHistory(cursor)
                historyCursorRef.current = page.nextCursor ?? null
                setHistoryHasMore(Boolean(page.hasMore))
                const older = (page.items || []).map(historyItemToMessage)
                if (!older.length) break
                for (const m of older) seenIdsRef.current.add(m.id)
                fetchedPages.push(older)
                merged = prependTimelinePage(merged, older)
                found = findAnchoredMessage(merged, id, seq)
                if (found || !page.hasMore) break
              } catch {
                break
              }
            }
            if (fetchedPages.length > 0) {
              setMessages((prev) => fetchedPages.reduce((acc, batch) => prependTimelinePage(acc, batch), prev))
            }
            if (found) {
              setChatJump({ id: found.id, nonce: Date.now() })
            } else {
              pushToast(chatMessages[chatLocale()].anchorMissing)
            }
          })()
        }
      }
      return true
    }
    if (kind === 'feed') {
      setFocusFeedId(id ?? null)
      jumpToView('feed')
      return true
    }
    if (kind === 'matter' || kind === 'goal' || kind === 'schedule') {
      if (id) setFocusMatter({ id, nonce: Date.now() })
      jumpToView('goals')
      return true
    }
    if (kind === 'worker' || kind === 'agent') {
      if (id) setSelectedAgentId(kind === 'worker' ? workerAgentId(id) : id)
      jumpToView('agents')
      return true
    }
    if (kind === 'memory') {
      setMemoryPath(memoryAddressToPath(address) ?? DEFAULT_MEMORY_PATH)
      jumpToView('memory')
      return true
    }
    if (kind === 'notes') {
      const next = notesAddressToSelection(address)
      if (!next) return false
      setNotesSelection(next)
      setPrimaryView('notes')
      return true
    }
    if (kind === 'files') {
      setFilesSelection(filesAddressToSelection(address) ?? null)
      setPrimaryView('files')
      return true
    }
    if (kind === 'skill') {
      setSettingsCategory('capabilities')
      setPrimaryView('settings')
      return true
    }
    if (kind === 'settings') {
      if (id === 'model') {
        setModelAuthOpen(true)
        return true
      }
      if (id === 'appearance' || id === 'channels' || id === 'capabilities') setSettingsCategory(id)
      setPrimaryView('settings')
      return true
    }
    return false
  }

  const chatWords = chatMessages[chatLocale()]
  const mentionSources = useMentionSources(connected, dataSyncTick, gatewayStatus)
  // L3 「近期文件」 shares the exact same file sources as L1 「文件」 (deliverables + attachments).
  const fileSourceIds = mentionSources.sources
    .filter((src) => src.section === 'files')
    .map((src) => src.id)
    .join(',')
  React.useEffect(() => {
    if (!booted || !connected || !inspectorOpen || !fileSourceIds) return
    const controller = new AbortController()
    void Promise.all(
      fileSourceIds.split(',').map(async (source) =>
        (await fetchLibraryList(source, '', controller.signal)).map((e) => ({ ...(e as LibraryFileEntry), source })),
      ),
    )
      .then((lists) => {
        if (controller.signal.aborted) return
        const merged = lists
          .flat()
          .sort((a, b) => String(b.addedAt ?? b.mtime).localeCompare(String(a.addedAt ?? a.mtime)))
          .slice(0, 5)
          .map<RecentArtifactItem>((e) => ({
            source: e.source,
            id: e.path,
            name: e.title || e.name,
            kind: e.type === 'image' ? 'image' : 'file',
          }))
        setRecentFiles(merged)
      })
      .catch(() => {
        // Best-effort recent files preview in right rail.
      })
    return () => controller.abort()
  }, [booted, connected, inspectorOpen, fileSourceIds, dataSyncTick])
  // Note-library files are looked up only while `@` is being typed: no index, no preload.
  const [libraryHits, setLibraryHits] = React.useState<MentionRef[]>([])
  const hasLibrary = mentionSources.sources.length > 0
  const mentionQueryTimer = React.useRef<number | null>(null)
  const handleMentionQuery = React.useCallback((query: string) => {
    if (mentionQueryTimer.current) window.clearTimeout(mentionQueryTimer.current)
    if (!query || !hasLibrary) {
      setLibraryHits([])
      return
    }
    mentionQueryTimer.current = window.setTimeout(() => {
      void searchLibrary(query)
        .then((hits) => setLibraryHits(libraryHitCandidates(hits, mentionSources.sources)))
        .catch((err) => {
          console.warn('library search failed', err)
          setLibraryHits([])
        })
    }, 150)
  }, [hasLibrary, mentionSources.sources])
  const mentionCandidates = React.useMemo(
    () => [...buildMentionCandidates(mentionSources, chatWords.hotMemory), ...libraryHits],
    [mentionSources, chatWords.hotMemory, libraryHits],
  )

  const pushLocalPanel = (panel: LocalPanel) => {
    setMessages((prev) => [...prev, { id: `local-${Date.now()}`, role: 'system', text: panel.title, at: new Date().toISOString(), panel }])
  }

  const slashCandidates: MentionRef[] = [
    {
      id: 'activity',
      kind: 'command',
      label: 'activity',
      detail: chatWords.slashActivity,
      onExecute: () => {
        void fetchAgents()
          .then((res) => pushLocalPanel(activityPanel(chatWords, res.agents ?? [], presence.personaName || chatWords.defaultPersonaName)))
          .catch(() => pushToast(chatWords.slashFailed))
      },
    },
    {
      id: 'memory',
      kind: 'command',
      label: 'memory',
      detail: chatWords.slashMemory,
      onExecute: () => {
        void fetchMemoryCqrs()
          .then((memory) => pushLocalPanel(memoryPanel(chatWords, gatewayStatus, memory)))
          .catch(() => pushToast(chatWords.slashFailed))
      },
    },
    {
      id: 'usage',
      kind: 'command',
      label: 'usage',
      detail: chatWords.slashUsage,
      onExecute: () => {
        void fetchHeadContext()
          .then((ctx) => pushLocalPanel(usagePanel(chatWords, ctx)))
          .catch(() => pushToast(chatWords.slashFailed))
      },
    },
    {
      id: 'context',
      kind: 'command',
      label: 'context',
      detail: chatWords.slashContext,
      onExecute: () => {
        void fetchHeadContext()
          .then((ctx) => pushLocalPanel(contextPanel(chatWords, ctx)))
          .catch(() => pushToast(chatWords.slashFailed))
      },
    },
    {
      id: 'skills',
      kind: 'command',
      label: 'skills',
      detail: chatWords.slashSkills,
      onExecute: () => pushLocalPanel(skillsPanel(chatWords, gatewayStatus)),
    },
  ]

  const openMemoryHome = () => {
    setMemoryPath(DEFAULT_MEMORY_PATH)
    jumpToView('memory')
  }

  const openFilesHome = () => {
    setFilesSelection(null)
    jumpToView('files')
  }

  const handleOpenRecentFile = (sel: { source: string; id: string }) => {
    setRecentFilePreview(sel)
  }

  const openWhaleUri = (uri: string) => {
    const address = parseWhaleUri(uri)
    if (!address || !navigateWhale(address)) pushToast(chatMessages[chatLocale()].targetMissing)
  }

  const handleRichCardOpen = (target: string, titleHint?: string) => {
    if (isWhaleUri(target)) {
      openWhaleUri(target)
      return
    }
    handleOpenPath(target, titleHint)
  }

  const handleRichCardSubmit = async (payload: {
    card_id: string
    action_id?: string
    label?: string
    values?: Record<string, unknown>
    summary?: string
  }): Promise<{ ok: boolean; error?: string }> => {
    const res = await submitRichCardAction(payload)
    if (res.card) {
      setMessages((prev) =>
        prev.map((m) => (m.id === res.card!.card_id || m.card?.card_id === res.card!.card_id ? { ...m, card: res.card } : m)),
      )
    }
    if (res.ok) {
      bumpDataSync()
      return { ok: true }
    }
    return { ok: false, error: res.error || (res.alreadySettled ? chatWords.cardSettled : chatWords.submitFailed) }
  }

  const handleSetWorkKey = (key: string) => {
    saveWorkKey(key)
    setStatusRefreshTick((t) => t + 1)
  }

  const startInspectorResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = inspectorWidth
    setResizingInspector(true)
    const onMove = (ev: PointerEvent) => {
      const raw = startW + (startX - ev.clientX)
      const clamped = Math.max(280, Math.min(440, raw))
      const snapped = Math.abs(clamped - 340) <= 10 ? 340 : clamped
      setInspectorWidth(snapped)
    }
    const onUp = () => {
      setResizingInspector(false)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  if (!booted) {
    return <SetupScreen onReady={() => setBooted(true)} />
  }

  const hasRunningWorker = Boolean(presence.workers?.some((w) => w.running || w.status === 'running'))
  const effectiveBusy = Boolean(presence.running || headTurnActive || pendingReply || (presence.busy && !hasRunningWorker))

  const coreState: CoreAgentState = dnd
    ? 'dnd'
    : pendingCards.length > 0
      ? 'waiting_user'
      : effectiveBusy
        ? 'working'
        : presence.coreState || 'idle'

  const personaName = presence.personaName || chatWords.defaultPersonaName
  const fileSources = mentionSources.sources.filter((src) => src.section === 'files')
  const noteSources = mentionSources.sources.filter((src) => src.section === 'notes')
  const notesMounted = noteSources.length > 0
  notesMountedRef.current = notesMounted
  // Worker presence as a key: 「后台」 refetches whenever a Worker starts, ends or changes state.
  const workerStateKey = (presence.workers ?? []).map((w) => `${w.worker_id}:${w.status}`).join(',')
  const runningWorkerKey = (presence.workers ?? []).filter((w) => w.running || w.status === 'running').map((w) => w.worker_id).join(',')

  return (
    <WhaleNavProvider value={(target) => handleRichCardOpen(target)}>
    <div
      data-sidebar-collapsed={sidebarCollapsed ? 'true' : undefined}
      data-tauri={isTauri ? 'true' : undefined}
      className="h-screen w-screen overflow-hidden flex bg-[var(--bg-canvas)] text-[var(--text-primary)]"
    >
      {/* L1 左侧固定主导航（永不自动隐藏，保持空间恒常性；仅响应用户主动收起） */}
      <PrimaryNav
        active={primaryView}
        onSelect={selectPrimaryView}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
        hasUnreadChat={unreadCount > 0}
        hasUnreadFeed={feedUnreadCount > 0}
        feedUnreadCount={feedUnreadCount}
        hasPendingApproval={pendingCards.length > 0}
        hasRunningAgents={runningWorkerKey !== ''}
        connected={connected}
        hasNotes={notesMounted}
        isTauri={isTauri}
      />

      {/* L2 主内容纸面（Layer 0 满窗平贴） */}
      <div className="flex-1 min-w-0 h-full flex relative">
        {returnView && returnView !== primaryView && (
          <div
            className={cn(
              'fixed top-2 z-30 flex items-center animate-popover-in',
              sidebarCollapsed
                ? isTauri ? 'left-[122px]' : 'left-[56px]'
                : 'left-[208px]',
            )}
          >
            <Button
              variant="chrome"
              onClick={handleReturnView}
              aria-label={navWords.back}
              tooltip={navWords.backHint}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
          </div>
        )}
        <div className={cn('flex-1 min-w-0 h-full flex', primaryView !== 'chat' && 'hidden')}>
          <main className="elevated-panel flex-1 min-w-0 h-full flex flex-col relative overflow-hidden">
            <TopBar
              personaName={personaName}
              connected={connected}
              coreState={coreState}
              activity={presence.activity}
              pendingCount={pendingCards.length}
              workers={presence.workers ?? []}
              onOpenBackground={() => jumpToView('agents')}
              inspectorOpen={inspectorOpen}
              onJumpToPending={handleJumpToPending}
              onToggleInspector={() => setInspectorOpen((v) => !v)}
            />

            <MessageStream
              reactions={reactions}
              messages={messages}
              connected={connected}
              busy={effectiveBusy}
              turnProblems={turnProblems}
              onDismissTurnProblem={(key) => setTurnProblems((prev) => dismissTurnProblem(prev, key))}
              personaName={personaName}
              highlightedCardId={highlightedCardId}
              surfaceVisible={primaryView === 'chat'}
              jumpRequest={chatJump}
              sentTick={sentTick}
              firstUnreadId={firstUnreadId}
              unreadCount={unreadCount}
              onClearUnread={clearUnread}
              onUnreadSeen={markUnreadSeen}
              onRetrySend={handleRetrySend}
              onRetryConnect={() => setReconnectTick((t) => t + 1)}
              onCardAction={handleCardAction}
              onConfirmationDecide={handleConfirmation}
              onOpenFile={handleOpenPath}
              onRichCardOpen={handleRichCardOpen}
              onRichCardSubmit={handleRichCardSubmit}
              onLoadOlder={handleLoadOlder}
            hasOlder={historyHasMore}
            onQuoteMessage={(msg) => {
                setQuoteTarget(msg)
                inputRef.current?.focus()
              }}
              onAtBottomChange={(at) => { chatAtBottomRef.current = at }}
              onReactMessage={(msg, emoji) => {
                // Fire-and-report: the gateway records the visible system line and forwards
                // the emotional signal to the agent as a channel event, not a message.
                const excerpt = (msg.text || '').replace(/\s+/g, ' ').trim().slice(0, 120)
                void postReaction({ emoji, excerpt, role: msg.role === 'assistant' ? 'assistant' : 'user', target: msg.id })
                  .catch(() => {})
              }}
            />

            <PromptComposer
              disabled={!connected}
              sending={sending}
              inputRef={inputRef}
              quoting={quoteTarget ? {
                ref: {
                  envelopeId: quoteTarget.id,
                  excerpt: (quoteTarget.card?.summary || quoteTarget.card?.title || quoteTarget.text || '').replace(/\s+/g, ' ').trim().slice(0, 200),
                },
                sender: quoteTarget.role === 'user' ? chatWords.you : personaName,
                text: quoteTarget.card?.title || quoteTarget.text,
              } : quotedRef ? {
                ref: {
                  envelopeId: quotedRef.uri,
                  excerpt: quotedRef.title,
                },
                sender: quotedRef.kind === 'feed'
                  ? feedMessages[feedLocale()].title
                  : quotedRef.kind === 'files'
                    ? navWords.files
                    : quotedRef.kind === 'memory'
                      ? navWords.memory
                      : mattersMessages[mattersLocale()].title,
                text: quotedRef.title,
              } : null}
              onCancelQuote={() => {
                setQuoteTarget(null)
                setQuotedRef(null)
              }}
              onJumpToQuote={(id) => {
                if (id.startsWith('whale://')) openWhaleUri(id)
                else setChatJump({ id, nonce: Date.now() })
              }}
              onAttachError={(name) => pushToast(chatWords.attachFailed(name))}
              onSend={handleSend}
              mentionCandidates={mentionCandidates}
              onMentionQuery={handleMentionQuery}
              slashCandidates={slashCandidates}
            />
          </main>

          {/* L3 当前助手信息栏（宽窗平滑滑出/收回，窄窗 <860px 自动退化为覆盖浮层） */}
          {!narrowWindow && (
            <div
              aria-hidden={!inspectorOpen}
              className={cn(
                'relative h-full shrink-0 flex overflow-hidden',
                !resizingInspector && 'transition-[width,opacity] duration-200 ease-[var(--ease-panel)]',
                inspectorOpen ? 'opacity-100' : 'opacity-0 pointer-events-none',
              )}
              style={{ width: inspectorOpen ? inspectorWidth : 0 }}
            >
              {inspectorOpen && (
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={chatWords.resizeSidebar}
                  onPointerDown={startInspectorResize}
                  className={cn(
                    'absolute left-0 top-0 bottom-0 w-1.5 -translate-x-1/2 z-20 cursor-col-resize hover:bg-[var(--accent-soft)]/50 transition-colors',
                    resizingInspector && 'bg-[var(--accent-primary)]/40',
                  )}
                />
              )}
              <div className="h-full shrink-0 flex" style={{ width: inspectorWidth }}>
                <AgentInfoPanel
                  personaName={personaName}
                  connected={connected}
                  dnd={dnd}
                  onToggleDnd={handleToggleDnd}
                  onClose={() => setInspectorOpen(false)}
                  workers={gatewayStatus?.workers ?? []}
                  routines={gatewayStatus?.routines ?? []}
                  onOpenLibrary={openMemoryHome}
                  onOpenBackground={() => jumpToView('agents')}
                  recentFiles={recentFiles}
                  onOpenFile={handleOpenRecentFile}
                  onOpenFiles={openFilesHome}
                  refreshTick={dataSyncTick}
                  onToast={pushToast}
                />
              </div>
            </div>
          )}

          {inspectorOpen && narrowWindow && (
            <div
              onClick={() => setInspectorOpen(false)}
              className="absolute inset-0 z-40 bg-black/20 backdrop-blur-[1px] flex justify-end p-2.5 animate-backdrop-in"
            >
              <div
                onClick={(e) => e.stopPropagation()}
                className="h-full w-[320px] max-w-[90vw] flex animate-drawer-in-right"
              >
                <AgentInfoPanel
                  personaName={personaName}
                  connected={connected}
                  dnd={dnd}
                  onToggleDnd={handleToggleDnd}
                  onClose={() => setInspectorOpen(false)}
                  workers={gatewayStatus?.workers ?? []}
                  routines={gatewayStatus?.routines ?? []}
                  onOpenLibrary={openMemoryHome}
                  onOpenBackground={() => jumpToView('agents')}
                  recentFiles={recentFiles}
                  onOpenFile={handleOpenRecentFile}
                  onOpenFiles={openFilesHome}
                  refreshTick={dataSyncTick}
                  onToast={pushToast}
                />
              </div>
            </div>
          )}
        </div>

        {isViewMounted('files') && (
          <div className={primaryView === 'files' ? 'flex-1 min-w-0 h-full flex' : 'hidden'}>
            <FilesView
              connected={connected}
              sources={fileSources}
              selection={filesSelection}
              onSelect={setFilesSelection}
              onOpenExternal={handleOpenExternalPath}
              onOpenGoal={(goalId, goalTitle) => {
                setFocusMatter({ id: goalId, title: goalTitle, nonce: Date.now() })
                jumpToView('goals')
              }}
              onOpenMessage={(ref) => openWhaleUri(formatWhaleUri('chat', [ref.sessionId], `seq:${ref.seq}`))}
              onQuoteFile={(uri, title) => {
                setQuoteTarget(null)
                setQuotedRef({ kind: 'files', uri, title })
                selectPrimaryView('chat')
                setTimeout(() => inputRef.current?.focus(), 60)
              }}
              refreshTick={dataSyncTick}
            />
          </div>
        )}

        {isViewMounted('notes') && notesMounted && (
          <div className={primaryView === 'notes' ? 'flex-1 min-w-0 h-full flex' : 'hidden'}>
            <NotesView
              connected={connected}
              sources={noteSources}
              selection={notesSelection}
              onSelect={setNotesSelection}
              onOpenExternal={handleOpenExternalPath}
              refreshTick={dataSyncTick}
            />
          </div>
        )}

        {isViewMounted('feed') && (
          <div className={primaryView === 'feed' ? 'flex-1 min-w-0 h-full flex' : 'hidden'}>
            <FeedView
              connected={connected}
              focusEntryId={focusFeedId}
              refreshTick={dataSyncTick}
              onUnreadChange={setFeedUnreadCount}
              onOpenMatter={(id) => {
                setFocusMatter({ id, nonce: Date.now() })
                jumpToView('goals')
              }}
              onToast={pushToast}
              onBringToChat={(entry: FeedEntry) => {
                const snippet = (entry.card?.title || entry.body || '').replace(/\s+/g, ' ').trim().slice(0, 80)
                setQuoteTarget(null)
                setQuotedRef({ uri: `whale://feed/${entry.id}`, kind: 'feed', title: snippet || feedMessages[feedLocale()].title })
                setPrimaryView('chat')
                window.requestAnimationFrame(() => inputRef.current?.focus())
              }}
            />
          </div>
        )}

        {isViewMounted('memory') && (
          <div className={primaryView === 'memory' ? 'flex-1 min-w-0 h-full flex' : 'hidden'}>
            <MemoryView
              connected={connected}
              path={memoryPath}
              onSelectPath={setMemoryPath}
              skills={gatewayStatus?.skills ?? []}
              onOpenSkill={setSkillPreview}
              onQuoteMemory={({ path, title }) => {
                setQuotedRef({ uri: `whale://memory/${path}`, kind: 'memory', title })
                setPrimaryView('chat')
                window.requestAnimationFrame(() => inputRef.current?.focus())
              }}
              refreshTick={dataSyncTick}
              onToast={pushToast}
            />
          </div>
        )}

        {isViewMounted('goals') && (
          <div className={primaryView === 'goals' ? 'flex-1 min-w-0 h-full flex' : 'hidden'}>
            <MattersView
              connected={connected}
              focusRequest={focusMatter}
              refreshTick={dataSyncTick}
              onToast={pushToast}
              onOpenRef={(ref) => {
                if (ref.startsWith('whale://')) {
                  openWhaleUri(ref)
                  return
                }
                if (/\.(md|markdown|mdx|txt|json|csv|ya?ml|png|jpe?g|webp|gif|svg)$/i.test(ref)) {
                  const title = ref.split('/').filter(Boolean).pop() || ref
                  setPreviewArtifact({ path: ref, title, source: 'matter' })
                  return
                }
                handleOpenPath(ref)
              }}
              onBringToChat={(id, title, customPrompt) => {
                setPrimaryView('chat')
                if (customPrompt) {
                  window.requestAnimationFrame(() => {
                    const el = inputRef.current
                    if (!el) return
                    el.focus()
                    el.textContent = customPrompt
                    el.dispatchEvent(new Event('input', { bubbles: true }))
                  })
                  return
                }
                setQuoteTarget(null)
                setQuotedRef({ uri: `whale://matter/${id}`, kind: 'matter', title })
                window.requestAnimationFrame(() => inputRef.current?.focus())
              }}
            />
          </div>
        )}

        {isViewMounted('agents') && (
          <div className={primaryView === 'agents' ? 'flex-1 min-w-0 h-full flex' : 'hidden'}>
            <AgentsView
              connected={connected}
              personaName={personaName}
              selectedId={selectedAgentId}
              onSelect={setSelectedAgentId}
              refreshKey={`${dataSyncTick}:${workerStateKey}`}
              onOpenGoals={() => jumpToView('goals')}
              onOpenMemory={openMemoryHome}
              onToast={pushToast}
            />
          </div>
        )}

        {isViewMounted('settings') && (
          <div className={primaryView === 'settings' ? 'flex-1 min-w-0 h-full flex' : 'hidden'}>
            <SettingsView
              category={settingsCategory}
              onSelectCategory={setSettingsCategory}
              connected={connected}
              gatewayStatus={gatewayStatus}
              modelAuth={modelAuth}
              onOpenModelAuth={() => setModelAuthOpen(true)}
              colorMode={colorMode}
              onChangeColorMode={setColorMode}
              palette={palette}
              onSelectPalette={setPalette}
              onSetWorkKey={handleSetWorkKey}
              onOpenSkill={setSkillPreview}
              dnd={dnd}
              onToggleDnd={handleToggleDnd}
            />
          </div>
        )}
      </div>

      {modelAuthOpen && (
        <DeepSeekAuthModal
          snapshot={modelAuth}
          onUpdated={(next) => {
            setModelAuth(next)
            setStatusRefreshTick((t) => t + 1)
          }}
          onClose={() => setModelAuthOpen(false)}
          onToast={pushToast}
        />
      )}

      {recentFilePreview && (
        <LibraryFilePreviewModal
          selection={recentFilePreview}
          refreshTick={dataSyncTick}
          onClose={() => setRecentFilePreview(null)}
          onOpenExternal={(p) => handleOpenExternalPath(p)}
        />
      )}

      {previewArtifact && (
        <ArtifactPreviewModal
          path={previewArtifact.path}
          title={previewArtifact.title}
          source={previewArtifact.source}
          onClose={() => setPreviewArtifact(null)}
          onOpenExternal={(p) => handleOpenExternalPath(p)}
        />
      )}

      {skillPreview && (
        <SkillPreviewModal
          name={skillPreview}
          onClose={() => setSkillPreview(null)}
          onRevealFolder={(dir) => handleOpenExternalPath(dir)}
        />
      )}

      <ToastStack items={toasts} onDismiss={(id) => setToasts((prev) => prev.filter((item) => item.id !== id))} />
      <TooltipHost />
    </div>
    </WhaleNavProvider>
  )
}
