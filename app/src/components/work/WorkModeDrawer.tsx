import * as React from 'react'
import {
  AlarmClock,
  ArrowUpRight,
  CalendarClock,
  ExternalLink,
  FileText,
  ListTodo,
  RefreshCw,
} from 'lucide-react'
import type { TaskDiagnostics, TaskSummary, WorkModeState, WorkSettings } from '@/lib/gateway'
import { WorkerActivityPanel } from './WorkerActivityPanel'
import { activityLabel, activityLocale } from './activity-text'
import { FinishedByDay } from './FinishedByDay'
import { describeChecks } from './finished-text'
import { SettingsPanel, type SettingsPage } from '@/components/settings/SettingsPanel'
import { Badge, type BadgeProps } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { StatusBanner } from '@/components/ui/status-banner'
import { useImeGuard } from '@/lib/ime'
import { type ThemePalette } from '@/lib/theme'
import { cn } from '@/lib/utils'

function EmptyState({
  icon: Icon,
  title,
  hint,
}: {
  icon: React.ComponentType<{ className?: string }>
  title: string
  hint: string
}) {
  return (
    <div className="list-row-surface rounded-[14px] px-4 py-7 flex flex-col items-center justify-center text-center gap-2">
      <span className="h-8 w-8 rounded-[10px] bg-[var(--bg-surface-solid)] border border-[var(--border-hairline)] flex items-center justify-center text-[var(--accent-primary)]">
        <Icon className="h-4 w-4" />
      </span>
      <div className="text-[13px] font-medium text-[var(--text-primary)]">{title}</div>
      <div className="text-[11px] text-[var(--text-secondary)] max-w-[220px] leading-relaxed">{hint}</div>
    </div>
  )
}
export type WorkTab = 'tasks' | SettingsPage

const PHASE_LABEL: Record<string, string> = {
  queued: '等待并发名额', reserved: '等待宿主就绪', creating: '正在确认会话', created: '已建会话',
  sending: '正在确认投递', accepted: '已确认投递', indexed: '已关联',
}
const FAILURE_LABEL: Record<string, string> = {
  timeout: '超时', unreachable: '宿主不可达', unauthorized: '宿主未授权', 'not-found': '会话未找到',
  'incomplete-history': '历史不完整', unconfirmed: '未确认',
}
const TOKEN_LABEL: Record<string, string> = {
  inputTokens: '输入', outputTokens: '输出', totalTokens: '总计',
  cacheReadTokens: '缓存读取', cacheWriteTokens: '缓存写入', reasoningTokens: '推理',
}

function RunDiagnostics({ run }: { run: TaskDiagnostics }) {
  const seconds = (ms: number) => `${(ms / 1000).toLocaleString(undefined, { maximumFractionDigits: 2 })} 秒`
  const date = (value: string | number) => new Date(value).toLocaleString()
  return (
    <details className="mt-2 text-[11px] text-[var(--text-secondary)] break-all" onClick={(e) => e.stopPropagation()}>
      <summary className="cursor-pointer select-none rounded-full w-fit px-2 py-0.5 -ml-2 hover:bg-[var(--bg-pill)] hover:text-[var(--text-primary)]">执行诊断 · {PHASE_LABEL[run.phase] ?? activityLabel(run.phase, activityLocale())}</summary>
      <div className="mt-1.5 space-y-1 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-pill)] px-2.5 py-2 leading-relaxed">
        <div>运行 {run.runId} · 会话 {run.phase === 'queued' || run.phase === 'reserved' ? '待创建' : (run.sessionId ?? '不可用')}</div>
        <div>宿主 {run.target ?? '不可用'} · 派发指纹 {run.dispatchRef} · 投递请求 {run.promptRequestId}</div>
        {run.acceptedAt && <div>投递确认：{date(run.acceptedAt)}</div>}
        {run.lastCheckedAt && <div>上次查询：{date(run.lastCheckedAt)}{run.running ? ' · 执行中' : ''}</div>}
        {run.lastObservation === 'turn-open' && <div>回合尚未结束</div>}
        {run.lastObservation === 'turn-stalled' && <div>回合停止推进，未确认完成</div>}
        {([['派发', run.dispatchIssue], ['轮询', run.pollIssue], ['卡片答复', run.replyIssue]] as const).map(([label, issue]) =>
          issue && <div key={label}>{label}：{FAILURE_LABEL[issue.code] ?? '未确认'} · {date(issue.at)}
            {issue.attempts !== undefined ? ` · 连续 ${issue.attempts} 次` : ''}
            {issue.retryAt ? ` · 下次可重试 ${date(issue.retryAt)}` : ''}</div>)}
        {(run.dispatchIssues > 0 || run.pollFailures > 0) && (
          <div>派发异常 {run.dispatchIssues} 次（超时 {run.dispatchTimeouts}）· 轮询异常 {run.pollFailures} 次（超时 {run.pollTimeouts}）</div>
        )}
        {run.lastTurn && <div>最近回合：{activityLabel(run.lastTurn.outcome, activityLocale())}
          {run.lastTurn.at !== undefined ? ` · ${date(run.lastTurn.at)}` : ''}</div>}
        <div>回合成功率：{run.successRate === null ? '暂无' : `${(100 * run.successRate).toFixed(0)}%`}
          {Object.entries(run.counts).map(([outcome, count]) => ` · ${activityLabel(outcome, activityLocale())} ${count}`)}</div>
        <div>平均回合耗时：{run.meanTurnDurationMs === null ? '暂无' : seconds(run.meanTurnDurationMs)}
          {' · 工单总耗时：'}{run.taskDurationMs === null ? '未结算' : seconds(run.taskDurationMs)}</div>
        <div>用量：{run.usage.status === 'unavailable' ? '暂无数据' : (
          <>{run.usage.status === 'partial' ? '部分记录' : '已记录'}（{run.usage.meteredSteps}/{run.usage.steps} 步）
            {Object.entries(run.usage.tokens ?? {}).map(([token, count]) => ` · ${TOKEN_LABEL[token] ?? token} ${count.toLocaleString()}`)}</>
        )}</div>
      </div>
    </details>
  )
}

