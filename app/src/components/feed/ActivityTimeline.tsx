import * as React from 'react'
import { Pulse as Activity, Cpu, Square, Target, XCircle } from '@phosphor-icons/react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { listRowClassName } from '@/components/ui/list-row'
import { UI_ROW_META, UI_ROW_SUBTITLE, UI_ROW_TITLE } from '@/components/ui/typography'
import { ViewStateGate } from '@/components/ui/view-state'
import { ActivityPreviewModal } from '@/components/feed/ActivityPreviewModal'
import { feedLocale, feedMessages } from '@/components/feed/feed-text'
import { formatShortTime } from '@/lib/format-time'
import { cancelWorker } from '@/lib/gateway'
import { humanizeError } from '@/lib/humanize-error'
import { loadActivityRecords, type ActivityRecord } from '@/shared/activity'

function formatActivityAgo(iso: string, locale: string, t: (typeof feedMessages)['zh']): string {
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return formatShortTime(iso, locale)
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diffSec < 60) return t.justNow
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return t.minutesAgo(String(diffMin))
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return t.hoursAgo(String(diffHour))
  const diffDay = Math.floor(diffHour / 24)
  if (diffDay < 14) return t.daysAgo(String(diffDay))
  return formatShortTime(iso, locale)
}

export function ActivityTimeline({
  connected,
  refreshTick = 0,
  focusActivity,
  onOpenMatter,
  onOpenAgent,
  onToast,
}: {
  connected: boolean
  refreshTick?: number
  focusActivity?: { id: string; nonce: number } | null
  onOpenMatter?: (id: string) => void
  onOpenAgent?: (agentId: string) => void
  onToast?: (msg: string) => void
}) {
  const locale = feedLocale()
  const t = feedMessages[locale]

  const [items, setItems] = React.useState<ActivityRecord[]>([])
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState('')
  const [pulsingId, setPulsingId] = React.useState<string | null>(null)
  const [previewActivity, setPreviewActivity] = React.useState<ActivityRecord | null>(null)
  const handledFocusNonceRef = React.useRef<number | null>(null)

  const load = React.useCallback(async () => {
    try {
      setError('')
      const records = await loadActivityRecords(
        {
          workerFallback: t.activityKindWorker,
          done: '',
          failed: t.activityFailed,
        },
        { limit: 80 },
      )
      setItems(records)
    } catch (err) {
      setError(humanizeError(err, locale))
    } finally {
      setLoading(false)
    }
  }, [locale, t.activityFailed, t.activityKindWorker])

  React.useEffect(() => {
    if (!connected) return
    void load()
  }, [connected, refreshTick, load])

  React.useEffect(() => {
    if (!focusActivity?.id || loading || handledFocusNonceRef.current === focusActivity.nonce) return
    const exists = items.some((it) => it.id === focusActivity.id)
    if (!exists) return
    handledFocusNonceRef.current = focusActivity.nonce
    setPulsingId(focusActivity.id)
    const raf = window.requestAnimationFrame(() => {
      document
        .querySelector(`[data-activity-id="${CSS.escape(focusActivity.id)}"]`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })
    const timer = window.setTimeout(() => setPulsingId(null), 1400)
    return () => {
      window.cancelAnimationFrame(raf)
      window.clearTimeout(timer)
    }
  }, [focusActivity, items, loading])

  const handleStopWorker = async (workerKey: string) => {
    try {
      await cancelWorker(workerKey)
      onToast?.(t.workerStopped)
      await load()
    } catch (err) {
      onToast?.(humanizeError(err, locale))
    }
  }

  return (
    <ViewStateGate
      connected={connected}
      loading={loading}
      error={error}
      empty={items.length === 0}
      onRetry={() => void load()}
      loadingLabel={t.activityLoading}
      emptyIcon={<Activity className="h-8 w-8" />}
      emptyTitle={t.activityEmpty}
      emptyDescription={t.activityEmptyHint}
    >
      <div className="space-y-0.5">
        {items.map((item) => (
            <div
              key={item.id}
              data-activity-id={item.id}
              onClick={() => setPreviewActivity(item)}
              className={listRowClassName({
                selected: pulsingId === item.id,
                interactive: true,
                className: cn('group/act flex flex-col py-2.5', pulsingId === item.id && 'animate-card-pulse'),
              })}
            >
              <div className="flex items-center gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--bg-pill)] text-[var(--text-secondary)]">
                  {item.kind === 'worker' ? (
                    <Cpu className="h-3.5 w-3.5" />
                  ) : item.kind === 'matter' ? (
                    <Target className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                  ) : (
                    <Activity className="h-3.5 w-3.5" />
                  )}
                </span>

                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <span className={cn(UI_ROW_TITLE, 'truncate')}>
                    {item.title}
                  </span>
                  {item.status === 'running' && (
                    <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-[var(--accent-primary)]">
                      <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-primary)] animate-pulse" />
                      <span>{t.activityRunning}</span>
                    </span>
                  )}
                  {item.status === 'failed' && (
                    <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-[var(--status-danger)]">
                      <XCircle className="h-3 w-3" />
                      <span>{t.activityFailed}</span>
                    </span>
                  )}
                  {item.status === 'interrupted' && (
                    <span className="shrink-0 text-[11px] text-[var(--text-muted)]">{t.activityInterrupted}</span>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {item.status === 'running' && item.workerKey && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={(e) => {
                        e.stopPropagation()
                        void handleStopWorker(item.workerKey!)
                      }}
                    >
                      <Square className="h-3 w-3" />
                      <span>{t.stopWorker}</span>
                    </Button>
                  )}
                  <span className={cn(UI_ROW_META, 'tabular-nums')}>
                    {formatActivityAgo(item.at, locale, t)}
                  </span>
                </div>
              </div>

              {item.summary && (
                <p
                  className={cn(
                    'mt-0.5 pl-9 line-clamp-2',
                    item.kind === 'worker' ? cn(UI_ROW_META, 'tabular-nums') : UI_ROW_SUBTITLE,
                  )}
                >
                  {item.summary}
                </p>
              )}
            </div>
        ))}
      </div>

      {previewActivity && (
        <ActivityPreviewModal
          activity={previewActivity}
          connected={connected}
          onOpenTarget={
            (previewActivity.agentId && onOpenAgent) || (previewActivity.matterId && onOpenMatter)
              ? (target) => {
                  if (target.agentId && onOpenAgent) onOpenAgent(target.agentId)
                  else if (target.matterId && onOpenMatter) onOpenMatter(target.matterId)
                }
              : undefined
          }
          onClose={() => setPreviewActivity(null)}
        />
      )}
    </ViewStateGate>
  )
}
