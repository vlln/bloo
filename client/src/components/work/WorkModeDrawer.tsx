import * as React from 'react'
import {
  ArrowUpRight,
  Bookmark,
  Check,
  Copy,
  Cpu,
  ExternalLink,
  FileText,
  Globe,
  ListTodo,
  MessageSquare,
  Monitor,
  Moon,
  Puzzle,
  RefreshCw,
  Sparkles,
  Star,
  X,
  Zap,
} from 'lucide-react'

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
import type { WorkModeState } from '@/lib/gateway'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'

export type WorkTab = 'tasks' | 'memory' | 'ext' | 'runtime'
export type ExtSubTab = 'mcp' | 'skill' | 'trigger'

interface WorkModeDrawerProps {
  tab: WorkTab
  onTabChange: (tab: WorkTab) => void
  extSub?: ExtSubTab
  onExtSubChange?: (sub: ExtSubTab) => void
  highlightedItemId?: string | null
  loading: boolean
  state: WorkModeState | null
  onRefresh: () => void
  onLocateTask: (taskId: string) => void
  onAcceptTask: (taskId: string, actionId: string, label: string, comment?: string) => void
  onOpenArtifact: (pathOrUrl: string) => void
  onForgetFact: (index: number, fact: string) => void
  onToggleExtension: (id: string, enabled: boolean) => void
  onToggleWorker: (id: string, enabled: boolean) => void
  onSetDefaultWorker: (id: string, name: string) => void
}

