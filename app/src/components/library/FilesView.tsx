import * as React from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, ExternalLink, File, Files, FileText, FolderOpen, Image as ImageIcon, Quote, X } from 'lucide-react'
import {
  fetchLibraryList,
  libraryThumb,
  readLibraryFile,
  type LibraryFile,
  type LibraryFileEntry,
  type LibrarySource,
} from '@/lib/gateway'
import type { WhaleAddress } from '@/lib/whale-nav'
import { formatShortTime } from '@/lib/format-time'
import { humanizeError } from '@/lib/humanize-error'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/overlay-scrollbar'
import { PageShell } from '@/components/ui/page-shell'
import { PopoverMenu, PopoverMenuItem } from '@/components/ui/popover-menu'
import { SectionHeader } from '@/components/ui/section-header'
import { StatusBanner } from '@/components/ui/status-banner'
import { ChromePill, TopSegmentedTabs } from '@/components/ui/view-top-bar'
import { libraryLocale, libraryMessages } from './library-text'
import { SourcePreview } from './SourcePreview'

/** One file in 「资料」: `source` is `artifacts` or `attachments`, `id` that source's own id. */
export interface FilesSelection {
  source: string
  id: string
}

type OriginFilter = 'all' | 'delivered' | 'received'
type TypeFilter = 'all' | 'text' | 'image' | 'other'
type TimeBucketKey = 'today' | 'week' | 'earlier'
const PREVIEW_LIST_LIMIT = 5
const PREVIEW_GRID_LIMIT = 6
const PAGE = 60

/** `whale://files[/<source>/<id>]` → that file, or the list (null) when no file is named. */
export function filesAddressToSelection(address: WhaleAddress): FilesSelection | null | undefined {
  if (address.kind !== 'files') return undefined
  if (!address.id || !address.path[0]) return null
  return { source: address.id, id: address.path.join('/') }
}

type Entry = LibraryFileEntry & { source: string }

function entryOriginOf(entry: Entry): 'delivered' | 'received' {
  if (entry.origin === 'delivered' || entry.origin === 'received') return entry.origin
  return entry.source === 'artifacts' ? 'delivered' : 'received'
}

function parentDirOf(absPath: string): string {
  return absPath.replace(/\/[^/]*$/, '') || '/'
}

/** Every file source merged, newest first. */
function useFileEntries(connected: boolean, sources: LibrarySource[], refreshTick?: number) {
  const [entries, setEntries] = React.useState<Entry[]>([])
  const [loaded, setLoaded] = React.useState(false)
  const [error, setError] = React.useState('')
  const [reload, setReload] = React.useState(0)
  const ids = sources.map((s) => s.id).join(',')
  React.useEffect(() => {
    if (!connected || !ids) return
    const controller = new AbortController()
    void Promise.all(
      ids
        .split(',')
        .map(async (source) => (await fetchLibraryList(source, '', controller.signal)).map((e) => ({ ...(e as LibraryFileEntry), source }))),
    )
      .then((lists) => {
        if (controller.signal.aborted) return
        setEntries(lists.flat().sort((a, b) => String(b.addedAt ?? b.mtime).localeCompare(String(a.addedAt ?? a.mtime))))
        setError('')
        setLoaded(true)
      })
      .catch((err) => {
        if (controller.signal.aborted) return
        setError(humanizeError(err))
        setLoaded(true)
      })
    return () => controller.abort()
  }, [connected, ids, refreshTick, reload])
  return { entries, loaded: loaded || !ids, error, retry: () => setReload((n) => n + 1) }
}

/** Strip raw markdown punctuation so text previews read cleanly. */
function cleanMarkdownExcerpt(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~>]+/g, '')
    .replace(/^\s*[-*+]\s+/gm, '· ')
    .replace(/\s+/g, ' ')
    .trim()
}

const thumbUrlCache = new Map<string, string>()

