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
import { SectionPanel } from '@/components/ui/section-panel'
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
  const [selection, setSelection] = React.useState<GoalSelection>(
    selectedGoalId ? { kind: 'goal', id: selectedGoalId } : null,
  )
  const [loaded, setLoaded] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [reloadTick, setReloadTick] = React.useState(0)
  const retryCountRef = React.useRef(0)
  const retryableRef = React.useRef(false)
  const [collapsedParents, setCollapsedParents] = React.useState<Record<string, boolean>>({})
  const [showEarlier, setShowEarlier] = React.useState(false)
  const [detail, setDetail] = React.useState<GoalDetail | null>(null)
  const [detailLoading, setDetailLoading] = React.useState(false)
  const [togglingStatus, setTogglingStatus] = React.useState(false)
  const [pulseScheduleId, setPulseScheduleId] = React.useState<string | null>(null)

  const selectSchedules = React.useCallback(() => {
    setSelection({ kind: 'schedules' })
  }, [])

  const selectGoal = React.useCallback((id: string) => {
    setSelection({ kind: 'goal', id })
    onSelectGoal(id)
  }, [onSelectGoal])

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

  // Deterministic fallback whenever data updates or selection becomes invalid.
  const effectiveSelection = React.useMemo(
    () => resolveGoalSelection(goals, schedules, selection),
    [goals, schedules, selection],
  )
  const viewingSchedules = effectiveSelection?.kind === 'schedules'
  const activeGoalId = effectiveSelection?.kind === 'goal' ? effectiveSelection.id : null

  // Selection fallback only applies once real data is in; before that the view
  // never overrides the user's (or parent's) selection with a load-phase artifact.
  React.useEffect(() => {
    if (!loaded || error) return
    if (effectiveSelection !== selection) {
      setSelection(effectiveSelection)
    }
    const nextGoalId = effectiveSelection?.kind === 'goal' ? effectiveSelection.id : null
    if (nextGoalId !== selectedGoalId) {
      onSelectGoal(nextGoalId)
    }
  }, [loaded, error, effectiveSelection, selection, selectedGoalId, onSelectGoal])

  React.useEffect(() => {
    if (!focusSchedule || !loaded) return
    const next = resolveScheduleFocus(focusSchedule.id, schedules)
    if (next?.kind === 'goal') selectGoal(next.id)
    else selectSchedules()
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
  }, [focusSchedule, loaded])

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

  const renderGoalRow = (g: GoalItem, indented = false, childCount?: number) => {
    const selected = !viewingSchedules && activeGoalId === g.goal_id
    const hasChildren = Boolean(childCount && childCount > 0)
    const collapsed = Boolean(collapsedParents[g.goal_id])
    return (
      <div key={g.goal_id} className={cn(indented && 'pl-4')}>
        <button
          type="button"
          onClick={() => selectGoal(g.goal_id)}
          className={cn(
            'w-full flex items-center gap-2 rounded-[10px] border border-transparent px-2.5 py-2 text-left transition-colors duration-150 cursor-pointer focus:outline-none',
            selected
              ? 'glass-surface text-[var(--text-primary)] font-medium shadow-[var(--shadow-control)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
          )}
        >
          {hasChildren ? (
            <span
              role="button"
              tabIndex={-1}
              onClick={(e) => {
                e.stopPropagation()
                setCollapsedParents((prev) => ({ ...prev, [g.goal_id]: !prev[g.goal_id] }))
              }}
              className="p-0.5 -ml-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              {collapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </span>
          ) : (
            <span
              aria-hidden="true"
              className={cn(
                'h-1.5 w-1.5 rounded-full shrink-0',
                g.status === 'done' ? 'bg-[var(--status-success)]' : 'bg-[var(--accent-primary)]',
              )}
            />
          )}
          <span className="flex-1 min-w-0 truncate text-[13px]">{g.title || g.slug}</span>
          {hasChildren && (
            <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)] shrink-0">
              {childCount}
            </span>
          )}
        </button>
      </div>
    )
  }

  return (
    <div className="flex-1 min-w-0 h-full flex gap-2.5">
      {!loaded || error || (goals.length === 0 && schedules.length === 0) ? (
        <div className="elevated-panel flex-1 flex flex-col overflow-hidden">
          <header
            data-tauri-drag-region="deep"
            className="h-12 shrink-0 px-5 flex items-center select-none"
          >
            <h1 className="text-[15px] font-semibold text-[var(--text-primary)]">{words.title}</h1>
          </header>
          {error && (
            <div className="px-5 pt-2">
              <StatusBanner
                message={error}
                action={<Button size="sm" variant="ghost" onClick={() => { retryCountRef.current = 0; setReloadTick((t) => t + 1) }}>{words.retry}</Button>}
              />
            </div>
          )}
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center select-none">
            <span className="h-10 w-10 rounded-[12px] glass-surface flex items-center justify-center text-[var(--accent-primary)] mb-3">
              <Target className="h-5 w-5" />
            </span>
            {!loaded ? (
              <div role="status" className="text-[13px] text-[var(--text-secondary)]">{words.loading}</div>
            ) : error ? null : (
              <div className="text-[14px] font-medium text-[var(--text-primary)]">{words.emptyTitle}</div>
            )}
          </div>
        </div>
      ) : (
        <>
          {/* 左 Z1 抬升面板 248px：定时日程 + 例行 + 进行中目标 + 按日归档 */}
          <aside className="elevated-panel-side shrink-0 h-full flex flex-col overflow-hidden">
            <header
              data-tauri-drag-region="deep"
              className="h-12 shrink-0 px-4 flex items-center justify-between gap-2 select-none"
            >
              <h1 className="text-[15px] font-semibold text-[var(--text-primary)]">{words.title}</h1>
              {activeGoals.length > 0 && (
                <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                  {words.count(activeGoals.length)}
                </span>
              )}
            </header>
            <div className="flex-1 overflow-y-auto scroll-hover px-3 pb-4 space-y-4">
              <button
                type="button"
                onClick={selectSchedules}
                className={cn(
                  'w-full flex items-center justify-between gap-2 rounded-[10px] border border-transparent px-2.5 py-2 text-left transition-colors duration-150 cursor-pointer focus:outline-none',
                  viewingSchedules
                    ? 'glass-surface text-[var(--text-primary)] font-medium shadow-[var(--shadow-control)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                )}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <CalendarClock className={cn('h-4 w-4 shrink-0', viewingSchedules && 'text-[var(--accent-primary)]')} />
                  <span className="text-[13px] truncate">{words.schedules}</span>
                </span>
                {schedules.length > 0 && (
                  <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)] shrink-0">
                    {schedules.length}
                  </span>
                )}
              </button>

              {(() => {
                const routineRoots = activeTree.roots.filter((r) => (r.schedule_count ?? 0) > 0)
                const plainRoots = activeTree.roots.filter((r) => (r.schedule_count ?? 0) === 0)
                return (
                  <>
                    {routineRoots.length > 0 && (
                      <div className="space-y-1">
                        <div className="px-2 text-[11px] font-medium text-[var(--text-muted)]">{words.routine}</div>
                        {routineRoots.map((root) => {
                          const children = activeTree.childrenByParent.get(root.goal_id) ?? []
                          return (
                            <React.Fragment key={root.goal_id}>
                              {renderGoalRow(root, false, children.length)}
                              {!collapsedParents[root.goal_id] && children.map((child) => renderGoalRow(child, true))}
                            </React.Fragment>
                          )
                        })}
                      </div>
                    )}
                    {plainRoots.length > 0 && (
                      <div className="space-y-1">
                        <div className="px-2 text-[11px] font-medium text-[var(--text-muted)]">{words.active}</div>
                        {plainRoots.map((root) => {
                          const children = activeTree.childrenByParent.get(root.goal_id) ?? []
                          return (
                            <React.Fragment key={root.goal_id}>
                              {renderGoalRow(root, false, children.length)}
                              {!collapsedParents[root.goal_id] && children.map((child) => renderGoalRow(child, true))}
                            </React.Fragment>
                          )
                        })}
                      </div>
                    )}
                  </>
                )
              })()}

              {doneGoals.length > 0 && (
                <div className="space-y-3 pt-1">
                  {doneByBucket.today.length > 0 && (
                    <div className="space-y-1">
                      <div className="px-2 text-[11px] font-medium text-[var(--text-muted)]">{words.doneToday}</div>
                      {doneByBucket.today.map((g) => renderGoalRow(g))}
                    </div>
                  )}

                  {doneByBucket.yesterday.length > 0 && (
                    <div className="space-y-1">
                      <div className="px-2 text-[11px] font-medium text-[var(--text-muted)]">{words.doneYesterday}</div>
                      {doneByBucket.yesterday.map((g) => renderGoalRow(g))}
                    </div>
                  )}

                  {doneByBucket.earlier.length > 0 && (
                    <div className="space-y-1">
                      <button
                        type="button"
                        onClick={() => setShowEarlier((v) => !v)}
                        className="w-full px-2 py-1 flex items-center gap-1 text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        {showEarlier ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                        <span>{words.doneEarlier(doneByBucket.earlier.length)}</span>
                      </button>
                      {showEarlier && doneByBucket.earlier.map((g) => renderGoalRow(g))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </aside>

          {/* 右 Z1 抬升面板：定时日程总览 或 选中目标详情 */}
          <div className="elevated-panel flex-1 min-w-0 h-full flex flex-col overflow-hidden">
            <header
              data-tauri-drag-region="deep"
              className="h-12 shrink-0 px-5 flex items-center select-none"
            >
              <span className="text-[12px] text-[var(--text-secondary)]">
                {viewingSchedules ? words.schedules : (detail?.schedules?.length ? words.routine : words.title)}
              </span>
            </header>

            {error && (
              <div className="px-6 pt-1 pb-2">
                <StatusBanner
                  message={error}
                  action={<Button size="sm" variant="ghost" onClick={() => { retryCountRef.current = 0; setReloadTick((t) => t + 1) }}>{words.retry}</Button>}
                />
              </div>
            )}

            <div className="flex-1 min-w-0 overflow-y-auto scroll-hover px-6 pb-8 pt-2">
              {viewingSchedules ? (
                <div className="mx-auto max-w-[720px] space-y-4">
                <div className="flex items-baseline justify-between">
                  <h2 className="text-[16px] font-semibold text-[var(--text-primary)]">{words.schedules}</h2>
                  <span className="text-[12px] font-mono tabular-nums text-[var(--text-muted)]">
                    {words.activeCount(schedules.length)}
                  </span>
                </div>
                {schedules.length === 0 ? null : (
                  <div className="glass-surface rounded-[14px] divide-y divide-[var(--border-hairline)] overflow-hidden">
                    {schedules.map((sch) => {
                      const cycle = formatScheduleRrule(sch.rrule) || sch.cron || sch.expr || ''
                      const nextAt = formatZhDateTime(sch.nextRunAt || sch.next_run_at)
                      const isActive = sch.active ?? sch.enabled ?? true
                      const busy = Boolean(busyScheduleIds[sch.id])
                      const confirmingDelete = confirmDeleteScheduleId === sch.id
                      return (
                        <div key={`${sch.goal_id}-${sch.id}`} id={`schedule-${sch.id}`} className={cn('group px-4 py-3 flex items-center justify-between gap-3', pulseScheduleId === sch.id && 'animate-card-pulse')}>
                          <div className="min-w-0 space-y-1">
                            <div className="flex items-center gap-2">
                              <CalendarClock className="h-3.5 w-3.5 text-[var(--accent-primary)] shrink-0" />
                              <span className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                                {sch.title || sch.name || cycle || words.schedule}
                              </span>
                            </div>
                            <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 text-[11px] text-[var(--text-secondary)]">
                              {cycle && <span className="font-mono">{cycle}</span>}
                              {cycle && nextAt && <span>·</span>}
                              {nextAt && <span className="font-mono text-[var(--text-muted)]">{words.nextAt(nextAt)}</span>}
                              {(cycle || nextAt) && <span>·</span>}
                              <button
                                type="button"
                                onClick={() => selectGoal(sch.goal_id)}
                                className="text-[var(--accent-primary)] hover:underline cursor-pointer"
                              >
                                {words.ownerGoal(sch.goal_title)}
                              </button>
                            </div>
                          </div>
                          <div className="flex items-center gap-2.5 shrink-0">
                            {confirmingDelete ? (
                              <div className="flex items-center gap-1.5">
                                <Button
                                  size="sm"
                                  variant="danger"
                                  disabled={busy}
                                  onClick={() => void handleDeleteSchedule(sch.id)}
                                >
                                  {words.confirmDelete}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={busy}
                                  onClick={() => setConfirmDeleteScheduleId(null)}
                                >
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
              </div>
            ) : detailLoading && !detail ? (
              <div className="py-12 text-center text-[12px] text-[var(--text-secondary)]">{words.loadingDetail}</div>
            ) : !detail ? (
              <div className="py-16 text-center text-[12px] text-[var(--text-muted)]">
                {words.selectHint}
              </div>
            ) : (
              <div className="mx-auto max-w-[720px] space-y-5">
                {/* 1. 头部：标题 + 状态 + 完成/重开 */}
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 className="text-[16px] font-semibold text-[var(--text-primary)] break-words">
                        {detail.title || detail.slug}
                      </h2>
                      <Badge tone={detail.status === 'done' ? 'success' : 'accent'}>
                        {detail.status === 'done' ? words.statusDone : words.statusActive}
                      </Badge>
                    </div>
                    {detail.updated_at && (
                      <div className="text-[11px] font-mono text-[var(--text-muted)]">
                        {words.updatedAt(new Date(detail.updated_at).toLocaleString())}
                      </div>
                    )}
                  </div>

                  <Button
                    size="sm"
                    variant={detail.status === 'active' ? 'primary' : 'secondary'}
                    disabled={togglingStatus}
                    onClick={() => void handleToggleGoalStatus(detail)}
                  >
                    {detail.status === 'active'
                      ? <><CheckCircle2 className="h-3.5 w-3.5" />{words.complete}</>
                      : <><RotateCcw className="h-3.5 w-3.5" />{words.reopen}</>}
                  </Button>
                </div>

                {/* 2. 当前现状（标准分组，Markdown 渲染） */}
                {detail.current_state && (
                  <SectionPanel title={words.current}>
                    <div className="p-4 text-[14px] leading-relaxed text-[var(--text-primary)]">
                      <MarkdownText text={detail.current_state} />
                    </div>
                  </SectionPanel>
                )}

                {/* 2a. 产出（归属该目标的交付产物，统一固定行高，点击打开「文件」中的详情） */}
                {detail.artifacts && detail.artifacts.length > 0 && (
                  <SectionPanel title={words.outputs}>
                    {detail.artifacts.map((art) => (
                      <button
                        key={art.artifact_id}
                        type="button"
                        onClick={() => (onOpenArtifact ? onOpenArtifact(art.artifact_id) : onOpenPath(art.path))}
                        title={art.path}
                        className="w-full h-[64px] px-4 flex items-center justify-between gap-3 text-left hover:bg-[var(--bg-surface-hover)] transition-colors cursor-pointer"
                      >
                        <span className="flex items-center gap-2.5 flex-1 min-w-0 overflow-hidden">
                          <FileText className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                          <span className="flex-1 min-w-0 overflow-hidden">
                            <span className="block text-[13px] font-medium text-[var(--text-primary)] truncate leading-5">
                              {art.title || art.name}
                            </span>
                            {art.summary && (
                              <span className="block text-[12px] text-[var(--text-secondary)] truncate leading-4 mt-0.5">
                                {art.summary}
                              </span>
                            )}
                          </span>
                        </span>
                        <span className="flex items-center gap-2 shrink-0">
                          {art.created_at && (
                            <span className="font-mono text-[11px] text-[var(--text-muted)]">
                              {formatZhDateTime(art.created_at)}
                            </span>
                          )}
                          <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                        </span>
                      </button>
                    ))}
                  </SectionPanel>
                )}

                {/* 2b. 子目标（有子项时显示真实完成比与跳转列表） */}
                {detail.children && detail.children.length > 0 && (
                  <SectionPanel
                    title={words.children(detail.children.filter((c) => c.status === 'done').length, detail.children.length)}
                  >
                    {detail.children.map((child) => (
                      <button
                        key={child.goal_id}
                        type="button"
                        onClick={() => selectGoal(child.goal_id)}
                        className="w-full px-4 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-[var(--bg-pill)]/50 transition-colors cursor-pointer"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <span
                            aria-hidden="true"
                            className={cn(
                              'h-1.5 w-1.5 rounded-full shrink-0',
                              child.status === 'done' ? 'bg-[var(--status-success)]' : 'bg-[var(--accent-primary)]',
                            )}
                          />
                          <span className={cn(
                            'text-[13px] truncate',
                            child.status === 'done' ? 'text-[var(--text-muted)] line-through' : 'text-[var(--text-primary)]',
                          )}>
                            {child.title || child.slug}
                          </span>
                        </span>
                        <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
                      </button>
                    ))}
                  </SectionPanel>
                )}

                {/* 3a. 关联路径（独立分组，禁止卡内嵌套子标题） */}
                {detail.paths && detail.paths.length > 0 && (
                  <SectionPanel title={words.paths}>
                    {detail.paths.map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => onOpenPath(p)}
                        title={words.openPath(p)}
                        className="w-full px-4 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-[var(--bg-pill)]/50 transition-colors cursor-pointer"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <FolderOpen className="h-3.5 w-3.5 text-[var(--accent-primary)] shrink-0" />
                          <span className="text-[12px] font-mono text-[var(--text-primary)] truncate">{p}</span>
                        </span>
                        <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
                      </button>
                    ))}
                  </SectionPanel>
                )}

                {/* 3b. 定时任务（独立分组，支持暂停/恢复与删除，变更自动同步至 HEAD 下一轮） */}
                {detail.schedules && detail.schedules.length > 0 && (
                  <SectionPanel title={words.schedule}>
                    {detail.schedules.map((sch) => {
                      const cycle = formatScheduleRrule(sch.rrule) || sch.cron || sch.expr || ''
                      const nextAt = formatZhDateTime(sch.nextRunAt || sch.next_run_at)
                      const isActive = sch.active ?? sch.enabled ?? true
                      const busy = Boolean(busyScheduleIds[sch.id])
                      const confirmingDelete = confirmDeleteScheduleId === sch.id
                      return (
                        <div key={sch.id} id={`schedule-${sch.id}`} className={cn('group px-4 py-3 flex items-center justify-between gap-3 text-[13px]', pulseScheduleId === sch.id && 'animate-card-pulse')}>
                          <div className="flex items-center gap-2 min-w-0">
                            <CalendarClock className="h-3.5 w-3.5 text-[var(--accent-primary)] shrink-0" />
                            <div className="min-w-0">
                              <div className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                                {sch.title || sch.name || cycle || words.schedule}
                              </div>
                              {(cycle || nextAt) && (
                                <div className="text-[11px] font-mono text-[var(--text-secondary)]">
                                  {[cycle, nextAt ? words.nextAt(nextAt) : ''].filter(Boolean).join(' · ')}
                                </div>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center gap-2.5 shrink-0">
                            {confirmingDelete ? (
                              <div className="flex items-center gap-1.5">
                                <Button
                                  size="sm"
                                  variant="danger"
                                  disabled={busy}
                                  onClick={() => void handleDeleteSchedule(sch.id)}
                                >
                                  {words.confirmDelete}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={busy}
                                  onClick={() => setConfirmDeleteScheduleId(null)}
                                >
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
                  </SectionPanel>
                )}

                {/* 4. 推进时间线（标准分组，中文时间与自然文案） */}
                <SectionPanel title={words.timeline}>
                  {detail.timeline && detail.timeline.length > 0 ? (
                    [...detail.timeline].reverse().map((item, idx) => (
                      <div key={`${item.at}-${idx}`} className="px-4 py-3 space-y-1">
                        <div className="text-[11px] font-mono text-[var(--text-muted)]">
                          {formatZhDateTime(item.at)}
                        </div>
                        <div className="text-[13px] leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap">
                          {localizeTimelineText(item.entry || item.note || item.text || item.current_state || item.state || '—')}
                        </div>
                      </div>
                    ))
                  ) : null}
                </SectionPanel>
              </div>
            )}
          </div>
          </div>
        </>
      )}
    </div>
  )
}