const STATUS_DOT: Record<string, string> = {
  open: 'bg-[var(--text-muted)]',
  in_progress: 'bg-[var(--accent-primary)]',
  in_review: 'bg-[var(--status-warning)]',
  blocked: 'bg-[var(--status-danger)]',
  done: 'bg-[var(--status-success)]',
  cancelled: 'bg-[var(--text-muted)]',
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
  onTabChange,
  extSub: controlledExtSub,
  onExtSubChange,
  highlightedItemId,
  loading,
  state,
  onRefresh,
  onLocateTask,
  onAcceptTask,
  onOpenArtifact,
  onForgetFact,
  onToggleExtension,
  onToggleWorker,
  onSetDefaultWorker,
}: WorkModeDrawerProps) {
  const [selectedTaskId, setSelectedTaskId] = React.useState<string | null>(null)
  const [commentTaskId, setCommentTaskId] = React.useState<string | null>(null)
  const [commentText, setCommentText] = React.useState('')
  const [memorySub, setMemorySub] = React.useState<'facts' | 'dreams'>('facts')
  const [localExtSub, setLocalExtSub] = React.useState<ExtSubTab>('mcp')
  const [copiedFactIdx, setCopiedFactIdx] = React.useState<number | null>(null)

  const extSub = controlledExtSub ?? localExtSub
  const setExtSub = (next: ExtSubTab) => {
    setLocalExtSub(next)
    onExtSubChange?.(next)
  }

  const copyFact = async (idx: number, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedFactIdx(idx)
      window.setTimeout(() => setCopiedFactIdx((cur) => (cur === idx ? null : cur)), 1500)
    } catch {
      // Ignore clipboard errors.
    }
  }

  const tasks = state?.tasks ?? []
  const facts = state?.facts ?? []
  const dreams = state?.dreams ?? []
  const extensions = state?.extensions ?? []
  const runtime = state?.runtime

  return (
    <div className="flex-1 h-full glass-surface rounded-[var(--radius-window)] flex flex-col overflow-hidden">
      <div className="p-2.5 border-b border-[var(--border-hairline)] flex items-center gap-1.5">
        <div className="flex-1 flex items-center gap-0.5 bg-[var(--bg-track)] p-1 rounded-[10px]">
          {(
            [
              ['tasks', 'Tasks'],
              ['memory', 'Memory'],
              ['ext', 'Ext'],
              ['runtime', 'Runtime'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => onTabChange(key)}
              className={cn(
                'flex-1 h-6 rounded-[7px] text-[12px] font-medium cursor-pointer outline-none',
                'transition-all duration-[var(--duration-press)]',
                tab === key
                  ? 'control-white-surface'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
              )}
            >
              {label}
            </button>
          ))}
        </div>

        <Button variant="ghost" size="icon" onClick={onRefresh} aria-label="刷新" title="刷新">
          <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
        </Button>
      </div>

      <div className="scroll-hover flex-1 overflow-y-auto px-3 py-3">
        {loading && !state ? (
          <div className="space-y-3 p-1">
            <Skeleton className="h-14 w-full rounded-[var(--radius-card)]" />
            <Skeleton className="h-14 w-full rounded-[var(--radius-card)]" />
            <Skeleton className="h-14 w-4/5 rounded-[var(--radius-card)]" />
          </div>
        ) : (
          <>
            {tab === 'tasks' && (
              <div className="space-y-2.5">
                {tasks.length === 0 ? (
                  <EmptyState
                    icon={ListTodo}
                    title="暂无进行中任务"
                    hint="在左侧直接吩咐她，复杂任务会自动拆到这里"
                  />
                ) : (
                  tasks.map((t) => {
                    const active = selectedTaskId === t.id
                    const commenting = commentTaskId === t.id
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
                            {(t.assignee || t.waitingReason) && (
                              <div className="mt-0.5 flex items-center flex-wrap gap-x-1.5 text-[11px] text-[var(--text-muted)]">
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
                            <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                              <span className={cn('h-1.5 w-1.5 rounded-full', STATUS_DOT[t.status] || STATUS_DOT.open)} />
                              {STATUS_LABEL[t.status] || t.status}
                            </span>
                          </div>
                        </div>

                        {t.handoffSummary && (
                          <p className="mt-2 text-[12px] text-[var(--text-secondary)] leading-relaxed line-clamp-2">
                            {t.handoffSummary}
                          </p>
                        )}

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

                        {t.status === 'in_review' && (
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
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' && commentText.trim()) {
                                    onAcceptTask(t.id, 'request_changes', '提意见', commentText.trim())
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
                                    setCommentTaskId(t.id)
                                    setCommentText('')
                                    return
                                  }
                                  if (commentText.trim()) {
                                    onAcceptTask(t.id, 'request_changes', '提意见', commentText.trim())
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
                                onClick={() => onAcceptTask(t.id, 'accept', '通过')}
                              >
                                通过
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    )
                  })
                )}
              </div>
            )}

            {tab === 'memory' && (
              <div className="space-y-3">
                <div className="inline-flex p-1 rounded-[9px] bg-[var(--bg-track)]">
                  {(
                    [
                      ['facts', '事实'],
                      ['dreams', 'Dream'],
                    ] as const
                  ).map(([k, lbl]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setMemorySub(k)}
                      className={cn(
                        'px-3 h-6 rounded-[6px] text-[12px] font-medium cursor-pointer transition-all duration-[var(--duration-press)]',
                        memorySub === k
                          ? 'control-white-surface'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                      )}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>

                {(memorySub === 'facts' ? facts : dreams).length === 0 ? (
                  <EmptyState
                    icon={memorySub === 'facts' ? Bookmark : Moon}
                    title={memorySub === 'facts' ? '还没有长期记忆' : '暂无夜间整理摘要'}
                    hint={
                      memorySub === 'facts'
                        ? '对话中提到偏好或约定，她会慢慢记住'
                        : '休息时段她会自动梳理近期对话与进展'
                    }
                  />
                ) : (
                  <ul className="space-y-2">
                    {(memorySub === 'facts' ? facts : dreams).map((line, i) => (
                      <li
                        key={`${i}-${line.slice(0, 12)}`}
                        className="group list-row-surface rounded-[12px] p-2.5 flex items-start gap-2.5 text-[12px] text-[var(--text-primary)] leading-relaxed transition-colors duration-[var(--duration-press)] hover:bg-[var(--bg-pill)]"
                      >
                        <span className="h-6 w-6 rounded-[8px] bg-[var(--bg-pill)] border border-[var(--border-hairline)] flex items-center justify-center shrink-0 mt-0.5 text-[var(--accent-primary)]">
                          {memorySub === 'facts' ? (
                            <Bookmark className="h-3.5 w-3.5" />
                          ) : (
                            <Moon className="h-3.5 w-3.5" />
                          )}
                        </span>
                        <span className="flex-1 min-w-0">{line}</span>
                        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                          <button
                            type="button"
                            onClick={() => void copyFact(i, line)}
                            title="复制"
                            className="p-1 rounded-full hover:bg-[var(--bg-pill)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                          >
                            {copiedFactIdx === i ? (
                              <Check className="h-3 w-3 text-[var(--status-success)]" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                          </button>
                          {memorySub === 'facts' && (
                            <button
                              type="button"
                              onClick={() => onForgetFact(i, line)}
                              title="遗忘"
                              className="p-1 rounded-full hover:bg-[var(--bg-pill)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {tab === 'ext' && (() => {
              const filteredExt = extensions.filter((ext) => {
                if (extSub === 'mcp') return ext.kind === 'mcp' || ext.kind === 'capability'
                if (extSub === 'skill') return ext.kind === 'skill'
                return ext.kind === 'trigger'
              })
              return (
                <div className="space-y-3">
                  <div className="inline-flex p-1 rounded-[9px] bg-[var(--bg-track)]">
                    {(
                      [
                        ['mcp', 'MCPs'],
                        ['skill', 'Skills'],
                        ['trigger', 'Triggers'],
                      ] as const
                    ).map(([k, lbl]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setExtSub(k)}
                        className={cn(
                          'px-3 h-6 rounded-[6px] text-[12px] font-medium cursor-pointer transition-all duration-[var(--duration-press)]',
                          extSub === k
                            ? 'control-white-surface'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                        )}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>

                  {filteredExt.length === 0 ? (
                    <EmptyState
                      icon={extSub === 'mcp' ? Puzzle : extSub === 'skill' ? Sparkles : Zap}
                      title={
                        extSub === 'mcp'
                          ? '暂未接入 MCP 服务'
                          : extSub === 'skill'
                            ? '暂未安装 Skill'
                            : '暂未配置自主触发器'
                      }
                      hint="在扩展目录或宿主配置文件接入后将自动显示"
                    />
                  ) : (
                    <div className="space-y-2">
                      {filteredExt.map((ext) => {
                        const highlighted = highlightedItemId === ext.id
                        const permLabel =
                          ext.permission === 'confirm'
                            ? '需确认'
                            : ext.permission === 'readonly'
                              ? '只读'
                              : ext.permission === 'auto'
                                ? '自动'
                                : null
                        return (
                          <div
                            key={ext.id}
                            className={cn(
                              'list-row-surface rounded-[12px] px-3 py-2.5 flex items-center justify-between gap-3 transition-all',
                              highlighted && 'ring-1 ring-[var(--accent-primary)] bg-[var(--bg-pill)]',
                            )}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              {extSub === 'mcp' ? (
                                <span className="h-7 w-7 rounded-[9px] bg-[var(--bg-surface-solid)] border border-[var(--border-hairline)] flex items-center justify-center shrink-0 text-[var(--accent-primary)]">
                                  <Puzzle className="h-3.5 w-3.5" />
                                </span>
                              ) : extSub === 'skill' ? (
                                <span className="h-7 w-7 rounded-[9px] bg-[var(--bg-surface-solid)] border border-[var(--border-hairline)] flex items-center justify-center shrink-0 text-[var(--status-info)]">
                                  <Sparkles className="h-3.5 w-3.5" />
                                </span>
                              ) : (
                                <span className="h-7 w-7 rounded-[9px] bg-[var(--bg-surface-solid)] border border-[var(--border-hairline)] flex items-center justify-center shrink-0 text-[var(--status-warning)]">
                                  <Zap className="h-3.5 w-3.5" />
                                </span>
                              )}

                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                                    {ext.name || ext.id}
                                  </span>
                                  {extSub === 'mcp' && permLabel && (
                                    <span className="text-[10px] text-[var(--text-muted)] shrink-0">
                                      · {permLabel}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-[var(--text-secondary)] truncate">
                                  {extSub === 'trigger'
                                    ? `${ext.rule || ext.description || ''}${ext.lastRun ? ` · ${ext.lastRun}` : ''}`
                                    : ext.description || ext.kind}
                                </div>
                              </div>
                            </div>

                            <Switch
                              checked={ext.enabled !== false}
                              onCheckedChange={(checked) => onToggleExtension(ext.id, checked)}
                              aria-label={ext.name || ext.id}
                            />
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              )
            })()}

            {tab === 'runtime' && (() => {
              const surfaces = runtime?.surfaces ?? []
              const workers = runtime?.workers ?? []
              return (
                <div className="space-y-3.5">
                  {surfaces.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="px-1 text-[11px] font-medium text-[var(--text-secondary)]">
                        已连接表面
                      </div>
                      <div className="space-y-1.5">
                        {surfaces.map((s) => {
                          const SurfaceIcon =
                            s.kind === 'im' ? MessageSquare : s.kind === 'web' ? Globe : Monitor
                          return (
                            <div
                              key={s.id}
                              className="list-row-surface rounded-[12px] px-2.5 py-2 flex items-center justify-between gap-2"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <SurfaceIcon className="h-3.5 w-3.5 text-[var(--accent-primary)] shrink-0" />
                                <span className="text-[12px] font-medium text-[var(--text-primary)] truncate">
                                  {s.name || s.id}
                                </span>
                                {s.current && (
                                  <span className="text-[10px] text-[var(--accent-primary)] shrink-0">
                                    当前
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] shrink-0">
                                {s.detail && <span className="truncate max-w-[110px]">{s.detail}</span>}
                                <span
                                  className={cn(
                                    'h-1.5 w-1.5 rounded-full',
                                    s.status === 'online'
                                      ? 'bg-[var(--status-success)]'
                                      : s.status === 'idle'
                                        ? 'bg-[var(--status-warning)]'
                                        : 'bg-[var(--text-muted)]',
                                  )}
                                />
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <div className="px-1 text-[11px] font-medium text-[var(--text-secondary)]">
                      Workers 配置
                    </div>
                    {workers.length === 0 ? (
                      <div className="list-row-surface rounded-[12px] px-3 py-2.5 flex items-center gap-2 text-[12px] text-[var(--text-secondary)]">
                        <Cpu className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
                        <span>暂无已配置 Worker</span>
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {workers.map((w) => {
                          const highlighted = highlightedItemId === w.id
                          return (
                            <div
                              key={w.id}
                              className={cn(
                                'list-row-surface rounded-[12px] p-2.5 flex items-center justify-between gap-2 transition-all',
                                highlighted && 'ring-1 ring-[var(--accent-primary)] bg-[var(--bg-pill)]',
                              )}
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <span className="h-7 w-7 rounded-[9px] bg-[var(--bg-surface-solid)] border border-[var(--border-hairline)] flex items-center justify-center shrink-0 text-[var(--accent-primary)]">
                                  <Cpu className="h-3.5 w-3.5" />
                                </span>
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <span
                                      className={cn(
                                        'h-1.5 w-1.5 rounded-full shrink-0',
                                        !w.enabled || w.status === 'offline'
                                          ? 'bg-[var(--text-muted)]'
                                          : w.status === 'busy'
                                            ? 'bg-[var(--accent-primary)]'
                                            : 'bg-[var(--status-success)]',
                                      )}
                                    />
                                    <span className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                                      {w.name}
                                    </span>
                                  </div>
                                  <div className="text-[11px] text-[var(--text-secondary)] truncate">
                                    {w.currentTask || w.kind}
                                  </div>
                                </div>
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => onSetDefaultWorker(w.id, w.name)}
                                  title={w.isDefault ? '当前默认 Worker' : '设为默认优先'}
                                  className={cn(
                                    'p-1 rounded-full cursor-pointer transition-colors',
                                    w.isDefault
                                      ? 'text-[var(--accent-primary)]'
                                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                                  )}
                                >
                                  <Star className={cn('h-3.5 w-3.5', w.isDefault && 'fill-current')} />
                                </button>
                                <Switch
                                  checked={w.enabled}
                                  onCheckedChange={(checked) => onToggleWorker(w.id, checked)}
                                  aria-label={w.name}
                                />
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    {[
                      ['Outbox', runtime?.outboxSeq ?? 0],
                      ['待发', runtime?.heldRemaining ?? 0],
                      ['通道', runtime?.channels?.length ?? 0],
                    ].map(([label, val]) => (
                      <div
                        key={String(label)}
                        className="list-row-surface rounded-[12px] p-2.5 text-center"
                      >
                        <div className="text-[11px] text-[var(--text-secondary)]">{label}</div>
                        <div className="mt-0.5 text-[16px] font-semibold font-mono text-[var(--text-primary)]">
                          {val}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )
            })()}
          </>
        )}
      </div>
    </div>
  )
}
