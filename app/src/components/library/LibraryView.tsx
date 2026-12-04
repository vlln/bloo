import * as React from 'react'
import { BookOpen, ChevronDown, ChevronRight, ExternalLink, FileText, Pencil, Save } from 'lucide-react'
import {
  fetchArtifacts,
  fetchMemoryCqrs,
  fetchMemoryCqrsFile,
  readArtifactContent,
  saveMemoryCqrsFile,
  type ArtifactRecord,
  type MemoryCqrsSnapshot,
} from '@/lib/gateway'
import type { WhaleAddress } from '@/lib/whale-nav'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { StatusBanner } from '@/components/ui/status-banner'
import { MarkdownText } from '@/components/chat/MarkdownText'
import { libraryLocale, libraryMessages } from './library-text'
import { humanizeError, isRetryableError } from '@/lib/humanize-error'

const MAX_AUTO_RETRIES = 5

/**
 * Unsaved memory drafts survive the view unmounting (switching L1 views); keyed by path. The saved
 * `hash` is the version the edit started from, so a later save still detects her concurrent update.
 */
const draftCache = new Map<string, { original: string; draft: string; hash: string }>()

export type LibrarySelection = { kind: 'memory'; path: string } | { kind: 'artifact'; id: string }

export const DEFAULT_LIBRARY_SELECTION: LibrarySelection = { kind: 'memory', path: 'MEMORY.md' }

const RECENT_NOTES = 7
const TEXT_ARTIFACT = /\.(md|markdown|mdx|txt|json|csv|ya?ml)$/i

/** Map a parsed whale://library address onto a selection; null when the address names no library entry. */
export function libraryAddressToSelection(address: WhaleAddress): LibrarySelection | null {
  if (address.kind !== 'library') return null
  if (!address.id) return DEFAULT_LIBRARY_SELECTION
  const rest = address.path.join('/')
  if (address.id === 'memory') return rest ? { kind: 'memory', path: rest } : DEFAULT_LIBRARY_SELECTION
  if (address.id === 'artifacts') return rest ? { kind: 'artifact', id: rest } : DEFAULT_LIBRARY_SELECTION
  return null
}

/** Deterministic fallback (docs/2-design/conversation-and-views.md §5.1): anything missing falls back to core memory. */
export function resolveLibrarySelection(
  selection: LibrarySelection | null,
  memory: Pick<MemoryCqrsSnapshot, 'notes' | 'topics'> | null,
  artifacts: Pick<ArtifactRecord, 'artifact_id'>[],
): LibrarySelection {
  if (!selection) return DEFAULT_LIBRARY_SELECTION
  if (selection.kind === 'artifact') {
    return artifacts.some((a) => a.artifact_id === selection.id) ? selection : DEFAULT_LIBRARY_SELECTION
  }
  if (selection.path === 'MEMORY.md') return selection
  const known = [
    ...(memory?.notes ?? []).map((n) => `notes/${n.name}`),
    ...(memory?.topics ?? []).map((t) => `topics/${t.name}`),
  ]
  return known.includes(selection.path) ? selection : DEFAULT_LIBRARY_SELECTION
}

