import * as React from 'react'
import { Check, CaretLeft as ChevronLeft, CaretRight as ChevronRight, Copy, ArrowSquareOut as ExternalLink, File, Files, FileText, FolderOpen, Image as ImageIcon, ChatCircle as MessageCircle, Quotes as Quote, Target } from '@phosphor-icons/react'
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
import { Button } from '@/components/ui/button'
import { ListRow } from '@/components/ui/list-row'
import { PageShell } from '@/components/ui/page-shell'
import { ContextMenu, PopoverMenuItem } from '@/components/ui/popover-menu'
import { ImageLightbox, ReadingModal } from '@/components/ui/reading-modal'
import { SectionHeader } from '@/components/ui/section-header'
import { ViewStateGate } from '@/components/ui/view-state'
import { TopSegmentedTabs } from '@/components/ui/view-top-bar'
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

function entryKeyOf(entry: Entry): string {
  return `${entry.source}:${entry.path}`
}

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
    if (!connected) return
    if (!ids) {
      // Sources are fetched asynchronously right after connect; avoid flashing empty state
      // before built-in sources arrive, while still settling if a host truly has none.
      const timer = window.setTimeout(() => setLoaded(true), 800)
      return () => window.clearTimeout(timer)
    }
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
  return { entries, loaded, error, retry: () => setReload((n) => n + 1) }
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
): Array<{ key: TimeBucketKey; label: string; items: Entry[] }> {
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

  const groups: Array<{ key: TimeBucketKey; label: string; items: Entry[] }> = []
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
  onOpenGoal: (goalId: string, goalTitle?: string) => void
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
  const [selectedKeys, setSelectedKeys] = React.useState<Set<string>>(() => new Set())
  const selectionAnchorRef = React.useRef<string | null>(null)
  const [ctxMenu, setCtxMenu] = React.useState<{ entry: Entry; x: number; y: number } | null>(null)

  const when = (iso?: string | null) => (iso ? formatShortTime(iso, locale) : '')

  const clearSelection = React.useCallback(() => {
    setSelectedKeys((prev) => (prev.size === 0 ? prev : new Set()))
    selectionAnchorRef.current = null
  }, [])

  React.useEffect(() => {
    clearSelection()
  }, [clearSelection, openBucket, originFilter, typeFilter])

  React.useEffect(() => {
    if (selectedKeys.size === 0) return
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (!target) return
      if (target.closest('[data-file-selectable-key]') || target.closest('[data-file-context-menu]')) return
      clearSelection()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !selection && !ctxMenu) clearSelection()
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [clearSelection, ctxMenu, selectedKeys.size, selection])

  const handleSelectItem = React.useCallback((key: string, e: React.MouseEvent) => {
    e.stopPropagation()
    if (e.shiftKey && selectionAnchorRef.current) {
      const visibleKeys = Array.from(document.querySelectorAll<HTMLElement>('[data-file-selectable-key]'))
        .map((el) => el.dataset.fileSelectableKey)
        .filter((v): v is string => Boolean(v))
      const a = visibleKeys.indexOf(selectionAnchorRef.current)
      const b = visibleKeys.indexOf(key)
      if (a !== -1 && b !== -1) {
        const [start, end] = a < b ? [a, b] : [b, a]
        const range = visibleKeys.slice(start, end + 1)
        setSelectedKeys((prev) => {
          const next = new Set(e.metaKey || e.ctrlKey ? prev : [])
          for (const k of range) next.add(k)
          return next
        })
        return
      }
    }
    if (e.metaKey || e.ctrlKey) {
      setSelectedKeys((prev) => {
        const next = new Set(prev)
        if (next.has(key)) next.delete(key)
        else next.add(key)
        return next
      })
      selectionAnchorRef.current = key
      return
    }
    setSelectedKeys(new Set([key]))
    selectionAnchorRef.current = key
  }, [])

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
    const key = entryKeyOf(entry)
    if (!selectedKeys.has(key)) {
      setSelectedKeys(new Set([key]))
      selectionAnchorRef.current = key
    }
    setCtxMenu({ entry, x: e.clientX, y: e.clientY })
  }

  const renderFileRow = (entry: Entry, key: string) => {
    const title = entry.title || entry.name
    const origin = entryOriginOf(entry)
    const originLabel = origin === 'delivered' ? words.originDelivered : words.originReceived
    const selected = selectedKeys.has(key)

    return (
      <ListRow
        key={key}
        data-file-selectable-key={key}
        selected={selected}
        onClick={(e) => handleSelectItem(key, e)}
        onDoubleClick={() => {
          clearSelection()
          onSelect({ source: entry.source, id: entry.path })
        }}
        onContextMenu={(e) => openEntryContextMenu(entry, e)}
        className="flex min-h-[36px] items-center gap-3"
      >
        {entry.type === 'image' ? (
          <ImageThumb entry={entry} className="h-5 w-5 shrink-0 rounded-[5px]" />
        ) : (
          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] bg-[var(--bg-pill)] text-[var(--text-secondary)]">
            {entry.type === 'text'
              ? <FileText className="h-3.5 w-3.5" aria-hidden="true" />
              : <File className="h-3.5 w-3.5" aria-hidden="true" />}
          </span>
        )}

        <span className="min-w-0 flex-1 truncate text-[14px] leading-snug text-[var(--text-primary)]">
          {title}
        </span>

        <div className="flex shrink-0 items-center gap-2.5 text-[12px] leading-none text-[var(--text-muted)] tabular-nums">
          {originFilter === 'all' && <span>{originLabel}</span>}
          <span>{when(entry.addedAt ?? entry.mtime)}</span>
        </div>
      </ListRow>
    )
  }

  const renderImageTile = (entry: Entry, key: string) => {
    const title = entry.title || entry.name
    const selected = selectedKeys.has(key)
    return (
      <div
        key={key}
        data-file-selectable-key={key}
        onClick={(e) => handleSelectItem(key, e)}
        onDoubleClick={() => {
          clearSelection()
          onSelect({ source: entry.source, id: entry.path })
        }}
        onContextMenu={(e) => openEntryContextMenu(entry, e)}
        className={cn(
          'group relative aspect-[4/3] w-full overflow-hidden rounded-[10px] bg-[var(--bg-pill)] text-left cursor-pointer select-none',
          selected && 'ring-2 ring-[var(--accent-primary)] ring-offset-2 ring-offset-[var(--bg-canvas)]',
        )}
      >
        <ImageThumb entry={entry} className="h-full w-full transition-transform duration-200 group-hover:scale-[1.03]" />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 via-black/30 to-transparent px-2.5 pb-2 pt-6 opacity-0 transition-opacity duration-150 group-hover:opacity-100">
          <div className="truncate text-[12px] font-medium text-white">{title}</div>
          <div className="text-[10.5px] text-white/75 tabular-nums">{when(entry.addedAt ?? entry.mtime)}</div>
        </div>
      </div>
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
      icon={!activeBucketGroup ? <Files className="h-[22px] w-[22px]" weight="duotone" /> : undefined}
      iconColor="var(--nav-files)"
      size="reading"
      filterBar={filterPills}
      leading={
        activeBucketGroup ? (
          <Button
            variant="chrome"
            onClick={() => {
              setOpenBucket(null)
              setShown(PAGE)
            }}
            aria-label={words.back}
            tooltip={words.back}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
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
            <LibraryFilePreviewModal
              selection={selection}
              refreshTick={refreshTick}
              onClose={() => onSelect(null)}
              onOpenExternal={onOpenExternal}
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
              onOpenGoal={onOpenGoal}
              onOpenMessage={onOpenMessage}
            />
          )}
        </>
      )}
    >
      <ViewStateGate
        connected={connected}
        loading={!loaded}
        error={error}
        empty={filtered.length === 0}
        onRetry={retry}
        loadingLabel={words.loading}
        emptyIcon={<Files className="h-8 w-8" />}
        emptyTitle={words.filesEmpty}
      >
        {activeBucketGroup ? (() => {
          const slice = activeBucketGroup.items.slice(0, shown)
          const imgs = slice.filter((e) => e.type === 'image')
          const docs = slice.filter((e) => e.type !== 'image')
          return (
            <div className="space-y-4">
              {imgs.length > 0 && (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  {imgs.map((e) => renderImageTile(e, entryKeyOf(e)))}
                </div>
              )}
              {docs.length > 0 && (
                <div className="space-y-0.5">
                  {docs.map((e) => renderFileRow(e, entryKeyOf(e)))}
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
          )
        })() : (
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
                {(() => {
                  const imgs = shownItems.filter((e) => e.type === 'image')
                  const docs = shownItems.filter((e) => e.type !== 'image')
                  return (
                    <div className="space-y-2.5">
                      {imgs.length > 0 && (
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pt-1">
                          {imgs.map((e) => renderImageTile(e, entryKeyOf(e)))}
                        </div>
                      )}
                      {docs.length > 0 && (
                        <div className="space-y-0.5">
                          {docs.map((e) => renderFileRow(e, entryKeyOf(e)))}
                        </div>
                      )}
                    </div>
                  )
                })()}
              </section>
            )
          })}
        </div>
      )}
      </ViewStateGate>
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
  onOpenGoal,
  onOpenMessage,
}: {
  entry: Entry
  x: number
  y: number
  words: (typeof libraryMessages)[keyof typeof libraryMessages]
  onClose: () => void
  onQuote?: () => void
  onReveal: () => void
  onOpenExternal: () => void
  onOpenGoal?: (goalId: string, goalTitle?: string) => void
  onOpenMessage?: (ref: { sessionId: string; seq: number }) => void
}) {
  const goalId = entry.goal?.id
  const canOpenMessage = Boolean(onOpenMessage)
  const canOpenGoal = Boolean(goalId && onOpenGoal)
  const hasOriginJump = canOpenMessage || canOpenGoal

  const handleOpenMessage = async () => {
    if (!onOpenMessage) return
    try {
      const file = await readLibraryFile(entry.source, entry.path)
      const msgRef = file?.origins?.find((o) => o.ref)?.ref
      if (msgRef) onOpenMessage(msgRef)
    } catch {
      // Ignore unreadable file errors from context menu
    }
  }

  return (
    <ContextMenu x={x} y={y} onClose={onClose} dataAttr={{ 'data-file-context-menu': 'true' }}>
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
      {hasOriginJump && (
        <>
          {onQuote && <div className="my-1 border-t border-[var(--border-subtle)]/70" />}
          {canOpenMessage && (
            <PopoverMenuItem
              onClick={() => {
                onClose()
                void handleOpenMessage()
              }}
            >
              <MessageCircle className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              <span>{words.viewMessage}</span>
            </PopoverMenuItem>
          )}
          {canOpenGoal && (
            <PopoverMenuItem
              onClick={() => {
                onClose()
                onOpenGoal!(goalId!, entry.goal?.title)
              }}
            >
              <Target className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
              <span>{words.viewMatter}</span>
            </PopoverMenuItem>
          )}
        </>
      )}
      <div className="my-1 border-t border-[var(--border-subtle)]/70" />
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
    </ContextMenu>
  )
}

