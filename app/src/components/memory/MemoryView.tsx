import * as React from 'react'
import { BookOpen, ChevronDown, ChevronRight, FileText, Moon, Pencil, Save, Sparkles } from 'lucide-react'
import {
  fetchMemoryCqrs,
  fetchMemoryCqrsFile,
  saveMemoryCqrsFile,
  type MemoryCqrsSnapshot,
} from '@/lib/gateway'
import {
  fetchSelfMemoryIndex,
  readSelfMemoryFile,
  writeSelfMemoryFile,
  type SelfMemoryIndex,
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
  selfIndex?: Pick<SelfMemoryIndex, 'dreams'> | null,
): string {
  if (!path || path === DEFAULT_MEMORY_PATH) return DEFAULT_MEMORY_PATH
  if (path === SELF_MEMORY_PATH) return SELF_MEMORY_PATH
  const known = [
    ...(memory?.notes ?? []).map((n) => `notes/${n.name}`),
    ...(memory?.topics ?? []).map((t) => `topics/${t.name}`),
    ...(selfIndex?.dreams ?? []).map((d) => `self/${d.path}`),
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
  personaName: string
  path: string
  onSelectPath: (path: string) => void
  refreshTick?: number
  onToast?: (label: string) => void
}

/** L1 「记忆」: her memory of you, grouped under her name; core memory, topics and daily notes, editable. */
export function MemoryView({ connected, personaName, path: selectedPath, onSelectPath, refreshTick, onToast }: MemoryViewProps) {
  const words = memoryMessages[memoryLocale()]
  const [memory, setMemory] = React.useState<MemoryCqrsSnapshot | null>(null)
  const [selfIndex, setSelfIndex] = React.useState<SelfMemoryIndex | null>(null)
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
    void fetchSelfMemoryIndex(controller.signal)
      .then((idx) => {
        if (!controller.signal.aborted) setSelfIndex(idx)
      })
      .catch(() => {})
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
    const resolved = resolveMemoryPath(selectedPath, memory, selfIndex)
    if (resolved === selectedPath) return
    onToast?.(words.notFound)
    onSelectPath(resolved)
  }, [loaded, selectedPath, memory, selfIndex, onSelectPath, onToast, words.notFound])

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

  const requestSelect = (next: string) => {
    if (next === selectedPath) return
    if (dirty) {
      setPending(next)
      return
    }
    onSelectPath(next)
  }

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

  const row = (key: string, label: string, target: string, opts: { icon?: React.ReactNode; mono?: boolean; subtitle?: string } = {}) => {
    const selected = target === selectedPath
    return (
      <button
        key={key}
        type="button"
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

  const memoryLabel = (path: string) => {
    if (path === 'MEMORY.md') return words.hot
    if (path === SELF_MEMORY_PATH) return words.selfNote
    if (path.startsWith('self/dreams/')) return path.slice('self/dreams/'.length).replace(/\.md$/i, '')
    return path.replace(/^(notes|topics)\//, '').replace(/\.md$/i, '')
  }
  const dreams = selfIndex?.dreams ?? []
  const headerTitle = memoryLabel(selectedPath)

  return (
    <div className="flex-1 min-w-0 h-full flex gap-2.5">
      <aside className="elevated-panel-side shrink-0 h-full flex flex-col overflow-hidden">
        <header data-tauri-drag-region="deep" className="h-12 shrink-0 px-4 flex items-center select-none">
          <h1 className="text-[15px] font-semibold text-[var(--text-primary)]">{words.title}</h1>
        </header>
        <nav aria-label={words.title} className="flex-1 overflow-y-auto scroll-hover px-3 pb-4 space-y-4">
          {group(words.memorySource(personaName), (
            <>
              <div className="px-2 text-[11px] text-[var(--text-muted)]">{words.sectionFacts}</div>
              {row('hot', words.hot, DEFAULT_MEMORY_PATH, { icon: <BookOpen className="h-4 w-4 shrink-0" /> })}
              {topics.length > 0 && (
                <div className="pt-2 space-y-1">
                  <div className="px-2 text-[11px] text-[var(--text-muted)]">{words.topics}</div>
                  {topics.map((t) => row(`t:${t.name}`, memoryLabel(`topics/${t.name}`), `topics/${t.name}`, {
                    icon: <FileText className="h-3.5 w-3.5 shrink-0 opacity-70" />,
                  }))}
                </div>
              )}
              {notes.length > 0 && (
                <div className="pt-2 space-y-1">
                  <div className="px-2 text-[11px] text-[var(--text-muted)]">{words.notes}</div>
                  {recentNotes.map((n) => row(`n:${n.name}`, memoryLabel(`notes/${n.name}`), `notes/${n.name}`, { mono: true }))}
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
                      {showEarlierNotes && earlierNotes.map((n) => row(`n:${n.name}`, memoryLabel(`notes/${n.name}`), `notes/${n.name}`, { mono: true }))}
                    </>
                  )}
                </div>
              )}
            </>
          ))}
          {group(words.sectionDreams, (
            dreams.length > 0
              ? dreams.map((d) => row(`d:${d.date}`, d.date, `self/${d.path}`, {
                icon: <Moon className="h-3.5 w-3.5 shrink-0 opacity-70" />,
                mono: true,
              }))
              : <div className="px-2 py-1 text-[11px] text-[var(--text-muted)]">{words.dreamsEmpty}</div>
          ))}
          {group(words.sectionSelf, (
            row('self', words.selfNote, SELF_MEMORY_PATH, { icon: <Sparkles className="h-4 w-4 shrink-0" /> })
          ))}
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
              <Button size="sm" variant="destructive" onClick={() => { const next = pending; setPending(null); setDoc(null); onSelectPath(next) }}>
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
            {!doc || doc.loading ? (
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
              )}
          </div>
        </div>
      </div>
    </div>
  )
}
