import * as React from 'react'
import { createPortal } from 'react-dom'
import whaleAvatarUrl from '@/assets/whale-avatar.png'
import { Pulse as Activity, ArrowRight, BookOpen, Check, Cpu, FileText, Image as ImageIcon, PencilSimple as Pencil, Quotes as Quote, FloppyDisk as Save, Target, X } from '@phosphor-icons/react'
import {
  fetchAgentDetail,
  fetchPersonaFiles,
  libraryThumb,
  savePersonaFile,
  type AgentDetail,
  type GatewayStatusSnapshot,
  type PersonaFileName,
  type PersonaFilesSnapshot,
} from '@/lib/gateway'
import { fetchMatters, type Matter } from '@/lib/matters-api'
import { loadActivityRecords, type ActivityRecord } from '@/shared/activity'
import { Avatar } from '@/components/ui/avatar'
import { StatusDot } from '@/components/ui/status-dot'
import { Button, IconAction } from '@/components/ui/button'
import { Tag } from '@/components/ui/tag'
import { ListRow } from '@/components/ui/list-row'
import { ScrollArea } from '@/components/ui/overlay-scrollbar'
import { ContextMenu, PopoverMenuItem } from '@/components/ui/popover-menu'
import { ReadingModal } from '@/components/ui/reading-modal'
import { SectionHeader } from '@/components/ui/section-header'
import { ContentUnavailable } from '@/components/ui/content-unavailable'
import { TopSegmentedTabs } from '@/components/ui/view-top-bar'
import { MarkdownText } from '@/components/chat/MarkdownText'
import { humanizeError } from '@/lib/humanize-error'
import { agentLocale, agentMessages } from './agent-text'

export interface RecentArtifactItem {
  source: string
  id: string
  name: string
  kind: 'file' | 'image'
}

const inspectorThumbCache = new Map<string, string>()

