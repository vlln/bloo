import * as React from 'react'
import whaleAvatarUrl from '@/assets/whale-avatar.png'
import { ChevronRight, Cpu, FileText, Image as ImageIcon, Pencil, Save, Sparkles, X } from 'lucide-react'
import {
  fetchMemoryCqrs,
  fetchPersonaFiles,
  savePersonaFile,
  type GatewayStatusSnapshot,
  type MemoryCqrsSnapshot,
  type RoutineSummary,
  type PersonaFileName,
  type PersonaFilesSnapshot,
} from '@/lib/gateway'
import { Badge } from '@/components/ui/badge'
import { Button, IconAction } from '@/components/ui/button'
import { StatusBanner } from '@/components/ui/status-banner'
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

interface AgentInfoPanelProps {
  personaName: string
  connected: boolean
  dnd?: boolean
  onToggleDnd?: () => void
  onClose: () => void
  workers: GatewayStatusSnapshot['workers']
  recentFiles?: RecentArtifactItem[]
  onOpenFile?: (selection: { source: string; id: string }) => void
  onOpenFiles?: () => void
  refreshTick?: number
  onToast?: (label: string) => void
  routines?: RoutineSummary[]
  onOpenLibrary?: () => void
  onOpenBackground?: () => void
}

const PERSONA_TABS: Array<{ value: PersonaFileName; label: 'tabIdentity' | 'tabWorld' | 'tabValues' | 'tabSoul'; field: 'identity' | 'world' | 'values' | 'soul' }> = [
  { value: 'IDENTITY.md', label: 'tabIdentity', field: 'identity' },
  { value: 'WORLD.md', label: 'tabWorld', field: 'world' },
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
  onOpenFiles,
  refreshTick = 0,
  onToast,
  routines = [],
  onOpenLibrary,
  onOpenBackground,
}: AgentInfoPanelProps) {
  const words = agentMessages[agentLocale()]
  const [memory, setMemory] = React.useState<MemoryCqrsSnapshot | null>(null)
  const [persona, setPersona] = React.useState<PersonaFilesSnapshot | null>(null)
  const [, setMemLoading] = React.useState(false)
  const [memError, setMemError] = React.useState<string | null>(null)
  const [reloadTick, setReloadTick] = React.useState(0)
  const [editor, setEditor] = React.useState<DocEditorState | null>(null)

  const runningWorkers = React.useMemo(
    () => (workers ?? []).filter((w) => w.status === 'busy' || w.status === 'running'),
    [workers],
  )

  React.useEffect(() => {
    if (!connected) return
    const controller = new AbortController()
    setMemLoading(true)
    void Promise.all([
      fetchMemoryCqrs(controller.signal).then((snap) => {
        if (!controller.signal.aborted) {
          setMemory(snap)
          setMemError(null)
        }
      }).catch((err) => {
        if (controller.signal.aborted) return
        console.debug('memory snapshot fetch failed', err)
        setMemError(humanizeError(err))
      }),
      fetchPersonaFiles(controller.signal).then((snap) => {
        if (!controller.signal.aborted) setPersona(snap)
      }).catch(() => {
        // Persona snapshot is best-effort.
      }),
    ]).finally(() => {
      if (!controller.signal.aborted) setMemLoading(false)
    })
    return () => controller.abort()
  }, [connected, refreshTick, reloadTick])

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

  const hotPreview = React.useMemo(() => {
    const raw = memory?.hot?.content?.trim()
    if (!raw) return ''
    const joined = raw
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))
      .map((line) => line
        .replace(/^[-*]\s+/, '')
        .replace(/^\[(rule|fact|pref|preference)\]\s*/i, '')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/`/g, ''))
      .filter(Boolean)
      .slice(0, 3)
      .join('\n')
    return joined.length > 130 ? `${joined.slice(0, 130).trimEnd()}…` : joined
  }, [memory?.hot?.content])

  const memoryItems = React.useMemo(() => {
    const raw = memory?.hot?.content || ''
    if (!raw.trim()) return []
    return raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith('- ') || line.startsWith('* '))
      .map((line) =>
        line
          .replace(/^[-*]\s+/, '')
          .replace(/^\[(?:pref|fact|decision|rule|note)\]\s*/i, '')
          .replace(/\s*\((?:src|来源):[^)]*\)\s*$/i, '')
          .replace(/\s*\[src:[^\]]*\]\s*/gi, ' ')
          .trim(),
      )
      .filter((line) => line && !line.startsWith('`topics/') && !line.startsWith('`notes/'))
      .slice(0, 5)
  }, [memory?.hot?.content])

  const editorBackdropDownRef = React.useRef(false)
  const isDirty = Boolean(editor && editor.editing && editor.draft !== editor.original)

  const lastConsolidatedAt = React.useMemo(() => {
    const times = routines
      .filter((r) => r.name.startsWith('memory:') && r.lastRunAt)
      .map((r) => Date.parse(r.lastRunAt!))
      .filter((t) => Number.isFinite(t))
    return times.length ? Math.max(...times) : null
  }, [routines])

  return (
    <>
      <aside className="flex-1 h-full flex flex-col overflow-hidden bg-[var(--bg-panel)] border-l border-[var(--border-subtle)]">
        <div
          data-tauri-drag-region="deep"
          className="h-[52px] shrink-0 px-4 flex items-center justify-between gap-2 select-none"
        >
          <div className="flex items-center gap-2 min-w-0">
            {!connected && <Badge tone="warning">{words.offline}</Badge>}
          </div>
          <div className="flex items-center gap-1">
            <Button
              variant="chrome"
              onClick={onClose}
              aria-label={words.collapse}
              tooltip={words.collapseHint}
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>

        <div className="scroll-hover flex-1 overflow-y-auto px-4 pb-5 pt-1 space-y-6">
          {memError && (
            <StatusBanner
              message={memError}
              action={<Button size="sm" variant="ghost" onClick={() => setReloadTick((t) => t + 1)}>{words.retry}</Button>}
            />
          )}

          {/* 对象头（Hero）：独立成块，简洁亲和 */}
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <span
                aria-hidden="true"
                className="h-10 w-10 rounded-full bg-[var(--accent-soft)] border border-[var(--border-hairline)] overflow-hidden flex items-center justify-center shrink-0"
              >
                <img src={whaleAvatarUrl} alt="" className="h-full w-full object-cover" />
              </span>
              <div className="min-w-0">
                <div className="text-[14.5px] font-bold text-[var(--text-primary)] truncate">{personaName}</div>
                <div className="text-[12px] text-[var(--text-secondary)] truncate">
                  {persona?.summary || words.defaultSummary}
                </div>
              </div>
            </div>
            <Button size="sm" variant="secondary" onClick={() => void openPersonaDoc('IDENTITY.md')}>
              <Sparkles className="h-3.5 w-3.5" />
              {words.persona}
            </Button>
          </div>

          {/* 正在执行（按需出现） */}
          {runningWorkers.length > 0 && (
            <section aria-label={words.running}>
              <div className="section-heading-things mb-2">{words.running}</div>
              <button
                type="button"
                onClick={() => onOpenBackground?.()}
                className="w-[calc(100%+16px)] px-2 py-2 -mx-2 rounded-[8px] flex items-center justify-between gap-2 text-left hover:bg-[var(--bg-surface-hover)] transition-colors cursor-pointer"
              >
                <span className="flex items-center gap-2 min-w-0">
                  <Cpu className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                  <span className="text-[13px] font-medium text-[var(--text-primary)] truncate">{words.runningWorkers(runningWorkers.length)}</span>
                </span>
                <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
              </button>
            </section>
          )}

          {/* 记忆摘要（标题右侧统一「全部 >」入口，零底部尾巴） */}
          <section aria-label={words.memory}>
            <div className="section-heading-things mb-2.5 flex items-center justify-between gap-2">
              <span>{words.memory}</span>
              <span className="inline-flex items-center gap-2 shrink-0">
                {lastConsolidatedAt !== null && (
                  <span className="text-[11px] font-normal text-[var(--text-muted)] tabular-nums">
                    {words.lastConsolidated(formatRelativeTime(lastConsolidatedAt))}
                  </span>
                )}
                {onOpenLibrary && (
                  <button
                    type="button"
                    aria-label={words.openLibrary}
                    onClick={() => onOpenLibrary()}
                    className="inline-flex items-center gap-0.5 text-[12px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                  >
                    <span>{words.viewAll}</span>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                  </button>
                )}
              </span>
            </div>
            <div className="space-y-2">
              {memoryItems.length > 0 ? (
                <ul className="space-y-2">
                  {memoryItems.slice(0, 3).map((item, idx) => (
                    <li key={idx} className="text-[13px] leading-relaxed text-[var(--text-body)] line-clamp-2 [&_p]:m-0">
                      <MarkdownText text={item} />
                    </li>
                  ))}
                </ul>
              ) : hotPreview ? (
                <div className="text-[13px] leading-relaxed text-[var(--text-body)] line-clamp-3 [&_p]:m-0">
                  <MarkdownText text={hotPreview} />
                </div>
              ) : (
                <p className="text-[12px] text-[var(--text-muted)]">{words.memoryEmpty}</p>
              )}
            </div>
          </section>

          {/* 近期文件（标题右侧统一「全部 >」，列表右箭头垂直严丝合缝） */}
          {recentFiles.length > 0 && (
            <section aria-label={words.recentFiles}>
              <div className="section-heading-things mb-2 flex items-center justify-between gap-2">
                <span>{words.recentFiles}</span>
                {onOpenFiles && (
                  <button
                    type="button"
                    aria-label={words.openFiles}
                    onClick={onOpenFiles}
                    className="inline-flex items-center gap-0.5 text-[12px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer shrink-0"
                  >
                    <span>{words.viewAll}</span>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                  </button>
                )}
              </div>
              <div className="space-y-0.5">
                {recentFiles.slice(0, 5).map((item) => (
                  <button
                    key={`${item.source}:${item.id}`}
                    type="button"
                    onClick={() => onOpenFile?.({ source: item.source, id: item.id })}
                    title={item.name}
                    className="w-[calc(100%+16px)] px-2 py-2 -mx-2 rounded-[8px] flex items-center justify-between gap-2 text-left hover:bg-[var(--bg-surface-hover)] transition-colors cursor-pointer"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      {item.kind === 'image'
                        ? <ImageIcon className="h-3.5 w-3.5 text-[var(--accent-primary)] shrink-0" />
                        : <FileText className="h-3.5 w-3.5 text-[var(--text-secondary)] shrink-0" />}
                      <span className="text-[13px] text-[var(--text-body)] truncate">{item.name}</span>
                    </span>
                    <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      </aside>

      {/* 居中人设（4 Tab）OS 26 液态玻璃阅读与无框沉浸编辑 Sheet */}
      {editor && (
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
            className="liquid-glass-sheet w-full max-w-[700px] h-[78vh] flex flex-col overflow-hidden animate-sheet-in"
          >
            <div className="h-[56px] shrink-0 px-5 border-b border-[var(--border-hairline)] grid grid-cols-[1fr_auto_1fr] items-center gap-3">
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
                <IconAction size="md" label={words.close} onClick={requestCloseEditor}>
                  <X className="h-4 w-4" />
                </IconAction>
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
                  className="flex-1 w-full h-full resize-none border-0 bg-transparent px-7 py-5 text-[14.5px] leading-[1.72] text-[var(--text-body)] outline-none overflow-y-auto scroll-hover"
                />
              ) : (
                <div className="scroll-hover flex-1 min-w-0 overflow-y-auto px-7 py-5">
                  {editor.original.trim() ? (
                    <div className="text-[14.5px] leading-[1.72] text-[var(--text-body)]">
                      <MarkdownText text={editor.original} />
                    </div>
                  ) : (
                    <div className="py-12 text-center text-[12px] text-[var(--text-muted)]">{words.empty}</div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