/** Lazy thumbnail loader with module-level URL cache so tab/filter switches show images in 0ms. */
function ImageThumb({ entry, className }: { entry: Entry; className?: string }) {
  const cacheKey = `${entry.source}\n${entry.path}`
  const [url, setUrl] = React.useState<string | null>(() => thumbUrlCache.get(cacheKey) ?? null)
  React.useEffect(() => {
    if (entry.type !== 'image') return
    const cached = thumbUrlCache.get(cacheKey)
    if (cached) {
      setUrl(cached)
      return
    }
    let live = true
    void libraryThumb(entry.source, entry.path)
      .then((u) => {
        if (u) thumbUrlCache.set(cacheKey, u)
        if (live) setUrl(u)
      })
      .catch(() => {})
    return () => { live = false }
  }, [cacheKey, entry.type, entry.source, entry.path])
  if (!url) {
    return (
      <div className={cn('flex items-center justify-center bg-[var(--bg-pill)] text-[var(--text-muted)]', className)}>
        <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />
      </div>
    )
  }
  return <img src={url} alt="" loading="lazy" className={cn('object-cover', className)} />
}

function groupByTimeBucket(
  list: Entry[],
  words: (typeof libraryMessages)[keyof typeof libraryMessages],
): Array<{ key: 'today' | 'week' | 'earlier'; label: string; items: Entry[] }> {
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const dayOfWeek = (now.getDay() + 6) % 7 // Monday = 0
  const startOfWeek = startOfToday - dayOfWeek * 24 * 60 * 60 * 1000

  const today: Entry[] = []
  const week: Entry[] = []
  const earlier: Entry[] = []

  for (const entry of list) {
    const ts = Date.parse(String(entry.addedAt ?? entry.mtime ?? ''))
    if (!Number.isNaN(ts) && ts >= startOfToday) today.push(entry)
    else if (!Number.isNaN(ts) && ts >= startOfWeek) week.push(entry)
    else earlier.push(entry)
  }

  const groups: Array<{ key: 'today' | 'week' | 'earlier'; label: string; items: Entry[] }> = []
  if (today.length > 0) groups.push({ key: 'today', label: words.bucketToday, items: today })
  if (week.length > 0) groups.push({ key: 'week', label: words.bucketThisWeek, items: week })
  if (earlier.length > 0) groups.push({ key: 'earlier', label: words.bucketEarlier, items: earlier })
  return groups
}

interface FilesViewProps {
  connected: boolean
  sources: LibrarySource[]
  selection: FilesSelection | null
  onSelect: (selection: FilesSelection | null) => void
  onOpenExternal: (path: string) => void
  onOpenGoal: (goalId: string) => void
  /** Jump to the message a file came with (`whale://chat/<sessionId>#seq:<n>`). */
  onOpenMessage: (ref: { sessionId: string; seq: number }) => void
  /** Quote a file into the Chat composer (`whale://files/<source>/<path>`). */
  onQuoteFile?: (uri: string, title: string) => void
  refreshTick?: number
}

