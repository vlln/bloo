import * as React from 'react'
import { Activity, Bot, CalendarClock, ChevronDown, ChevronLeft, ChevronRight, Cpu, MessageCircle, Square } from 'lucide-react'
import { StatusDot } from '@/components/ui/status-dot'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/overlay-scrollbar'
import { PageShell } from '@/components/ui/page-shell'
import { SectionPanel, PanelRow } from '@/components/ui/section-panel'
import { ContentUnavailable } from '@/components/ui/content-unavailable'
import { Switch } from '@/components/ui/switch'
import { MarkdownText } from '@/components/chat/MarkdownText'
import {
  cancelWorker,
  fetchAgentDetail,
  fetchHeadContext,
  toggleRoutine,
  type AgentDetail,
  type AgentItem,
  type AgentWakeup,
  type HeadContextSnapshot,
} from '@/lib/gateway'
import { formatElapsed, formatShortTime } from '@/lib/format-time'
import { humanizeError } from '@/lib/humanize-error'
import { useAgents } from '@/lib/use-agents'
import { useOptimisticMap } from '@/lib/use-optimistic'
import { cn } from '@/lib/utils'
import { agentsLocale, agentsMessages } from './agents-text'

type Words = (typeof agentsMessages)[keyof typeof agentsMessages]

export const HEAD_AGENT_ID = 'head'
export const workerAgentId = (workerId: string) => `worker:${workerId}`

interface AgentsViewProps {
  connected: boolean
  personaName: string
  selectedId: string
  onSelect: (id: string) => void
  /** Changes whenever the host may have new state (data sync, Worker presence). */
  refreshKey: string | number
  onOpenGoals: () => void
  onOpenMemory: () => void
  onToast: (label: string) => void
}

/** Status word and tone of one Agent, as the list and the detail header show it. */
export function agentStatus(agent: Pick<AgentItem, 'kind' | 'status' | 'enabled'>, w: Words): { label: string; tone: 'accent' | 'danger' | 'success' | 'neutral' } {
  if (agent.kind === 'head') return agent.status === 'running' ? { label: w.statusReplying, tone: 'accent' } : { label: w.statusIdle, tone: 'neutral' }
  if (agent.kind === 'system' && agent.enabled === false) return { label: w.statusOff, tone: 'neutral' }
  if (agent.status === 'running') return { label: w.statusRunning, tone: 'accent' }
  if (agent.status === 'failed') return { label: w.statusFailed, tone: 'danger' }
  if (agent.status === 'done') return { label: w.statusDone, tone: 'success' }
  if (agent.status === 'interrupted') return { label: w.statusInterrupted, tone: 'neutral' }
  return { label: w.statusIdle, tone: 'neutral' }
}

function dayBucket(iso: string | null | undefined, now = new Date()): 'today' | 'yesterday' | 'earlier' {
  const d = iso ? new Date(iso) : null
  if (!d || Number.isNaN(d.getTime())) return 'earlier'
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  if (d.getTime() >= startOfToday) return 'today'
  if (d.getTime() >= startOfToday - 86_400_000) return 'yesterday'
  return 'earlier'
}

const tokens = (n?: number) => (typeof n === 'number' ? (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n)) : '')
const tile = 'h-7 w-7 shrink-0 rounded-[9px] flex items-center justify-center bg-[var(--accent-soft)] text-[var(--accent-primary)] border border-[var(--border-hairline)]'

