import * as React from 'react'
import {
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileText,
  FolderOpen,
  RotateCcw,
  Target,
  Trash2,
  X,
} from 'lucide-react'
import {
  actOnSchedule,
  fetchGlobalSchedules,
  fetchGoalDetail,
  fetchGoals,
  updateGoalStatus,
  type GlobalScheduleItem,
  type GoalDetail,
  type GoalItem,
} from '@/lib/gateway'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { StatusBanner } from '@/components/ui/status-banner'
import { Switch } from '@/components/ui/switch'
import { MarkdownText } from '@/components/chat/MarkdownText'
import { cn } from '@/lib/utils'
import { humanizeError, isRetryableError } from '@/lib/humanize-error'
import { goalsLocale, goalsMessages } from './goals-text'

const MAX_AUTO_RETRIES = 5

interface GoalsViewProps {
  connected: boolean
  selectedGoalId: string | null
  onSelectGoal: (id: string | null) => void
  onOpenPath: (pathOrUrl: string) => void
  /** Open a deliverable in 「文件」 (preview, where it came from, the goal it belongs to). */
  onOpenArtifact?: (artifactId: string) => void
  refreshTick?: number
  onToast?: (label: string) => void
  /** whale://schedule/<id>: select the owning goal and pulse that schedule row; `nonce` re-triggers. */
  focusSchedule?: { id: string; nonce: number } | null
}

/** Where a schedule address lands: its owning goal when that goal is listed, else the schedules overview. */
export function resolveScheduleFocus(scheduleId: string, schedules: Pick<GlobalScheduleItem, 'id' | 'goal_id'>[]): GoalSelection {
  const owner = schedules.find((s) => s.id === scheduleId)?.goal_id
  return owner ? { kind: 'goal', id: owner } : { kind: 'schedules' }
}

export type GoalSelection = { kind: 'schedules' } | { kind: 'goal'; id: string } | null

/**
 * Deterministic selection fallback (see docs/2-design/conversation-and-views.md §4.1):
 * 1) Keep valid current selection (schedules or existing goal).
 * 2) Otherwise: first routine active goal -> first active goal -> first done goal -> schedules -> null (empty).
 */
export function resolveGoalSelection(
  goals: GoalItem[],
  schedules: GlobalScheduleItem[],
  current: GoalSelection,
): GoalSelection {
  if (goals.length === 0 && schedules.length === 0) return null
  if (current?.kind === 'schedules') return current
  if (current?.kind === 'goal' && goals.some((g) => g.goal_id === current.id)) return current

  const active = goals.filter((g) => g.status === 'active')
  const firstRoutine = active.find((g) => !g.parent_id && (g.schedule_count ?? 0) > 0)
  if (firstRoutine) return { kind: 'goal', id: firstRoutine.goal_id }
  const firstActive = active.find((g) => !g.parent_id) ?? active[0]
  if (firstActive) return { kind: 'goal', id: firstActive.goal_id }
  const firstDone = goals.find((g) => g.status === 'done')
  if (firstDone) return { kind: 'goal', id: firstDone.goal_id }
  return { kind: 'schedules' }
}

export function formatScheduleRrule(rrule?: string): string {
  if (!rrule) return ''
  const freqMatch = rrule.match(/FREQ=(DAILY|WEEKLY|MONTHLY|HOURLY|YEARLY)/i)
  const intervalMatch = rrule.match(/INTERVAL=(\d+)/i)
  const timeMatch = rrule.match(/DTSTART[^:]*:\d{8}T(\d{2})(\d{2})/)
  const hhmm = timeMatch ? `${timeMatch[1]}:${timeMatch[2]}` : ''
  const interval = intervalMatch ? Number(intervalMatch[1]) : 1
  const words = goalsMessages[goalsLocale()]
  const freq = freqMatch?.[1]?.toUpperCase()
  const unitLabel = freq === 'DAILY'
    ? words.everyDay(interval)
    : freq === 'WEEKLY'
      ? words.everyWeek(interval)
      : freq === 'MONTHLY'
        ? words.everyMonth(interval)
        : freq === 'HOURLY'
          ? words.everyHour(interval)
          : freq === 'YEARLY'
            ? words.everyYear
            : ''
  return [unitLabel, hhmm].filter(Boolean).join(' ')
}