/** L1 「资料」: unified human-agent file exchange (deliverables + attachments). */
export function FilesView({
  connected,
  sources,
  selection,
  onSelect,
  onOpenExternal,
  onOpenGoal,
  onOpenMessage,
  onQuoteFile,
  refreshTick,
}: FilesViewProps) {
  const locale = libraryLocale()
  const words = libraryMessages[locale]
  const { entries, loaded, error, retry } = useFileEntries(connected, sources, refreshTick)
  const [originFilter, setOriginFilter] = React.useState<OriginFilter>('all')
  const [typeFilter, setTypeFilter] = React.useState<TypeFilter>('all')
  const [openBucket, setOpenBucket] = React.useState<TimeBucketKey | null>(null)
  const [shown, setShown] = React.useState(PAGE)
  const [ctxMenu, setCtxMenu] = React.useState<{ entry: Entry; x: number; y: number } | null>(null)

  const when = (iso?: string | null) => (iso ? formatShortTime(iso, locale) : '')

  const filtered = React.useMemo(() => {
    return entries.filter((entry) => {
      if (originFilter !== 'all' && entryOriginOf(entry) !== originFilter) return false
      if (typeFilter !== 'all' && entry.type !== typeFilter) return false
      return true
    })
  }, [entries, originFilter, typeFilter])

  const allGroups = React.useMemo(() => groupByTimeBucket(filtered, words), [filtered, words])
  const activeBucketGroup = openBucket ? allGroups.find((g) => g.key === openBucket) ?? null : null
  const previewLimit = typeFilter === 'image' ? PREVIEW_GRID_LIMIT : PREVIEW_LIST_LIMIT

  const handleOpenExternalEntry = React.useCallback(
    async (entry: Entry, revealOnly: boolean) => {
      try {
        const file = await readLibraryFile(entry.source, entry.path)
        if (!file?.absPath) return
        onOpenExternal(revealOnly ? parentDirOf(file.absPath) : file.absPath)
      } catch {
        // Ignore unreadable file errors from context menu
      }
    },
    [onOpenExternal],
  )

  const openEntryContextMenu = (entry: Entry, e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setCtxMenu({ entry, x: e.clientX, y: e.clientY })
  }

  const renderFileRow = (entry: Entry, key: string) => {
    const title = entry.title || entry.name
    const origin = entryOriginOf(entry)
    const originLabel = origin === 'delivered' ? words.originDelivered : words.originReceived
    const excerpt = entry.type === 'text' && entry.excerpt ? cleanMarkdownExcerpt(entry.excerpt) : ''
    const subtitle = excerpt && !excerpt.startsWith(title) ? excerpt : ''

    return (
      <button
        key={key}
        type="button"
        onClick={() => onSelect({ source: entry.source, id: entry.path })}
        onContextMenu={(e) => openEntryContextMenu(entry, e)}
        className="w-[calc(100%+24px)] -mx-3 flex flex-col rounded-[10px] px-3 py-2.5 text-left transition-colors hover:bg-[var(--bg-surface-hover)] cursor-pointer focus:outline-none"
      >
        <div className="flex items-center gap-3">
          {entry.type === 'image' ? (
            <ImageThumb entry={entry} className="h-7 w-7 shrink-0 rounded-[7px]" />
          ) : (
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] bg-[var(--bg-pill)] text-[var(--text-secondary)]">
              {entry.type === 'text'
                ? <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                : <File className="h-3.5 w-3.5" aria-hidden="true" />}
            </span>
          )}

          <div className="min-w-0 flex-1">
            <span className="block truncate text-[13.5px] font-medium leading-snug text-[var(--text-primary)]">
              {title}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-2 text-[12px] text-[var(--text-muted)] tabular-nums">
            {originFilter === 'all' && <span>{originLabel}</span>}
            <span>{when(entry.addedAt ?? entry.mtime)}</span>
          </div>
        </div>

        {subtitle && (
          <p className="mt-0.5 pl-10 truncate text-[12px] leading-snug text-[var(--text-secondary)]">
            {subtitle}
          </p>
        )}
      </button>
    )
  }

  const renderImageTile = (entry: Entry, key: string) => {
    const title = entry.title || entry.name
    return (
      <button
        key={key}
        type="button"
        onClick={() => onSelect({ source: entry.source, id: entry.path })}
        onContextMenu={(e) => openEntryContextMenu(entry, e)}
        className="group relative aspect-[4/3] w-full overflow-hidden rounded-[10px] bg-[var(--bg-pill)] text-left cursor-pointer focus:outline-none"
      >
        <ImageThumb entry={entry} className="h-full w-full transition-transform duration-200 group-hover:scale-[1.03]" />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 via-black/30 to-transparent px-2.5 pb-2 pt-6 opacity-0 transition-opacity duration-150 group-hover:opacity-100">
          <div className="truncate text-[12px] font-medium text-white">{title}</div>
          <div className="text-[10.5px] text-white/75 tabular-nums">{when(entry.addedAt ?? entry.mtime)}</div>
        </div>
      </button>
    )
  }

  const originOptions: Array<{ value: OriginFilter; label: string }> = [
    { value: 'all', label: words.originAll },
    { value: 'delivered', label: words.originDelivered },
    { value: 'received', label: words.originReceived },
  ]

  const typeOptions: Array<{ value: TypeFilter; label: string }> = [
    { value: 'all', label: words.filterAll },
    { value: 'text', label: words.filterText },
    { value: 'image', label: words.filterImage },
    { value: 'other', label: words.filterOther },
  ]

  const filterPills = (
    <>
      {typeOptions.map((opt) => {
        const active = typeFilter === opt.value
        return (
          <button
            key={opt.value}
            type="button"
            onClick={() => {
              setTypeFilter(opt.value)
              setShown(PAGE)
            }}
            className={cn(
              'rounded-full px-2.5 py-0.5 text-[12px] transition-colors cursor-pointer',
              active
                ? 'bg-[var(--bg-pill)] font-medium text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
            )}
          >
            {opt.label}
          </button>
        )
      })}
    </>
  )

  return (
    <PageShell
      title={activeBucketGroup ? activeBucketGroup.label : words.filesTitle}
      icon={!activeBucketGroup ? <Files className="h-[22px] w-[22px]" strokeWidth={2.1} /> : undefined}
      iconColor="var(--nav-files)"
      size="reading"
      filterBar={filterPills}
      leading={
        activeBucketGroup ? (
          <ChromePill
            onClick={() => {
              setOpenBucket(null)
              setShown(PAGE)
            }}
            aria-label={words.back}
            className="px-3 text-[12.5px] font-medium"
          >
            <ChevronLeft className="h-3.5 w-3.5 -ml-0.5 shrink-0" />
            <span>{words.filesTitle}</span>
          </ChromePill>
        ) : undefined
      }
      center={(
        <TopSegmentedTabs
          value={originFilter}
          options={originOptions}
          onChange={(v) => {
            setOriginFilter(v)
            setOpenBucket(null)
            setShown(PAGE)
          }}
        />
      )}
      overlay={(
        <>
          {selection && (
            <FilePreviewModal
              selection={selection}
              refreshTick={refreshTick}
              onClose={() => onSelect(null)}
              onOpenExternal={onOpenExternal}
              onOpenGoal={onOpenGoal}
              onOpenMessage={onOpenMessage}
              onQuoteFile={onQuoteFile}
            />
          )}
          {ctxMenu && (
            <FileContextMenu
              entry={ctxMenu.entry}
              x={ctxMenu.x}
              y={ctxMenu.y}
              words={words}
              onClose={() => setCtxMenu(null)}
              onQuote={
                onQuoteFile
                  ? () => onQuoteFile(`whale://files/${ctxMenu.entry.source}/${ctxMenu.entry.path}`, ctxMenu.entry.title || ctxMenu.entry.name)
                  : undefined
              }
              onReveal={() => void handleOpenExternalEntry(ctxMenu.entry, true)}
              onOpenExternal={() => void handleOpenExternalEntry(ctxMenu.entry, false)}
            />
          )}
        </>
      )}
    >
      {error && (
        <div className="mb-4">
          <StatusBanner
            message={error}
            action={<Button size="sm" variant="secondary" onClick={retry}>{words.retry}</Button>}
          />
        </div>
      )}

      {!loaded ? (
        <p role="status" className="py-16 text-center text-[13px] text-[var(--text-secondary)]">{words.loading}</p>
      ) : filtered.length === 0 ? (
        <p className="py-16 text-center text-[13.5px] text-[var(--text-muted)]">{words.filesEmpty}</p>
      ) : activeBucketGroup ? (
        <div className="space-y-4">
          {typeFilter === 'image' ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              {activeBucketGroup.items.slice(0, shown).map((e) => renderImageTile(e, `${e.source}:${e.path}`))}
            </div>
          ) : (
            <div className="space-y-0.5">
              {activeBucketGroup.items.slice(0, shown).map((e) => renderFileRow(e, `${e.source}:${e.path}`))}
            </div>
          )}
          {activeBucketGroup.items.length > shown && (
            <div className="pt-2 text-center">
              <Button size="sm" variant="ghost" onClick={() => setShown((n) => n + PAGE)}>
                {words.loadMore}
              </Button>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          {allGroups.map((group) => {
            const hasMore = group.items.length > previewLimit
            const shownItems = hasMore ? group.items.slice(0, previewLimit) : group.items
            return (
              <section key={group.key} className="space-y-1">
                {hasMore ? (
                  <div className="section-heading-things flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setOpenBucket(group.key)
                        setShown(PAGE)
                      }}
                      className="group/hdr inline-flex min-w-0 items-center gap-0.5 text-left transition-opacity hover:opacity-80 cursor-pointer"
                    >
                      <span className="truncate">{group.label}</span>
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-75 transition-transform duration-150 group-hover/hdr:translate-x-0.5" />
                    </button>
                  </div>
                ) : (
                  <SectionHeader title={group.label} />
                )}
                {typeFilter === 'image' ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pt-1">
                    {shownItems.map((e) => renderImageTile(e, `${e.source}:${e.path}`))}
                  </div>
                ) : (
                  <div className="space-y-0.5">
                    {shownItems.map((e) => renderFileRow(e, `${e.source}:${e.path}`))}
                  </div>
                )}
              </section>
            )
          })}
        </div>
      )}
    </PageShell>
  )
}