interface WorkModeDrawerProps {
  tab: WorkTab
  open: boolean
  onTabChange: (tab: WorkTab) => void
  highlightedItemId?: string | null
  loading: boolean
  state: WorkModeState | null
  tasks: TaskSummary[]
  workError: string | null
  hostSettings: WorkSettings | null
  hostStatus: string | null
  usageStatus: string | null
  onSetWorkKey: (key: string) => void
  onRefresh: () => void
  onLocateTask: (taskId: string, cardId?: string) => void
  onAcceptTask: (taskId: string, cardId: string, actionId: string, comment?: string) => void
  onOpenArtifact: (pathOrUrl: string) => void
  memoryRefresh: number
  dark?: boolean
  onToggleDark?: () => void
  palette?: ThemePalette
  onSelectPalette?: (palette: ThemePalette) => void
}

const STATUS_DOT: Record<string, string> = {
  open: 'bg-[var(--text-muted)]',
  in_progress: 'bg-[var(--accent-primary)]',
  in_review: 'bg-[var(--status-warning)]',
  blocked: 'bg-[var(--status-danger)]',
  done: 'bg-[var(--status-success)]',
  cancelled: 'bg-[var(--text-muted)]',
}

const STATUS_TONE: Record<string, BadgeProps['tone']> = {
  in_progress: 'accent', in_review: 'warning', blocked: 'danger', done: 'success',
}

const STATUS_LABEL: Record<string, string> = {
  open: '待开始',
  in_progress: '进行中',
  in_review: '待验收',
  blocked: '阻塞',
  done: '已完成',
  cancelled: '已取消',
}

