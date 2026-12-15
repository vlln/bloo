import * as React from 'react'
import { ArrowSquareOut as ExternalLink, FileText, Folder, FolderOpen } from '@phosphor-icons/react'
import { fetchLibraryList, readLibraryFile, type LibraryEntry, type LibraryFile, type LibrarySource } from '@/lib/gateway'
import type { WhaleAddress } from '@/lib/whale-nav'
import { humanizeError } from '@/lib/humanize-error'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/overlay-scrollbar'
import { ContentUnavailable } from '@/components/ui/content-unavailable'
import { libraryLocale, libraryMessages } from './library-text'
import { SourcePreview } from './SourcePreview'

/** A note in a mounted library: `source` is `vault:<name>`, `path` relative to its root. */
export interface NotesSelection {
  source: string
  path: string
}

/** `whale://notes/<name>[/<path>]` → that note (or the library root when no path). */
export function notesAddressToSelection(address: WhaleAddress): NotesSelection | null {
  if (address.kind !== 'notes' || !address.id) return null
  return { source: `vault:${address.id}`, path: address.path.join('/') }
}

const baseName = (path: string) => path.split('/').filter(Boolean).pop() ?? path
const parentDir = (absPath: string) => absPath.replace(/\/[^/]*$/, '') || '/'

/**
 * One data source as a lazily expanded tree: a folder's entries are read when it is opened,
 * never the whole library up front. The folders above a selected file open on their own.
 */
function SourceTree({ source, selection, onSelect, refreshTick, words }: {
  source: LibrarySource
  selection: NotesSelection | null
  onSelect: (next: NotesSelection) => void
  refreshTick?: number
  words: (typeof libraryMessages)[keyof typeof libraryMessages]
}) {
  const [entries, setEntries] = React.useState<Record<string, LibraryEntry[] | 'loading' | { error: string }>>({})
  const [open, setOpen] = React.useState<Record<string, boolean>>({ '': true })
  const selectedPath = selection?.source === source.id ? selection.path : null

  React.useEffect(() => {
    if (!selectedPath) return
    const parts = selectedPath.split('/').slice(0, -1)
    setOpen((cur) => {
      const next = { ...cur }
      parts.forEach((_, i) => { next[parts.slice(0, i + 1).join('/')] = true })
      return next
    })
  }, [selectedPath])

  // Read each opened folder once; a data sync re-reads the folders that are open.
  const entriesRef = React.useRef(entries)
  entriesRef.current = entries
  const syncedTick = React.useRef(refreshTick)
  const openKey = Object.keys(open).filter((dir) => open[dir]).sort().join('\n')
  React.useEffect(() => {
    const resync = syncedTick.current !== refreshTick
    syncedTick.current = refreshTick
    const controller = new AbortController()
    for (const dir of openKey.split('\n')) {
      // A read cut off by the previous run (aborted) is still 'loading': read it again.
      const have = entriesRef.current[dir]
      if (have && have !== 'loading' && !resync) continue
      if (!have) setEntries((cur) => ({ ...cur, [dir]: 'loading' }))
      void fetchLibraryList(source.id, dir, controller.signal)
        .then((list) => { if (!controller.signal.aborted) setEntries((cur) => ({ ...cur, [dir]: list })) })
        .catch((err) => { if (!controller.signal.aborted) setEntries((cur) => ({ ...cur, [dir]: { error: humanizeError(err) } })) })
    }
    return () => controller.abort()
  }, [source.id, openKey, refreshTick])

  const renderDir = (dir: string, depth: number): React.ReactNode => {
    const list = entries[dir]
    if (!list || list === 'loading') return <div className="px-2 py-1 text-[11px] text-[var(--text-muted)]" style={{ paddingLeft: 8 + depth * 12 }}>{words.loading}</div>
    if (!Array.isArray(list)) return <div role="alert" className="px-2 py-1 text-[11px] text-[var(--status-danger)]" style={{ paddingLeft: 8 + depth * 12 }}>{list.error}</div>
    const visible = list.filter((entry) => {
      if (entry.name.startsWith('.')) return false
      if (entry.kind === 'dir') return true
      return !/\.(?:json|ya?ml|toml|lock|ini|cfg|log|DS_Store)$/i.test(entry.name)
    })
    if (visible.length === 0 && depth === 0) return <div className="px-2 py-1 text-[11px] text-[var(--text-muted)]">{words.sourceEmpty}</div>
    return visible.map((entry) => {
      if (entry.kind === 'dir') {
        const isOpen = Boolean(open[entry.path])
        return (
          <React.Fragment key={entry.path}>
            <button
              type="button"
              onClick={() => setOpen((cur) => ({ ...cur, [entry.path]: !isOpen }))}
              aria-expanded={isOpen}
              className="w-full flex items-center gap-1.5 rounded-[8px] px-2 py-1.5 text-left text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              style={{ paddingLeft: 8 + depth * 12 }}
            >
              {isOpen ? <FolderOpen className="h-3.5 w-3.5 shrink-0 opacity-70" /> : <Folder className="h-3.5 w-3.5 shrink-0 opacity-70" />}
              <span className="truncate">{entry.name}</span>
            </button>
            {isOpen && renderDir(entry.path, depth + 1)}
          </React.Fragment>
        )
      }
      const selected = selectedPath === entry.path
      return (
        <button
          key={entry.path}
          type="button"
          onClick={() => onSelect({ source: source.id, path: entry.path })}
          aria-current={selected ? 'true' : undefined}
          className={cn(
            'w-full flex items-center gap-1.5 rounded-[8px] px-2 py-1.5 text-left text-[13px] transition-colors cursor-pointer focus:outline-none',
            selected
              ? 'bg-[var(--bg-pill)] text-[var(--text-primary)] font-semibold'
              : 'text-[var(--text-body)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
          )}
          style={{ paddingLeft: 8 + depth * 12 }}
        >
          <FileText className="h-3.5 w-3.5 shrink-0 opacity-70" />
          <span className="truncate">{entry.name.replace(/\.md$/i, '')}</span>
        </button>
      )
    })
  }

  return <div className="space-y-0.5">{renderDir('', 0)}</div>
}


