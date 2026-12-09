import * as React from 'react'
import { BookOpen, ChevronDown, ChevronRight, FileText, Pencil, Save, Sparkles, X } from 'lucide-react'
import {
  fetchMemoryCqrs,
  fetchMemoryCqrsFile,
  saveMemoryCqrsFile,
  type MemoryCqrsSnapshot,
} from '@/lib/gateway'
import {
  readSelfMemoryFile,
  writeSelfMemoryFile,
} from '@/lib/growth-api'
import type { WhaleAddress } from '@/lib/whale-nav'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { StatusBanner } from '@/components/ui/status-banner'
import { MarkdownText } from '@/components/chat/MarkdownText'
import { memoryLocale, memoryMessages } from './memory-text'
import { humanizeError, isRetryableError } from '@/lib/humanize-error'

const MAX_AUTO_RETRIES = 5

/**
 * Unsaved memory drafts survive the view unmounting (switching L1 views); keyed by path. The saved
 * `hash` is the version the edit started from, so a later save still detects her concurrent update.
 */
const draftCache = new Map<string, { original: string; draft: string; hash: string }>()

export const DEFAULT_MEMORY_PATH = 'MEMORY.md'
export const SELF_MEMORY_PATH = 'self/SELF.md'

const isSelfPath = (path: string) => path.startsWith('self/')
const stripSelfPrefix = (path: string) => path.slice('self/'.length)

const RECENT_NOTES = 7

/** `whale://memory[/<path>]` → the memory file it names; anything else is not a memory address. */
export function memoryAddressToPath(address: WhaleAddress): string | null {
  if (address.kind !== 'memory') return null
  return [address.id, ...address.path].filter(Boolean).join('/') || DEFAULT_MEMORY_PATH
}

/** Deterministic fallback (docs/2-design/conversation-and-views.md): a missing file falls back to core memory. */
export function resolveMemoryPath(
  path: string | null,
  memory: Pick<MemoryCqrsSnapshot, 'notes' | 'topics'> | null,
): string {
  if (!path || path === DEFAULT_MEMORY_PATH) return DEFAULT_MEMORY_PATH
  if (path === SELF_MEMORY_PATH) return SELF_MEMORY_PATH
  const known = [
    ...(memory?.notes ?? []).map((n) => `notes/${n.name}`),
    ...(memory?.topics ?? []).map((t) => `topics/${t.name}`),
  ]
  return known.includes(path) ? path : DEFAULT_MEMORY_PATH
}

interface MemoryDoc {
  path: string
  original: string
  draft: string
  hash: string
  editing: boolean
  loading: boolean
  saving: boolean
  error: string | null
}

interface MemoryViewProps {
  connected: boolean
  path: string
  onSelectPath: (path: string) => void
  refreshTick?: number
  onToast?: (label: string) => void
}