function FileContextMenu({
  entry,
  x,
  y,
  words,
  onClose,
  onQuote,
  onReveal,
  onOpenExternal,
}: {
  entry: Entry
  x: number
  y: number
  words: (typeof libraryMessages)[keyof typeof libraryMessages]
  onClose: () => void
  onQuote?: () => void
  onReveal: () => void
  onOpenExternal: () => void
}) {
  const menuRef = React.useRef<HTMLDivElement>(null)
  const [pos, setPos] = React.useState({ left: x, top: y })

  React.useLayoutEffect(() => {
    const el = menuRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const margin = 8
    setPos({
      left: Math.max(margin, Math.min(x, window.innerWidth - rect.width - margin)),
      top: Math.max(margin, Math.min(y, window.innerHeight - rect.height - margin)),
    })
  }, [x, y])

  React.useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current?.contains(e.target as Node)) return
      onClose()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    const onScroll = () => onClose()
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [onClose])

  if (typeof document === 'undefined' || !entry) return null

  return createPortal(
    <div
      ref={menuRef}
      style={{ left: pos.left, top: pos.top }}
      className="fixed z-[90]"
      onContextMenu={(e) => e.preventDefault()}
    >
      <PopoverMenu className="min-w-[180px] space-y-0.5" onClick={(e) => e.stopPropagation()}>
        {onQuote && (
          <PopoverMenuItem
            onClick={() => {
              onClose()
              onQuote()
            }}
          >
            <Quote className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            <span>{words.quote}</span>
          </PopoverMenuItem>
        )}
        <PopoverMenuItem
          onClick={() => {
            onClose()
            onReveal()
          }}
        >
          <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          <span>{words.revealFolder}</span>
        </PopoverMenuItem>
        <PopoverMenuItem
          onClick={() => {
            onClose()
            onOpenExternal()
          }}
        >
          <ExternalLink className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          <span>{words.openExternal}</span>
        </PopoverMenuItem>
      </PopoverMenu>
    </div>,
    document.body,
  )
}