interface NotesViewProps {
  connected: boolean
  sources: LibrarySource[]
  selection: NotesSelection | null
  onSelect: (selection: NotesSelection) => void
  onOpenExternal: (path: string) => void
  refreshTick?: number
}

/** Independent L1 「笔记」 (shown only when external note libraries are mounted), browsed folder by folder. */
export function NotesView({ connected, sources, selection, onSelect, onOpenExternal, refreshTick }: NotesViewProps) {
  const words = libraryMessages[libraryLocale()]
  const [file, setFile] = React.useState<{ key: string; file: LibraryFile | null; error: string | null } | null>(null)
  const key = connected && selection?.path ? `${selection.source}\n${selection.path}` : null

  React.useEffect(() => {
    if (!key) {
      setFile(null)
      return
    }
    const [source, path] = key.split('\n')
    const controller = new AbortController()
    setFile((cur) => (cur?.key === key ? cur : { key, file: null, error: null }))
    void readLibraryFile(source, path, controller.signal)
      .then((f) => { if (!controller.signal.aborted) setFile({ key, file: f, error: null }) })
      .catch((err) => { if (!controller.signal.aborted) setFile({ key, file: null, error: humanizeError(err) }) })
    return () => controller.abort()
  }, [key, refreshTick])

  const open = file?.key === key ? file?.file ?? null : null
  const error = file?.key === key ? file?.error ?? null : null
  const title = selection?.path ? baseName(selection.path) : sources.find((s) => s.id === selection?.source)?.title ?? words.notesTitle

  return (
    <div className="flex-1 min-w-0 h-full flex">
      <aside className="elevated-panel-side shrink-0 h-full flex flex-col overflow-hidden">
        <header data-tauri-drag-region="deep" className="h-[52px] shrink-0 px-4 flex items-center justify-between gap-2 select-none">
          <h1 className="text-[15px] font-semibold text-[var(--text-primary)]">{words.notesTitle}</h1>
        </header>
        <nav aria-label={words.notesTitle} className="flex-1 overflow-y-auto scroll-none px-3 pb-4 space-y-4">
          {sources.map((src) => (
            <div key={src.id} className="space-y-1">
              <div className="px-2 text-[11px] font-medium text-[var(--text-muted)]">{words.sourceGroup(src.title)}</div>
              <SourceTree source={src} selection={selection} onSelect={onSelect} refreshTick={refreshTick} words={words} />
            </div>
          ))}
        </nav>
      </aside>

      <div className="elevated-panel flex-1 min-w-0 h-full flex flex-col overflow-hidden">
        <header data-tauri-drag-region="deep" className="h-[52px] shrink-0 px-5 flex items-center justify-between gap-3 select-none">
          <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate">{title}</span>
          {open && (
            <div className="flex items-center gap-1 shrink-0">
              <Button
                size="icon"
                variant="ghost"
                aria-label={words.revealFolder}
                tooltip={words.revealFolder}
                onClick={() => onOpenExternal(parentDir(open.absPath))}
              >
                <FolderOpen className="h-4 w-4" />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                aria-label={words.openExternal}
                tooltip={words.openExternal}
                onClick={() => onOpenExternal(open.absPath)}
              >
                <ExternalLink className="h-4 w-4" />
              </Button>
            </div>
          )}
        </header>
        <ScrollArea viewportClassName="px-8 pb-12 pt-4">
          <div className="mx-auto max-w-[660px]">
            {!selection?.path ? (
              <div className="py-12 text-center text-[13px] text-[var(--text-secondary)]">{words.pickNote}</div>
            ) : error ? (
              <ContentUnavailable title={error} />
            ) : !open ? (
              <div className="py-12 text-center text-[12px] text-[var(--text-secondary)]">{words.loading}</div>
            ) : (
              <SourcePreview file={open} />
            )}
          </div>
        </ScrollArea>
      </div>
    </div>
  )
}
