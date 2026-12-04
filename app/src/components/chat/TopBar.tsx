import * as React from 'react'
import { PanelRight, Square } from 'lucide-react'
import whaleAvatarUrl from '@/assets/whale-avatar.png'
import type { CoreAgentState, WorkerRunItem } from '@/lib/gateway'
import type { DoingLine } from './doing-text'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { chatLocale, chatMessages } from '@/components/chat/chat-text'

interface TopBarProps {
  personaName: string
  connected: boolean
  coreState: CoreAgentState
  activity?: string
  /** Optional sanitized detail shown as hover tooltip on the subtle status line. */
  doing?: DoingLine
  pendingCount: number
  workers?: WorkerRunItem[]
  onCancelWorker?: (workerId: string) => Promise<void> | void
  inspectorOpen: boolean
  onJumpToPending: () => void
  onToggleInspector: () => void
  /** Incremented to open the background-activity popover (whale://worker/<id>). */
  openWorkersSignal?: number
}

function formatWorkerElapsed(createdAt?: string | null, completedAt?: string | null, nowMs?: number): string {
  if (!createdAt) return ''
  const start = Date.parse(createdAt)
  if (!Number.isFinite(start)) return ''
  const end = completedAt ? Date.parse(completedAt) : (nowMs ?? Date.now())
  const sec = Math.max(0, Math.floor(((Number.isFinite(end) ? end : Date.now()) - start) / 1000))
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  if (min < 60) return `${min}m ${rem}s`
  const hr = Math.floor(min / 60)
  return `${hr}h ${min % 60}m`
}

function workerStatusMeta(status: string, running: boolean): { label: string; dotClass: string } {
  const cw = chatMessages[chatLocale()]
  if (running || status === 'running') return { label: cw.workerRunning, dotClass: 'bg-[var(--accent)] animate-pulse' }
  if (status === 'done') return { label: cw.workerDone, dotClass: 'bg-[var(--status-success)]' }
  if (status === 'failed') return { label: cw.workerFailed, dotClass: 'bg-[var(--status-danger)]' }
  if (status === 'interrupted') return { label: cw.workerStopped, dotClass: 'bg-[var(--text-muted)]' }
  return { label: status || cw.workerIdle, dotClass: 'bg-[var(--text-muted)]' }
}

function resolveStatusSubtitle(
  connected: boolean,
  coreState: CoreAgentState,
  activity?: string,
  doingText?: string,
): { label: string; tone: 'danger' | 'warning' | 'accent' | 'muted' } | null {
  const cw = chatMessages[chatLocale()]
  if (!connected) return { label: cw.statusOffline, tone: 'danger' }
  if (coreState === 'waiting_user') return { label: cw.statusWaiting, tone: 'warning' }
  if (coreState === 'working' || (activity && activity !== 'idle')) {
    const act = (activity || '').toLowerCase()
    if (act.includes('think') || act.includes('reason')) return { label: cw.statusThinking, tone: 'accent' }
    return { label: doingText ? cw.statusWorking : cw.statusThinking, tone: 'accent' }
  }
  if (coreState === 'dnd') return { label: cw.statusDnd, tone: 'muted' }
  return null
}

