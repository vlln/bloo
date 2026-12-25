import * as React from 'react'
import whaleAvatarUrl from '@/assets/whale-avatar.png'
import { Pulse as Activity, Robot as Bot, CalendarCheck as CalendarClock, CaretRight as ChevronRight, Cpu, ChatCircle as MessageCircle, Square } from '@phosphor-icons/react'
import { Avatar } from '@/components/ui/avatar'
import { StatusDot } from '@/components/ui/status-dot'
import { IconTile, type IconTileTone } from '@/components/ui/icon-tile'
import { BackButton, Button } from '@/components/ui/button'
import { PageShell } from '@/components/ui/page-shell'
import { SectionPanel, PanelRow } from '@/components/ui/section-panel'
import { ContentUnavailable } from '@/components/ui/content-unavailable'
import { ViewStateGate } from '@/components/ui/view-state'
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
import { fetchWorkerDrivers, type WorkerDriverRecord } from '@/shared/api/extensions'
import { AgentModelRow, HeadModelRow } from './AgentModelRows'
import { WorkerAddRow, WorkerTypeDetail, workerStatus } from './WorkerManagement'
import { cn } from '@/lib/utils'
import { agentsLocale, agentsMessages } from './agents-text'

type Words = (typeof agentsMessages)[keyof typeof agentsMessages]

export const HEAD_AGENT_ID = 'head'
export const workerAgentId = (workerId: string) => `worker:${workerId}`
const TYPE_PREFIX = 'type:'
const isTypeId = (id: string) => id.startsWith(TYPE_PREFIX)

interface AgentsViewProps {
  connected: boolean
  personaName: string
  selectedId: string
  onSelect: (id: string) => void
  drillOpen?: boolean
  onDrillOpenChange?: (open: boolean) => void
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

export function AgentsView({ connected, personaName, selectedId, onSelect, drillOpen: controlledDrillOpen, onDrillOpenChange, refreshKey, onOpenGoals, onOpenMemory, onToast }: AgentsViewProps) {
  const locale = agentsLocale()
  const w = agentsMessages[locale]
  const { agents, workerPresets: hostWorkerPresets, error: listError, loaded, reload } = useAgents(connected, refreshKey)
  const [detailsById, setDetailsById] = React.useState<Record<string, AgentDetail>>({})
  const [detailError, setDetailError] = React.useState<DetailError | null>(null)
  const [headContext, setHeadContext] = React.useState<HeadContextSnapshot | null>(null)
  const [drivers, setDrivers] = React.useState<WorkerDriverRecord[]>([])
  const [detailTick, setDetailTick] = React.useState(0)
  const [uncontrolledDrillOpen, setUncontrolledDrillOpen] = React.useState(false)
  const drillOpen = controlledDrillOpen ?? uncontrolledDrillOpen
  const setDrillOpen = React.useCallback((next: boolean) => {
    setUncontrolledDrillOpen(next)
    onDrillOpenChange?.(next)
  }, [onDrillOpenChange])

  const openAgentDetail = React.useCallback((id: string) => {
    onSelect(id)
    setDrillOpen(true)
  }, [onSelect, setDrillOpen])

  React.useEffect(() => {
    if (!drillOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrillOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [drillOpen])

  React.useEffect(() => {
    if (!connected || !selectedId || isTypeId(selectedId)) return
    const controller = new AbortController()
    void fetchAgentDetail(selectedId, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return
        setDetailsById((prev) => ({ ...prev, [selectedId]: res }))
        setDetailError(null)
      })
      .catch((err) => {
        if (controller.signal.aborted) return
        const status = (err as { status?: number })?.status
        setDetailError({ id: selectedId, message: humanizeError(err, locale), missing: status === 404 })
      })
    if (selectedId === HEAD_AGENT_ID) {
      void fetchHeadContext(controller.signal)
        .then((ctx) => { if (!controller.signal.aborted) setHeadContext(ctx) })
        .catch(() => { if (!controller.signal.aborted) setHeadContext(null) })
    }
    return () => controller.abort()
  }, [connected, selectedId, refreshKey, detailTick, locale])

  const reloadDrivers = React.useCallback(() => {
    if (!connected) return
    void fetchWorkerDrivers().then(setDrivers).catch(() => {})
  }, [connected])

  React.useEffect(() => {
    reloadDrivers()
  }, [reloadDrivers, refreshKey])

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
    if (hostWorkerPresets.length > 0) {
      return hostWorkerPresets.map((p) => ({ id: p.id, label: p.name || p.id, description: p.description }))
    }
    const seen = new Map<string, string>()
    for (const item of workers) {
      const key = item.type || item.typeName || ''
      if (!key || key === 'standard') continue
      if (!seen.has(key)) seen.set(key, item.typeName || key)
    }
    return [...seen.entries()].map(([id, label]) => ({ id, label, description: '' }))
  }, [hostWorkerPresets, workers])
  const typeRows = React.useMemo(() => {
    const rows = drivers.map((d) => ({ id: d.id, label: d.name || d.id, description: d.description, driver: d as WorkerDriverRecord | undefined }))
    for (const p of workerPresets) if (!rows.some((r) => r.id === p.id)) rows.unshift({ id: p.id, label: p.label, description: p.description, driver: undefined })
    return rows
  }, [drivers, workerPresets])
  const when = (iso?: string | null) => (iso ? formatShortTime(iso, locale) : '')