function formatZhDateTime(iso?: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString(goalsLocale() === 'en' ? 'en-US' : 'zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

function localizeTimelineText(raw: string): string {
  const trimmed = raw.trim()
  const words = goalsMessages[goalsLocale()]
  if (/^Goal created:\s*/i.test(trimmed)) {
    return words.timelineCreated(trimmed.replace(/^Goal created:\s*/i, ''))
  }
  if (/^Status changed:\s*active\s*->\s*done$/i.test(trimmed) || /^Goal completed\b/i.test(trimmed)) {
    return words.timelineDone
  }
  if (/^Status changed:\s*done\s*->\s*active$/i.test(trimmed) || /^Goal reopened\b/i.test(trimmed)) {
    return words.timelineReopened
  }
  return trimmed
}

function dayBucket(iso: string): 'today' | 'yesterday' | 'earlier' {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return 'earlier'
  const now = new Date()
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const diffDays = Math.round((startToday - startDay) / 86_400_000)
  if (diffDays <= 0) return 'today'
  if (diffDays === 1) return 'yesterday'
  return 'earlier'
}

export function GoalsView({
  connected,
  selectedGoalId,
  onSelectGoal,
  onOpenPath,
  onOpenArtifact,
  refreshTick = 0,
  onToast,
  focusSchedule = null,
}: GoalsViewProps) {
  const words = goalsMessages[goalsLocale()]
  const [goals, setGoals] = React.useState<GoalItem[]>([])
  const [schedules, setSchedules] = React.useState<GlobalScheduleItem[]>([])
  const [activeTab, setActiveTab] = React.useState<'active' | 'schedules' | 'done'>('active')
  const [sheetGoalId, setSheetGoalId] = React.useState<string | null>(selectedGoalId)
  const [loaded, setLoaded] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [reloadTick, setReloadTick] = React.useState(0)
  const retryCountRef = React.useRef(0)
  const retryableRef = React.useRef(false)
  const [showEarlier, setShowEarlier] = React.useState(false)
  const [detail, setDetail] = React.useState<GoalDetail | null>(null)
  const [detailLoading, setDetailLoading] = React.useState(false)
  const [togglingStatus, setTogglingStatus] = React.useState(false)
  const [pulseScheduleId, setPulseScheduleId] = React.useState<string | null>(null)
  const sheetBackdropDownRef = React.useRef(false)

  const openGoalSheet = React.useCallback((id: string) => {
    setSheetGoalId(id)
    onSelectGoal(id)
  }, [onSelectGoal])

  const closeGoalSheet = React.useCallback(() => {
    setSheetGoalId(null)
    onSelectGoal(null)
  }, [onSelectGoal])

  React.useEffect(() => {
    if (selectedGoalId && selectedGoalId !== sheetGoalId) {
      setSheetGoalId(selectedGoalId)
    }
  }, [selectedGoalId])

  React.useEffect(() => {
    if (!sheetGoalId) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeGoalSheet()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sheetGoalId, closeGoalSheet])

  React.useEffect(() => {
    if (!connected) return
    const controller = new AbortController()
    // Both fetches settle before any state is written, so the view never renders
    // a half-loaded mix (schedules in, goals still empty) that would flip the selection.
    void Promise.all([
      fetchGoals('all', controller.signal),
      fetchGlobalSchedules(controller.signal).catch((schedulesErr) => {
        // Schedules list is best-effort: a goals success still renders, just without it.
        console.debug('schedules fetch failed', schedulesErr)
        return { ok: false, schedules: [] as GlobalScheduleItem[] }
      }),
    ]).then(([goalsRes, schedulesRes]) => {
      if (controller.signal.aborted) return
      setGoals(goalsRes.goals ?? [])
      setSchedules(schedulesRes.schedules ?? [])
      setError(null)
      setLoaded(true)
    }).catch((err) => {
      if (controller.signal.aborted) return
      console.debug('goals fetch failed', err)
      retryableRef.current = isRetryableError(err)
      setError(humanizeError(err))
      setLoaded(true)
    })
    return () => controller.abort()
  }, [connected, reloadTick, refreshTick])

  const activeGoals = React.useMemo(() => goals.filter((g) => g.status === 'active'), [goals])
  const doneGoals = React.useMemo(
    () => goals
      .filter((g) => g.status === 'done')
      .sort((a, b) => Date.parse(b.updated_at || '') - Date.parse(a.updated_at || '')),
    [goals],
  )

  const activeGoalId = sheetGoalId

  React.useEffect(() => {
    if (!focusSchedule || !loaded) return
    const next = resolveScheduleFocus(focusSchedule.id, schedules)
    if (next?.kind === 'goal') {
      openGoalSheet(next.id)
    } else {
      setSheetGoalId(null)
      setActiveTab('schedules')
    }
    setPulseScheduleId(focusSchedule.id)
    const scroll = window.setTimeout(() => {
      document.getElementById(`schedule-${focusSchedule.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 120)
    const clear = window.setTimeout(() => setPulseScheduleId(null), 1600)
    return () => {
      window.clearTimeout(scroll)
      window.clearTimeout(clear)
    }
    // Re-run only for a new focus request (or once its data arrives), not on every list refresh.
  }, [focusSchedule, loaded, schedules, openGoalSheet])

  // Automatic retry with exponential backoff while the backend is still warming
  // up; manual retry resets the counter. Gives up after MAX_AUTO_RETRIES.
  React.useEffect(() => {
    if (!error) {
      retryCountRef.current = 0
      retryableRef.current = false
      return
    }
    if (!retryableRef.current) return
    if (retryCountRef.current >= MAX_AUTO_RETRIES) return
    const delay = Math.min(1000 * 2 ** retryCountRef.current, 8000)
    const timer = window.setTimeout(() => {
      retryCountRef.current += 1
      setReloadTick((t) => t + 1)
    }, delay)
    return () => window.clearTimeout(timer)
  }, [error])

  React.useEffect(() => {
    if (!connected || !activeGoalId) {
      setDetail(null)
      return
    }
    const controller = new AbortController()
    setDetail((cur) => {
      if (!cur || cur.goal_id !== activeGoalId) setDetailLoading(true)
      return cur
    })
    void fetchGoalDetail(activeGoalId, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return
        setDetail(res.goal)
      })
      .catch(() => {
        if (controller.signal.aborted) return
        const fallback = goals.find((g) => g.goal_id === activeGoalId) ?? null
        setDetail(fallback)
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailLoading(false)
      })
    return () => controller.abort()
  }, [connected, activeGoalId, reloadTick, refreshTick, goals])

  const handleToggleGoalStatus = async (goal: GoalItem) => {
    if (togglingStatus) return
    const nextStatus = goal.status === 'active' ? 'done' : 'active'
    setTogglingStatus(true)
    try {
      await updateGoalStatus(goal.goal_id, nextStatus)
      setReloadTick((t) => t + 1)
      onToast?.(nextStatus === 'done' ? words.toastDone : words.toastReopen)
    } catch (err) {
      console.debug('updateGoalStatus failed', err)
      onToast?.(humanizeError(err) || words.toastStatusFailed)
    } finally {
      setTogglingStatus(false)
    }
  }

  const [busyScheduleIds, setBusyScheduleIds] = React.useState<Record<string, boolean>>({})
  const [confirmDeleteScheduleId, setConfirmDeleteScheduleId] = React.useState<string | null>(null)

  const handleToggleSchedule = async (scheduleId: string, nextActive: boolean) => {
    if (busyScheduleIds[scheduleId]) return
    const prevSchedules = schedules
    const prevDetail = detail
    setBusyScheduleIds((prev) => ({ ...prev, [scheduleId]: true }))
    setSchedules((prev) => prev.map((s) => (s.id === scheduleId ? { ...s, active: nextActive, enabled: nextActive } : s)))
    setDetail((prev) => (prev && prev.schedules
      ? { ...prev, schedules: prev.schedules.map((s) => (s.id === scheduleId ? { ...s, active: nextActive, enabled: nextActive } : s)) }
      : prev))
    try {
      await actOnSchedule({ id: scheduleId, action: 'toggle', active: nextActive })
      onToast?.(nextActive ? words.toastScheduleResumed : words.toastSchedulePaused)
    } catch (err) {
      console.debug('toggle schedule failed', err)
      setSchedules(prevSchedules)
      setDetail(prevDetail)
      onToast?.(humanizeError(err) || words.toastScheduleToggleFailed)
    } finally {
      setBusyScheduleIds((prev) => {
        const next = { ...prev }
        delete next[scheduleId]
        return next
      })
    }
  }

  const handleDeleteSchedule = async (scheduleId: string) => {
    if (busyScheduleIds[scheduleId]) return
    const prevSchedules = schedules
    const prevDetail = detail
    setConfirmDeleteScheduleId(null)
    setBusyScheduleIds((prev) => ({ ...prev, [scheduleId]: true }))
    setSchedules((prev) => prev.filter((s) => s.id !== scheduleId))
    setDetail((prev) => (prev && prev.schedules
      ? { ...prev, schedules: prev.schedules.filter((s) => s.id !== scheduleId) }
      : prev))
    try {
      await actOnSchedule({ id: scheduleId, action: 'delete' })
      setReloadTick((t) => t + 1)
      onToast?.(words.toastScheduleDeleted)
    } catch (err) {
      console.debug('delete schedule failed', err)
      setSchedules(prevSchedules)
      setDetail(prevDetail)
      onToast?.(humanizeError(err) || words.toastScheduleDeleteFailed)
    } finally {
      setBusyScheduleIds((prev) => {
        const next = { ...prev }
        delete next[scheduleId]
        return next
      })
    }
  }

  // Group active goals into 1-level parent/child tree.
  const activeTree = React.useMemo(() => {
    const byId = new Map(activeGoals.map((g) => [g.goal_id, g]))
    const childrenByParent = new Map<string, GoalItem[]>()
    const roots: GoalItem[] = []
    for (const g of activeGoals) {
      if (g.parent_id && byId.has(g.parent_id)) {
        const list = childrenByParent.get(g.parent_id) ?? []
        list.push(g)
        childrenByParent.set(g.parent_id, list)
      } else {
        roots.push(g)
      }
    }
    roots.sort((a, b) => Date.parse(b.updated_at || '') - Date.parse(a.updated_at || ''))
    return { roots, childrenByParent }
  }, [activeGoals])

  const doneByBucket = React.useMemo(() => {
    const today: GoalItem[] = []
    const yesterday: GoalItem[] = []
    const earlier: GoalItem[] = []
    for (const g of doneGoals) {
      const bucket = dayBucket(g.updated_at)
      if (bucket === 'today') today.push(g)
      else if (bucket === 'yesterday') yesterday.push(g)
      else earlier.push(g)
    }
    return { today, yesterday, earlier }
  }, [doneGoals])

  const renderGoalCardRow = (g: GoalItem, indented = false) => {
    const summary = (g.current_state || '').replace(/[#*_`>\[\]]+/g, '').replace(/\s+/g, ' ').trim()
    const done = g.status === 'done'
    return (
      <button
        key={g.goal_id}
        type="button"
        onClick={() => openGoalSheet(g.goal_id)}
        className={cn(
          'group w-full flex items-start gap-3 rounded-[10px] px-3 py-3 -mx-3 text-left transition-colors hover:bg-[var(--bg-surface-hover)] cursor-pointer focus:outline-none',
          indented && 'pl-8',
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            'mt-1.5 h-3.5 w-3.5 rounded-[4px] border shrink-0 flex items-center justify-center',
            done
              ? 'border-[var(--status-success)] bg-[var(--status-success-soft)] text-[var(--status-success)]'
              : 'border-[var(--border-strong)] group-hover:border-[var(--accent-primary)]',
          )}
        >
          {done && <CheckCircle2 className="h-2.5 w-2.5" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className={cn(
            'block text-[14.5px] font-medium leading-snug',
            done ? 'text-[var(--text-muted)] line-through' : 'text-[var(--text-primary)]',
          )}>
            {g.title || g.slug}
          </span>
          {summary && (
            <span className="mt-1 block text-[13px] leading-relaxed text-[var(--text-secondary)] line-clamp-2">
              {summary}
            </span>
          )}
        </span>
        <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-[var(--text-muted)] opacity-0 group-hover:opacity-100 transition-opacity" />
      </button>
    )
  }

  const routineRoots = activeTree.roots.filter((r) => (r.schedule_count ?? 0) > 0)
  const plainRoots = activeTree.roots.filter((r) => (r.schedule_count ?? 0) === 0)

  return (
    <div className="elevated-panel flex-1 min-w-0 h-full flex flex-col overflow-hidden relative">
      {/* Layer 2: Top Floating Liquid Glass Segmented Bar (L2 replaces redundant second gray sidebar!) */}
      <header
        data-tauri-drag-region="deep"
        className="h-14 shrink-0 px-6 flex items-center justify-center select-none"
      >
        {loaded && !error && (goals.length > 0 || schedules.length > 0) && (
          <div className="liquid-glass rounded-full p-1 inline-flex items-center gap-0.5">
            {([
              { value: 'active', label: words.active },
              { value: 'schedules', label: words.schedules },
              { value: 'done', label: words.doneTab },
            ] as const).map((tab) => {
              const selected = activeTab === tab.value
              return (
                <button
                  key={tab.value}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setActiveTab(tab.value)}
                  className={cn(
                    'px-3.5 py-1 rounded-full text-[13px] transition-all cursor-pointer',
                    selected
                      ? 'bg-[var(--glass-pill-active)] text-[var(--text-primary)] font-semibold shadow-[var(--shadow-control)]'
                      : 'text-[var(--text-secondary)] font-medium hover:text-[var(--text-primary)]',
                  )}
                >
                  {tab.label}
                </button>
              )
            })}
          </div>
        )}
      </header>

      {error && (
        <div className="px-6 pt-1 pb-2">
          <StatusBanner
            message={error}
            action={<Button size="sm" variant="ghost" onClick={() => { retryCountRef.current = 0; setReloadTick((t) => t + 1) }}>{words.retry}</Button>}
          />
        </div>
      )}

      {!loaded || error || (goals.length === 0 && schedules.length === 0) ? (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center select-none">
          <span className="h-10 w-10 rounded-[12px] bg-[var(--bg-panel)] flex items-center justify-center text-[var(--accent-primary)] mb-3">
            <Target className="h-5 w-5" />
          </span>
          {!loaded ? (
            <div role="status" className="text-[13px] text-[var(--text-secondary)]">{words.loading}</div>
          ) : error ? null : (
            <div className="text-[14px] font-medium text-[var(--text-primary)]">{words.emptyTitle}</div>
          )}
        </div>
      ) : (
        <div className="flex-1 min-w-0 overflow-y-auto scroll-hover px-8 pb-14 pt-3">
          <div className="mx-auto max-w-[660px] space-y-8">
            <h1 className="text-[24px] font-bold tracking-tight text-[var(--text-primary)]">
              {activeTab === 'schedules' ? words.schedules : words.title}
            </h1>

            {activeTab === 'active' && (
              <div className="space-y-8">
                {routineRoots.length > 0 && (
                  <section aria-label={words.routine} className="space-y-1">
                    <div className="flex items-center gap-2 mb-2">
                      <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-[var(--status-success)]/25 flex items-center justify-center">
                        <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-success)]" />
                      </span>
                      <h2 className="text-[13.5px] font-bold text-[var(--status-success)]">{words.routine}</h2>
                    </div>
                    {routineRoots.map((root) => {
                      const children = activeTree.childrenByParent.get(root.goal_id) ?? []
                      return (
                        <React.Fragment key={root.goal_id}>
                          {renderGoalCardRow(root)}
                          {children.map((child) => renderGoalCardRow(child, true))}
                        </React.Fragment>
                      )
                    })}
                  </section>
                )}

                {plainRoots.length > 0 && (
                  <section aria-label={words.active} className="space-y-1">
                    <div className="flex items-center gap-2 mb-2">
                      <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-[var(--accent-soft)] flex items-center justify-center">
                        <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-primary)]" />
                      </span>
                      <h2 className="text-[13.5px] font-bold text-[var(--accent-primary)]">{words.active}</h2>
                    </div>
                    {plainRoots.map((root) => {
                      const children = activeTree.childrenByParent.get(root.goal_id) ?? []
                      return (
                        <React.Fragment key={root.goal_id}>
                          {renderGoalCardRow(root)}
                          {children.map((child) => renderGoalCardRow(child, true))}
                        </React.Fragment>
                      )
                    })}
                  </section>
                )}

                {routineRoots.length === 0 && plainRoots.length === 0 && (
                  <p className="py-10 text-[13.5px] text-[var(--text-muted)]">{words.emptyTitle}</p>
                )}
              </div>
            )}

            {activeTab === 'schedules' && (
              <div className="divide-y divide-[var(--border-hairline)]">
                {schedules.map((sch) => {
                  const cycle = formatScheduleRrule(sch.rrule) || sch.cron || sch.expr || ''
                  const nextAt = formatZhDateTime(sch.nextRunAt || sch.next_run_at)
                  const isActive = sch.active ?? sch.enabled ?? true
                  const busy = Boolean(busyScheduleIds[sch.id])
                  const confirmingDelete = confirmDeleteScheduleId === sch.id
                  return (
                    <div key={`${sch.goal_id}-${sch.id}`} id={`schedule-${sch.id}`} className={cn('group py-3.5 flex items-center justify-between gap-3', pulseScheduleId === sch.id && 'animate-card-pulse')}>
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          {cycle && (
                            <span className="px-2 py-0.5 rounded-[5px] bg-[var(--bg-pill)] text-[12px] font-medium text-[var(--text-secondary)]">
                              {cycle}
                            </span>
                          )}
                          <span className="text-[14px] font-medium text-[var(--text-primary)] truncate">
                            {sch.title || sch.name || cycle || words.schedule}
                          </span>
                        </div>
                        <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 text-[12px] text-[var(--text-secondary)]">
                          {nextAt && <span className="font-mono text-[var(--text-muted)]">{words.nextAt(nextAt)}</span>}
                          {nextAt && <span>·</span>}
                          <button
                            type="button"
                            onClick={() => openGoalSheet(sch.goal_id)}
                            className="text-[var(--accent-primary)] hover:underline cursor-pointer"
                          >
                            {words.ownerGoal(sch.goal_title)}
                          </button>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {confirmingDelete ? (
                          <div className="flex items-center gap-1.5">
                            <Button size="sm" variant="danger" disabled={busy} onClick={() => void handleDeleteSchedule(sch.id)}>
                              {words.confirmDelete}
                            </Button>
                            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmDeleteScheduleId(null)}>
                              {words.cancel}
                            </Button>
                          </div>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={busy || !connected}
                              onClick={() => setConfirmDeleteScheduleId(sch.id)}
                              title={words.deleteSchedule}
                              aria-label={words.deleteSchedule}
                              className="p-1.5 rounded-[8px] text-[var(--text-muted)] opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-[var(--status-danger)] hover:bg-[var(--status-danger-soft)] transition-all cursor-pointer disabled:opacity-40"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                            <Switch
                              checked={isActive}
                              disabled={busy || !connected}
                              aria-label={isActive ? words.pauseSchedule : words.resumeSchedule}
                              onCheckedChange={(checked) => void handleToggleSchedule(sch.id, checked)}
                            />
                          </>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}

            {activeTab === 'done' && (
              <div className="space-y-6">
                {doneByBucket.today.length > 0 && (
                  <section className="space-y-1">
                    <div className="section-heading-things mb-2">{words.doneToday}</div>
                    {doneByBucket.today.map((g) => renderGoalCardRow(g))}
                  </section>
                )}
                {doneByBucket.yesterday.length > 0 && (
                  <section className="space-y-1">
                    <div className="section-heading-things mb-2">{words.doneYesterday}</div>
                    {doneByBucket.yesterday.map((g) => renderGoalCardRow(g))}
                  </section>
                )}
                {doneByBucket.earlier.length > 0 && (
                  <section className="space-y-1">
                    <button
                      type="button"
                      onClick={() => setShowEarlier((v) => !v)}
                      className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      {showEarlier ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                      <span>{words.doneEarlier(doneByBucket.earlier.length)}</span>
                    </button>
                    {showEarlier && doneByBucket.earlier.map((g) => renderGoalCardRow(g))}
                  </section>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Centered OS 26 Goal Detail Sheet (Z-axis depth instead of a second gray sidebar!) */}
      {sheetGoalId && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={detail?.title || words.title}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/20 backdrop-blur-[3px] p-6"
          onMouseDown={(e) => { sheetBackdropDownRef.current = e.target === e.currentTarget }}
          onMouseUp={(e) => {
            if (sheetBackdropDownRef.current && e.target === e.currentTarget) closeGoalSheet()
            sheetBackdropDownRef.current = false
          }}
        >
          <div className="liquid-glass-sheet w-full max-w-[600px] max-h-[82vh] flex flex-col overflow-hidden animate-fade-up">
            {/* Sheet Header */}
            <div className="px-6 pt-5 pb-4 flex items-start justify-between gap-4 border-b border-[var(--border-hairline)] shrink-0">
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-[18px] font-bold text-[var(--text-primary)] break-words">
                    {detail?.title || detail?.slug || words.loadingDetail}
                  </h2>
                  {detail && (
                    <Badge tone={detail.status === 'done' ? 'success' : 'accent'}>
                      {detail.status === 'done' ? words.statusDone : words.statusActive}
                    </Badge>
                  )}
                </div>
                {detail?.updated_at && (
                  <div className="text-[12px] font-mono text-[var(--text-muted)]">
                    {words.updatedAt(new Date(detail.updated_at).toLocaleString())}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {detail && (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={togglingStatus}
                    onClick={() => void handleToggleGoalStatus(detail)}
                  >
                    {detail.status === 'active'
                      ? <><CheckCircle2 className="h-3.5 w-3.5" />{words.complete}</>
                      : <><RotateCcw className="h-3.5 w-3.5" />{words.reopen}</>}
                  </Button>
                )}
                <button
                  type="button"
                  aria-label={words.close}
                  onClick={closeGoalSheet}
                  className="h-8 w-8 rounded-full flex items-center justify-center bg-[var(--bg-pill)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Sheet Scrollable Body */}
            <div className="flex-1 min-h-0 overflow-y-auto scroll-hover px-6 py-5 space-y-6">
              {detailLoading && !detail ? (
                <div className="py-12 text-center text-[13px] text-[var(--text-secondary)]">{words.loadingDetail}</div>
              ) : detail ? (
                <>
                  {detail.current_state && (
                    <div className="text-[14.5px] leading-[1.7] text-[var(--text-body)]">
                      <MarkdownText text={detail.current_state} />
                    </div>
                  )}

                  {detail.artifacts && detail.artifacts.length > 0 && (
                    <section>
                      <div className="section-heading-things mb-2">{words.outputs}</div>
                      <div className="space-y-1">
                        {detail.artifacts.map((art) => (
                          <button
                            key={art.artifact_id}
                            type="button"
                            onClick={() => {
                              closeGoalSheet()
                              if (onOpenArtifact) onOpenArtifact(art.artifact_id)
                              else onOpenPath(art.path)
                            }}
                            title={art.path}
                            className="w-full px-2 py-2.5 -mx-2 rounded-[8px] flex items-center justify-between gap-3 text-left hover:bg-[var(--bg-surface-hover)] transition-colors cursor-pointer"
                          >
                            <span className="flex items-center gap-2.5 flex-1 min-w-0 overflow-hidden">
                              <FileText className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                              <span className="flex-1 min-w-0 overflow-hidden">
                                <span className="block text-[14px] font-medium text-[var(--text-primary)] truncate">
                                  {art.title || art.name}
                                </span>
                                {art.summary && (
                                  <span className="block text-[12.5px] text-[var(--text-secondary)] truncate mt-0.5">
                                    {art.summary}
                                  </span>
                                )}
                              </span>
                            </span>
                            <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
                          </button>
                        ))}
                      </div>
                    </section>
                  )}

                  {detail.children && detail.children.length > 0 && (
                    <section>
                      <div className="section-heading-things mb-2">
                        {words.children(detail.children.filter((c) => c.status === 'done').length, detail.children.length)}
                      </div>
                      <div className="space-y-0.5">
                        {detail.children.map((child) => (
                          <button
                            key={child.goal_id}
                            type="button"
                            onClick={() => openGoalSheet(child.goal_id)}
                            className="w-full px-2 py-2 -mx-2 rounded-[8px] flex items-center justify-between gap-2 text-left hover:bg-[var(--bg-surface-hover)] transition-colors cursor-pointer"
                          >
                            <span className="flex items-center gap-2 min-w-0">
                              <span className={cn('h-2 w-2 rounded-full shrink-0', child.status === 'done' ? 'bg-[var(--status-success)]' : 'bg-[var(--accent-primary)]')} />
                              <span className={cn('text-[14px] truncate', child.status === 'done' ? 'text-[var(--text-muted)] line-through' : 'text-[var(--text-primary)]')}>
                                {child.title || child.slug}
                              </span>
                            </span>
                            <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
                          </button>
                        ))}
                      </div>
                    </section>
                  )}

                  {detail.paths && detail.paths.length > 0 && (
                    <section>
                      <div className="section-heading-things mb-2">{words.paths}</div>
                      <div className="space-y-0.5">
                        {detail.paths.map((p) => (
                          <button
                            key={p}
                            type="button"
                            onClick={() => onOpenPath(p)}
                            title={words.openPath(p)}
                            className="w-full px-2 py-2 -mx-2 rounded-[8px] flex items-center justify-between gap-2 text-left hover:bg-[var(--bg-surface-hover)] transition-colors cursor-pointer"
                          >
                            <span className="flex items-center gap-2 min-w-0">
                              <FolderOpen className="h-3.5 w-3.5 text-[var(--accent-primary)] shrink-0" />
                              <span className="text-[13px] font-mono text-[var(--text-body)] truncate">{p}</span>
                            </span>
                            <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
                          </button>
                        ))}
                      </div>
                    </section>
                  )}

                  {detail.schedules && detail.schedules.length > 0 && (
                    <section>
                      <div className="section-heading-things mb-2">{words.schedule}</div>
                      <div className="space-y-1">
                        {detail.schedules.map((sch) => {
                          const cycle = formatScheduleRrule(sch.rrule) || sch.cron || sch.expr || ''
                          const nextAt = formatZhDateTime(sch.nextRunAt || sch.next_run_at)
                          const isActive = sch.active ?? sch.enabled ?? true
                          const busy = Boolean(busyScheduleIds[sch.id])
                          const confirmingDelete = confirmDeleteScheduleId === sch.id
                          return (
                            <div key={sch.id} id={`schedule-${sch.id}`} className={cn('group px-2 py-2 -mx-2 rounded-[8px] flex items-center justify-between gap-3 hover:bg-[var(--bg-surface-hover)]', pulseScheduleId === sch.id && 'animate-card-pulse')}>
                              <div className="flex items-center gap-2 min-w-0 flex-wrap">
                                <CalendarClock className="h-3.5 w-3.5 text-[var(--accent-primary)] shrink-0" />
                                {cycle && (
                                  <span className="px-2 py-0.5 rounded-[5px] bg-[var(--bg-pill)] text-[12px] font-medium text-[var(--text-secondary)]">
                                    {cycle}
                                  </span>
                                )}
                                <span className="text-[14px] font-medium text-[var(--text-primary)] truncate">
                                  {sch.title || sch.name || cycle || words.schedule}
                                </span>
                                {nextAt && <span className="text-[12px] font-mono text-[var(--text-muted)]">{words.nextAt(nextAt)}</span>}
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                {confirmingDelete ? (
                                  <div className="flex items-center gap-1.5">
                                    <Button size="sm" variant="danger" disabled={busy} onClick={() => void handleDeleteSchedule(sch.id)}>{words.confirmDelete}</Button>
                                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmDeleteScheduleId(null)}>{words.cancel}</Button>
                                  </div>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      disabled={busy || !connected}
                                      onClick={() => setConfirmDeleteScheduleId(sch.id)}
                                      title={words.deleteSchedule}
                                      aria-label={words.deleteSchedule}
                                      className="p-1.5 rounded-[8px] text-[var(--text-muted)] opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-[var(--status-danger)] hover:bg-[var(--status-danger-soft)] transition-all cursor-pointer disabled:opacity-40"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                    <Switch
                                      checked={isActive}
                                      disabled={busy || !connected}
                                      aria-label={isActive ? words.pauseSchedule : words.resumeSchedule}
                                      onCheckedChange={(checked) => void handleToggleSchedule(sch.id, checked)}
                                    />
                                  </>
                                )}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </section>
                  )}

                  {detail.timeline && detail.timeline.length > 0 && (
                    <section>
                      <div className="section-heading-things mb-4">{words.timeline}</div>
                      <div className="relative pl-5 space-y-5 before:content-[''] before:absolute before:left-[4px] before:top-2 before:bottom-2 before:w-px before:bg-[var(--border-hairline)]">
                        {[...detail.timeline].reverse().map((item, idx) => (
                          <div key={`${item.at}-${idx}`} className="relative">
                            <span
                              aria-hidden="true"
                              className={cn(
                                'absolute -left-5 top-1.5 h-[9px] w-[9px] rounded-full border-2',
                                idx === 0
                                  ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)]'
                                  : 'border-[var(--text-muted)] bg-[var(--bg-canvas)]',
                              )}
                            />
                            <div className="text-[12px] font-mono text-[var(--text-muted)]">
                              {formatZhDateTime(item.at)}
                            </div>
                            <div className="mt-1 text-[14px] leading-[1.65] text-[var(--text-body)] whitespace-pre-wrap">
                              {localizeTimelineText(item.entry || item.note || item.text || item.current_state || item.state || '—')}
                            </div>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}
                </>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