export function TopBar({
  personaName,
  connected,
  coreState,
  activity,
  doing,
  pendingCount,
  workers = [],
  onCancelWorker,
  inspectorOpen,
  onJumpToPending,
  onToggleInspector,
  openWorkersSignal = 0,
}: TopBarProps) {
  const cw = chatMessages[chatLocale()]
  const status = resolveStatusSubtitle(connected, coreState, activity, doing?.text)
  const tooltip = doing?.text || status?.label || personaName
  const [workersOpen, setWorkersOpen] = React.useState(false)
  const [cancellingId, setCancellingId] = React.useState<string | null>(null)
  const [nowMs, setNowMs] = React.useState(() => Date.now())
  const popoverRef = React.useRef<HTMLDivElement | null>(null)

  React.useEffect(() => {
    if (openWorkersSignal > 0) setWorkersOpen(true)
  }, [openWorkersSignal])

  const runningWorkers = React.useMemo(
    () => workers.filter((w) => w.running || w.status === 'running'),
    [workers],
  )
  const orderedWorkers = React.useMemo(
    () =>
      [...workers]
        .sort((a, b) => {
          const ar = a.running || a.status === 'running' ? 0 : 1
          const br = b.running || b.status === 'running' ? 0 : 1
          if (ar !== br) return ar - br
          return String(b.created_at || '').localeCompare(String(a.created_at || ''))
        })
        .slice(0, 8),
    [workers],
  )

  React.useEffect(() => {
    if (runningWorkers.length === 0) return
    setNowMs(Date.now())
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [runningWorkers.length])

  React.useEffect(() => {
    if (!workersOpen) return
    const onPointerDown = (ev: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(ev.target as Node)) {
        setWorkersOpen(false)
      }
    }
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setWorkersOpen(false)
    }
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [workersOpen])

  const handleStopWorker = async (workerId: string) => {
    if (!onCancelWorker || cancellingId) return
    setCancellingId(workerId)
    try {
      await onCancelWorker(workerId)
    } finally {
      setCancellingId(null)
    }
  }

  const handleIdentityClick = () => {
    if (coreState === 'waiting_user' && pendingCount > 0) {
      onJumpToPending()
      return
    }
    onToggleInspector()
  }

  return (
    <header
      data-tauri-drag-region="deep"
      className="h-12 shrink-0 px-4 grid grid-cols-[1fr_auto_1fr] items-center select-none z-10"
    >
      <div />

      <button
        type="button"
        onClick={handleIdentityClick}
        title={tooltip}
        className="group flex items-center gap-2 rounded-[10px] px-2.5 py-1 hover:bg-[var(--bg-surface-hover)] transition-colors cursor-pointer"
      >
        <span
          aria-hidden="true"
          className="h-7 w-7 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] overflow-hidden flex items-center justify-center shrink-0"
        >
          <img src={whaleAvatarUrl} alt="" className="h-full w-full object-cover" />
        </span>
        <span className="flex flex-col items-start leading-tight min-w-0">
          <span className="text-[13px] font-semibold tracking-tight text-[var(--text-primary)] truncate max-w-[180px]">
            {personaName}
          </span>
          {status && (
            <span
              role="status"
              data-doing={doing?.tone}
              className={cn(
                'text-[11px] font-normal leading-tight truncate max-w-[180px]',
                status.tone === 'danger' && 'text-[var(--status-danger)]',
                status.tone === 'warning' && 'text-[var(--status-warning)]',
                status.tone === 'accent' && 'text-[var(--text-secondary)]',
                status.tone === 'muted' && 'text-[var(--text-muted)]',
              )}
            >
              {status.label}
            </span>
          )}
        </span>
      </button>

      <div className="flex items-center justify-end gap-1.5">
        {(runningWorkers.length > 0 || (workersOpen && orderedWorkers.length > 0)) && (
          <div ref={popoverRef} className="relative">
            <button
              type="button"
              onClick={() => setWorkersOpen((v) => !v)}
              aria-expanded={workersOpen}
              aria-haspopup="dialog"
              className="btn-glass-surface border border-transparent h-7 px-3 rounded-full inline-flex items-center gap-1.5 text-[12px] font-medium cursor-pointer transition-transform duration-[var(--duration-press)] active:scale-[0.985] focus:outline-none"
            >
              <span
                className={cn(
                  'h-1.5 w-1.5 rounded-full',
                  runningWorkers.length > 0 ? 'bg-[var(--accent)] animate-pulse' : 'bg-[var(--text-muted)]',
                )}
              />
              <span>
                {runningWorkers.length > 0 ? cw.activitiesRunning(runningWorkers.length) : cw.activities}
              </span>
            </button>

            {workersOpen && (
              <div
                role="dialog"
                aria-label={cw.activitiesStatus}
                className="absolute right-0 top-9 z-40 w-[340px] max-h-[360px] overflow-y-auto rounded-[12px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-[var(--shadow-float)] p-2 select-text"
              >
                <div className="flex items-center justify-between px-2 py-1.5">
                  <span className="text-[12px] font-semibold text-[var(--text-primary)]">{cw.activities}</span>
                  <span className="text-[11px] text-[var(--text-muted)]">
                    {runningWorkers.length > 0 ? cw.activitiesRunningCount(runningWorkers.length) : cw.activitiesRecent(orderedWorkers.length)}
                  </span>
                </div>

                <div className="flex flex-col gap-1 mt-1">
                  {orderedWorkers.map((w) => {
                    const isRunning = Boolean(w.running || w.status === 'running')
                    const meta = workerStatusMeta(w.status, isRunning)
                    const elapsed = formatWorkerElapsed(w.created_at, isRunning ? null : w.completed_at, nowMs)
                    const ownerLabel = w.owner?.kind === 'goal' ? cw.ownerGoal : cw.ownerChat
                    const stopping = cancellingId === w.worker_id
                    return (
                      <div
                        key={w.worker_id}
                        className="rounded-[9px] px-2.5 py-2 bg-[var(--bg-surface)] border border-[var(--border-subtle)] flex flex-col gap-1.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-start gap-2 min-w-0">
                            <span className={cn('mt-1.5 h-1.5 w-1.5 rounded-full shrink-0', meta.dotClass)} />
                            <p className="text-[12px] leading-[1.4] text-[var(--text-primary)] line-clamp-2 break-words">
                              {w.prompt_preview || w.worker_id}
                            </p>
                          </div>
                          {isRunning && onCancelWorker && (
                            <button
                              type="button"
                              disabled={stopping}
                              onClick={() => void handleStopWorker(w.worker_id)}
                              className="shrink-0 h-6 px-2 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-surface-hover)] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--status-danger)] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 focus:outline-none transition-colors"
                            >
                              <Square className="h-2.5 w-2.5 fill-current" />
                              <span>{stopping ? cw.stopping : cw.stop}</span>
                            </button>
                          )}
                        </div>
                        <div className="flex items-center gap-2 pl-3.5 text-[11px] text-[var(--text-muted)]">
                          <span>{meta.label}</span>
                          <span>·</span>
                          <span>{ownerLabel}</span>
                          {elapsed && (
                            <>
                              <span>·</span>
                              <span className="tabular-nums">{elapsed}</span>
                            </>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {pendingCount > 0 && (
          <button
            type="button"
            onClick={onJumpToPending}
            className="btn-glass-surface border border-transparent h-7 px-3 rounded-full inline-flex items-center gap-1.5 text-[12px] font-medium cursor-pointer transition-transform duration-[var(--duration-press)] active:scale-[0.985] focus:outline-none"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-warning)]" />
            <span>{cw.pendingConfirm(pendingCount)}</span>
          </button>
        )}

        {!inspectorOpen && (
          <Button
            variant="ghost"
            size="icon"
            onClick={onToggleInspector}
            aria-label={cw.assistantInfo}
            aria-pressed={false}
            title={cw.assistantInfoHint}
          >
            <PanelRight className="h-4 w-4" />
          </Button>
        )}
      </div>
    </header>
  )
}
