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
import { SegmentedControl } from '@/components/ui/segmented-control'
import { StatusBanner } from '@/components/ui/status-banner'
import { cn } from '@/lib/utils'

interface GoalsViewProps {
  connected: boolean
  selectedGoalId: string | null
  onSelectGoal: (id: string | null) => void
  onOpenPath: (pathOrUrl: string) => void
  onToast?: (label: string) => void
}

type GoalFilter = 'active' | 'all'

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

  // Auto-select first active goal (or first goal) when nothing is selected.
  React.useEffect(() => {
    if (selectedGoalId && goals.some((g) => g.goal_id === selectedGoalId)) return
    const first = activeGoals[0] ?? goals[0] ?? null
    onSelectGoal(first ? first.goal_id : null)
  }, [goals, activeGoals, selectedGoalId, onSelectGoal])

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
    <div className="flex-1 min-w-0 h-full flex flex-col">
      <header
        data-tauri-drag-region="deep"
        className="h-12 shrink-0 px-5 flex items-center justify-between gap-3 border-b border-[var(--border-hairline)]/60 bg-[var(--bg-canvas)]/70 backdrop-blur-md select-none"
      >
        <div className="flex items-baseline gap-2 min-w-0">
          <h1 className="text-[15px] font-semibold text-[var(--text-primary)]">目标</h1>
          {activeGoals.length > 0 && (
            <span className="text-[12px] font-mono tabular-nums text-[var(--text-secondary)]">
              {activeGoals.length} 项进行中
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <SegmentedControl
            aria-label="目标筛选"
            value={filter}
            options={[
              { value: 'active', label: '进行中' },
              { value: 'all', label: '全部' },
            ]}
            onValueChange={(next) => setFilter(next as GoalFilter)}
          />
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
        <div className="px-5 pt-3">
          <StatusBanner
            message={error}
            action={<Button size="sm" variant="ghost" onClick={() => setReloadTick((t) => t + 1)}>重试</Button>}
          />
        </div>
      )}

      {goals.length === 0 && schedules.length === 0 && !loading ? (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center select-none">
          <span className="h-10 w-10 rounded-[12px] glass-surface flex items-center justify-center text-[var(--accent-primary)] mb-3">
            <Target className="h-5 w-5" />
          </span>
          <div className="text-[14px] font-medium text-[var(--text-primary)]">暂无目标</div>
          <p className="mt-1 text-[12px] text-[var(--text-secondary)] max-w-[340px] text-balance leading-relaxed">
            在对话中交办长期事项，目标与定时会自动汇集到这里
          </p>
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex">
          {/* 左栏 240px：定时日程聚合 + 目标树与按日归档 */}
          <div className="w-[240px] shrink-0 border-r border-[var(--border-hairline)] overflow-y-auto scroll-hover p-3 space-y-4">
            <button
              type="button"
              onClick={() => setViewingSchedules(true)}
              className={cn(
                'w-full flex items-center justify-between gap-2 rounded-[10px] px-2.5 py-2 text-left transition-colors cursor-pointer',
                viewingSchedules
                  ? 'glass-surface text-[var(--text-primary)] font-medium shadow-[var(--shadow-control)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-pill)] hover:text-[var(--text-primary)]',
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

            <div className="space-y-1">
              <div className="px-2 text-[11px] font-medium text-[var(--text-muted)]">进行中</div>
              {activeTree.roots.length === 0 ? (
                <div className="px-2 py-2 text-[12px] text-[var(--text-muted)]">暂无进行中目标</div>
              ) : (
                activeTree.roots.map((root) => {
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

            {filter === 'all' && doneGoals.length > 0 && (
              <div className="space-y-3 pt-2 border-t border-[var(--border-hairline)]">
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

          {/* 右栏：定时日程总览 或 选中目标 4 块详情 */}
          <div className="flex-1 min-w-0 overflow-y-auto scroll-hover p-5">
            {viewingSchedules ? (
              <div className="max-w-[680px] space-y-4">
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
                    {schedules.map((sch) => (
                      <div key={`${sch.goal_id}-${sch.id}`} className="px-4 py-3 flex items-center justify-between gap-3">
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2">
                            <CalendarClock className="h-3.5 w-3.5 text-[var(--accent-primary)] shrink-0" />
                            <span className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                              {sch.name || sch.cron || sch.expr || sch.id}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setViewingSchedules(false)
                              onSelectGoal(sch.goal_id)
                            }}
                            className="text-[11px] text-[var(--accent-primary)] hover:underline cursor-pointer"
                          >
                            所属目标 · {sch.goal_title}
                          </button>
                        </div>
                        {(sch.nextRunAt || sch.next_run_at) && (
                          <span className="text-[11px] font-mono text-[var(--text-muted)] shrink-0">
                            {new Date(sch.nextRunAt || sch.next_run_at || '').toLocaleString()}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : detailLoading && !detail ? (
              <div className="py-12 text-center text-[12px] text-[var(--text-secondary)]">正在加载详情…</div>
            ) : !detail ? (
              <div className="py-16 text-center text-[12px] text-[var(--text-muted)]">选择左侧目标查看详情</div>
            ) : (
              <div className="max-w-[680px] space-y-5">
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

                {/* 2. 一句话现状 */}
                {detail.current_state && (
                  <div className="glass-surface rounded-[14px] p-4">
                    <div className="text-[11px] font-medium text-[var(--text-muted)] mb-1">当前现状</div>
                    <p className="text-[14px] leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap">
                      {detail.current_state}
                    </p>
                  </div>
                )}

                {/* 3. 关联路径与定时触发 */}
                {((detail.paths && detail.paths.length > 0) || (detail.schedules && detail.schedules.length > 0)) && (
                  <div className="list-row-surface rounded-[14px] divide-y divide-[var(--border-hairline)] overflow-hidden">
                    {detail.paths && detail.paths.length > 0 && (
                      <div className="p-4 space-y-2">
                        <div className="text-[11px] font-medium text-[var(--text-muted)]">关联路径</div>
                        <div className="flex flex-wrap gap-2">
                          {detail.paths.map((p) => (
                            <button
                              key={p}
                              type="button"
                              onClick={() => onOpenPath(p)}
                              title={`打开 ${p}`}
                              className="inline-flex items-center gap-1.5 rounded-[9px] bg-[var(--bg-pill)] border border-[var(--border-hairline)] px-2.5 py-1 text-[12px] font-mono text-[var(--accent-primary)] hover:underline cursor-pointer max-w-full"
                            >
                              <FolderOpen className="h-3.5 w-3.5 shrink-0" />
                              <span className="truncate">{p}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {detail.schedules && detail.schedules.length > 0 && (
                      <div className="p-4 space-y-2">
                        <div className="text-[11px] font-medium text-[var(--text-muted)]">定时触发</div>
                        <div className="space-y-1.5">
                          {detail.schedules.map((sch) => (
                            <div key={sch.id} className="flex items-center justify-between gap-2 text-[12px]">
                              <div className="flex items-center gap-2 min-w-0">
                                <CalendarClock className="h-3.5 w-3.5 text-[var(--accent-primary)] shrink-0" />
                                <span className="text-[var(--text-primary)] truncate">
                                  {sch.name || sch.cron || sch.expr || sch.id}
                                </span>
                              </div>
                              {(sch.nextRunAt || sch.next_run_at) && (
                                <span className="text-[11px] font-mono text-[var(--text-muted)] shrink-0">
                                  {new Date(sch.nextRunAt || sch.next_run_at || '').toLocaleString()}
                                </span>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* 4. 推进时间线 */}
                <section className="space-y-2">
                  <h3 className="px-1 text-[11px] font-medium text-[var(--text-muted)]">推进时间线</h3>
                  {detail.timeline && detail.timeline.length > 0 ? (
                    <div className="list-row-surface rounded-[14px] divide-y divide-[var(--border-hairline)] overflow-hidden">
                      {[...detail.timeline].reverse().map((item, idx) => (
                        <div key={`${item.at}-${idx}`} className="px-4 py-3 space-y-1">
                          <div className="text-[11px] font-mono text-[var(--text-muted)]">
                            {item.at ? new Date(item.at).toLocaleString() : ''}
                          </div>
                          <div className="text-[13px] leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap">
                            {item.entry || item.note || item.text || item.current_state || item.state || '—'}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="list-row-surface rounded-[14px] px-4 py-3 text-[12px] text-[var(--text-muted)]">
                      暂无时间线记录
                    </div>
                  )}
                </section>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
