import * as React from 'react'
import {
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  RefreshCw,
  RotateCcw,
  Target,
} from 'lucide-react'
import {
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
import { SegmentedControl } from '@/components/ui/segmented-control'
import { StatusBanner } from '@/components/ui/status-banner'
import { MarkdownText } from '@/components/chat/MarkdownText'
import { cn } from '@/lib/utils'

interface GoalsViewProps {
  connected: boolean
  selectedGoalId: string | null
  onSelectGoal: (id: string | null) => void
  onOpenPath: (pathOrUrl: string) => void
  onToast?: (label: string) => void
}

type GoalFilter = 'active' | 'all'

export function formatScheduleRrule(rrule?: string): string {
  if (!rrule) return ''
  const freqMatch = rrule.match(/FREQ=(DAILY|WEEKLY|MONTHLY|HOURLY|YEARLY)/i)
  const intervalMatch = rrule.match(/INTERVAL=(\d+)/i)
  const timeMatch = rrule.match(/DTSTART[^:]*:\d{8}T(\d{2})(\d{2})/)
  const hhmm = timeMatch ? `${timeMatch[1]}:${timeMatch[2]}` : ''
  const interval = intervalMatch ? Number(intervalMatch[1]) : 1
  const freq = freqMatch?.[1]?.toUpperCase()
  const unitLabel = freq === 'DAILY'
    ? (interval > 1 ? `每 ${interval} 天` : '每天')
    : freq === 'WEEKLY'
      ? (interval > 1 ? `每 ${interval} 周` : '每周')
      : freq === 'MONTHLY'
        ? (interval > 1 ? `每 ${interval} 个月` : '每月')
        : freq === 'HOURLY'
          ? (interval > 1 ? `每 ${interval} 小时` : '每小时')
          : freq === 'YEARLY'
            ? '每年'
            : ''
  return [unitLabel, hhmm].filter(Boolean).join(' ')
}

function formatZhDateTime(iso?: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString('zh-CN', {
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
  if (/^Goal created:\s*/i.test(trimmed)) {
    return `已创建目标 · ${trimmed.replace(/^Goal created:\s*/i, '')}`
  }
  if (/^Status changed:\s*active\s*->\s*done$/i.test(trimmed) || /^Goal completed\b/i.test(trimmed)) {
    return '标为已完结'
  }
  if (/^Status changed:\s*done\s*->\s*active$/i.test(trimmed) || /^Goal reopened\b/i.test(trimmed)) {
    return '重新打开目标'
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
  onToast,
}: GoalsViewProps) {
  const [filter, setFilter] = React.useState<GoalFilter>('active')
  const [goals, setGoals] = React.useState<GoalItem[]>([])
  const [schedules, setSchedules] = React.useState<GlobalScheduleItem[]>([])
  const [viewingSchedules, setViewingSchedules] = React.useState(false)
  const [loading, setLoading] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [reloadTick, setReloadTick] = React.useState(0)
  const [collapsedParents, setCollapsedParents] = React.useState<Record<string, boolean>>({})
  const [showEarlier, setShowEarlier] = React.useState(false)
  const [detail, setDetail] = React.useState<GoalDetail | null>(null)
  const [detailLoading, setDetailLoading] = React.useState(false)
  const [togglingStatus, setTogglingStatus] = React.useState(false)

  React.useEffect(() => {
    if (!connected) return
    const controller = new AbortController()
    setLoading(true)
    void Promise.all([
      fetchGoals('all', controller.signal).then((res) => {
        if (!controller.signal.aborted) {
          setGoals(res.goals ?? [])
          setError(null)
        }
      }).catch((err) => {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '无法读取目标列表')
      }),
      fetchGlobalSchedules(controller.signal).then((res) => {
        if (!controller.signal.aborted) setSchedules(res.schedules ?? [])
      }).catch(() => {
        // Schedules list is best-effort.
      }),
    ]).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => controller.abort()
  }, [connected, reloadTick])

  const activeGoals = React.useMemo(() => goals.filter((g) => g.status === 'active'), [goals])
  const doneGoals = React.useMemo(
    () => goals
      .filter((g) => g.status === 'done')
      .sort((a, b) => Date.parse(b.updated_at || '') - Date.parse(a.updated_at || '')),
    [goals],
  )

  // Keep selection aligned with currently visible filtered goals.
  const visibleGoals = React.useMemo(
    () => (filter === 'active' ? activeGoals : goals),
    [filter, activeGoals, goals],
  )
  React.useEffect(() => {
    if (viewingSchedules) return
    if (selectedGoalId && visibleGoals.some((g) => g.goal_id === selectedGoalId)) return
    const first = visibleGoals[0] ?? null
    onSelectGoal(first ? first.goal_id : null)
  }, [visibleGoals, viewingSchedules, selectedGoalId, onSelectGoal])

  React.useEffect(() => {
    if (!connected || !selectedGoalId) {
      setDetail(null)
      return
    }
    const controller = new AbortController()
    setDetailLoading(true)
    void fetchGoalDetail(selectedGoalId, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return
        setDetail(res.goal)
      })
      .catch(() => {
        if (controller.signal.aborted) return
        const fallback = goals.find((g) => g.goal_id === selectedGoalId) ?? null
        setDetail(fallback)
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailLoading(false)
      })
    return () => controller.abort()
  }, [connected, selectedGoalId, reloadTick, goals])

  const handleToggleGoalStatus = async (goal: GoalItem) => {
    if (togglingStatus) return
    const nextStatus = goal.status === 'active' ? 'done' : 'active'
    setTogglingStatus(true)
    try {
      await updateGoalStatus(goal.goal_id, nextStatus)
      setReloadTick((t) => t + 1)
      onToast?.(nextStatus === 'done' ? '已标为完成' : '已重新打开')
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : '状态更新失败')
    } finally {
      setTogglingStatus(false)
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
    const selected = selectedGoalId === g.goal_id
    const hasChildren = Boolean(childCount && childCount > 0)
    const collapsed = Boolean(collapsedParents[g.goal_id])
    return (
      <div key={g.goal_id} className={cn(indented && 'pl-4')}>
        <button
          type="button"
          onClick={() => {
            setViewingSchedules(false)
            onSelectGoal(g.goal_id)
          }}
          className={cn(
            'w-full flex items-center gap-2 rounded-[10px] px-2.5 py-2 text-left transition-colors cursor-pointer',
            !viewingSchedules && selected
              ? 'glass-surface text-[var(--text-primary)] font-medium shadow-[var(--shadow-control)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-pill)] hover:text-[var(--text-primary)]',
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
      {goals.length === 0 && schedules.length === 0 && !loading ? (
        <div className="elevated-panel flex-1 flex flex-col overflow-hidden">
          <header
            data-tauri-drag-region="deep"
            className="h-12 shrink-0 px-5 flex items-center justify-between gap-3 select-none"
          >
            <h1 className="text-[15px] font-semibold text-[var(--text-primary)]">目标</h1>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setReloadTick((t) => t + 1)}
              aria-label="刷新"
              title="刷新"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
            </Button>
          </header>
          {error && (
            <div className="px-5 pt-2">
              <StatusBanner
                message={error}
                action={<Button size="sm" variant="ghost" onClick={() => setReloadTick((t) => t + 1)}>重试</Button>}
              />
            </div>
          )}
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center select-none">
            <span className="h-10 w-10 rounded-[12px] glass-surface flex items-center justify-center text-[var(--accent-primary)] mb-3">
              <Target className="h-5 w-5" />
            </span>
            <div className="text-[14px] font-medium text-[var(--text-primary)]">暂无目标</div>
            <p className="mt-1 text-[12px] text-[var(--text-secondary)] max-w-[340px] text-balance leading-relaxed">
              在对话中交办长期事项，目标与定时会自动汇集到这里
            </p>
          </div>
        </div>
      ) : (
        <>
          {/* 左 Z1 抬升面板 248px：定时日程 + 例行 + 进行中目标 + 按日归档 */}
          <aside className="elevated-panel-side w-[248px] shrink-0 h-full flex flex-col overflow-hidden">
            <header
              data-tauri-drag-region="deep"
              className="h-12 shrink-0 px-4 flex items-center justify-between gap-2 select-none"
            >
              <h1 className="text-[15px] font-semibold text-[var(--text-primary)]">目标</h1>
              {activeGoals.length > 0 && (
                <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                  {activeGoals.length} 项
                </span>
              )}
            </header>
            <div className="flex-1 overflow-y-auto scroll-hover px-3 pb-4 space-y-4">
              <button
                type="button"
                onClick={() => setViewingSchedules(true)}
                className={cn(
                  'w-full flex items-center justify-between gap-2 rounded-[10px] px-2.5 py-2 text-left transition-colors cursor-pointer',
                  viewingSchedules
                    ? 'glass-surface text-[var(--text-primary)] font-medium shadow-[var(--shadow-control)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                )}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <CalendarClock className={cn('h-4 w-4 shrink-0', viewingSchedules && 'text-[var(--accent-primary)]')} />
                  <span className="text-[13px] truncate">定时日程</span>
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
                        <div className="px-2 text-[11px] font-medium text-[var(--text-muted)]">例行</div>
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
                    <div className="space-y-1">
                      <div className="px-2 text-[11px] font-medium text-[var(--text-muted)]">进行中</div>
                      {plainRoots.length === 0 ? (
                        <div className="px-2 py-2 text-[12px] text-[var(--text-muted)]">暂无进行中目标</div>
                      ) : (
                        plainRoots.map((root) => {
                          const children = activeTree.childrenByParent.get(root.goal_id) ?? []
                          return (
                            <React.Fragment key={root.goal_id}>
                              {renderGoalRow(root, false, children.length)}
                              {!collapsedParents[root.goal_id] && children.map((child) => renderGoalRow(child, true))}
                            </React.Fragment>
                          )
                        })
                      )}
                    </div>
                  </>
                )
              })()}

              {filter === 'all' && doneGoals.length > 0 && (
                <div className="space-y-3 pt-2">
                  <div className="space-y-1">
                    <div className="px-2 text-[11px] font-medium text-[var(--text-muted)]">今天完成</div>
                    {doneByBucket.today.length > 0
                      ? doneByBucket.today.map((g) => renderGoalRow(g))
                      : <div className="px-2 py-1 text-[11px] text-[var(--text-muted)]">今天暂无</div>}
                  </div>

                  {doneByBucket.yesterday.length > 0 && (
                    <div className="space-y-1">
                      <div className="px-2 text-[11px] font-medium text-[var(--text-muted)]">昨天</div>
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
                        <span>更早的 {doneByBucket.earlier.length} 项</span>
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
              className="h-12 shrink-0 px-5 flex items-center justify-between gap-3 select-none"
            >
              <span className="text-[12px] text-[var(--text-secondary)]">
                {viewingSchedules ? '定时日程' : (detail?.schedules?.length ? '例行' : '目标')}
              </span>
              <div className="flex items-center gap-2">
                {!viewingSchedules && (
                  <SegmentedControl
                    aria-label="目标筛选"
                    value={filter}
                    options={[
                      { value: 'active', label: '进行中' },
                      { value: 'all', label: '全部' },
                    ]}
                    onValueChange={(next) => setFilter(next as GoalFilter)}
                  />
                )}
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => setReloadTick((t) => t + 1)}
                  aria-label="刷新"
                  title="刷新"
                >
                  <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
                </Button>
              </div>
            </header>

            {error && (
              <div className="px-6 pt-1 pb-2">
                <StatusBanner
                  message={error}
                  action={<Button size="sm" variant="ghost" onClick={() => setReloadTick((t) => t + 1)}>重试</Button>}
                />
              </div>
            )}

            <div className="flex-1 min-w-0 overflow-y-auto scroll-hover px-6 pb-8 pt-2">
              {viewingSchedules ? (
                <div className="mx-auto max-w-[720px] space-y-4">
                <div className="flex items-baseline justify-between">
                  <h2 className="text-[16px] font-semibold text-[var(--text-primary)]">定时日程</h2>
                  <span className="text-[12px] font-mono tabular-nums text-[var(--text-muted)]">
                    {schedules.length} 项活跃
                  </span>
                </div>
                {schedules.length === 0 ? (
                  <div className="glass-surface rounded-[14px] p-6 text-center text-[12px] text-[var(--text-muted)]">
                    暂无活跃定时触发
                  </div>
                ) : (
                  <div className="glass-surface rounded-[14px] divide-y divide-[var(--border-hairline)] overflow-hidden">
                    {schedules.map((sch) => {
                      const cycle = formatScheduleRrule(sch.rrule) || sch.cron || sch.expr || ''
                      const nextAt = formatZhDateTime(sch.nextRunAt || sch.next_run_at)
                      const isActive = sch.active ?? sch.enabled ?? true
                      return (
                        <div key={`${sch.goal_id}-${sch.id}`} className="px-4 py-3 flex items-center justify-between gap-3">
                          <div className="min-w-0 space-y-1">
                            <div className="flex items-center gap-2">
                              <CalendarClock className="h-3.5 w-3.5 text-[var(--accent-primary)] shrink-0" />
                              <span className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                                {sch.title || sch.name || cycle || '定时触发'}
                              </span>
                              <Badge tone={isActive ? 'success' : 'neutral'}>
                                {isActive ? '生效中' : '已暂停'}
                              </Badge>
                            </div>
                            <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 text-[11px] text-[var(--text-secondary)]">
                              {cycle && <span className="font-mono">{cycle}</span>}
                              {cycle && <span>·</span>}
                              <button
                                type="button"
                                onClick={() => {
                                  setViewingSchedules(false)
                                  onSelectGoal(sch.goal_id)
                                }}
                                className="text-[var(--accent-primary)] hover:underline cursor-pointer"
                              >
                                所属目标：{sch.goal_title}
                              </button>
                            </div>
                          </div>
                          {nextAt && (
                            <span className="text-[11px] font-mono text-[var(--text-muted)] shrink-0">
                              下次 {nextAt}
                            </span>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            ) : detailLoading && !detail ? (
              <div className="py-12 text-center text-[12px] text-[var(--text-secondary)]">正在加载详情…</div>
            ) : !detail ? (
              <div className="py-16 flex flex-col items-center justify-center gap-2 text-center">
                <div className="text-[12px] text-[var(--text-muted)]">
                  {filter === 'active' && activeGoals.length === 0 ? '暂无进行中目标' : '选择左侧目标查看详情'}
                </div>
                {filter === 'active' && doneGoals.length > 0 && (
                  <Button size="sm" variant="secondary" onClick={() => setFilter('all')}>
                    查看已完结
                  </Button>
                )}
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
                        {detail.status === 'done' ? '已完结' : '进行中'}
                      </Badge>
                    </div>
                    {detail.updated_at && (
                      <div className="text-[11px] font-mono text-[var(--text-muted)]">
                        最近更新 · {new Date(detail.updated_at).toLocaleString()}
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
                      ? <><CheckCircle2 className="h-3.5 w-3.5" />完成</>
                      : <><RotateCcw className="h-3.5 w-3.5" />重开</>}
                  </Button>
                </div>

                {/* 2. 当前现状（标准分组，Markdown 渲染） */}
                {detail.current_state && (
                  <SectionPanel title="当前现状">
                    <div className="p-4 text-[14px] leading-relaxed text-[var(--text-primary)]">
                      <MarkdownText text={detail.current_state} />
                    </div>
                  </SectionPanel>
                )}

                {/* 2b. 子目标（有子项时显示真实完成比与跳转列表） */}
                {detail.children && detail.children.length > 0 && (
                  <SectionPanel
                    title={`子目标（${detail.children.filter((c) => c.status === 'done').length}/${detail.children.length}）`}
                  >
                    {detail.children.map((child) => (
                      <button
                        key={child.goal_id}
                        type="button"
                        onClick={() => onSelectGoal(child.goal_id)}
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
                  <SectionPanel title="关联路径">
                    {detail.paths.map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => onOpenPath(p)}
                        title={`打开 ${p}`}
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

                {/* 3b. 定时触发（独立分组，显示人话标题与周期，绝不露 UUID） */}
                {detail.schedules && detail.schedules.length > 0 && (
                  <SectionPanel title="定时触发">
                    {detail.schedules.map((sch) => {
                      const cycle = formatScheduleRrule(sch.rrule) || sch.cron || sch.expr || ''
                      const nextAt = formatZhDateTime(sch.nextRunAt || sch.next_run_at)
                      const isActive = sch.active ?? sch.enabled ?? true
                      return (
                        <div key={sch.id} className="px-4 py-3 flex items-center justify-between gap-3 text-[13px]">
                          <div className="flex items-center gap-2 min-w-0">
                            <CalendarClock className="h-3.5 w-3.5 text-[var(--accent-primary)] shrink-0" />
                            <div className="min-w-0">
                              <div className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                                {sch.title || sch.name || cycle || '定时触发'}
                              </div>
                              {(cycle || nextAt) && (
                                <div className="text-[11px] font-mono text-[var(--text-secondary)]">
                                  {[cycle, nextAt ? `下次 ${nextAt}` : ''].filter(Boolean).join(' · ')}
                                </div>
                              )}
                            </div>
                          </div>
                          <Badge tone={isActive ? 'success' : 'neutral'}>
                            {isActive ? '生效中' : '已暂停'}
                          </Badge>
                        </div>
                      )
                    })}
                  </SectionPanel>
                )}

                {/* 4. 推进时间线（标准分组，中文时间与自然文案） */}
                <SectionPanel title="推进时间线">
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
                  ) : (
                    <div className="px-4 py-3 text-[12px] text-[var(--text-muted)]">
                      暂无时间线记录
                    </div>
                  )}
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