function sameSelection(a: LibrarySelection, b: LibrarySelection) {
  return a.kind === b.kind && (a.kind === 'memory' ? a.path === (b as typeof a).path : a.id === (b as typeof a).id)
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

interface LibraryViewProps {
  connected: boolean
  personaName: string
  selection: LibrarySelection
  onSelect: (selection: LibrarySelection) => void
  onOpenExternal: (path: string) => void
  onOpenGoal: (goalId: string) => void
  refreshTick?: number
  onToast?: (label: string) => void
}

export function LibraryView({
  connected,
  personaName,
  selection,
  onSelect,
  onOpenExternal,
  onOpenGoal,
  refreshTick,
  onToast,
}: LibraryViewProps) {
  const words = libraryMessages[libraryLocale()]
  const [memory, setMemory] = React.useState<MemoryCqrsSnapshot | null>(null)
  const [artifacts, setArtifacts] = React.useState<ArtifactRecord[]>([])
  const [loaded, setLoaded] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [reloadTick, setReloadTick] = React.useState(0)
  const retryCountRef = React.useRef(0)
  const retryableRef = React.useRef(false)
  const [showEarlierNotes, setShowEarlierNotes] = React.useState(false)
  const [doc, setDoc] = React.useState<MemoryDoc | null>(null)
  const [pending, setPending] = React.useState<LibrarySelection | null>(null)
  const [artifactBody, setArtifactBody] = React.useState<{ id: string; content: string | null; error: string | null } | null>(null)

  React.useEffect(() => {
    if (!connected) return
    const controller = new AbortController()
    void Promise.all([fetchMemoryCqrs(controller.signal), fetchArtifacts(undefined, 100, controller.signal)])
      .then(([snap, list]) => {
        if (controller.signal.aborted) return
        setMemory(snap)
        setArtifacts(list.artifacts ?? [])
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
    const resolved = resolveLibrarySelection(selection, memory, artifacts)
    if (sameSelection(resolved, selection)) return
    onToast?.(words.notFound)
    onSelect(resolved)
  }, [loaded, selection, memory, artifacts, onSelect, onToast, words.notFound])

  const memoryPath = selection.kind === 'memory' ? selection.path : null
  const loadDoc = React.useCallback(async (path: string) => {
    setDoc({ path, original: '', draft: '', hash: '', editing: false, loading: true, saving: false, error: null })
    const parked = draftCache.get(path)
    if (parked) {
      draftCache.delete(path)
      setDoc({ path, ...parked, editing: true, loading: false, saving: false, error: null })
      return
    }
    try {
      const res = await fetchMemoryCqrsFile(path)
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
    void fetchMemoryCqrsFile(path, controller.signal).then((res) => {
      if (controller.signal.aborted) return
      setDoc((cur) => (cur?.path === path && !cur.editing && !cur.loading
        ? { ...cur, original: res.content, draft: res.content, hash: res.hash }
        : cur))
    }).catch(() => {
      // Best-effort: the last loaded copy stays readable until the next sync.
    })
    return () => controller.abort()
  }, [refreshTick])

  const selectedArtifact = selection.kind === 'artifact' ? artifacts.find((a) => a.artifact_id === selection.id) ?? null : null
  React.useEffect(() => {
    if (!selectedArtifact || !TEXT_ARTIFACT.test(selectedArtifact.path)) {
      setArtifactBody(null)
      return
    }
    const controller = new AbortController()
    const id = selectedArtifact.artifact_id
    setArtifactBody({ id, content: null, error: null })
    void readArtifactContent(selectedArtifact.path, controller.signal)
      .then((res) => { if (!controller.signal.aborted) setArtifactBody({ id, content: res.content, error: null }) })
      .catch(() => { if (!controller.signal.aborted) setArtifactBody({ id, content: null, error: words.notPreviewable }) })
    return () => controller.abort()
  }, [selectedArtifact, words.notPreviewable])

  const dirty = Boolean(doc?.editing && doc.draft !== doc.original)

  const requestSelect = (next: LibrarySelection) => {
    if (sameSelection(next, selection)) return
    if (dirty) {
      setPending(next)
      return
    }
    onSelect(next)
  }

  const handleSave = React.useCallback(async () => {
    if (!doc || doc.saving || !doc.editing) return
    const { path, draft, hash } = doc
    setDoc((cur) => (cur ? { ...cur, saving: true, error: null } : cur))
    try {
      const saved = await saveMemoryCqrsFile(path, draft, hash)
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

  const row = (key: string, label: string, target: LibrarySelection, opts: { icon?: React.ReactNode; mono?: boolean; subtitle?: string } = {}) => {
    const selected = sameSelection(target, selection)
    return (
      <button
        key={key}
        type="button"
        title={label}
        onClick={() => requestSelect(target)}
        className={cn(
          'w-full flex items-center gap-2 rounded-[10px] border border-transparent px-2.5 py-2 text-left transition-colors duration-150 cursor-pointer focus:outline-none',
          selected
            ? 'glass-surface text-[var(--text-primary)] font-medium shadow-[var(--shadow-control)]'
            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
        )}
      >
        {opts.icon}
        <span className="flex-1 min-w-0">
          <span className={cn('block truncate text-[13px]', opts.mono && 'font-mono text-[12px]')}>{label}</span>
          {opts.subtitle && <span className="block truncate text-[11px] text-[var(--text-muted)]">{opts.subtitle}</span>}
        </span>
      </button>
    )
  }

  const group = (label: string, children: React.ReactNode) => (
    <div className="space-y-1">
      <div className="px-2 text-[11px] font-medium text-[var(--text-muted)]">{label}</div>
      {children}
    </div>
  )

  const memoryLabel = (path: string) => (path === 'MEMORY.md' ? words.hot : path.replace(/^(notes|topics)\//, '').replace(/\.md$/i, ''))
  const headerTitle = selection.kind === 'memory' ? memoryLabel(selection.path) : selectedArtifact?.title || selectedArtifact?.name || ''

  return (
    <div className="flex-1 min-w-0 h-full flex gap-2.5">
      <aside className="elevated-panel-side shrink-0 h-full flex flex-col overflow-hidden">
        <header data-tauri-drag-region="deep" className="h-12 shrink-0 px-4 flex items-center select-none">
          <h1 className="text-[15px] font-semibold text-[var(--text-primary)]">{words.title}</h1>
        </header>
        <nav aria-label={words.title} className="flex-1 overflow-y-auto scroll-hover px-3 pb-4 space-y-4">
          {group(words.memorySource(personaName), (
            <>
              {row('hot', words.hot, DEFAULT_LIBRARY_SELECTION, { icon: <BookOpen className="h-4 w-4 shrink-0" /> })}
              {topics.length > 0 && (
                <div className="pt-2 space-y-1">
                  <div className="px-2 text-[11px] text-[var(--text-muted)]">{words.topics}</div>
                  {topics.map((t) => row(`t:${t.name}`, memoryLabel(`topics/${t.name}`), { kind: 'memory', path: `topics/${t.name}` }, {
                    icon: <FileText className="h-3.5 w-3.5 shrink-0 opacity-70" />,
                  }))}
                </div>
              )}
              {notes.length > 0 && (
                <div className="pt-2 space-y-1">
                  <div className="px-2 text-[11px] text-[var(--text-muted)]">{words.notes}</div>
                  {recentNotes.map((n) => row(`n:${n.name}`, memoryLabel(`notes/${n.name}`), { kind: 'memory', path: `notes/${n.name}` }, { mono: true }))}
                  {earlierNotes.length > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={() => setShowEarlierNotes((v) => !v)}
                        className="w-full px-2 py-1 flex items-center gap-1 text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        {showEarlierNotes ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                        <span>{words.earlierNotes(earlierNotes.length)}</span>
                      </button>
                      {showEarlierNotes && earlierNotes.map((n) => row(`n:${n.name}`, memoryLabel(`notes/${n.name}`), { kind: 'memory', path: `notes/${n.name}` }, { mono: true }))}
                    </>
                  )}
                </div>
              )}
            </>
          ))}
          {artifacts.length > 0 && group(words.artifacts, artifacts.map((a) => row(
            `a:${a.artifact_id}`,
            a.title || a.name,
            { kind: 'artifact', id: a.artifact_id },
            {
              icon: <FileText className="h-3.5 w-3.5 shrink-0 opacity-70" />,
              subtitle: [a.goal_title, new Date(a.created_at).toLocaleDateString()].filter(Boolean).join(' · '),
            },
          )))}
        </nav>
      </aside>

      <div className="elevated-panel flex-1 min-w-0 h-full flex flex-col overflow-hidden">
        <header data-tauri-drag-region="deep" className="h-12 shrink-0 px-5 flex items-center justify-between gap-3 select-none">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate">{headerTitle}</span>
            {dirty && <span aria-label={words.unsaved} className="h-2 w-2 rounded-full bg-[var(--accent-primary)] shrink-0" />}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {doc && (doc.editing ? (
              <>
                <Button size="sm" variant="ghost" disabled={doc.saving} onClick={() => setDoc((cur) => (cur ? { ...cur, draft: cur.original, editing: false } : cur))}>
                  {words.cancel}
                </Button>
                <Button size="sm" variant="primary" disabled={doc.saving || doc.loading} onClick={() => void handleSave()}>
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
            {selectedArtifact && (
              <Button size="sm" variant="secondary" onClick={() => onOpenExternal(selectedArtifact.path)}>
                <ExternalLink className="h-3.5 w-3.5" />
                {words.openExternal}
              </Button>
            )}
          </div>
        </header>

        {error && (
          <div className="px-6 pt-1 pb-2">
            <StatusBanner message={error} action={<Button size="sm" variant="ghost" onClick={() => { retryCountRef.current = 0; setReloadTick((t) => t + 1) }}>{words.retry}</Button>} />
          </div>
        )}

        {pending && (
          <div className="px-5 py-2.5 bg-[var(--status-warning-soft)] border-y border-[var(--border-hairline)] flex items-center justify-between gap-2 text-[12px]">
            <span className="text-[var(--text-primary)]">{words.discardPrompt}</span>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="ghost" onClick={() => setPending(null)}>{words.keepEditing}</Button>
              <Button size="sm" variant="destructive" onClick={() => { const next = pending; setPending(null); setDoc(null); onSelect(next) }}>
                {words.discard}
              </Button>
            </div>
          </div>
        )}

        {doc?.error && (
          <div role="alert" className="px-5 py-2 text-[12px] text-[var(--status-danger)]">{doc.error}</div>
        )}

        <div className="flex-1 min-w-0 overflow-y-auto scroll-hover px-6 pb-8 pt-2">
          <div className="mx-auto max-w-[720px]">
            {selection.kind === 'memory' ? (
              !doc || doc.loading ? (
                <div className="py-12 text-center text-[12px] text-[var(--text-secondary)]">{words.loading}</div>
              ) : doc.editing ? (
                <textarea
                  value={doc.draft}
                  onChange={(e) => setDoc((cur) => (cur ? { ...cur, draft: e.target.value } : cur))}
                  aria-label={headerTitle}
                  className="w-full min-h-[420px] rounded-[9px] border border-[var(--border-hairline)] bg-[var(--bg-surface-solid)]/80 p-3 font-mono text-[13px] leading-relaxed text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)] resize-y"
                />
              ) : doc.original.trim() ? (
                <div className="text-[14px] leading-relaxed text-[var(--text-primary)]">
                  <MarkdownText text={doc.original} />
                </div>
              ) : (
                <div className="py-12" />
              )
            ) : selectedArtifact ? (
              <div className="space-y-4">
                {(selectedArtifact.goal_title || selectedArtifact.summary) && (
                  <div className="space-y-1">
                    {selectedArtifact.goal_id && selectedArtifact.goal_title && (
                      <button
                        type="button"
                        onClick={() => onOpenGoal(selectedArtifact.goal_id!)}
                        className="text-[12px] text-[var(--accent-primary)] hover:underline cursor-pointer"
                      >
                        {words.ownerGoal(selectedArtifact.goal_title)}
                      </button>
                    )}
                    {selectedArtifact.summary && <p className="text-[13px] text-[var(--text-secondary)]">{selectedArtifact.summary}</p>}
                  </div>
                )}
                {artifactBody?.id === selectedArtifact.artifact_id && artifactBody.content !== null ? (
                  /\.(md|markdown|mdx)$/i.test(selectedArtifact.path) ? (
                    <div className="text-[14px] leading-relaxed text-[var(--text-primary)]"><MarkdownText text={artifactBody.content} /></div>
                  ) : (
                    <pre className="text-[12.5px] leading-relaxed font-mono text-[var(--text-primary)] whitespace-pre-wrap break-words">{artifactBody.content}</pre>
                  )
                ) : artifactBody?.id === selectedArtifact.artifact_id && !artifactBody.error ? (
                  <div className="py-12 text-center text-[12px] text-[var(--text-secondary)]">{words.loading}</div>
                ) : (
                  <div className="py-10 text-center text-[13px] text-[var(--text-secondary)]">{words.notPreviewable}</div>
                )}
              </div>
            ) : (
              <div className="py-12 text-center text-[12px] text-[var(--text-secondary)]">{words.loading}</div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
