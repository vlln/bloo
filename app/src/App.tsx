import * as React from 'react'
import { TopBar } from '@/components/chat/TopBar'
import { MessageStream } from '@/components/chat/MessageStream'
import { findAnchoredMessage, type ChatMessage } from '@/components/chat/message-model'
import { PromptComposer, type AttachmentDraft, type MentionRef } from '@/components/chat/PromptComposer'
import { PrimaryNav, type PrimaryView } from '@/components/nav/PrimaryNav'
import { MobileTabBar, type MobileTabId } from '@/components/nav/MobileTabBar'
import { MobileMoreView } from '@/components/nav/MobileMoreView'
import { navLocale, navMessages } from '@/components/nav/nav-text'
import { BackButton } from '@/components/ui/button'
import { TopBarChromeProvider } from '@/components/ui/view-top-bar'
import { FeedView } from '@/components/feed/FeedView'
import { feedLocale, feedMessages } from '@/components/feed/feed-text'
import { fetchFeed, type FeedEntry } from '@/lib/growth-api'
import { fetchUserProfile, type UserProfileSnapshot } from '@/shared/api/profile'
import { fetchMatters } from '@/lib/matters-api'
import {
  decideNotificationRoute,
  dispatchNativeNotification,
  findDuePersonalMatters,
  queryFullscreenSpace,
  syncDockBadge,
  type LiveNotificationEvent,
} from '@/lib/notifications'
import { DEFAULT_MEMORY_PATH, MemoryView, memoryAddressToPath } from '@/components/memory/MemoryView'
import { NotesView, notesAddressToSelection, type NotesSelection } from '@/components/library/NotesView'
import { FilesView, LibraryFilePreviewModal, filesAddressToSelection, type FilesSelection } from '@/components/library/FilesView'
import { dispatchClosePopovers } from '@/components/ui/popover-menu'
import { AgentInfoPanel } from '@/components/agent/AgentInfoPanel'
import { MattersView } from '@/components/matters/MattersView'
import { mattersLocale, mattersMessages } from '@/components/matters/matters-text'
import { SettingsView, type ColorMode, type SettingsCategory } from '@/components/settings/SettingsView'
import { SetupScreen } from '@/components/setup/SetupScreen'
import { ToastStack, type ToastItem, type ToastTone } from '@/components/ui/toast'
import { TooltipHost } from '@/components/ui/tooltip-host'
import { ArtifactPreviewModal } from '@/components/library/ArtifactPreviewModal'
import { isOpenConfirmation, setConfirmationStatus } from '@/components/work/confirmation-flow'
import {
  activeAuthToken,
  fetchReactions,
  fetchArtifacts,
  fetchGatewayHistory,
  fetchGatewayStatus,
  fetchModelAuth,
  hasRelaySession,
  isTauriRuntime,
  onInboxFlushed,
  openPathWithSystem,
  saveWorkKey,
  postReaction,
  sendInboundMessage,
  submitCardAction,
  submitGatewayApproval,
  submitRichCardAction,
  subscribeRelayStatus,
  syncTrayDnd,
  updateGatewayPresence,
  type ArtifactRecord,
  type CoreAgentState,
  type GatewayStatusSnapshot,
  type ModelAuthSnapshot,
  type OutgoingAttachment,
  type PresenceState,
  type ReplyRef,
} from '@/lib/gateway'
import { attachmentEchoBlocks, historyItemToMessage, prependTimelinePage } from '@/lib/timeline'
import { dismissTurnProblem, type PendingMark, type TurnProblems } from '@/lib/turn-facts'
import {
  applyThemeSelection,
  readDarkTheme,
  readLightTheme,
  writeDarkTheme,
  writeLightTheme,
  type DarkTheme,
  type LightTheme,
} from '@/lib/theme'
import { readUiPrefs, writeUiPrefs } from '@/lib/ui-prefs'
import { useEscapeLayer } from '@/lib/escape-stack'
import { getGlassTier } from '@/lib/quick-hotkey'
import { shouldClearUnread } from '@/lib/unread'
import { cn } from '@/lib/utils'
import { AgentsView, HEAD_AGENT_ID, workerAgentId } from '@/components/agents/AgentsView'
import { resolveLocalOpen } from '@/lib/open-target'
import { SkillPreviewModal } from '@/components/skills/SkillPreviewModal'
import { FeedbackModal } from '@/components/feedback/FeedbackModal'
import { CommandPalette } from '@/components/command/CommandPalette'
import { OPEN_FEEDBACK_EVENT, type OpenFeedbackDetail } from '@/lib/feedback-api'
import { formatWhaleUri, isWhaleUri, parseWhaleUri, WhaleNavProvider, type WhaleAddress } from '@/lib/whale-nav'
import { resolveSettingsTarget, type SettingsSubViewId } from '../../host/protocol/app-map.mjs'
import { useChatCommands } from '@/components/chat/useChatCommands'
import { useGatewayStream } from '@/components/chat/useGatewayStream'
import type { LocalPanel } from '@/components/chat/slash-commands'
import { chatLocale, chatMessages } from '@/components/chat/chat-text'


