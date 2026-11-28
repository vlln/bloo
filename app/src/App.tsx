import * as React from 'react'
import { AlarmClock } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { TopBar } from '@/components/chat/TopBar'
import { describeDoing, doingLocale } from '@/components/chat/doing-text'
import { chatLocale, chatMessages } from '@/components/chat/chat-text'
import { MessageStream, type ChatMessage } from '@/components/chat/MessageStream'
import { PromptComposer, type MentionRef } from '@/components/chat/PromptComposer'
import { ToastStack, type ToastItem } from '@/components/ui/toast'
import { WorkModeDrawer, type WorkTab } from '@/components/work/WorkModeDrawer'
import { SetupScreen } from '@/components/setup/SetupScreen'
import { isOpenConfirmation, mergeConfirmations, setConfirmationStatus } from '@/components/work/confirmation-flow'
import {
  acknowledgeWorkDeliveries,
  connectGatewayStream,
  fetchGatewayHistory,
  fetchConfirmations,
  fetchWorkActivity,
  fetchWorkSettings,
  fetchWorkModeState,
  focusMainWindow,
  initGatewayDiscovery,
  isTauriRuntime,
  openPathWithSystem,
  saveWorkKey,
  sendInboundMessage,
  submitWorkAction,
  submitConfirmation,
  submitGatewayApproval,
  workKey,
  updateGatewayPresence,
  type CoreAgentState,
  type DoingNow,
  type ConfirmationCard,
  type OutboundRecord,
  type PresenceState,
  type TaskSummary,
  type WorkCard,
  type WorkDecision,
  type WorkSettings,
  type WorkModeState,
  type ReplyRef,
} from '@/lib/gateway'
import { cn } from '@/lib/utils'
import { applyThemePalette, readThemePalette, type ThemePalette } from '@/lib/theme'

function outboundToChatMessage(record: OutboundRecord): ChatMessage {
  const blocks = record.envelope?.blocks?.filter((block) => block.type !== 'action_group')
  return {
    id: record.id || `out-${record.seq}`,
    role: 'assistant',
    text: record.text || '',
    blocks,
    taskId: record.taskId ?? record.envelope?.taskId,
    form: record.form,
    at: record.at,
    replyTo: record.replyTo,
  }
}

function workDecisionLabel(decision?: WorkDecision) {
  if (!decision) return
  if (decision.actionId === 'accept') return '已通过'
  return decision.replyStatus === 'sent' ? '已转交原 Worker' : '已收到，尚未转交'
}

function evidenceSummary(evidence: NonNullable<NonNullable<WorkCard['artifactRefs']>[number]['evidence']>) {
  return evidence.kind === 'patch'
    ? `补丁 · ${evidence.files} 个文件 · +${evidence.added} −${evidence.removed}`
    : `${evidence.kind === 'recording' ? '录像' : '提交的测试报告'} · ${evidence.passed} 通过 · ${evidence.failed} 失败 · ${evidence.skipped} 跳过或待办`
}

function confirmationMessage(card: ConfirmationCard, id: string, at: string): ChatMessage {
  return { id, role: 'assistant', text: '', at, confirmation: { card, status: 'pending' } }
}