/** Unified ReadingModal preview: pure file content, max 2 header actions (Copy + Open). */
export function LibraryFilePreviewModal({
  selection,
  refreshTick,
  onClose,
  onOpenExternal,
}: {
  selection: FilesSelection
  refreshTick?: number
  onClose: () => void
  onOpenExternal: (path: string) => void
}) {
  const words = libraryMessages[libraryLocale()]
  const [copied, setCopied] = React.useState(false)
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

  const file = state?.key === key ? state.file : null
  const error = state?.key === key ? state.error : null
  const title = file?.title || file?.name || selection.id.split('/').pop() || ''
  const copyText = file?.kind === 'text' ? file.content : ''
  const isImageHint = /\.(png|jpe?g|gif|webp|bmp|svg|avif|heic)$/i.test(selection.id)

  const handleCopy = () => {
    if (!copyText) return
    void navigator.clipboard?.writeText(copyText).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1400)
    })
  }

  if (file?.kind === 'image' || (!file && !error && isImageHint)) {
    return (
      <ImageLightbox
        src={file?.kind === 'image' ? file.dataUrl : null}
        alt={title}
        closeLabel={words.close}
        openLabel={words.openExternal}
        onOpenExternal={file ? () => onOpenExternal(file.absPath) : undefined}
        onClose={onClose}
      />
    )
  }

  return (
    <ReadingModal
      title={title}
      loading={!file && !error}
      loadingText={words.loading}
      error={error}
      body={file ? <SourcePreview file={file} /> : undefined}
      actions={
        file ? (
          <>
            {copyText && (
              <Button variant="ghost" size="sm" onClick={handleCopy}>
                {copied ? <Check className="h-3.5 w-3.5 text-[var(--status-success)]" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? words.copied : words.copy}
              </Button>
            )}
            <Button variant="secondary" size="sm" onClick={() => onOpenExternal(file.absPath)}>
              <ExternalLink className="h-3.5 w-3.5" />
              {words.openExternal}
            </Button>
          </>
        ) : undefined
      }
      onClose={onClose}
    />
  )
}