/** L1 「记忆」: two peer sections — facts about you (core memory, topics, daily notes) and herself. */
export function MemoryView({ connected, path: selectedPath, onSelectPath, refreshTick, onToast }: MemoryViewProps) {
  const words = memoryMessages[memoryLocale()]
  const [memory, setMemory] = React.useState<MemoryCqrsSnapshot | null>(null)
  const [loaded, setLoaded] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [reloadTick, setReloadTick] = React.useState(0)
  const retryCountRef = React.useRef(0)
  const retryableRef = React.useRef(false)
  const [showEarlierNotes, setShowEarlierNotes] = React.useState(false)
  const [doc, setDoc] = React.useState<MemoryDoc | null>(null)
  const [pending, setPending] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (!connected) return
    const controller = new AbortController()
    void fetchMemoryCqrs(controller.signal)
      .then((snap) => {
        if (controller.signal.aborted) return
        setMemory(snap)
        setError(null)
        setLoaded(true)
      })
      .catch((err) => {
        if (controller.signal.aborted) return
        console.debug('library fetch failed', err)
        retryableRef.current = isRetryableError(err)
        setError(humanizeError(err))
        setLoaded(true)
      })
    return () => controller.abort()
  }, [connected, refreshTick, reloadTick, words.unavailable])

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
    if (!loaded) return
    const resolved = resolveMemoryPath(selectedPath, memory)
    if (resolved === selectedPath) return
    onToast?.(words.notFound)
    onSelectPath(resolved)
  }, [loaded, selectedPath, memory, onSelectPath, onToast, words.notFound])

  const memoryPath = selectedPath
  const loadDoc = React.useCallback(async (path: string) => {
    setDoc({ path, original: '', draft: '', hash: '', editing: false, loading: true, saving: false, error: null })
    const parked = draftCache.get(path)
    if (parked) {
      draftCache.delete(path)
      setDoc({ path, ...parked, editing: true, loading: false, saving: false, error: null })
      return
    }
    try {
      const res = isSelfPath(path)
        ? await readSelfMemoryFile(stripSelfPrefix(path))
        : await fetchMemoryCqrsFile(path)
      setDoc((cur) => (cur?.path === path ? { ...cur, original: res.content, draft: res.content, hash: res.hash, loading: false } : cur))
    } catch (err) {
      console.debug('memory file fetch failed', err)
      setDoc((cur) => (cur?.path === path ? { ...cur, loading: false, error: humanizeError(err) } : cur))
    }
  }, [words.unavailable])

  React.useEffect(() => {
    if (memoryPath) void loadDoc(memoryPath)
    else setDoc(null)
  }, [memoryPath, loadDoc])

  // Background sync silently refreshes the reading copy; a draft being edited is never replaced.
  const docRef = React.useRef(doc)
  docRef.current = doc
  React.useEffect(() => () => {
    const cur = docRef.current
    if (cur?.editing && cur.draft !== cur.original) draftCache.set(cur.path, { original: cur.original, draft: cur.draft, hash: cur.hash })
  }, [])
  React.useEffect(() => {
    const path = docRef.current?.path
    if (!refreshTick || !path) return
    const controller = new AbortController()
    void (isSelfPath(path)
      ? readSelfMemoryFile(stripSelfPrefix(path), controller.signal)
      : fetchMemoryCqrsFile(path, controller.signal)).then((res) => {
      if (controller.signal.aborted) return
      setDoc((cur) => (cur?.path === path && !cur.editing && !cur.loading
        ? { ...cur, original: res.content, draft: res.content, hash: res.hash }
        : cur))
    }).catch(() => {
      // Best-effort: the last loaded copy stays readable until the next sync.
    })
    return () => controller.abort()
  }, [refreshTick])

  const dirty = Boolean(doc?.editing && doc.draft !== doc.original)

  const handleSave = React.useCallback(async () => {
    if (!doc || doc.saving || !doc.editing) return
    const { path, draft, hash } = doc
    setDoc((cur) => (cur ? { ...cur, saving: true, error: null } : cur))
    try {
      const saved = isSelfPath(path)
        ? { content: draft, hash: (await writeSelfMemoryFile(stripSelfPrefix(path), draft, hash)).hash }
        : await saveMemoryCqrsFile(path, draft, hash)
      setDoc((cur) => (cur?.path === path
        ? { ...cur, original: saved.content, draft: saved.content, hash: saved.hash, saving: false, editing: false }
        : cur))
      setReloadTick((t) => t + 1)
      onToast?.(words.saved)
    } catch (err) {
      if ((err as { status?: number }).status === 409) {
        onToast?.(words.conflict)
        await loadDoc(path)
        return
      }
      console.debug('memory file save failed', err)
      setDoc((cur) => (cur ? { ...cur, saving: false, error: humanizeError(err) } : cur))
    }
  }, [doc, loadDoc, onToast, words.conflict, words.saveFailed, words.saved])

  React.useEffect(() => {
    if (!doc?.editing) return
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void handleSave()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [doc?.editing, handleSave])

  const notes = React.useMemo(
    () => [...(memory?.notes ?? [])].sort((a, b) => b.name.localeCompare(a.name)),
    [memory?.notes],
  )
  const topics = memory?.topics ?? []
  const recentNotes = notes.slice(0, RECENT_NOTES)
  const earlierNotes = notes.slice(RECENT_NOTES)

  const [activeTab, setActiveTab] = React.useState<'facts' | 'notes' | 'self'>('facts')
  const [sheetOpen, setSheetOpen] = React.useState(false)
  const sheetBackdropDownRef = React.useRef(false)

  const openDocSheet = (target: string) => {
    if (dirty && target !== selectedPath) {
      setPending(target)
      return
    }
    onSelectPath(target)
    setSheetOpen(true)
  }

  const closeDocSheet = React.useCallback(() => {
    if (dirty) {
      setPending('__close__')
      return
    }
    setSheetOpen(false)
  }, [dirty])

  React.useEffect(() => {
    if (!sheetOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeDocSheet()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sheetOpen, closeDocSheet])

  const memoryLabel = (p: string) => {
    if (p === 'MEMORY.md') return words.hot
    if (p === SELF_MEMORY_PATH) return words.selfNote
    return p.replace(/^(notes|topics)\//, '').replace(/\.md$/i, '')
  }
  const headerTitle = memoryLabel(selectedPath)

  const itemRow = (key: string, label: string, target: string, opts: { icon?: React.ReactNode; mono?: boolean } = {}) => (
    <button
      key={key}
      type="button"
      onClick={() => openDocSheet(target)}
      className="group w-full flex items-center justify-between gap-3 rounded-[10px] px-3 py-2.5 -mx-3 text-left hover:bg-[var(--bg-surface-hover)] transition-colors cursor-pointer focus:outline-none"
    >
      <span className="flex items-center gap-2.5 min-w-0">
        {opts.icon}
        <span className={cn('truncate text-[14px] font-medium text-[var(--text-primary)]', opts.mono && 'font-mono text-[13px]')}>
          {label}
        </span>
      </span>
      <ChevronRight className="h-4 w-4 text-[var(--text-muted)] opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
    </button>
  )

  return (
    <div className="elevated-panel flex-1 min-w-0 h-full flex flex-col overflow-hidden relative">
      {/* Layer 2: Top Floating Liquid Glass Segmented Bar */}
      <header data-tauri-drag-region="deep" className="h-14 shrink-0 px-6 flex items-center justify-center select-none">
        <div className="liquid-glass rounded-full p-1 inline-flex items-center gap-0.5">
          {([
            { value: 'facts', label: words.sectionFacts },
            { value: 'notes', label: words.notes },
            { value: 'self', label: words.sectionSelf },
          ] as const).map((tab) => {
            const active = activeTab === tab.value
            return (
              <button
                key={tab.value}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setActiveTab(tab.value)
                  if (tab.value === 'facts') onSelectPath(DEFAULT_MEMORY_PATH)
                  if (tab.value === 'self') onSelectPath(SELF_MEMORY_PATH)
                }}
                className={cn(
                  'px-3.5 py-1 rounded-full text-[13px] transition-all cursor-pointer',
                  active
                    ? 'bg-[var(--glass-pill-active)] text-[var(--text-primary)] font-semibold shadow-[var(--shadow-control)]'
                    : 'text-[var(--text-secondary)] font-medium hover:text-[var(--text-primary)]',
                )}
              >
                {tab.label}
              </button>
            )
          })}
        </div>
      </header>

      {error && (
        <div className="px-6 pt-1 pb-2">
          <StatusBanner message={error} action={<Button size="sm" variant="ghost" onClick={() => { retryCountRef.current = 0; setReloadTick((t) => t + 1) }}>{words.retry}</Button>} />
        </div>
      )}

      {/* Single-column Pure White Paper */}
      <div className="flex-1 min-w-0 overflow-y-auto scroll-hover px-8 pb-14 pt-3">
        <div className="mx-auto max-w-[660px] space-y-8">
          <h1 className="text-[24px] font-bold tracking-tight text-[var(--text-primary)]">{words.title}</h1>

          {activeTab === 'facts' && (
            <div className="space-y-8">
              <section aria-label={words.hot} className="space-y-3">
                <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-[var(--border-hairline)]">
                  <span className="text-[13.5px] font-bold text-[var(--accent-primary)]">{words.hot}</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => openDocSheet(DEFAULT_MEMORY_PATH)}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    {words.edit}
                  </Button>
                </div>
                {memory?.hot?.content?.trim() ? (
                  <div className="text-[14.5px] leading-[1.72] text-[var(--text-body)]">
                    <MarkdownText text={memory.hot.content} />
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => openDocSheet(DEFAULT_MEMORY_PATH)}
                    className="flex items-center gap-2 text-[13.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <BookOpen className="h-4 w-4 text-[var(--accent-primary)]" />
                    <span>{words.hot}</span>
                  </button>
                )}
              </section>

              {topics.length > 0 && (
                <section aria-label={words.topics} className="space-y-1">
                  <div className="section-heading-things mb-2">{words.topics}</div>
                  {topics.map((t) => itemRow(`t:${t.name}`, memoryLabel(`topics/${t.name}`), `topics/${t.name}`, {
                    icon: <FileText className="h-4 w-4 text-[var(--text-muted)] shrink-0" />,
                  }))}
                </section>
              )}
            </div>
          )}

          {activeTab === 'notes' && (
            <section aria-label={words.notes} className="space-y-1">
              <div className="section-heading-things mb-2">{words.notes}</div>
              {recentNotes.map((n) => itemRow(`n:${n.name}`, memoryLabel(`notes/${n.name}`), `notes/${n.name}`, {
                icon: <FileText className="h-4 w-4 text-[var(--text-muted)] shrink-0" />,
                mono: true,
              }))}
              {earlierNotes.length > 0 && (
                <div className="pt-2 space-y-1">
                  <button
                    type="button"
                    onClick={() => setShowEarlierNotes((v) => !v)}
                    className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    {showEarlierNotes ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                    <span>{words.earlierNotes(earlierNotes.length)}</span>
                  </button>
                  {showEarlierNotes && earlierNotes.map((n) => itemRow(`n:${n.name}`, memoryLabel(`notes/${n.name}`), `notes/${n.name}`, {
                    icon: <FileText className="h-4 w-4 text-[var(--text-muted)] shrink-0" />,
                    mono: true,
                  }))}
                </div>
              )}
            </section>
          )}

          {activeTab === 'self' && (
            <section aria-label={words.sectionSelf} className="space-y-3">
              <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-[var(--border-hairline)]">
                <span className="inline-flex items-center gap-1.5 text-[13.5px] font-bold text-[var(--accent-primary)]">
                  <Sparkles className="h-3.5 w-3.5" />
                  {words.selfNote}
                </span>
                <Button size="sm" variant="ghost" onClick={() => openDocSheet(SELF_MEMORY_PATH)}>
                  <Pencil className="h-3.5 w-3.5" />
                  {words.edit}
                </Button>
              </div>
              {selectedPath === SELF_MEMORY_PATH && doc && !doc.loading && doc.original.trim() ? (
                <div className="text-[14.5px] leading-[1.72] text-[var(--text-body)]">
                  <MarkdownText text={doc.original} />
                </div>
              ) : (
                <div className="py-6 text-[13px] text-[var(--text-muted)]">{doc?.loading ? words.loading : ''}</div>
              )}
            </section>
          )}
        </div>
      </div>

      {/* Centered OS 26 Memory Document Reader / Editor Sheet */}
      {sheetOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={headerTitle}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/20 backdrop-blur-[3px] p-6"
          onMouseDown={(e) => { sheetBackdropDownRef.current = e.target === e.currentTarget }}
          onMouseUp={(e) => {
            if (sheetBackdropDownRef.current && e.target === e.currentTarget) closeDocSheet()
            sheetBackdropDownRef.current = false
          }}
        >
          <div className="liquid-glass-sheet w-full max-w-[660px] max-h-[84vh] flex flex-col overflow-hidden animate-fade-up">
            <div className="px-6 pt-5 pb-4 flex items-center justify-between gap-3 border-b border-[var(--border-hairline)] shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <h2 className="text-[17px] font-bold text-[var(--text-primary)] truncate">{headerTitle}</h2>
                {dirty && <span aria-label={words.unsaved} className="h-2 w-2 rounded-full bg-[var(--accent-primary)] shrink-0" />}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {doc && (doc.editing ? (
                  <>
                    <Button size="sm" variant="ghost" disabled={doc.saving} onClick={() => setDoc((cur) => (cur ? { ...cur, draft: cur.original, editing: false } : cur))}>
                      {words.cancel}
                    </Button>
                    <Button size="sm" variant="primary" className="rounded-full px-4" disabled={doc.saving || doc.loading} onClick={() => void handleSave()}>
                      <Save className="h-3.5 w-3.5" />
                      {doc.saving ? words.saving : words.save}
                    </Button>
                  </>
                ) : (
                  <Button size="sm" variant="secondary" disabled={doc.loading} onClick={() => setDoc((cur) => (cur ? { ...cur, editing: true } : cur))}>
                    <Pencil className="h-3.5 w-3.5" />
                    {words.edit}
                  </Button>
                ))}
                <button
                  type="button"
                  aria-label={words.close}
                  onClick={closeDocSheet}
                  className="h-8 w-8 rounded-full flex items-center justify-center bg-[var(--bg-pill)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {pending && (
              <div className="px-6 py-2.5 bg-[var(--status-warning-soft)] border-b border-[var(--border-hairline)] flex items-center justify-between gap-2 text-[12px]">
                <span className="text-[var(--text-primary)]">{words.discardPrompt}</span>
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setPending(null)}>{words.keepEditing}</Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    onClick={() => {
                      const next = pending
                      setPending(null)
                      setDoc(null)
                      if (next === '__close__') setSheetOpen(false)
                      else onSelectPath(next)
                    }}
                  >
                    {words.discard}
                  </Button>
                </div>
              </div>
            )}

            {doc?.error && (
              <div role="alert" className="px-6 py-2 text-[12px] text-[var(--status-danger)]">{doc.error}</div>
            )}

            <div className="flex-1 min-h-0 overflow-y-auto scroll-hover px-6 py-5">
              {!doc || doc.loading ? (
                <div className="py-12 text-center text-[13px] text-[var(--text-secondary)]">{words.loading}</div>
              ) : doc.editing ? (
                <textarea
                  value={doc.draft}
                  onChange={(e) => setDoc((cur) => (cur ? { ...cur, draft: e.target.value } : cur))}
                  aria-label={headerTitle}
                  className="w-full min-h-[380px] rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4 font-mono text-[13.5px] leading-relaxed text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)] resize-y"
                />
              ) : doc.original.trim() ? (
                <div className="text-[14.5px] leading-[1.72] text-[var(--text-body)]">
                  <MarkdownText text={doc.original} />
                </div>
              ) : (
                <div className="py-12" />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
