import * as React from 'react'
import { TopBar } from '@/components/chat/TopBar'
import { MessageStream, type ChatMessage } from '@/components/chat/MessageStream'
import { PromptComposer, type MentionRef } from '@/components/chat/PromptComposer'
import { ToastStack, type ToastItem } from '@/components/ui/toast'
import { WorkModeDrawer, type ExtSubTab, type WorkTab } from '@/components/work/WorkModeDrawer'
import {
  connectGatewayStream,
  fetchGatewayHistory,
  fetchWorkModeState,
  focusMainWindow,
  initGatewayDiscovery,
  openPathWithSystem,
  sendInboundMessage,
  submitCardAction,
  updateGatewayPresence,
  type CoreAgentState,
  type OutboundRecord,
  type PresenceState,
  type WorkModeState,
} from '@/lib/gateway'
import { cn } from '@/lib/utils'

function outboundToChatMessage(record: OutboundRecord): ChatMessage {
  const blocks = record.envelope?.blocks
  const hasActionGroup = Boolean(blocks?.some((b) => b.type === 'action_group' && b.actions?.length))
  return {
    id: record.id || `out-${record.seq}`,
    role: 'assistant',
    text: record.text || '',
    blocks,
    taskId: record.taskId ?? record.envelope?.taskId,
    form: record.form,
    at: record.at,
    pendingCard: hasActionGroup,
  }
}