/** In-place centered Liquid Glass preview modal (preserves list scroll position). */
function FilePreviewModal({
  selection,
  refreshTick,
  onClose,
  onOpenExternal,
  onOpenGoal,
  onOpenMessage,
  onQuoteFile,
}: {
  selection: FilesSelection
  refreshTick?: number
  onClose: () => void
  onOpenExternal: (path: string) => void
  onOpenGoal: (goalId: string) => void
  onOpenMessage: (ref: { sessionId: string; seq: number }) => void
  onQuoteFile?: (uri: string, title: string) => void
}) {
  const locale = libraryLocale()
  const words = libraryMessages[locale]
  const backdropPressRef = React.useRef(false)
  const [state, setState] = React.useState<{ key: string; file: LibraryFile | null; error: string | null } | null>(null)
  const key = `${selection.source}\n${selection.id}`

  React.useEffect(() => {
    const controller = new AbortController()
    setState((cur) => (cur?.key === key ? cur : { key, file: null, error: null }))
    void readLibraryFile(selection.source, selection.id, controller.signal)
      .then((file) => { if (!controller.signal.aborted) setState({ key, file, error: null }) })
      .catch((err) => { if (!controller.signal.aborted) setState({ key, file: null, error: humanizeError(err) }) })
    return () => controller.abort()
  }, [key, selection.source, selection.id, refreshTick])

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  if (typeof document === 'undefined') return null

  const file = state?.key === key ? state.file : null
  const error = state?.key === key ? state.error : null
  const when = (iso?: string | null) => (iso ? formatShortTime(iso, locale) : '')
  const title = file?.title || file?.name || selection.id.split('/').pop() || ''

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onMouseDown={(e) => {
        backdropPressRef.current = e.target === e.currentTarget
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && backdropPressRef.current) onClose()
        backdropPressRef.current = false
      }}
      className="fixed inset-0 z-50 bg-black/35 backdrop-blur-xs flex items-center justify-center p-5 animate-backdrop-in"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[720px] h-[82vh] liquid-glass-sheet flex flex-col overflow-hidden animate-sheet-in"
      >
        <div className="h-[52px] shrink-0 px-5 border-b border-[var(--border-hairline)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <FileText className="h-4 w-4 text-[var(--nav-files)] shrink-0" />
            <span className="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">{title}</span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {file && onQuoteFile && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  onClose()
                  onQuoteFile(`whale://files/${selection.source}/${selection.id}`, title)
                }}
              >
                <Quote className="h-3.5 w-3.5" />
                <span>{words.quote}</span>
              </Button>
            )}
            {file && (
              <>
                <Button size="sm" variant="ghost" onClick={() => onOpenExternal(parentDirOf(file.absPath))}>
                  <FolderOpen className="h-3.5 w-3.5" />
                </Button>
                <Button size="sm" variant="ghost" onClick={() => onOpenExternal(file.absPath)}>
                  <ExternalLink className="h-3.5 w-3.5" />
                </Button>
              </>
            )}
            <Button size="sm" variant="ghost" aria-label={words.close} onClick={onClose}>
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>

        <ScrollArea viewportClassName="p-5">
          {error ? (
            <StatusBanner message={error} />
          ) : !file ? (
            <p role="status" className="py-12 text-center text-[12px] text-[var(--text-secondary)]">{words.loading}</p>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={file.origin === 'delivered' ? 'accent' : 'neutral'}>
                  {file.origin === 'delivered' ? words.originDelivered : words.originReceived}
                </Badge>
                {file.goal && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose()
                      onOpenGoal(file.goal!.id)
                    }}
                    className="text-[12px] text-[var(--accent-primary)] hover:underline cursor-pointer"
                  >
                    {words.ownerGoal(file.goal.title || file.goal.id)}
                  </button>
                )}
              </div>
              {file.summary && <p className="text-[13px] text-[var(--text-secondary)]">{file.summary}</p>}
              {(file.origins?.length ?? 0) > 0 && (
                <section aria-label={file.origin === 'delivered' ? words.delivery : words.receipts} className="space-y-1">
                  <h2 className="px-1 text-[11px] font-medium text-[var(--text-secondary)]">
                    {file.origin === 'delivered' ? words.delivery : words.receipts}
                  </h2>
                  <div className="rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] divide-y divide-[var(--border-hairline)] overflow-hidden">
                    {file.origins!.map((o, i) => (
                      <div key={i} className="px-3.5 py-2 flex items-center justify-between gap-3 text-[12px]">
                        <span className="text-[var(--text-secondary)]">
                          {[when(o.at), o.channel ? words.viaChannel(o.channel) : ''].filter(Boolean).join(' · ')}
                        </span>
                        {o.ref && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              onClose()
                              onOpenMessage(o.ref!)
                            }}
                          >
                            {file.origin === 'delivered' ? words.viewDelivery : words.viewMessage}
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>
                </section>
              )}
              <div className={cn(file.kind === 'image' && 'pt-1')}>
                <SourcePreview file={file} />
              </div>
            </div>
          )}
        </ScrollArea>
      </div>
    </div>,
    document.body,
  )
}