export function WorkModeDrawer({
  tab,
  open,
  onTabChange,
  highlightedItemId,
  loading,
  state,
  tasks,
  workError,
  hostSettings,
  hostStatus,
  usageStatus,
  onSetWorkKey,
  onRefresh,
  onLocateTask,
  onAcceptTask,
  onOpenArtifact,
  memoryRefresh,
  dark,
  onToggleDark,
  palette,
  onSelectPalette,
}: WorkModeDrawerProps) {
  const [selectedTaskId, setSelectedTaskId] = React.useState<string | null>(null)
  const [commentTaskId, setCommentTaskId] = React.useState<string | null>(null)
  const [commentText, setCommentText] = React.useState('')
  const [workKeyDraft, setWorkKeyDraft] = React.useState('')
  const commentIme = useImeGuard()

  // One card per task: in the list while it is open, under its line in the finished list once it is done.
  const taskCard = (t: TaskSummary) => {
                    const active = selectedTaskId === t.id
                    const cardId = t.currentCard?.kind === 'delivery' && !t.currentCard.decision ? t.currentCard.id : null
                    const commenting = cardId !== null && commentTaskId === cardId
                    return (
                      <div
                        key={t.id}
                        onClick={() => {
                          setSelectedTaskId(t.id)
                          onLocateTask(t.id)
                        }}
                        className={cn(
                          'group list-row-surface rounded-[14px] p-3 cursor-pointer transition-all duration-[var(--duration-press)]',
                          active
                            ? 'ring-1 ring-[var(--accent-soft)] bg-[var(--bg-surface-solid)]/65'
                            : 'hover:bg-[var(--bg-pill)]/75',
                        )}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                              {t.title || t.id}
                            </div>
                            {t.promise?.status === 'open' && (
                              <div className={cn('mt-1 inline-flex max-w-full items-center gap-1 rounded-full px-2 py-px text-[11px] border border-[var(--border-hairline)]',
                                t.promise.overdue ? 'bg-[var(--status-warning-soft)] text-[var(--status-warning)]' : 'bg-[var(--bg-pill)] text-[var(--text-secondary)]')}>
                                {t.promise.overdue ? <AlarmClock className="h-3 w-3 shrink-0" /> : <CalendarClock className="h-3 w-3 shrink-0" />}
                                <span className="truncate">{t.promise.overdue ? '承诺已到期，结果未送达' : `承诺期限：${new Date(t.promise.dueAt).toLocaleString()}`}</span>
                              </div>
                            )}
                            {(t.assignee || t.waitingReason) && (
                              <div className="mt-1 flex items-center flex-wrap gap-x-1.5 text-[11px] text-[var(--text-secondary)]">
                                {t.assignee && <span>{t.assignee}</span>}
                                {t.assignee && t.waitingReason && <span>·</span>}
                                {t.waitingReason && <span>等待：{t.waitingReason}</span>}
                              </div>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0 pt-0.5">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                onLocateTask(t.id)
                              }}
                              title="定位对话"
                              className="opacity-0 group-hover:opacity-100 p-1 rounded-full hover:bg-[var(--bg-pill)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-opacity cursor-pointer"
                            >
                              <ArrowUpRight className="h-3 w-3" />
                            </button>
                            <Badge tone={STATUS_TONE[t.status] ?? 'neutral'} className="px-2">
                              <span className={cn('h-1.5 w-1.5 rounded-full', STATUS_DOT[t.status] || STATUS_DOT.open)} />
                              {STATUS_LABEL[t.status] || t.status}
                            </Badge>
                          </div>
                        </div>

                        {(t.summary ?? t.handoffSummary) && (
                          <p className="mt-2 text-[12px] text-[var(--text-secondary)] leading-relaxed line-clamp-2 break-words">
                            {t.summary ?? t.handoffSummary}
                          </p>
                        )}
                        {t.checks && (
                          <p data-checks className={cn('mt-1 text-[11px]', t.checks.unresolved || t.checks.rerun?.failed
                            ? 'text-[var(--status-warning)]' : 'text-[var(--text-muted)]')}>
                            {describeChecks(t.checks)}
                          </p>
                        )}

                        {t.diagnostics && <RunDiagnostics run={t.diagnostics} />}
                        <WorkerActivityPanel task={t} />

                        {t.artifactRefs && t.artifactRefs.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-2" onClick={(e) => e.stopPropagation()}>
                            {t.artifactRefs.map((ref, idx) => {
                              const target = ref.path || ref.url || ''
                              if (!target) return null
                              return (
                                <button
                                  key={`${target}-${idx}`}
                                  type="button"
                                  onClick={() => onOpenArtifact(target)}
                                  title={`打开 ${target}`}
                                  className="inline-flex items-center gap-1 text-[11px] text-[var(--accent-primary)] hover:underline cursor-pointer"
                                >
                                  <FileText className="h-3 w-3 shrink-0" />
                                  <span className="truncate max-w-[200px] font-mono">
                                    {ref.label || target}
                                  </span>
                                  <ExternalLink className="h-2.5 w-2.5 opacity-70 shrink-0" />
                                </button>
                              )
                            })}
                          </div>
                        )}

                        {t.status === 'in_review' && cardId && (
                          <div
                            className="mt-2.5 pt-2.5 border-t border-[var(--border-hairline)] space-y-2"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {commenting && (
                              <input
                                type="text"
                                autoFocus
                                value={commentText}
                                placeholder="输入修改意见..."
                                onChange={(e) => setCommentText(e.target.value)}
                                onCompositionStart={commentIme.onCompositionStart}
                                onCompositionEnd={commentIme.onCompositionEnd}
                                onKeyDown={(e) => {
                                  if (commentIme.guard(e.nativeEvent)) return
                                  if (e.key === 'Enter' && commentText.trim()) {
                                    onAcceptTask(t.id, cardId, 'request_changes', commentText.trim())
                                    setCommentTaskId(null)
                                    setCommentText('')
                                  } else if (e.key === 'Escape') {
                                    setCommentTaskId(null)
                                    setCommentText('')
                                  }
                                }}
                                className="animate-fade-up w-full h-7 px-2.5 rounded-[9px] text-[12px] outline-none bg-[var(--bg-track)] border border-[var(--border-hairline)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:ring-2 focus:ring-[var(--accent-soft)]"
                              />
                            )}
                            <div className="flex items-center justify-end gap-2">
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => {
                                  if (!commenting) {
                                    setCommentTaskId(cardId)
                                    setCommentText('')
                                    return
                                  }
                                  if (commentText.trim()) {
                                    onAcceptTask(t.id, cardId, 'request_changes', commentText.trim())
                                    setCommentTaskId(null)
                                    setCommentText('')
                                  }
                                }}
                              >
                                {commenting ? '提交' : '提意见'}
                              </Button>
                              <Button
                                size="sm"
                                variant="primary"
                                onClick={() => onAcceptTask(t.id, cardId, 'accept')}
                              >
                                通过
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    )
  }

  return (
    <div className="flex-1 h-full glass-surface rounded-[var(--radius-window)] flex flex-col overflow-hidden">
      <div className="p-2.5 border-b border-[var(--border-hairline)] flex items-center gap-1.5">
        <h1 className="flex-1 min-w-0 px-1.5 flex items-baseline gap-2 text-[13px] font-semibold">
          {tab === 'tasks' ? '工单' : '设置'}
          {tab === 'tasks' && tasks.length > 0 && (
            <span className="text-[11px] font-normal text-[var(--text-secondary)]">
              {tasks.filter(({ status }) => !['done', 'cancelled'].includes(status)).length} 项进行中 · 共 {tasks.length} 项
            </span>
          )}
        </h1>

        <Button variant="ghost" size="icon" onClick={onRefresh} aria-label="刷新" title="刷新">
          <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
        </Button>
      </div>

      <div className="scroll-hover flex-1 overflow-y-auto px-3 py-3">
        {tab === 'tasks' ? (
              <div className="space-y-2.5">
                {workError && (
                  workError.includes('密钥') ? (
                    <form className="list-row-surface rounded-[14px] p-3 space-y-2" onSubmit={(event) => {
                      event.preventDefault()
                      if (!workKeyDraft.trim()) return
                      onSetWorkKey(workKeyDraft)
                      setWorkKeyDraft('')
                    }}>
                      <div role="status" className="text-[12px] text-[var(--text-secondary)]">{workError}</div>
                      <div className="flex gap-1.5">
                        <input
                          type="password"
                          aria-label="工作面板访问密钥"
                          placeholder="Gateway 密钥"
                          autoComplete="off"
                          className="min-w-0 flex-1 h-8 rounded-[9px] border border-[var(--border-hairline)] bg-[var(--bg-pill)] px-2.5 text-[12px] outline-none focus:border-[var(--accent-primary)]"
                          value={workKeyDraft}
                          onChange={(event) => setWorkKeyDraft(event.target.value)}
                        />
                        <Button type="submit" variant="primary" disabled={!workKeyDraft.trim()}>连接</Button>
                      </div>
                    </form>
                  ) : (
                    <StatusBanner
                      message={workError}
                      action={<Button size="sm" variant="ghost" onClick={onRefresh}>重试</Button>}
                    />
                  )
                )}
                {tasks.length === 0 ? !workError && (
                  <EmptyState
                    icon={ListTodo}
                    title="暂无进行中任务"
                    hint="在左侧直接吩咐她，复杂任务会自动拆到这里"
                  />
                ) : (
                  <>
                    {tasks.filter((t) => !t.finished).map(taskCard)}
                    <FinishedByDay tasks={tasks} renderCard={taskCard} />
                  </>
                )}
              </div>
        ) : open && (
          <SettingsPanel page={tab} navigate={onTabChange} state={state} tasks={tasks}
            hostSettings={hostSettings} hostStatus={hostStatus} usageStatus={usageStatus} highlightedItemId={highlightedItemId}
            memoryRefresh={memoryRefresh} locate={onLocateTask} onSetWorkKey={onSetWorkKey}
            dark={dark} onToggleDark={onToggleDark} palette={palette} onSelectPalette={onSelectPalette} />
        )}
      </div>
    </div>
  )
}