function workCardMessage(card: WorkCard): ChatMessage {
  const actions = card.kind === 'delivery' ? [
    { id: 'request_changes', label: '打回', style: 'secondary' as const },
    { id: 'accept', label: '通过', style: 'primary' as const },
  ] : card.options?.length ? card.options.map((label, index) => ({ id: `opt-${index + 1}`, label }))
    : [{ id: 'answer', label: '回答', style: 'primary' as const }]
  return {
    id: card.id, taskId: card.taskId, role: 'assistant', text: [card.text, card.answerHint].filter(Boolean).join('\n\n'), at: card.at,
    form: card.kind === 'question' ? 'question' : 'card', workCard: card.kind, pendingCard: !card.decision,
    blocks: [
      ...(card.artifactRefs ?? []).flatMap((artifact) => artifact.path
        ? [{ type: 'file' as const, pathOrUrl: artifact.path, name: artifact.label || artifact.path,
            caption: artifact.evidence && artifact.verification?.status !== 'unverified'
              ? `${evidenceSummary(artifact.evidence)} · ${artifact.verification ? 'Gateway 核验' : '未核验'}` : undefined,
            warning: artifact.verification?.status === 'mismatch' && artifact.reportedEvidence
              ? `与 Worker 报告不符：${evidenceSummary(artifact.reportedEvidence)}`
              : artifact.verification?.status === 'unverified' ? 'Gateway 未能核验此产物' : undefined }] : []),
      { type: 'action_group', actions },
    ],
    resolvedLabel: workDecisionLabel(card.decision),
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
  const [palette, setPalette] = React.useState<ThemePalette>(() => readThemePalette())
  const [dnd, setDnd] = React.useState(false)
  const [workMode, setWorkMode] = React.useState(false)
  const [drawerWidth, setDrawerWidth] = React.useState(380)
  const [resizingDrawer, setResizingDrawer] = React.useState(false)
  const [workTab, setWorkTab] = React.useState<WorkTab>('tasks')
  const [highlightedItemId, setHighlightedItemId] = React.useState<string | null>(null)
  const [workState, setWorkState] = React.useState<WorkModeState | null>(null)
  const [liveTasks, setLiveTasks] = React.useState<TaskSummary[]>([])
  const [doingNow, setDoingNow] = React.useState<DoingNow | null>(null)
  const sentAt = React.useRef(0)
  const [workSettings, setWorkSettings] = React.useState<WorkSettings | null>(null)
  const [settingsStatus, setSettingsStatus] = React.useState<string | null>(null)
  const [workLoaded, setWorkLoaded] = React.useState(false)
  const [workRefresh, setWorkRefresh] = React.useState(0)
  const [workError, setWorkError] = React.useState<string | null>(null)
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
  const [sentTick, setSentTick] = React.useState(0)
  const [quoteTarget, setQuoteTarget] = React.useState<ChatMessage | null>(null)
  const [highlightedCardId, setHighlightedCardId] = React.useState<string | null>(null)
  const [toasts, setToasts] = React.useState<ToastItem[]>([])
  const [reconnectTick, setReconnectTick] = React.useState(0)

  const seenIdsRef = React.useRef<Set<string>>(new Set())
  const lastSeqRef = React.useRef<number>(0)
  const workCursor = React.useRef(0)
  const inputRef = React.useRef<HTMLDivElement | null>(null)

  React.useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
    window.localStorage.setItem('whale.theme', dark ? 'dark' : 'light')
  }, [dark])

  React.useEffect(() => {
    applyThemePalette(palette)
  }, [palette])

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
                replyTo: item.replyTo,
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
          onInbound: (record) => {
            if (!record?.id || seenIdsRef.current.has(record.id)) return
            seenIdsRef.current.add(record.id)
            setMessages((prev) => {
              if (prev.some((m) => m.id === record.id)) return prev
              const nowMs = Date.now()
              const pendingIdx = prev.findIndex((m) => {
                if (m.role !== 'user' || !(m.id.startsWith('user-') || m.id.startsWith('local-'))) return false
                const age = nowMs - Date.parse(m.at)
                if (!Number.isFinite(age) || age > 15_000) return false
                const mentionPrefix = m.mentions?.length ? `${m.mentions.map((item) => `@${item.label}`).join(' ')} ` : ''
                return `${mentionPrefix}${m.text}`.trim() === record.text.trim()
              })
              if (pendingIdx >= 0) {
                return prev.map((m, idx) => (idx === pendingIdx ? { ...m, id: record.id } : m))
              }
              return [
                ...prev,
                {
                  id: record.id,
                  role: 'user',
                  text: record.text,
                  at: record.at,
                  replyTo: record.replyTo,
                },
              ]
            })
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
          onSurfaceFocus: (focus) => {
            if (focus.target === 'main') {
              void focusMainWindow()
              if (focus.taskId) {
                setWorkMode(true)
                setWorkTab('tasks')
              }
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
              detail: req.summary || req.reason || '该操作需要你的确认',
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
      closeStream?.()
    }
  }, [reconnectTick])

  React.useEffect(() => {
    if (!connected) return
    if (!workKey()) {
      setWorkError('请输入工作面板访问密钥')
      return
    }
    const abort = new AbortController()
    let timer: number | undefined
    const refresh = async () => {
      let delay = 3_000
      try {
        const page = await fetchWorkActivity(workCursor.current, abort.signal)
        if (abort.signal.aborted) return
        setWorkError(null)
        workCursor.current = page.after
        setLiveTasks(page.tasks)
        setDoingNow(page.now ?? null)
        // While she is mid-turn the line under her name should keep up with her.
        if ((page.now && ['tool', 'thinking'].includes(page.now.state)) || Date.now() - sentAt.current < 6_000) delay = 1_000
        setWorkLoaded(true)
        if (page.events.length) {
          const incoming = new Map(page.events.map((event) => [event.id, workCardMessage(event)]))
          setMessages((prev) => {
            const seen = new Set(prev.map((msg) => msg.id))
            return [...prev.map((msg) => incoming.get(msg.id) ?? msg),
              ...Array.from(incoming.values()).filter((msg) => !seen.has(msg.id))]
          })
        }
        if (page.events.length === 100) delay = 0
      } catch (error) {
        if (!abort.signal.aborted) {
          setWorkError(error instanceof Error ? error.message : '工作服务暂不可用')
          setDoingNow(null)
        }
        delay = 10_000
      } finally {
        if (!abort.signal.aborted) timer = window.setTimeout(refresh, delay)
      }
    }
    void refresh()
    return () => {
      abort.abort()
      window.clearTimeout(timer)
    }
  }, [connected, workRefresh])

  React.useEffect(() => {
    if (!connected || !workKey()) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const { cards, history } = await fetchConfirmations(controller.signal)
        if (!controller.signal.aborted) setMessages((prev) => mergeConfirmations(prev, cards, confirmationMessage, undefined, history))
      } catch {
        // Keep the cards already in the conversation; the next poll reconciles them.
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, 3000)
      }
    }
    void poll()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [connected, workRefresh])

  const needsHostSettings = workMode && workTab !== 'tasks'
  React.useEffect(() => {
    if (!needsHostSettings) return
    if (!connected || !workKey()) return
    const controller = new AbortController()
    setSettingsStatus('正在读取宿主设置…')
    void fetchWorkSettings(controller.signal).then((settings) => {
      if (controller.signal.aborted) return
      setWorkSettings(settings)
      setSettingsStatus(null)
    }).catch((error) => {
      if (controller.signal.aborted) return
      setWorkSettings(null)
      setSettingsStatus(error.message)
    })
    return () => controller.abort()
  }, [connected, needsHostSettings, workRefresh])

  const displayMessages = React.useMemo(() => {
    const tasks = new Map(liveTasks.map((task) => [task.id, task]))
    return messages.map((msg) => {
      if (!msg.workCard || !msg.taskId) return msg
      const task = tasks.get(msg.taskId)
      if (task?.currentCard?.id !== msg.id || task.status === 'cancelled') {
        return { ...msg, resolvedLabel: [msg.resolvedLabel, '已不是当前版本'].filter(Boolean).join(' · ') }
      }
      return { ...msg, resolvedLabel: workDecisionLabel(task.currentCard.decision) || msg.resolvedLabel }
    })
  }, [liveTasks, messages])

  const visibleDeliveries = React.useMemo(() => new Set(messages.filter((msg) => msg.workCard === 'delivery').map((msg) => msg.id)), [messages])
  React.useEffect(() => {
    if (!connected || workError) return
    const receipts = liveTasks.flatMap((task) => task.deliveryReceipt && visibleDeliveries.has(task.deliveryReceipt)
      ? [{ taskId: task.id, cardId: task.deliveryReceipt }] : []).slice(0, 100)
    if (receipts.length) void acknowledgeWorkDeliveries(receipts).catch(() => {
      // The next work poll retries undelivered receipts.
    })
  }, [connected, liveTasks, visibleDeliveries, workError])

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
    () => displayMessages.filter((m) => m.confirmation ? isOpenConfirmation(m.confirmation) : m.pendingCard && !m.resolvedLabel),
    [displayMessages],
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
    replyTo?: ReplyRef,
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
        replyTo,
      },
    ])
    setSending(true)
    setSentTick((tick) => tick + 1)
    try {
      const mentionPrefix =
        mentions.length > 0 ? `${mentions.map((m) => `@${m.label}`).join(' ')} ` : ''
      const { envelopeId } = await sendInboundMessage({
        text: `${mentionPrefix}${text}`.trim(),
        ...(files.length > 0 ? { files } : {}),
        ...(replyTo ? { replyTo } : {}),
      })
      // The gateway id replaces the optimistic one so history/SSE dedupe and replies stay attached.
      if (envelopeId && envelopeId !== localId) {
        setMessages((prev) => prev.map((msg) => (msg.id === localId ? { ...msg, id: envelopeId } : msg)))
        seenIdsRef.current.add(localId)
        seenIdsRef.current.add(envelopeId)
      }
      // Her turn starts a moment after the message lands; poll now so the line under her name follows it.
      sentAt.current = Date.now()
      setWorkRefresh((tick) => tick + 1)
    } catch {
      pushToast('发送失败')
    } finally {
      setSending(false)
    }
  }

  const handleWorkAction = async (taskId: string, cardId: string, actionId: string, comment?: string) => {
    try {
      const { decision } = await submitWorkAction({ taskId, cardId, actionId, comment })
      const label = workDecisionLabel(decision) || '已处理'
      setMessages((prev) => prev.map((msg) => msg.id === cardId ? { ...msg, resolvedLabel: label } : msg))
      setLiveTasks((prev) => prev.map((task) => task.id === taskId && task.currentCard?.id === cardId
        ? { ...task, status: actionId === 'accept' ? 'done' : 'in_progress', currentCard: { ...task.currentCard, decision } } : task))
      pushToast(label)
    } catch (error) {
      pushToast(error instanceof Error ? error.message : '操作未同步')
    } finally {
      setWorkRefresh((value) => value + 1)
    }
  }

  const handleConfirmation = async (cardId: string, approve: boolean) => {
    setMessages((prev) => setConfirmationStatus(prev, cardId, { status: approve ? 'approving' : 'rejecting' }))
    try {
      if (cardId.startsWith('approval:')) {
        await submitGatewayApproval(cardId.slice('approval:'.length), approve)
      } else {
        await submitConfirmation(cardId, approve)
      }
      setMessages((prev) => setConfirmationStatus(prev, cardId, {
        status: approve ? 'approved' : 'rejected', decidedAt: new Date().toISOString(),
      }))
    } catch (error) {
      const status = (error as { status?: number }).status
      setMessages((prev) => setConfirmationStatus(prev, cardId, status === 409
        ? { status: 'gone', decidedAt: new Date().toISOString() }
        : { status: 'pending', error: error instanceof Error ? error.message : '操作未同步' }))
    } finally {
      setWorkRefresh((value) => value + 1)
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
    for (const t of liveTasks) {
      items.push({ id: t.id, kind: 'task', label: t.title || t.id, detail: t.assignee })
    }
    const seenFiles = new Set<string>()
    for (const t of liveTasks) {
      for (const ref of t.artifactRefs ?? []) {
        const path = ref.path || ref.url
        if (!path || seenFiles.has(path)) continue
        seenFiles.add(path)
        items.push({
          id: path, kind: 'file', label: ref.label || path.split('/').pop() || path, detail: path,
        })
      }
    }
    return items
  }, [liveTasks, workState])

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
        onExecute: () => {
          setWorkMode(!(workMode && workTab === 'tasks'))
          setWorkTab('tasks')
        },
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
        detail: '查看宿主与工具连接',
        onExecute: () => {
          setWorkMode(true)
          setWorkTab('capabilities')
        },
      },
      {
        id: 'cmd-settings',
        kind: 'command',
        label: 'settings',
        detail: '查看接入、工具和行为设置',
        onExecute: () => {
          setWorkMode(true)
          setWorkTab('capabilities')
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
  }, [workState, workMode, workTab])

  const handleMentionClick = (m: MentionRef) => {
    if (m.kind === 'file') {
      void handleOpenArtifact(m.detail || m.id)
      return
    }
    setWorkMode(true)
    if (m.kind === 'task') {
      setWorkTab('tasks')
      handleLocateTask(m.id)
    } else if (m.kind === 'worker' || m.kind === 'skill') {
      setWorkTab('capabilities')
      setHighlightedItemId(m.id)
    } else {
      setWorkTab('capabilities')
    }
    window.setTimeout(() => setHighlightedItemId(null), 1200)
  }

  const handleOpenArtifact = async (pathOrUrl: string) => {
    const res = await openPathWithSystem(pathOrUrl)
    pushToast(res === 'opened' ? '已用系统默认方式打开' : `已复制路径：${pathOrUrl}`)
  }

  const handleLocateTask = (taskId: string, cardId?: string) => {
    const current = liveTasks.find((task) => task.id === taskId)?.currentCard
    const match = cardId ? messages.find((m) => m.id === cardId && m.taskId === taskId)
      : messages.find((m) => m.id === current?.id) || [...messages].reverse().find((m) => m.taskId === taskId)
    if (!match) {
      pushToast('对话中暂无该事务卡片')
      return
    }
    const el = document.getElementById(`msg-${match.id}`)
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    setHighlightedCardId(match.id)
    window.setTimeout(() => setHighlightedCardId(null), 650)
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

  const overduePromises = connected && !dnd && !workError
    ? liveTasks.filter(({ promise }) => promise?.status === 'open' && promise.overdue).length
    : 0

  const chatWords = chatMessages[chatLocale()]

  // One reading for the dot and the line under her name, so they never disagree.
  const doing = describeDoing({
    connected,
    dnd,
    sending: sending || Date.now() - sentAt.current < 2_500,
    busy: presence.busy || presence.running,
    now: workError ? null : doingNow,
  }, doingLocale())

  // In the packaged app the gateway may still be booting; show the setup
  // guide instead of a dead chat shell until the stream actually connects.
  const showSetup = isTauriRuntime() && !connected

  const effectiveCoreState: CoreAgentState = dnd
    ? 'dnd'
    : presence.coreState && presence.coreState !== 'idle'
      ? presence.coreState
      : presence.busy || presence.running || doing.tone === 'busy'
        ? 'working'
        : pendingCards.length > 0 || doing.tone === 'waiting'
          ? 'waiting_user'
          : 'idle'

  return (
    <div className="h-full w-full flex flex-col overflow-hidden">
      <TopBar
        personaName={presence.personaName || '鲸鱼娘'}
        connected={connected}
        coreState={effectiveCoreState}
        activity={presence.activity}
        doing={connected && !workLoaded && !workError ? undefined : doing}
        pendingCount={pendingCards.length}
        dnd={dnd}
        workMode={workMode && workTab === 'tasks'}
        settingsOpen={workMode && workTab !== 'tasks'}
        dark={dark}
        onJumpToPending={handleJumpToPending}
        onToggleDnd={handleToggleDnd}
        onToggleWorkMode={() => {
          setWorkMode(!(workMode && workTab === 'tasks'))
          setWorkTab('tasks')
        }}
        onToggleSettings={() => {
          setWorkMode(!(workMode && workTab !== 'tasks'))
          setWorkTab('capabilities')
        }}
        onToggleTheme={() => setDark((d) => !d)}
      />

      <main className="relative flex-1 min-h-0 flex overflow-hidden">
        {showSetup ? (
          <SetupScreen onReady={() => setReconnectTick((t) => t + 1)} />
        ) : (
        <section className="relative isolate flex-1 min-w-[320px] flex flex-col min-h-0">
          {overduePromises > 0 && (
            <div role="status" className="relative z-10 mx-auto mt-3 max-w-[calc(100%-24px)] pl-3.5 pr-1.5 py-1 rounded-full glass-surface flex items-center gap-2 text-[12px] text-[var(--text-primary)] animate-fade-up">
              <AlarmClock aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[var(--status-warning)]" />
              <span className="min-w-0 truncate">{overduePromises} 项承诺已到期，结果未送达</span>
              <Button size="sm" variant="ghost" className="h-6 px-2 text-[12px] shrink-0 text-[var(--accent-primary)]" onClick={() => {
                setWorkTab('tasks')
                setWorkMode(true)
              }}>查看工单</Button>
            </div>
          )}
          <MessageStream
            messages={displayMessages}
            connected={connected}
            busy={sending || presence.busy || presence.running
              || ['tool', 'thinking', 'working'].includes(doingNow?.state ?? '')}
            doingText={doing.tone === 'busy' ? doing.text : undefined}
            personaName={presence.personaName || undefined}
            highlightedCardId={highlightedCardId}
            sentTick={sentTick}
            onQuoteMessage={(msg) => {
              setQuoteTarget(msg)
              inputRef.current?.focus()
            }}
            onRetryConnect={() => setReconnectTick((t) => t + 1)}
            onCardAction={(msg, actionId, _label, comment) => {
              if (msg.taskId && msg.workCard) void handleWorkAction(msg.taskId, msg.id, actionId, comment)
            }}
            onConfirmationDecide={(cardId, approve) => void handleConfirmation(cardId, approve)}
            onMentionClick={handleMentionClick}
            onOpenFile={(pathOrUrl) => void handleOpenArtifact(pathOrUrl)}
          />
          <PromptComposer
            disabled={!connected}
            sending={sending}
            inputRef={inputRef}
            mentionCandidates={mentionCandidates}
            slashCandidates={slashCandidates}
            quoting={quoteTarget ? {
              ref: { envelopeId: quoteTarget.id },
              sender: quoteTarget.role === 'user' ? chatWords.you : presence.personaName || chatWords.replyPlaceholder,
              text: quoteTarget.text.replace(/\s+/g, ' ').trim(),
            } : null}
            onCancelQuote={() => setQuoteTarget(null)}
            onSend={(text, files, mentions, replyTo) => {
              setQuoteTarget(null)
              return handleSend(text, files, mentions, replyTo)
            }}
          />
          <ToastStack
            items={toasts}
            onDismiss={(id) => setToasts((prev) => prev.filter((item) => item.id !== id))}
          />
        </section>
        )}

        <aside
          aria-hidden={!workMode}
          inert={!workMode}
          style={{ width: workMode ? `min(${drawerWidth}px, 100%)` : 0 }}
          className={cn(
            // Below md the drawer overlays the chat instead of squeezing it off-screen.
            'shrink-0 overflow-hidden flex absolute right-0 inset-y-0 z-20 md:relative',
            workMode && 'max-md:bg-[var(--bg-surface-solid)] max-md:backdrop-blur-xl',
            !resizingDrawer && 'transition-[width,opacity] duration-[var(--duration-panel)] ease-[var(--ease-panel)]',
            workMode ? 'opacity-100 p-3 pl-0 max-md:p-2 max-md:pl-0' : 'opacity-0 p-0 pointer-events-none',
          )}
        >
          {workMode && (
            <div
              role="separator"
              aria-orientation="vertical"
              onPointerDown={startDrawerResize}
              className="w-2 -ml-1 mr-1 cursor-col-resize flex items-center justify-center group max-md:ml-0 max-md:mr-0"
            >
              <span className="h-8 w-1 rounded-full bg-[var(--border-hairline)] group-hover:bg-[var(--accent-primary)] transition-colors" />
            </div>
          )}
          <WorkModeDrawer
            tab={workTab}
            open={workMode}
            onTabChange={setWorkTab}
            highlightedItemId={highlightedItemId}
            loading={workLoading}
            state={workState}
            tasks={liveTasks}
            workError={workError}
            hostSettings={workSettings}
            hostStatus={!connected ? 'Gateway 未连接' : !workKey() ? '请在「内部 → 访问密钥」设置访问密钥'
              : settingsStatus || (!workSettings ? '正在读取宿主设置…' : null)}
            usageStatus={!connected ? 'Gateway 未连接' : workError || (!workLoaded ? '正在读取工单统计…' : null)}
            dark={dark}
            onToggleDark={() => setDark((value) => !value)}
            palette={palette}
            onSelectPalette={setPalette}
            onSetWorkKey={(key) => {
              saveWorkKey(key)
              setWorkLoaded(false)
              setWorkSettings(null)
              setSettingsStatus(null)
              setWorkRefresh((value) => value + 1)
            }}
            onRefresh={() => {
              void loadWorkState()
              setWorkRefresh((value) => value + 1)
            }}
            onLocateTask={handleLocateTask}
            onAcceptTask={(taskId, cardId, actionId, comment) =>
              void handleWorkAction(taskId, cardId, actionId, comment)
            }
            onOpenArtifact={(pathOrUrl) => void handleOpenArtifact(pathOrUrl)}
            memoryRefresh={workRefresh}
          />
        </aside>
      </main>
    </div>
  )
}
