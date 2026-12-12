import * as React from 'react'
import { createPortal } from 'react-dom'
import { Activity, CheckCircle2, Cpu, Repeat, Square, XCircle } from 'lucide-react'
import { MarkdownText } from '@/components/chat/MarkdownText'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/overlay-scrollbar'
import { StatusBanner } from '@/components/ui/status-banner'
import { feedLocale, feedMessages } from '@/components/feed/feed-text'
import { formatElapsed, formatShortTime } from '@/lib/format-time'
import {
  cancelWorker,
  fetchAgentDetail,
  fetchAgents,
  type AgentDetail,
  type AgentItem,
} from '@/lib/gateway'
import { humanizeError } from '@/lib/humanize-error'
import { fetchMatters } from '@/lib/matters-api'
import { cn } from '@/lib/utils'

interface ActivityRecord {
  id: string
  kind: 'worker' | 'matter' | 'system'
  title: string
  summary: string
  tag: string
  status: 'running' | 'done' | 'failed' | 'interrupted'
  at: string
  createdAt?: string
  agentId?: string
  workerKey?: string
  matterId?: string
}

function cleanActivityTitle(raw: string, fallback: string): string {
  const firstLine = String(raw || '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find(Boolean) || ''
  const stripped = firstLine
    .replace(/^(?:任务|Task)\s*[:：]\s*/i, '')
    .replace(/\s*(?:要求|Requirements?)\s*[:：][\s\S]*$/i, '')
    .trim()
  return stripped || fallback
}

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

function mapAgentStatus(status: AgentItem['status']): ActivityRecord['status'] {
  if (status === 'running') return 'running'
  if (status === 'failed') return 'failed'
  if (status === 'interrupted') return 'interrupted'
  return 'done'
}

export function ActivityTimeline({
  connected,
  refreshTick = 0,
  onOpenMatter,
  onToast,
}: {
  connected: boolean
  refreshTick?: number
  onOpenMatter?: (id: string) => void
  onToast?: (msg: string) => void
}) {
  const locale = feedLocale()
  const t = feedMessages[locale]

  const [items, setItems] = React.useState<ActivityRecord[]>([])
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState('')
  const [selectedAgentId, setSelectedAgentId] = React.useState<string | null>(null)
  const [detail, setDetail] = React.useState<AgentDetail | null>(null)
  const [detailLoading, setDetailLoading] = React.useState(false)
  const backdropDownRef = React.useRef(false)

  const load = React.useCallback(async () => {
    try {
      setError('')
      const [agentsRes, mattersRes] = await Promise.all([
        fetchAgents().catch(() => ({ ok: false, agents: [] as AgentItem[] })),
        fetchMatters().catch(() => ({ ok: false, version: 2, matters: [] })),
      ])

      const records: ActivityRecord[] = []

      for (const a of agentsRes.agents || []) {
        if (a.kind === 'worker') {
          const at = a.lastActiveAt || a.createdAt || ''
          if (!at) continue
          const elapsed = formatElapsed(a.createdAt, a.status === 'running' ? null : a.lastActiveAt)
          records.push({
            id: `wrk:${a.id}`,
            kind: 'worker',
            title: cleanActivityTitle(a.title || '', a.typeName || t.activityKindWorker),
            summary: [a.typeName, elapsed].filter(Boolean).join(' · '),
            tag: a.typeName || t.activityKindWorker,
            status: mapAgentStatus(a.status),
            at,
            createdAt: a.createdAt || undefined,
            agentId: a.id,
            workerKey: a.key || a.id.replace(/^worker:/, ''),
          })
        } else if (a.kind === 'system' && a.lastActiveAt) {
          records.push({
            id: `sys:${a.id}:${a.lastActiveAt}`,
            kind: 'system',
            title: a.title,
            summary: a.status === 'failed' ? t.activityFailed : t.activityDone,
            tag: t.activityKindSystem,
            status: mapAgentStatus(a.status),
            at: a.lastActiveAt,
            agentId: a.id,
          })
        }
      }

      for (const m of mattersRes.matters || []) {
        if (m.delivery?.summary && m.delivery.at) {
          records.push({
            id: `mt:${m.id}:delivery:${m.delivery.at}`,
            kind: 'matter',
            title: m.title,
            summary: m.delivery.summary,
            tag: t.activityKindMatter,
            status: 'done',
            at: m.delivery.at,
            matterId: m.id,
          })
        }
        for (const step of m.checklist || []) {
          if (step.delivery?.summary && step.delivery.at) {
            records.push({
              id: `mt:${m.id}:step:${step.id}:${step.delivery.at}`,
              kind: 'matter',
              title: `${m.title} · ${step.title}`,
              summary: step.delivery.summary,
              tag: t.activityKindMatter,
              status: 'done',
              at: step.delivery.at,
              matterId: m.id,
            })
          }
        }
      }

      // Running items first, then reverse chronological by timestamp
      records.sort((a, b) => {
        if (a.status === 'running' && b.status !== 'running') return -1
        if (b.status === 'running' && a.status !== 'running') return 1
        return Date.parse(b.at) - Date.parse(a.at)
      })

      setItems(records.slice(0, 80))
    } catch (err) {
      setError(humanizeError(err, locale))
    } finally {
      setLoading(false)
    }
  }, [locale, t.activityDone, t.activityFailed, t.activityKindMatter, t.activityKindSystem, t.activityKindWorker])

  React.useEffect(() => {
    if (!connected) return
    void load()
  }, [connected, refreshTick, load])

  React.useEffect(() => {
    if (!selectedAgentId || !connected) {
      setDetail(null)
      return
    }
    const controller = new AbortController()
    setDetailLoading(true)
    void fetchAgentDetail(selectedAgentId, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setDetail(res)
      })
      .catch(() => {
        if (!controller.signal.aborted) setDetail(null)
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailLoading(false)
      })
    return () => controller.abort()
  }, [connected, selectedAgentId])

  React.useEffect(() => {
    if (!selectedAgentId) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedAgentId(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selectedAgentId])

  const handleStopWorker = async (workerKey: string) => {
    try {
      await cancelWorker(workerKey)
      onToast?.(t.workerStopped)
      await load()
      if (selectedAgentId) {
        const refreshed = await fetchAgentDetail(selectedAgentId).catch(() => null)
        if (refreshed) setDetail(refreshed)
      }
    } catch (err) {
      onToast?.(humanizeError(err, locale))
    }
  }

  return (
    <>
      {error && <div className="mb-4"><StatusBanner message={error} /></div>}

      {loading ? (
        <div role="status" className="py-12 text-center text-[13px] text-[var(--text-secondary)]">
          {t.activityLoading}
        </div>
      ) : items.length === 0 ? (
        <div className="py-16 text-center">
          <Activity className="h-5 w-5 mx-auto mb-2.5 text-[var(--text-muted)]" />
          <p className="text-[14px] font-medium text-[var(--text-primary)]">{t.activityEmpty}</p>
          <p className="mt-1 text-[12.5px] text-[var(--text-muted)]">{t.activityEmptyHint}</p>
        </div>
      ) : (
        <div className="divide-y divide-[var(--border-hairline)]">
          {items.map((item) => {
            const clickable = Boolean(item.agentId || (item.matterId && onOpenMatter))
            return (
              <div
                key={item.id}
                onClick={() => {
                  if (item.agentId) setSelectedAgentId(item.agentId)
                  else if (item.matterId && onOpenMatter) onOpenMatter(item.matterId)
                }}
                className={cn(
                  'py-3.5 flex items-start gap-3 transition-colors',
                  clickable && 'w-[calc(100%+24px)] -mx-3 px-3 rounded-[10px] hover:bg-[var(--bg-surface-hover)] cursor-pointer',
                )}
              >
                <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--bg-pill)] text-[var(--text-secondary)]">
                  {item.kind === 'worker' ? (
                    <Cpu className="h-3.5 w-3.5" />
                  ) : item.kind === 'matter' ? (
                    <Repeat className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                  ) : (
                    <Activity className="h-3.5 w-3.5" />
                  )}
                </span>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-[13.5px] font-medium text-[var(--text-primary)] truncate">
                        {item.title}
                      </span>
                      <span className="shrink-0 rounded bg-[var(--bg-pill)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-muted)]">
                        {item.tag}
                      </span>
                      {item.status === 'running' && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent-primary)]">
                          <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-primary)] animate-pulse" />
                          <span>{t.activityRunning}</span>
                        </span>
                      )}
                      {item.status === 'failed' && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--status-danger)]">
                          <XCircle className="h-3 w-3" />
                          <span>{t.activityFailed}</span>
                        </span>
                      )}
                      {item.status === 'interrupted' && (
                        <span className="text-[11px] text-[var(--text-muted)]">{t.activityInterrupted}</span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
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
                      <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
                        {formatActivityAgo(item.at, locale, t)}
                      </span>
                    </div>
                  </div>

                  {item.summary && (
                    <p className="mt-1 text-[13px] leading-relaxed text-[var(--text-secondary)] line-clamp-2">
                      {item.summary}
                    </p>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* Centered OS 26 Sheet rendered via Portal so backdrop covers full viewport */}
      {selectedAgentId && typeof document !== 'undefined' && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label={cleanActivityTitle(detail?.agent.title || '', t.tabActivity)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--sheet-backdrop)] backdrop-blur-[3px] p-6 animate-backdrop-in"
          onMouseDown={(e) => { backdropDownRef.current = e.target === e.currentTarget }}
          onMouseUp={(e) => {
            if (backdropDownRef.current && e.target === e.currentTarget) setSelectedAgentId(null)
            backdropDownRef.current = false
          }}
        >
          <div className="liquid-glass-sheet w-full max-w-[640px] max-h-[78vh] flex flex-col overflow-hidden animate-sheet-in">
            <div className="px-6 pt-5 pb-3 border-b border-[var(--border-hairline)] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[15px] font-semibold text-[var(--text-primary)] truncate">
                  {cleanActivityTitle(detail?.agent.title || '', t.tabActivity)}
                </div>
                {detail?.agent.typeName && (
                  <div className="mt-0.5 text-[12px] text-[var(--text-muted)]">{detail.agent.typeName}</div>
                )}
              </div>
              {detail?.agent.kind === 'worker' && detail.agent.status === 'running' && (
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => void handleStopWorker(detail.agent.key || detail.agent.id.replace(/^worker:/, ''))}
                >
                  <Square className="h-3 w-3" />
                  <span>{t.stopWorker}</span>
                </Button>
              )}
            </div>

            <ScrollArea viewportClassName="px-6 py-4 space-y-5">
              {detailLoading ? (
                <div className="py-10 text-center text-[13px] text-[var(--text-secondary)]">{t.activityLoading}</div>
              ) : detail?.worker ? (
                <>
                  {detail.worker.prompt && (
                    <section>
                      <div className="mb-1.5 text-[12px] font-medium text-[var(--text-muted)]">{t.workerDetailTask}</div>
                      <div className="text-[13.5px] leading-relaxed text-[var(--text-primary)]">
                        <MarkdownText text={detail.worker.prompt} />
                      </div>
                    </section>
                  )}
                  {detail.worker.result && (
                    <section>
                      <div className="mb-1.5 text-[12px] font-medium text-[var(--text-muted)]">{t.workerDetailResult}</div>
                      <div className="text-[13.5px] leading-relaxed text-[var(--text-primary)]">
                        <MarkdownText text={detail.worker.result} />
                      </div>
                    </section>
                  )}
                  {detail.worker.transcript && detail.worker.transcript.length > 0 && (
                    <section>
                      <div className="mb-2 text-[12px] font-medium text-[var(--text-muted)]">{t.workerDetailProcess}</div>
                      <div className="space-y-2 text-[12.5px]">
                        {detail.worker.transcript.slice(-20).map((step, i) => (
                          <div key={i} className="flex items-start gap-2 text-[var(--text-secondary)]">
                            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                            <span className="min-w-0 flex-1 break-words">
                              {step.kind === 'tool' ? step.name : step.text}
                            </span>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}
                </>
              ) : detail?.runs && detail.runs.length > 0 ? (
                <div className="divide-y divide-[var(--border-hairline)]">
                  {detail.runs.slice(0, 15).map((run, idx) => (
                    <div key={`${run.startedAt}-${idx}`} className="py-2.5 text-[13px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-[var(--text-primary)]">{run.trigger || run.key}</span>
                        <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
                          {formatShortTime(run.startedAt, locale)}
                        </span>
                      </div>
                      {run.error && (
                        <div className="mt-1 text-[12px] text-[var(--status-danger)]">{run.error}</div>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="py-8 text-center text-[13px] text-[var(--text-muted)]">{t.activityEmpty}</div>
              )}
            </ScrollArea>
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}