export function AgentsView({ connected, personaName, selectedId, onSelect, refreshKey, onOpenGoals, onOpenMemory, onToast }: AgentsViewProps) {
  const locale = agentsLocale()
  const w = agentsMessages[locale]
  const { agents, error: listError, loaded, reload } = useAgents(connected, refreshKey)
  const [detail, setDetail] = React.useState<AgentDetail | null>(null)
  const [detailError, setDetailError] = React.useState<DetailError | null>(null)
  const [headContext, setHeadContext] = React.useState<HeadContextSnapshot | null>(null)
  const [detailTick, setDetailTick] = React.useState(0)
  const [drillOpen, setDrillOpen] = React.useState(false)

  const openAgentDetail = React.useCallback((id: string) => {
    onSelect(id)
    setDrillOpen(true)
  }, [onSelect])

  React.useEffect(() => {
    if (!drillOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrillOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [drillOpen])

  React.useEffect(() => {
    if (!connected || !selectedId) return
    const controller = new AbortController()
    void fetchAgentDetail(selectedId, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return
        setDetail(res)
        setDetailError(null)
      })
      .catch((err) => {
        if (controller.signal.aborted) return
        const status = (err as { status?: number })?.status
        setDetail(null)
        setDetailError({ id: selectedId, message: humanizeError(err, locale), missing: status === 404 })
      })
    if (selectedId === HEAD_AGENT_ID) {
      void fetchHeadContext(controller.signal)
        .then((ctx) => { if (!controller.signal.aborted) setHeadContext(ctx) })
        .catch(() => { if (!controller.signal.aborted) setHeadContext(null) })
    }
    return () => controller.abort()
  }, [connected, selectedId, refreshKey, detailTick, locale])

  const handleStop = async (workerId: string) => {
    try {
      await cancelWorker(workerId)
      onToast(w.stopped)
      reload()
      setDetailTick((t) => t + 1)
    } catch (err) {
      onToast(w.stopFailed(humanizeError(err, locale)))
    }
  }

  const head = agents.find((a) => a.kind === 'head')
  const systems = agents.filter((a) => a.kind === 'system')
  const workers = agents.filter((a) => a.kind === 'worker')
  const running = workers.filter((a) => a.status === 'running')
  const workerPresets = React.useMemo(() => {
    const seen = new Map<string, string>()
    for (const item of workers) {
      const key = item.type || item.typeName || ''
      if (key && !seen.has(key)) seen.set(key, item.typeName || key)
    }
    return [...seen.entries()].map(([id, label]) => ({ id, label }))
  }, [workers])
  const when = (iso?: string | null) => (iso ? formatShortTime(iso, locale) : '')

  const singleRow = (agent: AgentItem, icon: React.ReactNode, title: string, subtitle: string) => {
    const status = agentStatus(agent, w)
    const label = subtitle ? `${status.label} · ${subtitle}` : status.label
    return (
      <PanelRow
        key={agent.id}
        icon={<span className={tile}>{icon}</span>}
        title={title}
        subtitle={<StatusDot tone={status.tone} pulse={status.tone === 'accent'}>{label}</StatusDot>}
        onClick={() => openAgentDetail(agent.id)}
      />
    )
  }

  if (drillOpen) {
    const activeDetail = detail && detail.agent.id === selectedId ? detail : null
    const detailTitle = selectedId === HEAD_AGENT_ID
      ? personaName
      : (activeDetail?.agent.title || agents.find((a) => a.id === selectedId)?.title || w.title)
    return (
      <PageShell
        title={detailTitle}
        icon={selectedId === HEAD_AGENT_ID
          ? <Bot className="h-[22px] w-[22px]" strokeWidth={2.1} />
          : <Activity className="h-[22px] w-[22px]" strokeWidth={2.1} />}
        iconColor="var(--accent-primary)"
        leading={
          <Button
            variant="chrome"
            onClick={() => setDrillOpen(false)}
            aria-label={w.back}
            tooltip={w.back}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
        }
      >
        <AgentDetailPane
          connected={connected}
          selectedId={selectedId}
          detail={activeDetail}
          error={detailError?.id === selectedId ? detailError : null}
          onRetry={() => setDetailTick((t) => t + 1)}
          headContext={selectedId === HEAD_AGENT_ID ? headContext : null}
          personaName={personaName}
          onToggleRoutine={toggleRoutine}
          onStopWorker={handleStop}
          onOpenGoals={() => {
            setDrillOpen(false)
            onOpenGoals()
          }}
          onOpenMemory={() => {
            setDrillOpen(false)
            onOpenMemory()
          }}
        />
      </PageShell>
    )
  }

  return (
    <PageShell
      title={w.title}
      icon={<Activity className="h-[22px] w-[22px]" strokeWidth={2.1} />}
      iconColor="var(--accent-primary)"
      contentClassName="space-y-6"
      titleAside={
        running.length > 0 ? (
          <StatusDot tone="accent" pulse>{`${running.length} ${w.statusRunning}`}</StatusDot>
        ) : undefined
      }
    >
      {listError ? (
        <ContentUnavailable title={humanizeError(listError, locale)} action={<Button size="sm" variant="secondary" onClick={reload}>{w.retry}</Button>} />
      ) : !loaded ? (
        <p role="status" className="py-12 text-center text-[13px] text-[var(--text-secondary)]">{w.loading}</p>
      ) : (
        <div className="space-y-6">
          {head && (
            <SectionPanel title={w.groupHead}>
              {singleRow(head, <Bot className="h-3.5 w-3.5" />, personaName, '')}
            </SectionPanel>
          )}

          {systems.length > 0 && (
            <SectionPanel title={w.groupSystem}>
              {systems.map((a) => singleRow(a, <Activity className="h-3.5 w-3.5" />, a.title, a.lastActiveAt ? when(a.lastActiveAt) : ''))}
            </SectionPanel>
          )}

          <SectionPanel title={w.groupWorkers}>
            <PanelRow
              icon={<span className={tile}><Cpu className="h-3.5 w-3.5" /></span>}
              title={w.workerPresetBuiltinTitle}
              subtitle={
                <StatusDot tone="success">
                  {workerPresets.length > 0
                    ? `${w.workerPresetActiveTag} · ${workerPresets.map((p) => p.label).join(' · ')}`
                    : w.workerPresetActiveTag}
                </StatusDot>
              }
            />
          </SectionPanel>
        </div>
      )}
    </PageShell>
  )
}

interface DetailError { id: string; message: string; missing: boolean }

interface AgentListPaneProps {
  agents: AgentItem[]
  loaded: boolean
  /** Readable reason the list could not be read; empty when it was. */
  error: string
  onReload: () => void
  selectedId: string
  onSelect: (id: string) => void
  personaName: string
}

/** L2: HEAD, then system Agents, then Workers (running first, then by day). */
export function AgentListPane({ agents, loaded, error, onReload, selectedId, onSelect, personaName }: AgentListPaneProps) {
  const locale = agentsLocale()
  const w = agentsMessages[locale]
  const [showEarlier, setShowEarlier] = React.useState(false)
  const head = agents.find((a) => a.kind === 'head')
  const systems = agents.filter((a) => a.kind === 'system')
  const workers = agents.filter((a) => a.kind === 'worker')
  const running = workers.filter((a) => a.status === 'running')
  const settled = workers.filter((a) => a.status !== 'running')
  const byDay = {
    today: settled.filter((a) => dayBucket(a.createdAt) === 'today'),
    yesterday: settled.filter((a) => dayBucket(a.createdAt) === 'yesterday'),
    earlier: settled.filter((a) => dayBucket(a.createdAt) === 'earlier'),
  }
  const when = (iso?: string | null) => (iso ? formatShortTime(iso, locale) : '')
  const listRow = (agent: AgentItem, icon: React.ReactNode, title: string, subtitle: string) => {
    const selected = agent.id === selectedId
    const status = agentStatus(agent, w)
    return (
      <button
        key={agent.id}
        type="button"
        onClick={() => onSelect(agent.id)}
        aria-current={selected ? 'true' : undefined}
        className={cn(
          'w-full flex items-start gap-2 rounded-[8px] px-2.5 py-2 text-left transition-colors duration-150 cursor-pointer focus:outline-none',
          selected
            ? 'bg-[var(--bg-pill)] text-[var(--text-primary)] font-semibold'
            : 'text-[var(--text-body)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
        )}
      >
        <span className={cn('mt-0.5 shrink-0', selected && 'text-[var(--accent-primary)]')}>{icon}</span>
        <span className="min-w-0 flex-1">
          <span className={cn('block text-[13px] truncate', selected && 'font-medium')}>{title}</span>
          <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
            <StatusDot tone={status.tone} pulse={status.tone === 'accent'} />
            <span className="truncate">{[status.label, subtitle].filter(Boolean).join(' · ')}</span>
          </span>
        </span>
      </button>
    )
  }
  const workerRow = (agent: AgentItem) =>
    listRow(agent, <Cpu className="h-4 w-4" />, agent.title, [agent.typeName, formatElapsed(agent.createdAt, agent.status === 'running' ? null : agent.lastActiveAt)].filter(Boolean).join(' · '))
  const groupLabel = (label: string) => <div className="px-2 text-[11px] font-medium text-[var(--text-muted)]">{label}</div>


  return (
      <aside className="elevated-panel-side shrink-0 h-full flex flex-col overflow-hidden">
        <header data-tauri-drag-region="deep" className="h-12 shrink-0 px-4 flex items-center justify-between gap-2 select-none">
          <h1 className="text-[15px] font-semibold text-[var(--text-primary)]">{w.title}</h1>
          {running.length > 0 && <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">{running.length}</span>}
        </header>
        <div className="flex-1 overflow-y-auto scroll-none px-3 pb-4 space-y-4">
          {error ? (
            <ContentUnavailable compact title={error} action={<Button size="sm" variant="secondary" onClick={onReload}>{w.retry}</Button>} />
          ) : !loaded ? (
            <p role="status" className="px-2 text-[13px] text-[var(--text-secondary)]">{w.loading}</p>
          ) : (
            <>
              {head && (
                <div className="space-y-1">
                  {groupLabel(w.groupHead)}
                  {listRow(head, <Bot className="h-4 w-4" />, personaName, '')}
                </div>
              )}
              {systems.length > 0 && (
                <div className="space-y-1">
                  {groupLabel(w.groupSystem)}
                  {systems.map((a) => listRow(a, <Activity className="h-4 w-4" />, a.title, a.lastActiveAt ? when(a.lastActiveAt) : ''))}
                </div>
              )}
              <div className="space-y-1">
                {groupLabel(w.groupWorkers)}
                {workers.length === 0 && <p className="px-2 py-1 text-[12px] text-[var(--text-muted)]">{w.noWorkers}</p>}
                {running.map(workerRow)}
              </div>
              {byDay.today.length > 0 && <div className="space-y-1">{groupLabel(w.today)}{byDay.today.map(workerRow)}</div>}
              {byDay.yesterday.length > 0 && <div className="space-y-1">{groupLabel(w.yesterday)}{byDay.yesterday.map(workerRow)}</div>}
              {byDay.earlier.length > 0 && (
                <div className="space-y-1">
                  <button
                    type="button"
                    onClick={() => setShowEarlier((v) => !v)}
                    className="w-full px-2 py-1 flex items-center gap-1 text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    {showEarlier ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                    <span>{w.earlier(byDay.earlier.length)}</span>
                  </button>
                  {showEarlier && byDay.earlier.map(workerRow)}
                </div>
              )}
            </>
          )}
        </div>
      </aside>

  )
}

interface AgentDetailPaneProps {
  connected: boolean
  selectedId: string
  detail: AgentDetail | null
  error: DetailError | null
  onRetry: () => void
  headContext: HeadContextSnapshot | null
  personaName: string
  onToggleRoutine: (key: string, enabled: boolean) => Promise<unknown>
  onStopWorker: (workerId: string) => Promise<void>
  onOpenGoals: () => void
  onOpenMemory: () => void
}

/** L3: one Agent's status, what wakes it, and (system) its runs or (Worker) its task and process. */
export function AgentDetailPane({ connected, selectedId, detail: shown, error: detailError, onRetry, headContext, personaName, onToggleRoutine, onStopWorker, onOpenGoals, onOpenMemory }: AgentDetailPaneProps) {
  const locale = agentsLocale()
  const w = agentsMessages[locale]
  const [stopping, setStopping] = React.useState(false)
  const routineEnabled = React.useMemo(
    () => Object.fromEntries((shown?.wakeups ?? []).flatMap((x) => (x.kind === 'routine' ? [[x.id, x.enabled]] : []))) as Record<string, boolean>,
    [shown],
  )
  const toggles = useOptimisticMap<string, boolean>(routineEnabled)
  const when = (iso?: string | null) => (iso ? formatShortTime(iso, locale) : '')
  const wakeupRow = (x: AgentWakeup) => {
    if (x.kind === 'messages') {
      return <PanelRow key={x.id} icon={<span className={tile}><MessageCircle aria-hidden="true" className="h-3.5 w-3.5" /></span>} title={w.wakeMessages} subtitle={w.wakeMessagesHint} control={<StatusDot tone="success">{w.always}</StatusDot>} />
    }
    if (x.kind === 'worker-reports') {
      return <PanelRow key={x.id} icon={<span className={tile}><Cpu aria-hidden="true" className="h-3.5 w-3.5" /></span>} title={w.wakeWorkerReports} subtitle={w.wakeWorkerReportsHint} control={<StatusDot tone="success">{w.always}</StatusDot>} />
    }
    if (x.kind === 'dispatch') {
      return <PanelRow key={x.id} icon={<span className={tile}><Bot aria-hidden="true" className="h-3.5 w-3.5" /></span>} title={w.wakeDispatch} />
    }
    if (x.kind === 'schedules') {
      return (
        <PanelRow
          key={x.id}
          icon={<span className={tile}><CalendarClock aria-hidden="true" className="h-3.5 w-3.5" /></span>}
          title={w.wakeSchedules}
          subtitle={w.wakeSchedulesHint(x.count, when(x.nextRunAt))}
          onClick={onOpenGoals}
        />
      )
    }
    const enabled = toggles.values[x.id] ?? x.enabled
    const subtitle = x.error && x.status === 'failed'
      ? <span className="text-[var(--status-danger)]">{x.error}</span>
      : x.lastRunAt ? w.lastRunAt(when(x.lastRunAt)) : w.never
    return (
      <PanelRow
        key={x.id}
        icon={<span className={tile}><Activity aria-hidden="true" className="h-3.5 w-3.5" /></span>}
        title={x.title}
        subtitle={subtitle}
        control={
          <span className="inline-flex items-center gap-2">
            {x.status === 'running' && <StatusDot tone="accent" pulse>{w.statusRunning}</StatusDot>}
            <Switch
              checked={enabled}
              aria-label={w.toggleLabel(x.title)}
              disabled={!connected}
              onCheckedChange={(next) => void toggles.commit(x.id, next, async (value) => { await onToggleRoutine(x.key, value) })}
            />
          </span>
        }
      />
    )
  }

  const handleStop = async (workerId: string) => {
    setStopping(true)
    try {
      await onStopWorker(workerId)
    } finally {
      setStopping(false)
    }
  }

  const renderDetail = () => {
    if (!selectedId) return <p className="pt-10 text-center text-[13px] text-[var(--text-secondary)]">{w.selectHint}</p>
    if (detailError) {
      return detailError.missing
        ? <p className="pt-10 text-center text-[13px] text-[var(--text-secondary)]">{w.notFound}</p>
        : <ContentUnavailable title={detailError.message} action={<Button size="sm" variant="secondary" onClick={onRetry}>{w.retry}</Button>} />
    }
    if (!shown) return <p role="status" className="pt-10 text-center text-[13px] text-[var(--text-secondary)]">{w.loading}</p>
    const { agent } = shown
    const status = agentStatus(agent, w)
    const name = agent.kind === 'head' ? personaName : agent.title
    const isWorkerRunning = agent.kind === 'worker' && agent.status === 'running'
    return (
      <div className="mx-auto max-w-[640px] space-y-6">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className={cn('text-[16px] font-semibold text-[var(--text-primary)]', agent.kind === 'worker' && 'line-clamp-2')}>{name}</h2>
            {agent.kind === 'worker' && <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">{w.groupWorkers}</p>}
          </div>
          <span className="inline-flex items-center gap-2 shrink-0">
            <StatusDot tone={status.tone} pulse={status.tone === 'accent'}>{status.label}</StatusDot>
            {isWorkerRunning && agent.key && (
              <Button size="sm" variant="secondary" disabled={stopping} onClick={() => void handleStop(agent.key!)}>
                <Square className="h-3 w-3 fill-current" />
                {stopping ? w.stopping : w.stop}
              </Button>
            )}
          </span>
        </div>

        {toggles.error && <p role="alert" className="px-1 text-[12px] text-[var(--status-danger)]">{w.toggleFailed(toggles.error)}</p>}

        {agent.kind === 'head' && headContext && (
          <SectionPanel title={w.sectionStatus}>
            {headContext.rotatedAt && <PanelRow title={w.rowWindow} control={<span className="text-[12px] text-[var(--text-secondary)]">{w.windowSince(when(headContext.rotatedAt), headContext.windows)}</span>} />}
            {headContext.contextPressure?.contextWindow ? (
              <PanelRow
                title={w.rowContext}
                control={
                  <span className="text-[12px] tabular-nums text-[var(--text-secondary)]">
                    {w.contextUsage(
                      tokens(headContext.contextPressure.pressureTokens ?? 0),
                      tokens(headContext.contextPressure.contextWindow),
                      Math.round(((headContext.contextPressure.pressureTokens ?? 0) / headContext.contextPressure.contextWindow) * 100),
                    )}
                  </span>
                }
              />
            ) : null}
          </SectionPanel>
        )}

        {agent.kind === 'system' && (
          <SectionPanel title={w.sectionStatus}>
            <PanelRow title={w.rowLastRun} control={<span className="text-[12px] text-[var(--text-secondary)]">{agent.lastActiveAt ? when(agent.lastActiveAt) : w.never}</span>} />
            {agent.id === 'memory' && <PanelRow title={w.openMemory} onClick={onOpenMemory} />}
          </SectionPanel>
        )}

        {agent.kind === 'worker' && (
          <SectionPanel title={w.sectionStatus}>
            {(agent.typeName || agent.type) && <PanelRow title={w.rowType} control={<span className="text-[12px] text-[var(--text-secondary)]">{agent.typeName || agent.type}</span>} />}
            {agent.createdAt && <PanelRow title={w.rowStarted} control={<span className="text-[12px] text-[var(--text-secondary)]">{when(agent.createdAt)}</span>} />}
            {agent.createdAt && <PanelRow title={w.rowElapsed} control={<span className="text-[12px] tabular-nums text-[var(--text-secondary)]">{formatElapsed(agent.createdAt, isWorkerRunning ? null : shown.worker?.completedAt ?? agent.lastActiveAt)}</span>} />}
          </SectionPanel>
        )}

        <SectionPanel title={w.sectionWakeups}>{shown.wakeups.map(wakeupRow)}</SectionPanel>

        {agent.kind === 'system' && (shown.runs?.length ?? 0) > 0 && (
          <SectionPanel title={w.sectionRuns}>
            {shown.runs!.map((run) => {
              const routine = shown.wakeups.find((x) => x.kind === 'routine' && x.key === run.key)
              const runStatus = agentStatus({ kind: 'worker', status: run.status === 'done' ? 'done' : run.status }, w)
              return (
                <PanelRow
                  key={`${run.key}-${run.startedAt}`}
                  title={routine?.kind === 'routine' ? routine.title : run.key}
                  subtitle={run.error ? <span className="text-[var(--status-danger)]">{run.error}</span> : [w.triggerLabel(run.trigger), formatElapsed(run.startedAt, run.finishedAt)].filter(Boolean).join(' · ')}
                  control={
                    <span className="inline-flex items-center gap-2 text-[12px] text-[var(--text-secondary)]">
                      {when(run.finishedAt || run.startedAt)}
                      <StatusDot tone={runStatus.tone} pulse={runStatus.tone === 'accent'}>{runStatus.label}</StatusDot>
                    </span>
                  }
                />
              )
            })}
          </SectionPanel>
        )}

        {agent.kind === 'worker' && shown.worker && (
          <>
            <SectionPanel title={w.sectionTask}>
              <div className="px-4 py-3 text-[13px] leading-relaxed text-[var(--text-body)] whitespace-pre-wrap break-words select-text">{shown.worker.prompt}</div>
            </SectionPanel>
            {shown.worker.result && (
              <SectionPanel title={w.sectionResult}>
                <div className="px-4 py-3 text-[13px] leading-relaxed text-[var(--text-body)] select-text"><MarkdownText text={shown.worker.result} /></div>
              </SectionPanel>
            )}
            <SectionPanel title={w.sectionProcess}>
              {shown.worker.transcript.filter((e) => e.kind !== 'task').length === 0 ? (
                <PanelRow title={<span className="font-normal text-[var(--text-secondary)]">{w.noProcess}</span>} />
              ) : (
                shown.worker.transcript.filter((e) => e.kind !== 'task').map((e, i) => (
                  <div key={i} className="px-4 py-2.5 text-[12.5px] leading-relaxed select-text">
                    {e.kind === 'tool' ? (
                      <span className="text-[var(--text-secondary)] font-mono">{w.usedTool(e.name || '')}</span>
                    ) : e.kind === 'end' ? (
                      <span className={cn(e.reason === 'completed' ? 'text-[var(--text-muted)]' : 'text-[var(--status-danger)]')}>{w.endedWith(e.reason || '')}</span>
                    ) : (
                      <div className="text-[var(--text-body)]"><MarkdownText text={e.text || ''} /></div>
                    )}
                  </div>
                ))
              )}
            </SectionPanel>
          </>
        )}
      </div>
    )
  }

  return (
      <div className="elevated-panel flex-1 min-w-0 h-full flex flex-col overflow-hidden">
        <header data-tauri-drag-region="deep" className="h-12 shrink-0 px-5 flex items-center select-none">
          <span className="text-[12px] text-[var(--text-secondary)]">{w.title}</span>
        </header>
        <ScrollArea viewportClassName="px-8 pb-10 pt-3">{renderDetail()}</ScrollArea>
      </div>
  )
}