  const singleRow = (
    agent: AgentItem,
    icon: React.ReactNode,
    tone: IconTileTone,
    title: string,
    lastTime: string,
    customIcon?: React.ReactNode,
  ) => {
    const status = agentStatus(agent, w)
    const active = status.tone !== 'neutral'
    return (
      <PanelRow
        key={agent.id}
        icon={customIcon ?? <IconTile tone={tone}>{icon}</IconTile>}
        title={title}
        subtitle={active ? <StatusDot tone={status.tone} pulse={status.tone === 'accent'}>{status.label}</StatusDot> : undefined}
        trailingText={!active && lastTime ? lastTime : undefined}
        onClick={() => openAgentDetail(agent.id)}
      />
    )
  }

  const activeDetail = detailsById[selectedId] ?? null
  const summaryAgent = activeDetail?.agent ?? agents.find((a) => a.id === selectedId) ?? null
  const typeDriver = isTypeId(selectedId) ? typeRows.find((r) => r.id === selectedId.slice(TYPE_PREFIX.length)) : undefined
  const detailTitle = isTypeId(selectedId)
    ? (typeDriver?.label || w.title)
    : selectedId === HEAD_AGENT_ID
      ? personaName
      : (summaryAgent?.title || w.title)

  return (
    <>
      {drillOpen && (
        <PageShell
          title={detailTitle}
          icon={selectedId === HEAD_AGENT_ID
            ? <Avatar src={whaleAvatarUrl} alt={personaName} size="sm" />
            : <Activity className="h-[22px] w-[22px]" weight="duotone" />}
          iconColor="var(--nav-agents)"
          contentClassName="space-y-6"
          leading={<BackButton label={w.back} onClick={() => setDrillOpen(false)} />}
        >
          {isTypeId(selectedId) ? (
            <WorkerTypeDetail
              typeId={selectedId.slice(TYPE_PREFIX.length)}
              driver={typeDriver?.driver}
              connected={connected}
              onChanged={() => { reloadDrivers(); reload() }}
              onRemoved={() => { setDrillOpen(false); reloadDrivers(); reload() }}
              onToast={onToast}
            />
          ) : (
          <AgentDetailPane
            connected={connected}
            onToast={onToast}
            selectedId={selectedId}
            detail={activeDetail}
            error={detailError?.id === selectedId ? detailError : null}
            onRetry={() => setDetailTick((t) => t + 1)}
            headContext={selectedId === HEAD_AGENT_ID ? headContext : null}
            personaName={personaName}
            onToggleRoutine={toggleRoutine}
            onStopWorker={handleStop}
            onOpenGoals={onOpenGoals}
            onOpenMemory={onOpenMemory}
          />
          )}
        </PageShell>
      )}
      <div className={drillOpen ? 'hidden' : 'flex-1 min-w-0 h-full flex'}>
        <PageShell
          title={w.title}
          icon={<Activity className="h-[22px] w-[22px]" weight="duotone" />}
          iconColor="var(--nav-agents)"
          contentClassName="space-y-6"
        >
          <ViewStateGate
            connected={connected}
            loading={!loaded}
            error={listError ? humanizeError(listError, locale) : null}
            empty={!head && systems.length === 0 && workers.length === 0}
            onRetry={reload}
            loadingLabel={w.loading}
          >
            <div className="space-y-6">
              {head && (
                <SectionPanel title={w.groupHead}>
                  {singleRow(
                    head,
                    <Bot />,
                    'blue',
                    personaName,
                    '',
                    <Avatar src={whaleAvatarUrl} alt={personaName} size="row" />,
                  )}
                </SectionPanel>
              )}

              {systems.length > 0 && (
                <SectionPanel title={w.groupSystem}>
                  {systems.map((a) => singleRow(a, <Activity />, 'teal', a.title, a.lastActiveAt ? when(a.lastActiveAt) : ''))}
                </SectionPanel>
              )}

              <SectionPanel title={w.groupWorkers}>
                {typeRows.map((row) => {
                  const activeCount = running.filter((r) => r.type === row.id).length
                  const status = workerStatus(row.driver, w)
                  return (
                    <PanelRow
                      key={row.id}
                      icon={<IconTile tone="purple"><Cpu /></IconTile>}
                      title={row.label}
                      subtitle={
                        activeCount > 0 ? (
                          <StatusDot tone="accent" pulse>{`${activeCount} ${w.statusRunning}`}</StatusDot>
                        ) : status.tone !== 'success' ? (
                          <StatusDot tone={status.tone}>{status.label}</StatusDot>
                        ) : row.description || undefined
                      }
                      onClick={() => openAgentDetail(`${TYPE_PREFIX}${row.id}`)}
                    />
                  )
                })}
                <WorkerAddRow connected={connected} onSaved={() => { reloadDrivers(); reload() }} />
              </SectionPanel>
            </div>
          </ViewStateGate>
        </PageShell>
      </div>
    </>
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
            : 'text-[var(--text-body)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
        )}
      >
        <span className={cn('mt-0.5 shrink-0', selected && 'text-[var(--accent-primary)]')}>{icon}</span>
        <span className="min-w-0 flex-1">
          <span className={cn('block text-[13px] truncate', selected && 'font-medium')}>{title}</span>
          <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
            <StatusDot tone={status.tone} pulse={status.tone === 'accent'} />
            <span className="inline-flex items-center gap-2 min-w-0 truncate">
              <span className="shrink-0">{status.label}</span>
              {subtitle && <span className="truncate text-[var(--text-muted)]">{subtitle}</span>}
            </span>
          </span>
        </span>
      </button>
    )
  }
  const workerRow = (agent: AgentItem) =>
    listRow(agent, <Cpu className="h-4 w-4" />, agent.title, [agent.typeName, formatElapsed(agent.createdAt, agent.status === 'running' ? null : agent.lastActiveAt)].filter(Boolean).join(' '))
  const groupLabel = (label: string) => <div className="px-2 text-[11px] font-medium text-[var(--text-muted)]">{label}</div>


  return (
      <aside className="elevated-panel-side shrink-0 h-full flex flex-col overflow-hidden">
        <header data-tauri-drag-region="deep" className="h-[52px] shrink-0 px-4 flex items-center justify-between gap-2 select-none">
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
                    <ChevronRight className={cn('h-3 w-3 transition-transform duration-[var(--duration-panel)] ease-[var(--ease-panel)]', showEarlier && 'rotate-90')} />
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
  onToast?: (label: string) => void
}