const MOBILE_SHELL_BP = 640
const COMPACT_WINDOW_BP = 680
const INSPECTOR_OVERLAY_BP = 960

const OFFLINE_BUBBLES_KEY = 'whale.offline.bubbles.v1'

function readPersistedOfflineBubbles(): ChatMessage[] {
  if (typeof window === 'undefined' || !window.localStorage) return []
  try {
    const raw = window.localStorage.getItem(OFFLINE_BUBBLES_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function savePersistedOfflineBubbles(list: ChatMessage[]) {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    if (list.length === 0) window.localStorage.removeItem(OFFLINE_BUBBLES_KEY)
    else window.localStorage.setItem(OFFLINE_BUBBLES_KEY, JSON.stringify(list.slice(-30)))
  } catch {
    // Ignore storage quota errors.
  }
}

function isMobileSurfaceParam(): boolean {
  if (typeof window === 'undefined') return false
  return new URLSearchParams(window.location.search).get('surface') === 'mobile' || 'BlooAndroid' in window
}

function needsRemotePairing(): boolean {
  if (typeof window === 'undefined' || isTauriRuntime()) return false
  const params = new URLSearchParams(window.location.search)
  const hashHasPair = /(?:^|[#&])pair=/.test(window.location.hash || '')
  const explicitMobile = params.get('surface') === 'mobile' || params.has('pair') || hashHasPair || 'BlooAndroid' in window
  if (!explicitMobile) return false
  if (params.has('pair') || hashHasPair) return false
  return !activeAuthToken() && !hasRelaySession()
}

export function App({ initialMobileShell }: { initialMobileShell?: boolean } = {}) {
  const isTauri = isTauriRuntime()
  const initialPrefs = React.useMemo(() => readUiPrefs(), [])
  const [booted, setBooted] = React.useState(() => !isTauri && !needsRemotePairing())
  React.useEffect(() => {
    void getGlassTier().then((tier) => {
      document.documentElement.dataset.glassTier = tier
    })
  }, [])
  const [colorMode, setColorMode] = React.useState<ColorMode>(initialPrefs.colorMode)
  const [lightTheme, setLightTheme] = React.useState<LightTheme>(() => readLightTheme())
  const [darkTheme, setDarkTheme] = React.useState<DarkTheme>(() => readDarkTheme())

  // L1 / L2 / L3 Navigation & Continuity
  interface NavSnapshot {
    view: PrimaryView
    agentId?: string
    agentDrillOpen?: boolean
  }
  const [primaryView, setPrimaryView] = React.useState<PrimaryView>('chat')
  const [selectedAgentId, setSelectedAgentId] = React.useState<string>(HEAD_AGENT_ID)
  const [agentDrillOpen, setAgentDrillOpen] = React.useState(false)
  const [navStack, setNavStack] = React.useState<NavSnapshot[]>([])
  const navStackRef = React.useRef<NavSnapshot[]>([])
  navStackRef.current = navStack
  const navStateRef = React.useRef<NavSnapshot>({ view: 'chat', agentId: HEAD_AGENT_ID, agentDrillOpen: false })
  navStateRef.current = { view: primaryView, agentId: selectedAgentId, agentDrillOpen }
  const returnView = navStack.length > 0 ? navStack[navStack.length - 1].view : null
  const navWords = navMessages[navLocale()]
  const selectPrimaryView = React.useCallback((view: PrimaryView) => {
    dispatchClosePopovers()
    setNavStack([])
    setPrimaryView(view)
  }, [])
  const jumpToView = React.useCallback((target: PrimaryView) => {
    dispatchClosePopovers()
    const current = navStateRef.current
    if (target !== current.view) {
      setNavStack((prev) => [...prev.slice(-19), current])
    }
    setPrimaryView(target)
  }, [])
  const handleReturnView = React.useCallback(() => {
    const prev = navStackRef.current
    if (prev.length === 0) return
    const target = prev[prev.length - 1]
    setNavStack(prev.slice(0, -1))
    setPrimaryView(target.view)
    if (target.view === 'agents') {
      if (target.agentId) setSelectedAgentId(target.agentId)
      setAgentDrillOpen(Boolean(target.agentDrillOpen))
    }
  }, [])
  const [feedUnreadCount, setFeedUnreadCount] = React.useState(0)
  const [focusFeedId, setFocusFeedId] = React.useState<string | null>(null)
  const [focusFeedTab, setFocusFeedTab] = React.useState<{ tab: 'posts' | 'activity'; activityId?: string; nonce: number } | null>(null)
  // Lazy-mount each L1 view on first visit and keep it mounted with `hidden` so switching
  // tabs is instant (no remount flash / thumbnail refetch / scroll loss).
  const [visitedViews, setVisitedViews] = React.useState<Set<PrimaryView>>(() => new Set(['chat']))
  React.useEffect(() => {
    setVisitedViews((prev) => (prev.has(primaryView) ? prev : new Set(prev).add(primaryView)))
  }, [primaryView])
  const isViewMounted = (view: PrimaryView) => primaryView === view || visitedViews.has(view)
  const [chatJump, setChatJump] = React.useState<{ id: string; nonce: number } | null>(null)
  const [skillPreview, setSkillPreview] = React.useState<string | null>(null)
  const [commandOpen, setCommandOpen] = React.useState(false)
  const [feedbackModal, setFeedbackModal] = React.useState<OpenFeedbackDetail | null>(null)
  React.useEffect(() => {
    const onOpenFeedback = (ev: Event) => {
      const detail = (ev as CustomEvent<OpenFeedbackDetail>).detail ?? {}
      setFeedbackModal(detail)
    }
    window.addEventListener(OPEN_FEEDBACK_EVENT, onOpenFeedback)
    return () => window.removeEventListener(OPEN_FEEDBACK_EVENT, onOpenFeedback)
  }, [])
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
  const [compactNavOpen, setCompactNavOpen] = React.useState(false)
  const [inspectorOpen, setInspectorOpen] = React.useState(initialPrefs.inspectorOpen)
  const [inspectorWidth, setInspectorWidth] = React.useState(initialPrefs.inspectorWidth)
  const [resizingInspector, setResizingInspector] = React.useState(false)
  const [mobileShell, setMobileShell] = React.useState(() =>
    initialMobileShell ?? (
      typeof window !== 'undefined'
        ? (isMobileSurfaceParam() || window.innerWidth < MOBILE_SHELL_BP)
        : false
    ),
  )
  const [mobileMoreOpen, setMobileMoreOpen] = React.useState(false)
  const [compactWindow, setCompactWindow] = React.useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < COMPACT_WINDOW_BP : false,
  )
  const [narrowWindow, setNarrowWindow] = React.useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < INSPECTOR_OVERLAY_BP : false,
  )

  // Live Runtime State
  const [connected, setConnected] = React.useState(false)
  const [relayHasSession, setRelayHasSession] = React.useState(() => hasRelaySession())
  React.useEffect(() => subscribeRelayStatus((s) => {
    setRelayHasSession(s.hasSession)
    if (s.revoked) setBooted(false)
  }), [])
  React.useEffect(() => onInboxFlushed((clientMsgId) => {
    setMessages((prev) => prev.map((m) => (m.id === clientMsgId && m.sendState === 'queued_offline' ? { ...m, sendState: undefined } : m)))
    const next = readPersistedOfflineBubbles().filter((m) => m.id !== clientMsgId)
    savePersistedOfflineBubbles(next)
  }), [])
  React.useEffect(() => {
    const saved = readPersistedOfflineBubbles()
    if (!saved.length) return
    setMessages((prev) => {
      const existing = new Set(prev.map((m) => m.id))
      const missing = saved.filter((m) => !existing.has(m.id))
      return missing.length ? [...prev, ...missing] : prev
    })
  }, [])
  const [userProfile, setUserProfile] = React.useState<UserProfileSnapshot | null>(null)
  React.useEffect(() => {
    if (!connected) return
    const controller = new AbortController()
    void fetchUserProfile(controller.signal).then(setUserProfile).catch(() => {})
    return () => controller.abort()
  }, [connected])
  const [dnd, setDnd] = React.useState(false)
  const [presence, setPresence] = React.useState<PresenceState>({
    personaName: chatMessages[chatLocale()].defaultPersonaName,
    busy: false,
    running: false,
    activeTasks: 0,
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
    let cancelled = false
    const pollFeedUnread = () => {
      if (document.hidden) return
      fetchFeed({ limit: 1 })
        .then((res) => { if (!cancelled) setFeedUnreadCount(res.unreadCount ?? 0) })
        .catch(() => {})
    }
    pollFeedUnread()
    const timer = window.setInterval(pollFeedUnread, 15_000)
    window.addEventListener('focus', pollFeedUnread)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      window.removeEventListener('focus', pollFeedUnread)
    }
  }, [connected, dataSyncTick])
  const [artifacts, setArtifacts] = React.useState<ArtifactRecord[]>([])
  const [previewArtifact, setPreviewArtifact] = React.useState<{ path: string; title?: string; source?: 'artifact' | 'matter' } | null>(null)
  const [modelAuth, setModelAuth] = React.useState<ModelAuthSnapshot | null>(null)
  const [settingsFocusSubView, setSettingsFocusSubView] = React.useState<{
    view: SettingsSubViewId
    highlightItem?: 'vault' | 'mcp' | 'models' | null
    nonce: number
  } | null>(null)
  const openModelAuthView = React.useCallback(() => {
    setSettingsCategory('capabilities')
    setSettingsFocusSubView({ view: 'root', highlightItem: 'models', nonce: Date.now() })
    jumpToView('settings')
  }, [jumpToView])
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

  // Color Mode (light / dark / system) + independent Light/Dark themes
  React.useEffect(() => {
    const apply = () => {
      const dark = colorMode === 'dark' || (colorMode === 'system' && (window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false))
      document.documentElement.classList.toggle('dark', dark)
      applyThemeSelection(dark, lightTheme, darkTheme)
    }
    apply()
    writeUiPrefs({ colorMode })
    writeLightTheme(lightTheme)
    writeDarkTheme(darkTheme)
    if (colorMode !== 'system') return
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)')
    if (!mq) return
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [colorMode, lightTheme, darkTheme])

  React.useEffect(() => {
    writeUiPrefs({ inspectorOpen, inspectorWidth })
  }, [inspectorOpen, inspectorWidth])

  React.useEffect(() => {
    const onResize = () => {
      const w = window.innerWidth
      const nextMobile = initialMobileShell ?? (isMobileSurfaceParam() || w < MOBILE_SHELL_BP)
      const nextCompact = w < COMPACT_WINDOW_BP
      setMobileShell(nextMobile)
      if (!nextMobile) setMobileMoreOpen(false)
      setCompactWindow(nextCompact)
      setNarrowWindow(w < INSPECTOR_OVERLAY_BP)
      if (!nextCompact) setCompactNavOpen(false)
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [initialMobileShell])

  const pushToast = React.useCallback((label: string, onUndoOrOpts?: (() => void) | { onUndo?: () => void; tone?: ToastTone }) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    const onUndo = typeof onUndoOrOpts === 'function' ? onUndoOrOpts : onUndoOrOpts?.onUndo
    const explicitTone = typeof onUndoOrOpts === 'object' ? onUndoOrOpts?.tone : undefined
    const tone: ToastTone = explicitTone ?? (/失败|出错|未同步|找不到|未连接|failed|error|missing|not found|offline/i.test(label) ? 'danger' : 'neutral')
    setToasts((prev) => {
      const deduped = prev.filter((item) => item.label !== label)
      return [...deduped.slice(-1), { id, label, tone, onUndo }]
    })
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id))
    }, 3200)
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
      if (
        shouldClearUnread({
          hasUnread: true,
          unreadSeen: unreadSeenRef.current,
          inChatView: primaryViewRef.current === 'chat',
          documentHidden: document.hidden,
          windowFocused: document.hasFocus(),
        })
      ) {
        clearUnread()
      }
    }
    clearIfSeenAndAway()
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
  }, [firstUnreadId, primaryView, clearUnread])

  // Gateway History + SSE Stream
  const dndRef = React.useRef(dnd)
  dndRef.current = dnd
  const petOnlineRef = React.useRef(false)
  const personaNameRef = React.useRef(presence.personaName || 'Bloo')
  personaNameRef.current = presence.personaName || 'Bloo'

  const handleLiveNotification = React.useCallback((ev: LiveNotificationEvent) => {
    const windowFocused = !document.hidden && document.hasFocus()
    void queryFullscreenSpace().then((fullscreenSpace) => {
      const route = decideNotificationRoute({
        level: ev.level,
        windowFocused,
        petOnline: petOnlineRef.current,
        dnd: dndRef.current,
        fullscreenSpace,
        sourceChannel: ev.channel,
      })
      if (route.nativeBanner) {
        void dispatchNativeNotification({
          title: ev.title || personaNameRef.current || 'Bloo',
          body: ev.body,
          dedupeKey: ev.dedupeKey,
        })
      }
      if (route.dockBadge) {
        void syncDockBadge(1)
      }
    })
  }, [])

  useGatewayStream({
    booted,
    reconnectTick,
    onAuthMissing: () => setBooted(false),
    historyCursorRef,
    seenIdsRef,
    lastSeqRef,
    lastHeadFactRef,
    primaryViewRef,
    chatAtBottomRef,
    setHistoryHasMore,
    setConnected,
    setPendingReply,
    setHeadTurnActive,
    setPresence,
    setDnd,
    setTurnProblems,
    setReactions,
    setMessages,
    setFirstUnreadId,
    setUnreadCount,
    setPrimaryView,
    bumpDataSync,
    onNotify: handleLiveNotification,
  })

  // Track pet online state for L2 routing and clear Dock badge when window regains focus with no pending approvals
  React.useEffect(() => {
    petOnlineRef.current = Boolean(
      gatewayStatus?.channels?.some((c) => c.id === 'pet' && c.status === 'online'),
    )
  }, [gatewayStatus])

  React.useEffect(() => {
    const pendingApprovals = messages.filter((m) => isOpenConfirmation(m.confirmation)).length
    const syncBadge = () => {
      const focused = !document.hidden && document.hasFocus()
      void syncDockBadge(focused ? 0 : pendingApprovals)
    }
    syncBadge()
    window.addEventListener('focus', syncBadge)
    window.addEventListener('blur', syncBadge)
    document.addEventListener('visibilitychange', syncBadge)
    return () => {
      window.removeEventListener('focus', syncBadge)
      window.removeEventListener('blur', syncBadge)
      document.removeEventListener('visibilitychange', syncBadge)
    }
  }, [messages])

  // Deterministic local due-time reminder for personal timed matters (skips Agent routines)
  React.useEffect(() => {
    if (!booted || !connected) return
    const STORAGE_KEY = 'whale-matter-reminders-fired'
    const loadFired = (): Set<string> => {
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY)
        const parsed = raw ? (JSON.parse(raw) as string[]) : []
        return new Set(Array.isArray(parsed) ? parsed.slice(-200) : [])
      } catch {
        return new Set()
      }
    }
    const saveFired = (set: Set<string>) => {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify([...set].slice(-200)))
      } catch {
        // Ignore quota errors.
      }
    }
    const tick = async () => {
      try {
        const snap = await fetchMatters()
        const fired = loadFired()
        const hits = findDuePersonalMatters(snap.matters ?? [], Date.now(), fired)
        if (!hits.length) return
        for (const { matter, fireKey } of hits) {
          fired.add(fireKey)
          const windowFocused = !document.hidden && document.hasFocus()
          if (windowFocused) {
            pushToast(matter.title)
          } else {
            handleLiveNotification({
              level: 'L2',
              title: matter.title,
              body: matter.when || matter.title,
              dedupeKey: `matter-due:${fireKey}`,
            })
          }
        }
        saveFired(fired)
      } catch {
        // Best-effort local reminder check.
      }
    }
    void tick()
    const timer = window.setInterval(() => void tick(), 15_000)
    return () => window.clearInterval(timer)
  }, [booted, connected, handleLiveNotification, pushToast])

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
        if (e.key.toLowerCase() === 'k' && !e.shiftKey && !e.altKey) {
          e.preventDefault()
          setCommandOpen((v) => !v)
          return
        }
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
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [returnView, selectPrimaryView, handleReturnView])

  // LIFO Escape stack: drawers & composer quote sit underneath any mounted Sheet / ImageLightbox.
  useEscapeLayer(Boolean(narrowWindow && inspectorOpen), () => setInspectorOpen(false))
  useEscapeLayer(Boolean(compactWindow && compactNavOpen), () => setCompactNavOpen(false))
  useEscapeLayer(Boolean(quoteTarget || quotedRef), () => {
    setQuoteTarget(null)
    setQuotedRef(null)
  })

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
        if (!snap.ready && !autoPromptedAuthRef.current && !mobileShell) {
          autoPromptedAuthRef.current = true
          openModelAuthView()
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


  // One older page per call, prepended, backed by a 1-page lookahead prefetch buffer
  // so scrolling upward into history never stalls waiting on network/disk roundtrips.
  const prefetchedHistoryRef = React.useRef<{
    cursor: string
    page: Awaited<ReturnType<typeof fetchGatewayHistory>>
  } | null>(null)
  const prefetchPromiseRef = React.useRef<{
    cursor: string
    promise: Promise<Awaited<ReturnType<typeof fetchGatewayHistory>> | null>
  } | null>(null)

  const prefetchOlderPage = React.useCallback((cursor: string | null) => {
    if (!cursor) return
    if (prefetchedHistoryRef.current?.cursor === cursor) return
    if (prefetchPromiseRef.current?.cursor === cursor) return
    const promise = fetchGatewayHistory(cursor)
      .then((page) => {
        if (historyCursorRef.current === cursor) {
          prefetchedHistoryRef.current = { cursor, page }
        }
        return page
      })
      .catch(() => null)
      .finally(() => {
        if (prefetchPromiseRef.current?.cursor === cursor) {
          prefetchPromiseRef.current = null
        }
      })
    prefetchPromiseRef.current = { cursor, promise }
  }, [])

  // Warm the first older page shortly after initial hydration while idle.
  React.useEffect(() => {
    if (!connected || !historyHasMore || !historyCursorRef.current) return
    const cursor = historyCursorRef.current
    const timer = window.setTimeout(() => prefetchOlderPage(cursor), 350)
    return () => window.clearTimeout(timer)
  }, [connected, historyHasMore, prefetchOlderPage])

  const handleLoadOlder = React.useCallback(async (): Promise<boolean> => {
    const cursor = historyCursorRef.current
    if (!cursor) return false
    try {
      let page = prefetchedHistoryRef.current?.cursor === cursor
        ? prefetchedHistoryRef.current.page
        : null
      prefetchedHistoryRef.current = null
      if (!page && prefetchPromiseRef.current?.cursor === cursor) {
        page = await prefetchPromiseRef.current.promise
      }
      if (!page) {
        page = await fetchGatewayHistory(cursor)
      }
      const nextCursor = page.nextCursor ?? null
      historyCursorRef.current = nextCursor
      setHistoryHasMore(Boolean(page.hasMore))
      const older = (page.items || []).map(historyItemToMessage)
      if (page.hasMore && nextCursor) {
        prefetchOlderPage(nextCursor)
      }
      if (!older.length) return false
      for (const m of older) seenIdsRef.current.add(m.id)
      setMessages((prev) => prependTimelinePage(prev, older))
      return true
    } catch {
      return false
    }
  }, [prefetchOlderPage])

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
      const { envelopeId, queuedOffline, factSeq, factEpoch } = await sendInboundMessage({
        text: text.trim(),
        clientMsgId: localId,
        ...(attachments.length ? { attachments } : {}),
        ...(replyTo ? { replyTo } : {}),
      })
      if (queuedOffline) {
        setMessages((prev) => {
          const next = prev.map((msg) => (msg.id === localId ? { ...msg, sendState: 'queued_offline' as const } : msg))
          savePersistedOfflineBubbles(next.filter((m) => m.sendState === 'queued_offline'))
          return next
        })
        return
      }
      if (envelopeId && envelopeId !== localId) {
        setMessages((prev) => prev.map((msg) => (msg.id === localId ? { ...msg, id: envelopeId, sendState: undefined } : msg)))
        seenIdsRef.current.add(localId)
        seenIdsRef.current.add(envelopeId)
      } else {
        setMessages((prev) => prev.map((msg) => (msg.id === localId ? { ...msg, sendState: undefined } : msg)))
      }
      savePersistedOfflineBubbles(readPersistedOfflineBubbles().filter((m) => m.id !== localId))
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
    const effectiveText = text.trim()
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
        replyTo,
        sendState: 'sending',
        ...(outgoing.length ? { blocks: attachmentEchoBlocks(files), outgoing } : {}),
      },
    ])
    setQuoteTarget(null)
    setQuotedRef(null)
    await dispatchMessage(localId, effectiveText, replyTo, outgoing)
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
      const target = resolveSettingsTarget(address)
      setSettingsCategory(target.category)
      setSettingsFocusSubView({
        view: target.subView,
        highlightItem: target.highlightItem,
        nonce: Date.now(),
      })
      jumpToView('settings')
      return true
    }
    return false
  }

  const chatWords = chatMessages[chatLocale()]
  const pushLocalPanel = React.useCallback((panel: LocalPanel) => {
    setMessages((prev) => [...prev, { id: `local-${Date.now()}`, role: 'system', text: panel.title, at: new Date().toISOString(), panel }])
  }, [])
  const { mentionSources, recentFiles, handleMentionQuery, mentionCandidates, slashCandidates } = useChatCommands({
    booted,
    connected,
    inspectorOpen,
    dataSyncTick,
    gatewayStatus,
    personaName: presence.personaName || chatWords.defaultPersonaName,
    pushLocalPanel,
    pushToast,
  })

  const openMemoryHome = () => {
    setMemoryPath(DEFAULT_MEMORY_PATH)
    jumpToView('memory')
  }

  const openFilesHome = () => {
    setFilesSelection(null)
    jumpToView('files')
  }

  const openActivityView = (activityId?: string) => {
    setFocusFeedTab({ tab: 'activity', activityId, nonce: Date.now() })
    jumpToView('feed')
  }

  const openMatterById = (id: string) => {
    setFocusMatter({ id, nonce: Date.now() })
    jumpToView('goals')
  }

  const handleOpenRecentFile = (sel: { source: string; id: string }) => {
    setRecentFilePreview(sel)
  }

  const handleQuoteRecentFile = (item: { source: string; id: string; name: string }) => {
    const uri = formatWhaleUri('files', [item.source, ...item.id.split('/').filter(Boolean)])
    setQuoteTarget(null)
    setQuotedRef({ kind: 'files', uri, title: item.name })
    window.requestAnimationFrame(() => inputRef.current?.focus())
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

  const isMobileMoreSubView = primaryView === 'memory' || primaryView === 'agents' || primaryView === 'files' || primaryView === 'notes' || primaryView === 'settings'
  const handleBackToMobileMore = React.useCallback(() => {
    setMobileMoreOpen(true)
  }, [])
  useEscapeLayer(mobileShell && !mobileMoreOpen && isMobileMoreSubView, handleBackToMobileMore)

  const handleSelectMobileTab = React.useCallback((tab: MobileTabId) => {
    dispatchClosePopovers()
    if (tab === 'more') {
      setMobileMoreOpen(true)
      return
    }
    setMobileMoreOpen(false)
    selectPrimaryView(tab)
  }, [selectPrimaryView])

  const handleOpenFromMobileMore = React.useCallback((view: PrimaryView) => {
    setMobileMoreOpen(false)
    selectPrimaryView(view)
  }, [selectPrimaryView])

  React.useEffect(() => {
    const onFocusChat = () => {
      setMobileMoreOpen(false)
      selectPrimaryView('chat')
    }
    window.addEventListener('bloo:external-share', onFocusChat)
    window.addEventListener('bloo:focus-chat', onFocusChat)
    return () => {
      window.removeEventListener('bloo:external-share', onFocusChat)
      window.removeEventListener('bloo:focus-chat', onFocusChat)
    }
  }, [selectPrimaryView])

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

  const effectiveSidebarCollapsed = mobileShell || compactWindow || sidebarCollapsed
  const activeMobileTab: MobileTabId = mobileMoreOpen || isMobileMoreSubView
    ? 'more'
    : (primaryView === 'feed' || primaryView === 'goals' ? primaryView : 'chat')
  const showMobileMoreHub = mobileShell && mobileMoreOpen

  return (
    <WhaleNavProvider value={(target) => handleRichCardOpen(target)}>
    <div
      data-sidebar-collapsed={effectiveSidebarCollapsed ? 'true' : undefined}
      data-layout={mobileShell ? 'mobile' : undefined}
      data-tauri={isTauri ? 'true' : undefined}
      className={cn(
        'h-dvh w-screen overflow-hidden flex text-[var(--text-primary)]',
        mobileShell && 'flex-col',
      )}
    >
      {/* L1 左侧主导航：桌面端常驻/抽屉；移动端改用底部 4 标签栏 */}
      {!mobileShell && (
        <PrimaryNav
          active={primaryView}
          onSelect={selectPrimaryView}
          collapsed={sidebarCollapsed}
          onToggleCollapse={() => {
            if (compactWindow) setCompactNavOpen((v) => !v)
            else setSidebarCollapsed((v) => !v)
          }}
          compact={compactWindow}
          overlayOpen={compactNavOpen}
          onCloseOverlay={() => setCompactNavOpen(false)}
          hasUnreadChat={unreadCount > 0}
          hasUnreadFeed={feedUnreadCount > 0}
          hasPendingApproval={pendingCards.length > 0}
          hasRunningAgents={runningWorkerKey !== ''}
          connected={connected}
          hasNotes={notesMounted}
          isTauri={isTauri}
        />
      )}

      {/* L2 主内容纸面（Layer 0 满窗平贴） */}
      {mobileShell && (
        <div aria-hidden="true" className="shrink-0 w-full bg-[var(--bg-canvas)] pt-[var(--safe-top)]" />
      )}
      <TopBarChromeProvider
        leadingInsetPx={!mobileShell && effectiveSidebarCollapsed ? (isTauri ? 106 : 44) : 0}
        fallbackLeading={
          mobileShell && !mobileMoreOpen && isMobileMoreSubView ? (
            <BackButton label={navWords.back} onClick={handleBackToMobileMore} />
          ) : returnView && returnView !== primaryView ? (
            <BackButton label={navWords.back} onClick={handleReturnView} />
          ) : undefined
        }
      >
      <div className="flex-1 min-w-0 min-h-0 flex relative bg-[var(--bg-canvas)]">
        {showMobileMoreHub && (
          <div className="flex-1 min-w-0 h-full flex">
            <MobileMoreView
              personaName={personaName}
              connected={connected}
              hasNotes={notesMounted}
              hasRunningAgents={runningWorkerKey !== ''}
              dnd={dnd}
              onToggleDnd={handleToggleDnd}
              onOpenView={handleOpenFromMobileMore}
            />
          </div>
        )}
        <div className={cn('flex-1 min-w-0 h-full flex', (showMobileMoreHub || primaryView !== 'chat') && 'hidden')}>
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
              onRetryConnect={() => setReconnectTick((t) => t + 1)}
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
              disabled={!connected && !relayHasSession}
              offlineQueueMode={!connected && relayHasSession}
              mobileLayout={mobileShell}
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

          {/* L3 当前助手信息栏（宽窗 >=960px 平滑滑出/收回，中/窄窗 <960px 自动退化为覆盖浮层） */}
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
                  onOpenActivity={openActivityView}
                  onOpenMatter={openMatterById}
                  recentFiles={recentFiles}
                  onOpenFile={handleOpenRecentFile}
                  onQuoteFile={handleQuoteRecentFile}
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
              className="absolute inset-0 z-40 bg-black/20 backdrop-blur-[1px] flex justify-end animate-backdrop-in"
            >
              <div
                onClick={(e) => e.stopPropagation()}
                className="h-full w-[320px] max-w-[90vw] flex shadow-2xl animate-drawer-in-right"
              >
                <AgentInfoPanel
                  personaName={personaName}
                  connected={connected}
                  dnd={dnd}
                  onToggleDnd={handleToggleDnd}
                  onClose={() => setInspectorOpen(false)}
                  workers={gatewayStatus?.workers ?? []}
                  onOpenActivity={openActivityView}
                  onOpenMatter={openMatterById}
                  recentFiles={recentFiles}
                  onOpenFile={handleOpenRecentFile}
                  onQuoteFile={handleQuoteRecentFile}
                  onOpenFiles={openFilesHome}
                  refreshTick={dataSyncTick}
                  onToast={pushToast}
                />
              </div>
            </div>
          )}
        </div>

        {isViewMounted('files') && (
          <div className={!showMobileMoreHub && primaryView === 'files' ? 'flex-1 min-w-0 h-full flex' : 'hidden'}>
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
          <div className={!showMobileMoreHub && primaryView === 'notes' ? 'flex-1 min-w-0 h-full flex' : 'hidden'}>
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
          <div className={!showMobileMoreHub && primaryView === 'feed' ? 'flex-1 min-w-0 h-full flex' : 'hidden'}>
            <FeedView
              connected={connected}
              userProfile={userProfile}
              focusEntryId={focusFeedId}
              focusTab={focusFeedTab}
              refreshTick={dataSyncTick}
              onUnreadChange={setFeedUnreadCount}
              onOpenMatter={(id) => {
                setFocusMatter({ id, nonce: Date.now() })
                jumpToView('goals')
              }}
              onOpenAgent={(agentId) => {
                setSelectedAgentId(agentId)
                setAgentDrillOpen(true)
                jumpToView('agents')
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
          <div className={!showMobileMoreHub && primaryView === 'memory' ? 'flex-1 min-w-0 h-full flex' : 'hidden'}>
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
          <div className={!showMobileMoreHub && primaryView === 'goals' ? 'flex-1 min-w-0 h-full flex' : 'hidden'}>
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
          <div className={!showMobileMoreHub && primaryView === 'agents' ? 'flex-1 min-w-0 h-full flex' : 'hidden'}>
            <AgentsView
              connected={connected}
              personaName={personaName}
              selectedId={selectedAgentId}
              onSelect={setSelectedAgentId}
              drillOpen={agentDrillOpen}
              onDrillOpenChange={setAgentDrillOpen}
              refreshKey={`${dataSyncTick}:${workerStateKey}`}
              onOpenGoals={() => jumpToView('goals')}
              onOpenMemory={openMemoryHome}
              onToast={pushToast}
            />
          </div>
        )}

        {isViewMounted('settings') && (
          <div className={!showMobileMoreHub && primaryView === 'settings' ? 'flex-1 min-w-0 h-full flex' : 'hidden'}>
            <SettingsView
              category={settingsCategory}
              onSelectCategory={setSettingsCategory}
              connected={connected}
              gatewayStatus={gatewayStatus}
              modelAuth={modelAuth}
              focusSubView={settingsFocusSubView}
              onModelAuthUpdated={(next) => {
                setModelAuth(next)
                setStatusRefreshTick((t) => t + 1)
              }}
              onToast={pushToast}
              colorMode={colorMode}
              onChangeColorMode={setColorMode}
              lightTheme={lightTheme}
              onSelectLightTheme={setLightTheme}
              darkTheme={darkTheme}
              onSelectDarkTheme={setDarkTheme}
              onSetWorkKey={handleSetWorkKey}
              onOpenSkill={setSkillPreview}
              dnd={dnd}
              onToggleDnd={handleToggleDnd}
              userProfile={userProfile}
              onUserProfileChange={setUserProfile}
              onReturnView={returnView ? handleReturnView : undefined}
            />
          </div>
        )}

        <ToastStack
          items={toasts}
          onDismiss={(id) => setToasts((prev) => prev.filter((item) => item.id !== id))}
          rightOffset={primaryView === 'chat' && inspectorOpen && !narrowWindow ? inspectorWidth : 0}
        />
      </div>
      </TopBarChromeProvider>

      {mobileShell && (
        <MobileTabBar
          active={activeMobileTab}
          onSelect={handleSelectMobileTab}
          hasUnreadChat={unreadCount > 0}
          hasUnreadFeed={feedUnreadCount > 0}
          hasPendingApproval={pendingCards.length > 0}
          hasRunningAgents={runningWorkerKey !== ''}
          connected={connected}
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

      <FeedbackModal
        open={Boolean(feedbackModal)}
        route={feedbackModal?.route ?? `whale://${primaryView}`}
        errorCode={feedbackModal?.errorCode}
        anchorMsgId={feedbackModal?.anchorMsgId}
        onClose={() => setFeedbackModal(null)}
        onToast={pushToast}
      />

      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        connected={connected}
        notesMounted={notesMountedRef.current}
        dnd={dnd}
        colorMode={colorMode}
        gatewayStatus={gatewayStatus}
        artifacts={artifacts}
        onSelectView={selectPrimaryView}
        onNavigateUri={(uri) => {
          const parsed = parseWhaleUri(uri)
          if (parsed) navigateWhale(parsed)
        }}
        onChangeColorMode={setColorMode}
        onToggleDnd={handleToggleDnd}
        onToggleInspector={() => {
          if (primaryViewRef.current !== 'chat') selectPrimaryView('chat')
          setInspectorOpen((v) => !v)
        }}
        onOpenSkill={setSkillPreview}
        onOpenFeedback={() => setFeedbackModal({ route: `whale://${primaryView}` })}
        onSendMessage={(text) => void handleSend(text, [])}
      />

      <TooltipHost />
    </div>
    </WhaleNavProvider>
  )
}