function RecentImageThumb({
  item,
  onClick,
  onContextMenu,
}: {
  item: RecentArtifactItem
  onClick: () => void
  onContextMenu: (e: React.MouseEvent) => void
}) {
  const key = `${item.source}:${item.id}`
  const [url, setUrl] = React.useState<string | null>(() => inspectorThumbCache.get(key) ?? null)
  React.useEffect(() => {
    if (inspectorThumbCache.has(key)) {
      setUrl(inspectorThumbCache.get(key) ?? null)
      return
    }
    let cancelled = false
    void libraryThumb(item.source, item.id)
      .then((u) => {
        if (!u) return
        inspectorThumbCache.set(key, u)
        if (!cancelled) setUrl(u)
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [key, item.source, item.id])

  return (
    <button
      type="button"
      aria-label={item.name}
      data-tooltip={item.name}
      onClick={onClick}
      onContextMenu={onContextMenu}
      className="group relative aspect-square w-full overflow-hidden rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] cursor-pointer transition-opacity hover:opacity-90 focus:outline-none"
    >
      {url ? (
        <img src={url} alt={item.name} className="h-full w-full object-cover" />
      ) : (
        <span className="flex h-full w-full items-center justify-center text-[var(--text-muted)]">
          <ImageIcon className="h-4 w-4" />
        </span>
      )}
    </button>
  )
}

interface AgentInfoPanelProps {
  personaName: string
  connected: boolean
  dnd?: boolean
  onToggleDnd?: () => void
  onClose: () => void
  workers: GatewayStatusSnapshot['workers']
  recentFiles?: RecentArtifactItem[]
  onOpenFile?: (selection: { source: string; id: string }) => void
  onQuoteFile?: (item: RecentArtifactItem) => void
  onOpenFiles?: () => void
  onOpenActivity?: (activityId?: string) => void
  onOpenMatter?: (id: string) => void
  refreshTick?: number
  onToast?: (label: string) => void
}

const PERSONA_TABS: Array<{ value: PersonaFileName; label: 'tabIdentity' | 'tabValues' | 'tabSoul'; field: 'identity' | 'values' | 'soul' }> = [
  { value: 'IDENTITY.md', label: 'tabIdentity', field: 'identity' },
  { value: 'VALUES.md', label: 'tabValues', field: 'values' },
  { value: 'SOUL.md', label: 'tabSoul', field: 'soul' },
]

function formatRelativeTime(at: number, now = Date.now()): string {
  const minutes = Math.floor((now - at) / 60_000)
  const words = agentMessages[agentLocale()]
  if (minutes < 1) return words.justNow
  if (minutes < 60) return words.minutesAgo(minutes)
  if (minutes < 24 * 60) return words.hoursAgo(Math.floor(minutes / 60))
  const d = new Date(at)
  return words.monthDay(d.getMonth() + 1, d.getDate())
}

function personaContentFor(snap: PersonaFilesSnapshot | null, tab: PersonaFileName): string {
  if (!snap) return ''
  const entry = PERSONA_TABS.find((t) => t.value === tab)
  return entry ? (snap[entry.field] ?? '') : ''
}

interface DocEditorState {
  mode: 'persona'
  path: string
  personaTab?: PersonaFileName
  title: string
  original: string
  draft: string
  editing: boolean
  loading: boolean
  saving: boolean
  error: string | null
  confirmDiscard: boolean
}

export function AgentInfoPanel({
  personaName,
  connected,
  onClose,
  workers,
  recentFiles = [],
  onOpenFile,
  onQuoteFile,
  onOpenFiles,
  onOpenActivity,
  onOpenMatter,
  refreshTick = 0,
  onToast,
}: AgentInfoPanelProps) {
  const words = agentMessages[agentLocale()]
  const [activities, setActivities] = React.useState<ActivityRecord[]>([])
  const [activityLoaded, setActivityLoaded] = React.useState(false)
  const [activityError, setActivityError] = React.useState<string | null>(null)
  const [persona, setPersona] = React.useState<PersonaFilesSnapshot | null>(null)
  const [reloadTick, setReloadTick] = React.useState(0)
  const [editor, setEditor] = React.useState<DocEditorState | null>(null)
  const [fileCtxMenu, setFileCtxMenu] = React.useState<{ x: number; y: number; item: RecentArtifactItem } | null>(null)
  const [previewActivity, setPreviewActivity] = React.useState<ActivityRecord | null>(null)
  const [activityDetail, setActivityDetail] = React.useState<AgentDetail | null>(null)
  const [matterDetail, setMatterDetail] = React.useState<Matter | null>(null)
  const [activityDetailLoading, setActivityDetailLoading] = React.useState(false)

  React.useEffect(() => {
    if (!previewActivity || !connected) {
      setActivityDetail(null)
      setMatterDetail(null)
      setActivityDetailLoading(false)
      return
    }
    const controller = new AbortController()
    setActivityDetail(null)
    setMatterDetail(null)

    if (previewActivity.agentId) {
      setActivityDetailLoading(true)
      void fetchAgentDetail(previewActivity.agentId, controller.signal)
        .then((res) => { if (!controller.signal.aborted) setActivityDetail(res) })
        .catch(() => { if (!controller.signal.aborted) setActivityDetail(null) })
        .finally(() => { if (!controller.signal.aborted) setActivityDetailLoading(false) })
    } else if (previewActivity.matterId) {
      setActivityDetailLoading(true)
      void fetchMatters(controller.signal)
        .then((snap) => {
          if (controller.signal.aborted) return
          const hit = (snap.matters ?? []).find((m) => m.id === previewActivity.matterId) ?? null
          setMatterDetail(hit)
        })
        .catch(() => { if (!controller.signal.aborted) setMatterDetail(null) })
        .finally(() => { if (!controller.signal.aborted) setActivityDetailLoading(false) })
    } else {
      setActivityDetailLoading(false)
    }

    return () => controller.abort()
  }, [connected, previewActivity])

  const workerStatusKey = React.useMemo(
    () => (workers ?? []).map((w) => `${w.name}:${w.status}`).join(','),
    [workers],
  )

  React.useEffect(() => {
    if (!connected) return
    const controller = new AbortController()
    void Promise.all([
      loadActivityRecords(
        {
          workerFallback: words.activityWorker,
          done: words.activityDone,
          failed: words.activityFailed,
        },
        { limit: 5, signal: controller.signal },
      ).then((rows) => {
        if (!controller.signal.aborted) {
          setActivities(rows)
          setActivityError(null)
          setActivityLoaded(true)
        }
      }).catch((err) => {
        if (controller.signal.aborted) return
        console.debug('activity snapshot fetch failed', err)
        setActivityError(humanizeError(err))
        setActivityLoaded(true)
      }),
      fetchPersonaFiles(controller.signal).then((snap) => {
        if (!controller.signal.aborted) setPersona(snap)
      }).catch(() => {
        // Persona snapshot is best-effort.
      }),
    ])
    return () => controller.abort()
  }, [connected, refreshTick, reloadTick, workerStatusKey, words.activityWorker, words.activityDone, words.activityFailed])

  const openPersonaDoc = async (tab: PersonaFileName = 'IDENTITY.md') => {
    const existing = persona
    if (existing) {
      const text = personaContentFor(existing, tab)
      setEditor({
        mode: 'persona',
        path: tab,
        personaTab: tab,
        title: words.personaTab(tab),
        original: text,
        draft: text,
        editing: false,
        loading: false,
        saving: false,
        error: null,
        confirmDiscard: false,
      })
      return
    }
    setEditor({
      mode: 'persona',
      path: tab,
      personaTab: tab,
      title: words.personaTab(tab),
      original: '',
      draft: '',
      editing: false,
      loading: true,
      saving: false,
      error: null,
      confirmDiscard: false,
    })
    try {
      const snap = await fetchPersonaFiles()
      setPersona(snap)
      const text = personaContentFor(snap, tab)
      setEditor((cur) => (cur && cur.mode === 'persona'
        ? { ...cur, original: text, draft: text, loading: false, error: null }
        : cur))
    } catch (err) {
      console.debug('persona files fetch failed', err)
      setEditor((cur) => (cur && cur.mode === 'persona'
        ? { ...cur, loading: false, error: humanizeError(err) }
        : cur))
    }
  }

  const switchPersonaTab = (nextTab: PersonaFileName) => {
    if (!editor || editor.mode !== 'persona' || editor.personaTab === nextTab) return
    const text = personaContentFor(persona, nextTab)
    setEditor({
      ...editor,
      path: nextTab,
      personaTab: nextTab,
      title: words.personaTab(nextTab),
      original: text,
      draft: text,
      editing: false,
      confirmDiscard: false,
      error: null,
    })
  }

  const handleSaveEditor = React.useCallback(async () => {
    if (!editor || editor.saving) return
    setEditor((cur) => (cur ? { ...cur, saving: true, error: null } : cur))
    try {
      const targetFile: PersonaFileName = editor.personaTab || 'IDENTITY.md'
      const saved = await savePersonaFile(targetFile, editor.draft)
      const field = PERSONA_TABS.find((t) => t.value === targetFile)?.field ?? 'identity'
      setPersona((prev) => (prev ? { ...prev, [field]: saved.content } : prev))
      setEditor((cur) => (cur
        ? { ...cur, original: saved.content, draft: saved.content, saving: false, editing: false, confirmDiscard: false }
        : cur))
      setReloadTick((t) => t + 1)
      onToast?.(words.personaSaved)
    } catch (err) {
      console.debug('persona file save failed', err)
      setEditor((cur) => (cur
        ? { ...cur, saving: false, error: humanizeError(err) }
        : cur))
    }
  }, [editor, onToast])

  const requestCloseEditor = React.useCallback(() => {
    if (!editor) return
    if (editor.editing && editor.draft !== editor.original && !editor.confirmDiscard) {
      setEditor((cur) => (cur ? { ...cur, confirmDiscard: true } : cur))
      return
    }
    setEditor(null)
  }, [editor])

  React.useEffect(() => {
    if (!editor) return
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        if (editor.editing) {
          e.preventDefault()
          void handleSaveEditor()
        }
      } else if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        requestCloseEditor()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [editor, handleSaveEditor, requestCloseEditor])

  const editorBackdropDownRef = React.useRef(false)
  const isDirty = Boolean(editor && editor.editing && editor.draft !== editor.original)

  return (
    <>
      <aside className="flex-1 h-full flex flex-col overflow-hidden bg-[var(--bg-panel)]">
        <div
          data-tauri-drag-region="deep"
          className="h-[52px] shrink-0 px-4 flex items-center justify-between gap-2 select-none"
        >
          <div className="flex items-center gap-2 min-w-0">
            {!connected && <StatusDot tone="warning">{words.offline}</StatusDot>}
          </div>
          <div className="flex items-center gap-1">
            <Button
              variant="chrome"
              onClick={onClose}
              aria-label={words.collapse}
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>

        <div className="scroll-none flex-1 overflow-y-auto px-4 pb-5 pt-1 space-y-6">
          {activityError && activities.length === 0 && (
            <ContentUnavailable
              compact
              title={activityError}
              action={<Button size="sm" variant="secondary" onClick={() => setReloadTick((t) => t + 1)}>{words.retry}</Button>}
            />
          )}

          {/* 对象头（Hero）：居中头像，点击打开人设 */}
          <div className="flex flex-col items-center gap-2 pt-1 text-center">
            <button
              type="button"
              onClick={() => void openPersonaDoc('IDENTITY.md')}
              aria-label={words.personaEditor}
              data-tooltip={words.personaEditor}
              className="rounded-full shrink-0 cursor-pointer transition-shadow hover:ring-2 hover:ring-[var(--accent-primary)]/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
            >
              <Avatar src={whaleAvatarUrl} alt={personaName} size="lg" />
            </button>
            <div className="text-[14px] font-bold text-[var(--text-primary)] truncate max-w-full">
              {personaName}
            </div>
          </div>

          {/* 活动（运行中置顶 + 最近记录） */}
          <section aria-label={words.activity}>
            <SectionHeader
              title={words.activity}
              ariaLabel={words.openActivity}
              onClick={onOpenActivity ? () => onOpenActivity() : undefined}
            />
            {activities.length > 0 ? (
              <div className="space-y-0.5">
                {activities.map((item) => {
                  const ts = Date.parse(item.at)
                  const timeLabel = item.status === 'running'
                    ? ''
                    : Number.isFinite(ts)
                      ? formatRelativeTime(ts)
                      : ''
                  return (
                    <ListRow
                      key={item.id}
                      density="compact"
                      role="button"
                      tabIndex={0}
                      title={item.title}
                      onClick={() => setPreviewActivity(item)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          setPreviewActivity(item)
                        }
                      }}
                      className="justify-between"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        {item.status === 'running' ? (
                          <span className="relative flex h-4 w-4 items-center justify-center shrink-0">
                            <span className="absolute inline-flex h-2.5 w-2.5 rounded-full bg-[var(--accent-primary)]/35 animate-ping" />
                            <span className="relative inline-flex h-2 w-2 rounded-full bg-[var(--accent-primary)]" />
                          </span>
                        ) : item.kind === 'worker' ? (
                          <Cpu className="h-3.5 w-3.5 text-[var(--text-secondary)] shrink-0" />
                        ) : item.kind === 'matter' ? (
                          <Target className="h-3.5 w-3.5 text-[var(--text-secondary)] shrink-0" />
                        ) : (
                          <Activity className="h-3.5 w-3.5 text-[var(--text-secondary)] shrink-0" />
                        )}
                        <span className="text-[13px] text-[var(--text-body)] truncate">{item.title}</span>
                      </span>
                      {timeLabel && (
                        <span
                          className={
                            item.status === 'running'
                              ? 'text-[11px] font-medium text-[var(--accent-primary)] shrink-0'
                              : 'text-[11px] text-[var(--text-muted)] tabular-nums shrink-0'
                          }
                        >
                          {timeLabel}
                        </span>
                      )}
                    </ListRow>
                  )
                })}
              </div>
            ) : activityLoaded ? (
              <p className="text-[12px] text-[var(--text-muted)]">{words.activityEmpty}</p>
            ) : null}
          </section>

          {/* 近期文件：图片直接展示缩略图网格，文档保留极简列表行 */}
          {recentFiles.length > 0 && (() => {
            const recentImages = recentFiles.filter((f) => f.kind === 'image').slice(0, 6)
            const recentDocs = recentFiles.filter((f) => f.kind !== 'image').slice(0, 5)
            return (
              <section aria-label={words.recentFiles}>
                <SectionHeader
                  title={words.recentFiles}
                  ariaLabel={words.openFiles}
                  onClick={onOpenFiles}
                />
                {recentImages.length > 0 && (
                  <div className="mb-2 grid grid-cols-3 gap-1.5 px-1">
                    {recentImages.map((item) => (
                      <RecentImageThumb
                        key={`${item.source}:${item.id}`}
                        item={item}
                        onClick={() => onOpenFile?.({ source: item.source, id: item.id })}
                        onContextMenu={(e) => {
                          e.preventDefault()
                          setFileCtxMenu({ x: e.clientX, y: e.clientY, item })
                        }}
                      />
                    ))}
                  </div>
                )}
                {recentDocs.length > 0 && (
                  <div className="space-y-0.5">
                    {recentDocs.map((item) => (
                      <ListRow
                        key={`${item.source}:${item.id}`}
                        density="compact"
                        role="button"
                        tabIndex={0}
                        title={item.name}
                        onClick={() => onOpenFile?.({ source: item.source, id: item.id })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            onOpenFile?.({ source: item.source, id: item.id })
                          }
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault()
                          setFileCtxMenu({ x: e.clientX, y: e.clientY, item })
                        }}
                      >
                        <FileText className="h-3.5 w-3.5 text-[var(--text-secondary)] shrink-0" />
                        <span className="min-w-0 flex-1 text-[13px] text-[var(--text-body)] truncate">{item.name}</span>
                      </ListRow>
                    ))}
                  </div>
                )}
              </section>
            )
          })()}
        </div>
      </aside>

      {fileCtxMenu && (
        <ContextMenu x={fileCtxMenu.x} y={fileCtxMenu.y} onClose={() => setFileCtxMenu(null)}>
          <PopoverMenuItem
            onClick={() => {
              const target = fileCtxMenu.item
              setFileCtxMenu(null)
              onOpenFile?.({ source: target.source, id: target.id })
            }}
          >
            <BookOpen className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            <span>{words.open}</span>
          </PopoverMenuItem>
          {onQuoteFile && (
            <PopoverMenuItem
              onClick={() => {
                const target = fileCtxMenu.item
                setFileCtxMenu(null)
                onQuoteFile(target)
              }}
            >
              <Quote className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              <span>{words.quote}</span>
            </PopoverMenuItem>
          )}
        </ContextMenu>
      )}

      {previewActivity && (
        <ReadingModal
          size="sm"
          title={matterDetail?.title || previewActivity.title}
          subtitle={
            previewActivity.at
              ? (() => {
                  const ts = Date.parse(previewActivity.at)
                  return Number.isFinite(ts) ? formatRelativeTime(ts) : undefined
                })()
              : undefined
          }
          icon={
            previewActivity.kind === 'worker'
              ? <Cpu className="h-4 w-4 text-[var(--text-secondary)] shrink-0" />
              : previewActivity.kind === 'matter'
                ? <Target className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                : <Activity className="h-4 w-4 text-[var(--text-secondary)] shrink-0" />
          }
          loading={activityDetailLoading}
          loadingText={words.loading}
          body={
            matterDetail ? (
              <div className="space-y-4">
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
                  <div className="text-[14px] leading-relaxed text-[var(--text-primary)]">
                    <MarkdownText text={matterDetail.notes} />
                  </div>
                )}
                {(matterDetail.checklist?.length ?? 0) > 0 && (
                  <div className="space-y-1.5">
                    {matterDetail.checklist.map((step) => (
                      <div key={step.id} className="flex items-start gap-2 text-[13px]">
                        <span
                          aria-hidden="true"
                          className={`mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border-[1.25px] ${
                            step.done
                              ? 'border-[var(--status-success)] bg-[var(--status-success-soft)] text-[var(--status-success)]'
                              : 'border-[var(--border-strong)]'
                          }`}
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
                {(matterDetail.delivery?.summary || previewActivity.summary) && (
                  <div className="flex items-start gap-2.5 border-t border-[var(--border-hairline)] pt-3 text-[13px] leading-relaxed text-[var(--text-secondary)]">
                    <Avatar src={whaleAvatarUrl} size="xs" className="mt-0.5" />
                    <div className="min-w-0 flex-1">
                      <MarkdownText text={matterDetail.delivery?.summary || previewActivity.summary || ''} />
                    </div>
                  </div>
                )}
              </div>
            ) : activityDetail?.worker ? (
              <div className="space-y-4 text-[14px] leading-relaxed text-[var(--text-primary)]">
                {activityDetail.worker.prompt && (
                  <div className="text-[13px] text-[var(--text-secondary)]">
                    <MarkdownText text={activityDetail.worker.prompt} />
                  </div>
                )}
                {activityDetail.worker.result && (
                  <div className={activityDetail.worker.prompt ? 'border-t border-[var(--border-hairline)] pt-3' : undefined}>
                    <MarkdownText text={activityDetail.worker.result} />
                  </div>
                )}
              </div>
            ) : previewActivity.summary ? (
              <div className="text-[14px] leading-relaxed text-[var(--text-primary)]">
                <MarkdownText text={previewActivity.summary} />
              </div>
            ) : undefined
          }
          emptyText={words.empty}
          actions={
            (previewActivity.kind === 'matter' && previewActivity.matterId && onOpenMatter) || onOpenActivity ? (
              <IconAction
                size="md"
                label={words.openInView}
                tooltip={words.openInView}
                onClick={() => {
                  const target = previewActivity
                  setPreviewActivity(null)
                  if (target.kind === 'matter' && target.matterId && onOpenMatter) {
                    onOpenMatter(target.matterId)
                  } else {
                    onOpenActivity?.(target.id)
                  }
                }}
              >
                <ArrowRight className="h-4 w-4" />
              </IconAction>
            ) : undefined
          }
          onClose={() => setPreviewActivity(null)}
        />
      )}

      {/* 居中人设（4 Tab）OS 26 液态玻璃阅读与无框沉浸编辑 Sheet */}
      {editor && typeof document !== 'undefined' && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label={editor.title}
          onMouseDown={(e) => { editorBackdropDownRef.current = e.target === e.currentTarget }}
          onMouseUp={(e) => {
            if (editorBackdropDownRef.current && e.target === e.currentTarget) requestCloseEditor()
            editorBackdropDownRef.current = false
          }}
          className="fixed inset-0 z-50 bg-black/20 backdrop-blur-[3px] flex items-center justify-center p-6 animate-backdrop-in"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="liquid-glass-sheet w-full max-w-[680px] h-[80vh] flex flex-col overflow-hidden animate-sheet-in"
          >
            <div className="h-[52px] shrink-0 px-5 border-b border-[var(--border-hairline)] grid grid-cols-[1fr_auto_1fr] items-center gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-[15px] font-bold text-[var(--text-primary)] truncate">{words.personaEditor}</span>
                {isDirty && (
                  <span aria-label={words.unsaved} className="h-2 w-2 rounded-full bg-[var(--accent-primary)] shrink-0" />
                )}
              </div>
              <div className="flex items-center justify-center">
                {editor.personaTab && (
                  <TopSegmentedTabs
                    role="tablist"
                    ariaLabel={words.personaFiles}
                    value={editor.personaTab}
                    options={PERSONA_TABS.map(({ value, label }) => ({ value, label: words[label] }))}
                    onChange={(next) => switchPersonaTab(next as PersonaFileName)}
                  />
                )}
              </div>
              <div className="flex items-center justify-end gap-2 shrink-0">
                {editor.editing ? (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={editor.saving}
                      onClick={() => setEditor((cur) => (cur ? { ...cur, draft: cur.original, editing: false, confirmDiscard: false } : cur))}
                    >
                      {words.cancel}
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={editor.saving || editor.loading}
                      onClick={() => void handleSaveEditor()}
                    >
                      <Save className="h-3.5 w-3.5" />
                      {editor.saving ? words.saving : words.save}
                    </Button>
                  </>
                ) : (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={editor.loading || !editor.path}
                    onClick={() => setEditor((cur) => (cur ? { ...cur, editing: true } : cur))}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    {words.edit}
                  </Button>
                )}
              </div>
            </div>

            {editor.confirmDiscard && (
              <div className="px-5 py-2.5 bg-[var(--status-warning-soft)] border-b border-[var(--border-hairline)] flex items-center justify-between gap-2 text-[12px]">
                <span className="text-[var(--text-primary)]">{words.discardPrompt}</span>
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setEditor((cur) => (cur ? { ...cur, confirmDiscard: false } : cur))}>
                    {words.keepEditing}
                  </Button>
                  <Button size="sm" variant="destructive" onClick={() => setEditor(null)}>
                    {words.discard}
                  </Button>
                </div>
              </div>
            )}

            {editor.error && (
              <div role="alert" className="px-5 py-2 text-[12px] text-[var(--status-danger)] border-b border-[var(--border-hairline)]">
                {editor.error}
              </div>
            )}

            <div className="flex-1 min-h-0 flex">
              {editor.loading ? (
                <div className="flex-1 py-12 text-center text-[12px] text-[var(--text-secondary)]">{words.loading}</div>
              ) : editor.editing ? (
                <textarea
                  value={editor.draft}
                  onChange={(e) => setEditor((cur) => (cur ? { ...cur, draft: e.target.value, confirmDiscard: false } : cur))}
                  aria-label={editor.title}
                  className="flex-1 w-full h-full resize-none border-0 bg-transparent px-7 py-5 text-[14px] leading-[1.72] text-[var(--text-body)] outline-none overflow-y-auto scroll-none"
                />
              ) : (
                <ScrollArea viewportClassName="px-7 py-5">
                  {editor.original.trim() ? (
                    <div className="text-[14px] leading-[1.72] text-[var(--text-body)]">
                      <MarkdownText text={editor.original} />
                    </div>
                  ) : (
                    <div className="py-12 text-center text-[12px] text-[var(--text-muted)]">{words.empty}</div>
                  )}
                </ScrollArea>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}