export function App() {
  const [dark, setDark] = React.useState<boolean>(() => {
    if (typeof window === 'undefined') return false
    const saved = window.localStorage.getItem('whale.theme')
    if (saved === 'dark') return true
    if (saved === 'light') return false
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false
  })
  const [dnd, setDnd] = React.useState(false)
  const [workMode, setWorkMode] = React.useState(false)
  const [drawerWidth, setDrawerWidth] = React.useState(380)
  const [resizingDrawer, setResizingDrawer] = React.useState(false)
  const [workTab, setWorkTab] = React.useState<WorkTab>('tasks')
  const [extSub, setExtSub] = React.useState<ExtSubTab>('mcp')
  const [highlightedItemId, setHighlightedItemId] = React.useState<string | null>(null)
  const [workState, setWorkState] = React.useState<WorkModeState | null>(null)
  const [workLoading, setWorkLoading] = React.useState(false)
  const [connected, setConnected] = React.useState(false)
  const [presence, setPresence] = React.useState<PresenceState>({
    personaName: '鲸鱼娘',
    busy: false,
    running: false,
    activeTasks: 0,
    motionSlot: 'idle',
  })
  const [messages, setMessages] = React.useState<ChatMessage[]>([])
  const [sending, setSending] = React.useState(false)
  const [highlightedCardId, setHighlightedCardId] = React.useState<string | null>(null)
  const [toasts, setToasts] = React.useState<ToastItem[]>([])
  const [reconnectTick, setReconnectTick] = React.useState(0)

  const seenIdsRef = React.useRef<Set<string>>(new Set())
  const lastSeqRef = React.useRef<number>(0)
  const inputRef = React.useRef<HTMLDivElement | null>(null)

  React.useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
    window.localStorage.setItem('whale.theme', dark ? 'dark' : 'light')
  }, [dark])

  const pushToast = React.useCallback((label: string, onUndo?: () => void) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    setToasts((prev) => [...prev, { id, label, onUndo }])
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id))
    }, 4000)
  }, [])

  React.useEffect(() => {
    let cancelled = false
    let closeStream: (() => void) | undefined
    void initGatewayDiscovery()
      .then(async () => {
        if (cancelled) return
        try {
          const history = await fetchGatewayHistory()
          if (cancelled) return
          if (typeof history.outboxSeq === 'number') {
            lastSeqRef.current = Math.max(lastSeqRef.current, history.outboxSeq)
          }
          const hydrated: ChatMessage[] = []
          for (const item of history.items || []) {
            if (seenIdsRef.current.has(item.id)) continue
            seenIdsRef.current.add(item.id)
            if (item.kind === 'inbound') {
              hydrated.push({
                id: item.id,
                role: 'user',
                text: item.text,
                at: item.at,
              })
            } else {
              hydrated.push(outboundToChatMessage(item))
            }
          }
          if (hydrated.length > 0) {
            setMessages((prev) => {
              const existing = new Set(prev.map((m) => m.id))
              return [...prev, ...hydrated.filter((m) => !existing.has(m.id))]
            })
          }
        } catch {
          // Proceed to SSE even if history endpoint is unavailable.
        }
        if (cancelled) return
        closeStream = connectGatewayStream({
          afterSeq: lastSeqRef.current,
          onReady: (data) => {
            setConnected(true)
            if (data.presence) setPresence(data.presence)
          },
          onPresence: (next) => {
            setPresence(next)
          },
          onOutbound: (record) => {
            if (typeof record.seq === 'number') {
              lastSeqRef.current = Math.max(lastSeqRef.current, record.seq)
            }
            const msgId = record.id || `out-${record.seq}`
            if (seenIdsRef.current.has(msgId)) return
            seenIdsRef.current.add(msgId)
            setMessages((prev) => [...prev, outboundToChatMessage(record)])
          },
          onCardAction: (action) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === action.cardId
                  ? { ...m, pendingCard: false, resolvedLabel: `${action.label}` }
                  : m,
              ),
            )
          },
          onSurfaceFocus: (focus) => {
            if (focus.target === 'main') {
              void focusMainWindow()
              if (focus.taskId) {
                setWorkMode(true)
                setWorkTab('tasks')
              }
            }
          },
          onError: () => {
            setConnected(false)
          },
        })
      })
    return () => {
      cancelled = true
      closeStream?.()
    }
  }, [reconnectTick])

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === '.') {
        e.preventDefault()
        setWorkMode((v) => !v)
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        inputRef.current?.focus()
      } else if (e.key === 'Escape') {
        if (workMode) setWorkMode(false)
        inputRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [workMode])

  const pendingCards = React.useMemo(
    () => messages.filter((m) => m.pendingCard && !m.resolvedLabel),
    [messages],
  )

  const handleJumpToPending = () => {
    const target = pendingCards[0]
    if (!target) return
    const el = document.getElementById(`msg-${target.id}`)
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    setHighlightedCardId(target.id)
    window.setTimeout(() => setHighlightedCardId(null), 650)
  }

  const handleSend = async (
    text: string,
    files: Array<{ name: string; pathOrUrl: string }>,
    mentions: MentionRef[] = [],
  ) => {
    const localId = `user-${Date.now()}`
    setMessages((prev) => [
      ...prev,
      {
        id: localId,
        role: 'user',
        text: text || files.map((f) => f.name).join(', '),
        mentions: mentions.length > 0 ? mentions : undefined,
        at: new Date().toISOString(),
      },
    ])
    setSending(true)
    try {
      const mentionPrefix =
        mentions.length > 0 ? `${mentions.map((m) => `@${m.label}`).join(' ')} ` : ''
      await sendInboundMessage({
        text: `${mentionPrefix}${text}`.trim(),
        ...(files.length > 0 ? { files } : {}),
      })
    } catch {
      pushToast('发送失败')
    } finally {
      setSending(false)
    }
  }

  const handleCardAction = async (msg: ChatMessage, actionId: string, label: string, comment?: string) => {
    const resolvedText = comment ? `${label} · ${comment}` : label
    setMessages((prev) =>
      prev.map((m) => (m.id === msg.id ? { ...m, pendingCard: false, resolvedLabel: resolvedText } : m)),
    )
    try {
      await submitCardAction({
        cardId: msg.id,
        actionId,
        kind: msg.taskId ? 'acceptance' : 'approval',
        taskId: msg.taskId,
        label,
        ...(comment ? { comment } : {}),
      })
    } catch {
      pushToast('操作未同步')
    }
  }

  const startDrawerResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = drawerWidth
    setResizingDrawer(true)
    const onMove = (moveEv: PointerEvent) => {
      const raw = startW + (startX - moveEv.clientX)
      const clamped = Math.max(320, Math.min(520, raw))
      // Magnetic snap around default 380px
      const snapped = Math.abs(clamped - 380) <= 12 ? 380 : clamped
      setDrawerWidth(snapped)
    }
    const onUp = () => {
      setResizingDrawer(false)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const loadWorkState = React.useCallback(async () => {
    setWorkLoading(true)
    try {
      const next = await fetchWorkModeState()
      setWorkState(next)
    } catch {
      // Keep previous snapshot when disconnected.
    } finally {
      setWorkLoading(false)
    }
  }, [])

  React.useEffect(() => {
    if (connected) {
      void loadWorkState()
    }
  }, [workMode, connected, loadWorkState])

  const mentionCandidates = React.useMemo<MentionRef[]>(() => {
    if (!workState) return []
    const items: MentionRef[] = []
    for (const w of workState.runtime.workers ?? []) {
      items.push({ id: w.id, kind: 'worker', label: w.name, detail: w.kind })
    }
    for (const t of workState.tasks) {
      items.push({ id: t.id, kind: 'task', label: t.title || t.id, detail: t.assignee })
    }
    const seenFiles = new Set<string>()
    for (const t of workState.tasks) {
      for (const ref of t.artifactRefs ?? []) {
        const path = ref.path || ref.url
        if (!path || seenFiles.has(path)) continue
        seenFiles.add(path)
        items.push({
          id: path,
          kind: 'file',
          label: ref.label || path.split('/').pop() || path,
          detail: path,
        })
      }
    }
    return items
  }, [workState])

  const slashCandidates = React.useMemo<MentionRef[]>(() => {
    const items: MentionRef[] = []
    for (const ext of workState?.extensions ?? []) {
      if (ext.kind === 'skill') {
        items.push({
          id: ext.id,
          kind: 'skill',
          label: ext.name || ext.id,
          detail: ext.description,
        })
      }
    }
    items.push(
      {
        id: 'cmd-work',
        kind: 'command',
        label: 'work',
        detail: '展开/收起工作模式',
        onExecute: () => setWorkMode((v) => !v),
      },
      {
        id: 'cmd-tasks',
        kind: 'command',
        label: 'tasks',
        detail: '查看事务列表',
        onExecute: () => {
          setWorkMode(true)
          setWorkTab('tasks')
        },
      },
      {
        id: 'cmd-runtime',
        kind: 'command',
        label: 'runtime',
        detail: '查看 Workers 与拓扑',
        onExecute: () => {
          setWorkMode(true)
          setWorkTab('runtime')
        },
      },
      {
        id: 'cmd-theme',
        kind: 'command',
        label: 'theme',
        detail: '切换浅色 / 深色主题',
        onExecute: () => setDark((d) => !d),
      },
    )
    return items
  }, [workState])

  const handleMentionClick = (m: MentionRef) => {
    if (m.kind === 'file') {
      void handleOpenArtifact(m.detail || m.id)
      return
    }
    setWorkMode(true)
    if (m.kind === 'task') {
      setWorkTab('tasks')
      handleLocateTask(m.id)
    } else if (m.kind === 'worker') {
      setWorkTab('runtime')
      setHighlightedItemId(m.id)
    } else if (m.kind === 'skill') {
      setWorkTab('ext')
      setExtSub('skill')
      setHighlightedItemId(m.id)
    } else {
      setWorkTab('runtime')
    }
    window.setTimeout(() => setHighlightedItemId(null), 1200)
  }

  const handleOpenArtifact = async (pathOrUrl: string) => {
    const res = await openPathWithSystem(pathOrUrl)
    pushToast(res === 'opened' ? '已用系统默认方式打开' : `已复制路径：${pathOrUrl}`)
  }

  const handleLocateTask = (taskId: string) => {
    const match = messages.find((m) => m.taskId === taskId)
    if (!match) {
      pushToast('对话中暂无该事务卡片')
      return
    }
    const el = document.getElementById(`msg-${match.id}`)
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    setHighlightedCardId(match.id)
    window.setTimeout(() => setHighlightedCardId(null), 650)
  }

  const handleAcceptTask = async (taskId: string, actionId: string, label: string, comment?: string) => {
    try {
      await submitCardAction({
        cardId: `task-${taskId}`,
        actionId,
        kind: 'acceptance',
        taskId,
        label,
        ...(comment ? { comment } : {}),
      })
      pushToast(comment ? `已提交意见` : `已${label}`)
      void loadWorkState()
    } catch {
      pushToast('操作未同步')
    }
  }

  const handleForgetFact = (index: number, fact: string) => {
    setWorkState((prev) =>
      prev ? { ...prev, facts: prev.facts.filter((_, idx) => idx !== index) } : prev,
    )
    pushToast('已遗忘', () => {
      setWorkState((prev) => {
        if (!prev) return prev
        const next = [...prev.facts]
        next.splice(index, 0, fact)
        return { ...prev, facts: next }
      })
    })
  }

  const handleToggleExtension = (id: string, enabled: boolean) => {
    setWorkState((prev) =>
      prev
        ? {
            ...prev,
            extensions: prev.extensions.map((ext) => (ext.id === id ? { ...ext, enabled } : ext)),
          }
        : prev,
    )
    pushToast(enabled ? '已启用扩展' : '已暂停扩展', () => {
      setWorkState((prev) =>
        prev
          ? {
              ...prev,
              extensions: prev.extensions.map((ext) => (ext.id === id ? { ...ext, enabled: !enabled } : ext)),
            }
          : prev,
      )
    })
  }

  const handleToggleWorker = (id: string, enabled: boolean) => {
    setWorkState((prev) =>
      prev
        ? {
            ...prev,
            runtime: {
              ...prev.runtime,
              workers: (prev.runtime.workers ?? []).map((w) =>
                w.id === id ? { ...w, enabled } : w,
              ),
            },
          }
        : prev,
    )
    pushToast(enabled ? '已启用 Worker' : '已暂停 Worker', () => {
      setWorkState((prev) =>
        prev
          ? {
              ...prev,
              runtime: {
                ...prev.runtime,
                workers: (prev.runtime.workers ?? []).map((w) =>
                  w.id === id ? { ...w, enabled: !enabled } : w,
                ),
              },
            }
          : prev,
      )
    })
  }

  const handleSetDefaultWorker = (id: string, name: string) => {
    setWorkState((prev) =>
      prev
        ? {
            ...prev,
            runtime: {
              ...prev.runtime,
              workers: (prev.runtime.workers ?? []).map((w) => ({
                ...w,
                isDefault: w.id === id,
              })),
            },
          }
        : prev,
    )
    pushToast(`已设 ${name} 为默认`)
  }

  const handleToggleDnd = () => {
    const next = !dnd
    setDnd(next)
    void updateGatewayPresence({
      dnd: next,
      coreState: next ? 'dnd' : presence.busy || presence.running ? 'working' : 'idle',
    }).catch(() => {})
    pushToast(next ? '已开启勿扰' : '已关闭勿扰', () => {
      setDnd(!next)
      void updateGatewayPresence({ dnd: !next }).catch(() => {})
    })
  }

  const effectiveCoreState: CoreAgentState = dnd
    ? 'dnd'
    : presence.coreState && presence.coreState !== 'idle'
      ? presence.coreState
      : presence.busy || presence.running
        ? 'working'
        : pendingCards.length > 0
          ? 'waiting_user'
          : 'idle'

  return (
    <div className="h-full w-full flex flex-col overflow-hidden">
      <TopBar
        personaName={presence.personaName || '鲸鱼娘'}
        connected={connected}
        coreState={effectiveCoreState}
        activity={presence.activity}
        pendingCount={pendingCards.length}
        dnd={dnd}
        workMode={workMode}
        dark={dark}
        onJumpToPending={handleJumpToPending}
        onToggleDnd={handleToggleDnd}
        onToggleWorkMode={() => setWorkMode((v) => !v)}
        onToggleTheme={() => setDark((d) => !d)}
      />

      <main className="flex-1 min-h-0 flex overflow-hidden">
        <section className="relative flex-1 min-w-[320px] flex flex-col min-h-0">
          <MessageStream
            messages={messages}
            connected={connected}
            busy={sending || presence.busy || presence.running}
            highlightedCardId={highlightedCardId}
            onRetryConnect={() => setReconnectTick((t) => t + 1)}
            onCardAction={(msg, actionId, label, comment) => void handleCardAction(msg, actionId, label, comment)}
            onMentionClick={handleMentionClick}
            onOpenFile={(pathOrUrl) => void handleOpenArtifact(pathOrUrl)}
          />
          <PromptComposer
            disabled={!connected}
            sending={sending}
            inputRef={inputRef}
            mentionCandidates={mentionCandidates}
            slashCandidates={slashCandidates}
            onSend={handleSend}
          />
          <ToastStack
            items={toasts}
            onDismiss={(id) => setToasts((prev) => prev.filter((item) => item.id !== id))}
          />
        </section>

        <aside
          aria-hidden={!workMode}
          style={{ width: workMode ? drawerWidth : 0 }}
          className={cn(
            'relative shrink-0 overflow-hidden flex',
            !resizingDrawer && 'transition-[width,opacity] duration-[var(--duration-panel)] ease-[var(--ease-panel)]',
            workMode ? 'opacity-100 p-3 pl-0' : 'opacity-0 p-0 pointer-events-none',
          )}
        >
          {workMode && (
            <div
              role="separator"
              aria-orientation="vertical"
              onPointerDown={startDrawerResize}
              className="w-2 -ml-1 mr-1 cursor-col-resize flex items-center justify-center group"
            >
              <span className="h-8 w-1 rounded-full bg-[var(--border-hairline)] group-hover:bg-[var(--accent-primary)] transition-colors" />
            </div>
          )}
          <WorkModeDrawer
            tab={workTab}
            onTabChange={setWorkTab}
            extSub={extSub}
            onExtSubChange={setExtSub}
            highlightedItemId={highlightedItemId}
            loading={workLoading}
            state={workState}
            onRefresh={() => void loadWorkState()}
            onLocateTask={handleLocateTask}
            onAcceptTask={(taskId, actionId, label, comment) =>
              void handleAcceptTask(taskId, actionId, label, comment)
            }
            onOpenArtifact={(pathOrUrl) => void handleOpenArtifact(pathOrUrl)}
            onForgetFact={handleForgetFact}
            onToggleExtension={handleToggleExtension}
            onToggleWorker={handleToggleWorker}
            onSetDefaultWorker={handleSetDefaultWorker}
          />
        </aside>
      </main>
    </div>
  )
}
