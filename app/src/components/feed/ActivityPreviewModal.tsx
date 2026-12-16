import * as React from 'react'
import whaleAvatarUrl from '@/assets/whale-avatar.png'
import { Pulse as Activity, CaretRight as ChevronRight, Check, Cpu, Target } from '@phosphor-icons/react'
import { fetchAgentDetail, type AgentDetail } from '@/lib/gateway'
import { fetchMatters, type Matter } from '@/lib/matters-api'
import { formatShortTime } from '@/lib/format-time'
import { Avatar } from '@/components/ui/avatar'
import { IconAction } from '@/components/ui/button'
import { ReadingModal } from '@/components/ui/reading-modal'
import { Tag } from '@/components/ui/tag'
import { MarkdownText } from '@/components/chat/MarkdownText'
import { cn } from '@/lib/utils'
import { feedLocale, feedMessages } from '@/components/feed/feed-text'
import type { ActivityRecord } from '@/shared/activity'

/**
 * Shared OS 26 Liquid Glass detail sheet (`md` 680×80vh) for any ActivityRecord
 * (Matter delivery or Worker run). Used identically by both the Chat right-hand
 * inspector (`AgentInfoPanel`) and the L1 Activity timeline (`ActivityTimeline`).
 */
export function ActivityPreviewModal({
  activity,
  connected = true,
  onOpenTarget,
  onClose,
}: {
  activity: ActivityRecord
  connected?: boolean
  onOpenTarget?: (activity: ActivityRecord) => void
  onClose: () => void
}) {
  const locale = feedLocale()
  const t = feedMessages[locale]
  const [agentDetail, setAgentDetail] = React.useState<AgentDetail | null>(null)
  const [matterDetail, setMatterDetail] = React.useState<Matter | null>(null)
  const [loading, setLoading] = React.useState(false)
  const [promptOpen, setPromptOpen] = React.useState(false)

  React.useEffect(() => {
    setAgentDetail(null)
    setMatterDetail(null)
    setPromptOpen(false)
    if (!connected) {
      setLoading(false)
      return
    }
    const controller = new AbortController()
    if (activity.agentId) {
      setLoading(true)
      void fetchAgentDetail(activity.agentId, controller.signal)
        .then((res) => { if (!controller.signal.aborted) setAgentDetail(res) })
        .catch(() => { if (!controller.signal.aborted) setAgentDetail(null) })
        .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    } else if (activity.matterId) {
      setLoading(true)
      void fetchMatters(controller.signal)
        .then((snap) => {
          if (controller.signal.aborted) return
          const hit = (snap.matters ?? []).find((m) => m.id === activity.matterId) ?? null
          setMatterDetail(hit)
        })
        .catch(() => { if (!controller.signal.aborted) setMatterDetail(null) })
        .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    } else {
      setLoading(false)
    }
    return () => controller.abort()
  }, [activity, connected])

  const icon = activity.kind === 'worker' ? (
    <Cpu className="h-4 w-4 text-[var(--text-secondary)] shrink-0" />
  ) : activity.kind === 'matter' ? (
    <Target className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
  ) : (
    <Activity className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
  )

  const statusTag = activity.status === 'running'
    ? { label: t.activityRunning, tone: 'accent' as const }
    : activity.status === 'failed'
      ? { label: t.activityFailed, tone: 'danger' as const }
      : activity.status === 'interrupted'
        ? { label: t.activityInterrupted, tone: 'neutral' as const }
        : activity.kind === 'worker'
          ? { label: t.activityDone, tone: 'neutral' as const }
          : null

  const worker = agentDetail?.worker
  const hasWorkerResult = Boolean(worker?.result?.trim())
  const hasWorkerPrompt = Boolean(worker?.prompt?.trim())
  const showPromptExpanded = promptOpen || !hasWorkerResult

  return (
    <ReadingModal
      size="md"
      title={activity.title}
      subtitle={activity.at ? formatShortTime(activity.at, locale) : undefined}
      icon={icon}
      loading={loading}
      loadingText={t.activityLoading}
      emptyText={t.empty}
      body={
        matterDetail ? (
          <div className="space-y-5 px-2">
            {(matterDetail.when || matterDetail.deadline || (matterDetail.areas?.length ?? 0) > 0) && (
              <div className="flex flex-wrap items-center gap-1.5">
                {matterDetail.when && <Tag tone="accent">{matterDetail.when}</Tag>}
                {matterDetail.deadline && <Tag tone="warning">{matterDetail.deadline}</Tag>}
                {(matterDetail.areas ?? []).map((a) => (
                  <Tag key={a} tagKey={a}>{a}</Tag>
                ))}
              </div>
            )}
            {matterDetail.notes && (
              <div className="text-[14px] leading-[1.72] text-[var(--text-primary)]">
                <MarkdownText text={matterDetail.notes} />
              </div>
            )}
            {(matterDetail.checklist?.length ?? 0) > 0 && (
              <div className="space-y-2">
                {matterDetail.checklist.map((step) => (
                  <div key={step.id} className="flex items-start gap-2.5 text-[13px] leading-relaxed">
                    <span
                      aria-hidden="true"
                      className={cn(
                        'mt-1 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border-[1.25px]',
                        step.done
                          ? 'border-[var(--status-success)] bg-[var(--status-success-soft)] text-[var(--status-success)]'
                          : 'border-[var(--border-strong)]',
                      )}
                    >
                      {step.done && <Check className="h-2.5 w-2.5" weight="bold" />}
                    </span>
                    <span className={step.done ? 'text-[var(--text-muted)] line-through' : 'text-[var(--text-primary)]'}>
                      {step.title}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {(matterDetail.delivery?.summary || activity.summary) && (
              <div className="flex items-start gap-2.5 border-t border-[var(--border-hairline)] pt-4 text-[14px] leading-[1.72] text-[var(--text-primary)]">
                <Avatar src={whaleAvatarUrl} size="xs" className="mt-1" />
                <div className="min-w-0 flex-1">
                  <MarkdownText text={matterDetail.delivery?.summary || activity.summary || ''} />
                </div>
              </div>
            )}
          </div>
        ) : worker ? (
          <div className="space-y-5 px-2">
            {/* 元数据区：仅放状态标签，与正文内容严格分离 */}
            {statusTag && (
              <div className="flex flex-wrap items-center gap-2">
                <Tag tone={statusTag.tone}>{statusTag.label}</Tag>
              </div>
            )}

            {/* 主内容区：结果优先，独立留白与舒适行距 */}
            {hasWorkerResult && (
              <section className="space-y-2">
                {hasWorkerPrompt && (
                  <div className="text-[12px] font-medium text-[var(--text-muted)]">{t.workerDetailResult}</div>
                )}
                <div className="text-[14px] leading-[1.72] text-[var(--text-primary)]">
                  <MarkdownText text={worker.result} />
                </div>
              </section>
            )}

            {/* 任务指令区：与结果分区隔离；有结果时默认折叠，进行中/无结果时自动展开 */}
            {hasWorkerPrompt && (
              <section className={cn(hasWorkerResult && 'border-t border-[var(--border-hairline)] pt-4')}>
                {hasWorkerResult ? (
                  <button
                    type="button"
                    onClick={() => setPromptOpen((v) => !v)}
                    aria-expanded={showPromptExpanded}
                    className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-muted)] transition-colors duration-150 hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <ChevronRight
                      aria-hidden="true"
                      className={cn('h-3.5 w-3.5 transition-transform duration-150', showPromptExpanded && 'rotate-90')}
                    />
                    <span>{t.workerDetailTask}</span>
                  </button>
                ) : (
                  <div className="mb-2 text-[12px] font-medium text-[var(--text-muted)]">{t.workerDetailTask}</div>
                )}
                {showPromptExpanded && (
                  <div className="mt-2.5 rounded-[10px] bg-[var(--bg-panel)] px-4 py-3 text-[13px] leading-[1.68] text-[var(--text-secondary)]">
                    <MarkdownText text={worker.prompt} />
                  </div>
                )}
              </section>
            )}
          </div>
        ) : activity.summary ? (
          <div className="px-2 text-[14px] leading-[1.72] text-[var(--text-primary)]">
            <MarkdownText text={activity.summary} />
          </div>
        ) : undefined
      }
      actions={
        onOpenTarget ? (
          <IconAction
            size="md"
            label={t.openInView}
            onClick={() => {
              onClose()
              onOpenTarget(activity)
            }}
          >
            <ChevronRight className="h-4 w-4" />
          </IconAction>
        ) : undefined
      }
      onClose={onClose}
    />
  )
}