/** L3: one Agent's status, what wakes it, and (system) its runs or (Worker) its task and process. */
export function AgentDetailPane({ connected, selectedId, detail: shown, error: detailError, onRetry, headContext, onToggleRoutine, onStopWorker, onOpenGoals, onOpenMemory, onToast = () => {} }: AgentDetailPaneProps) {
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
      return <PanelRow key={x.id} icon={<IconTile tone="green"><MessageCircle /></IconTile>} title={w.wakeMessages} subtitle={w.wakeMessagesHint} trailingText={w.always} />
    }
    if (x.kind === 'worker-reports') {
      return <PanelRow key={x.id} icon={<IconTile tone="purple"><Cpu /></IconTile>} title={w.wakeWorkerReports} trailingText={w.always} />
    }
    if (x.kind === 'dispatch') {
      return <PanelRow key={x.id} icon={<IconTile tone="blue"><Bot /></IconTile>} title={w.wakeDispatch} />
    }
    if (x.kind === 'schedules') {
      return (
        <PanelRow
          key={x.id}
          icon={<IconTile tone="orange"><CalendarClock /></IconTile>}
          title={w.wakeSchedules}
          subtitle={x.nextRunAt ? w.nextRunAt(when(x.nextRunAt)) : undefined}
          trailingText={x.count > 0 ? w.scheduleCount(x.count) : w.none}
          external
          onClick={onOpenGoals}
        />
      )
    }
    const enabled = toggles.values[x.id] ?? x.enabled
    const subtitle = x.status === 'running'
      ? <StatusDot tone="accent" pulse>{w.statusRunning}</StatusDot>
      : x.error && x.status === 'failed'
        ? <span className="text-[var(--status-danger)]">{x.error}</span>
        : x.lastRunAt ? w.lastRunAt(when(x.lastRunAt)) : w.never
    return (
      <PanelRow
        key={x.id}
        icon={<IconTile tone="pink"><Activity /></IconTile>}
        title={x.title}
        subtitle={subtitle}
        control={
          <Switch
            checked={enabled}
            aria-label={w.toggleLabel(x.title)}
            disabled={!connected}
            onCheckedChange={(next) => void toggles.commit(x.id, next, async (value) => { await onToggleRoutine(x.key, value) })}
          />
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
    const isWorkerRunning = agent.kind === 'worker' && agent.status === 'running'
    return (
      <div className="space-y-6">
        {toggles.error && <p role="alert" className="px-1 text-[12px] text-[var(--status-danger)]">{w.toggleFailed(toggles.error)}</p>}

        {agent.kind === 'head' && (
          <SectionPanel title={w.rowModel}>
            <HeadModelRow connected={connected} onToast={onToast} />
          </SectionPanel>
        )}

        {agent.kind === 'head' && headContext && (
          <SectionPanel title={w.sectionStatus}>
            {headContext.rotatedAt && <PanelRow title={w.rowWindow} trailingText={when(headContext.rotatedAt)} />}
            {headContext.contextPressure?.contextWindow ? (
              <PanelRow
                title={w.rowContext}
                trailingText={w.contextUsage(
                  tokens(headContext.contextPressure.pressureTokens ?? 0),
                  tokens(headContext.contextPressure.contextWindow),
                )}
              />
            ) : null}
          </SectionPanel>
        )}

        {agent.kind === 'system' && (
          <SectionPanel title={w.rowModel}>
            <AgentModelRow agentId={agent.id} connected={connected} onToast={onToast} />
          </SectionPanel>
        )}

        {agent.kind === 'system' && (
          <SectionPanel title={w.sectionStatus}>
            <PanelRow title={w.rowLastRun} trailingText={agent.lastActiveAt ? when(agent.lastActiveAt) : w.never} />
            {agent.id === 'memory' && <PanelRow title={w.openMemory} external onClick={onOpenMemory} />}
          </SectionPanel>
        )}

        {agent.kind === 'worker' && (
          <SectionPanel title={w.sectionStatus}>
            {isWorkerRunning && agent.key && (
              <PanelRow
                title={<StatusDot tone={status.tone} pulse={status.tone === 'accent'}>{status.label}</StatusDot>}
                control={
                  <Button size="sm" variant="secondary" disabled={stopping} onClick={() => void handleStop(agent.key!)}>
                    <Square className="h-3 w-3 fill-current" />
                    {stopping ? w.stopping : w.stop}
                  </Button>
                }
              />
            )}
            {(agent.typeName || agent.type) && <PanelRow title={w.rowType} trailingText={agent.typeName || agent.type} />}
            {agent.createdAt && <PanelRow title={w.rowStarted} trailingText={when(agent.createdAt)} />}
            {agent.createdAt && <PanelRow title={w.rowElapsed} trailingText={formatElapsed(agent.createdAt, isWorkerRunning ? null : shown.worker?.completedAt ?? agent.lastActiveAt)} />}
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
                  subtitle={run.error
                    ? <span className="text-[var(--status-danger)]">{run.error}</span>
                    : (
                      <span className="inline-flex items-center gap-2">
                        {runStatus.tone !== 'success' && (
                          <StatusDot tone={runStatus.tone} pulse={runStatus.tone === 'accent'}>{runStatus.label}</StatusDot>
                        )}
                        <span>{w.triggerLabel(run.trigger)}</span>
                        {formatElapsed(run.startedAt, run.finishedAt) && (
                          <span className="tabular-nums text-[var(--text-muted)]">{formatElapsed(run.startedAt, run.finishedAt)}</span>
                        )}
                      </span>
                    )}
                  trailingText={when(run.finishedAt || run.startedAt)}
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
                  <div key={i} className="px-4 py-2.5 text-[12px] leading-relaxed select-text">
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

  return renderDetail()
}
