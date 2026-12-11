import * as React from 'react'
import { ArrowLeft, ExternalLink, File, Files, FileText, FolderOpen } from 'lucide-react'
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
import { ScrollArea } from '@/components/ui/overlay-scrollbar'
import { Button } from '@/components/ui/button'
import { PageShell } from '@/components/ui/page-shell'
import { StatusBanner } from '@/components/ui/status-banner'
import { ChromePill, TopSegmentedTabs, ViewTopBar } from '@/components/ui/view-top-bar'
import { libraryLocale, libraryMessages } from './library-text'
import { SourcePreview } from './SourcePreview'

/** One file in 「文件」: `source` is `artifacts` or `attachments`, `id` that source's own id. */
export interface FilesSelection {
  source: string
  id: string
}

type Filter = 'all' | 'image' | 'text' | 'other'
const RECENT = 6
const PAGE = 30

/** `whale://files[/<source>/<id>]` → that file, or the grid (null) when no file is named. */
export function filesAddressToSelection(address: WhaleAddress): FilesSelection | null | undefined {
  if (address.kind !== 'files') return undefined
  if (!address.id || !address.path[0]) return null
  return { source: address.id, id: address.path.join('/') }
}

type Entry = LibraryFileEntry & { source: string }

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
    void Promise.all(ids.split(',').map(async (source) => (await fetchLibraryList(source, '', controller.signal)).map((e) => ({ ...(e as LibraryFileEntry), source }))))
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

/** Strip raw markdown punctuation so text thumbnails read like clean document previews. */
function cleanMarkdownExcerpt(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~>]+/g, '')
    .replace(/^\s*[-*+]\s+/gm, '· ')
    .replace(/\n{2,}/g, '\n')
    .trim()
}

/** An image card loads its picture through the local preview address only when it is shown. */
function Thumb({ entry }: { entry: Entry }) {
  const [url, setUrl] = React.useState<string | null>(null)
  React.useEffect(() => {
    if (entry.type !== 'image') return
    let live = true
    void libraryThumb(entry.source, entry.path)
      .then((u) => { if (live) setUrl(u) })
      .catch((err) => console.warn('thumbnail not served', err))
    return () => { live = false }
  }, [entry.type, entry.source, entry.path])
  if (entry.type === 'image') {
    return url
      ? <img src={url} alt="" loading="lazy" className="h-full w-full object-cover" />
      : <div className="h-full w-full bg-[var(--bg-pill)]" />
  }
  if (entry.type === 'text' && entry.excerpt) {
    return (
      <div className="h-full w-full overflow-hidden p-3.5 bg-[var(--bg-panel)]">
        <p className="text-[11.5px] leading-[1.55] text-[var(--text-secondary)] whitespace-pre-line break-words line-clamp-5">
          {cleanMarkdownExcerpt(entry.excerpt)}
        </p>
      </div>
    )
  }
  return (
    <div className="h-full w-full flex items-center justify-center text-[var(--text-muted)] bg-[var(--bg-panel)]">
      <File className="h-8 w-8" aria-hidden="true" />
    </div>
  )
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
  /** Optional switch to mounted external note libraries inside unified 「资料」. */
  hasNotes?: boolean
  onSwitchToNotes?: () => void
  refreshTick?: number
}

/** L1 「资料」: unified explicit storage surface (files, artifacts, and optional mounted notes). */
export function FilesView({
  connected,
  sources,
  selection,
  onSelect,
  onOpenExternal,
  onOpenGoal,
  onOpenMessage,
  hasNotes,
  onSwitchToNotes,
  refreshTick,
}: FilesViewProps) {
  const locale = libraryLocale()
  const words = libraryMessages[locale]
  const { entries, loaded, error, retry } = useFileEntries(connected, sources, refreshTick)
  const [filter, setFilter] = React.useState<Filter>('all')
  const [shown, setShown] = React.useState(PAGE)
  const when = (iso?: string | null) => (iso ? formatShortTime(iso, locale) : '')

  const filtered = filter === 'all' ? entries : entries.filter((e) => e.type === filter)
  const recent = filter === 'all' ? entries.slice(0, RECENT) : []
  const remaining = filter === 'all' ? entries.slice(RECENT) : filtered

  const card = (entry: Entry, key: string) => (
    <button
      key={key}
      type="button"
      onClick={() => onSelect({ source: entry.source, id: entry.path })}
      className="group text-left rounded-[var(--radius-card)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] overflow-hidden hover:border-[var(--border-subtle)] hover:shadow-[var(--shadow-control)] transition-colors cursor-pointer focus:outline-none"
    >
      <div className="h-32 border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)] overflow-hidden"><Thumb entry={entry} /></div>
      <div className="px-3 py-2.5 flex items-start gap-2 min-w-0">
        <FileText className="h-4 w-4 mt-0.5 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-[var(--text-primary)] truncate">{entry.title || entry.name}</div>
          <div className="text-[11px] text-[var(--text-muted)] truncate">
            {[entry.origin === 'delivered' ? words.originDelivered : words.originReceived, when(entry.addedAt ?? entry.mtime)].filter(Boolean).join(' · ')}
          </div>
        </div>
      </div>
    </button>
  )

  if (selection) {
    return (
      <FileDetail
        selection={selection}
        refreshTick={refreshTick}
        onBack={() => onSelect(null)}
        onOpenExternal={onOpenExternal}
        onOpenGoal={onOpenGoal}
        onOpenMessage={onOpenMessage}
      />
    )
  }

  return (
    <PageShell
      title={words.filesTitle}
      icon={<Files className="h-[22px] w-[22px]" strokeWidth={2.1} />}
      iconColor="var(--nav-files)"
      size="wide"
      contentKey={filter}
      contentClassName="space-y-7"
      center={
        <TopSegmentedTabs
          value={filter}
          onChange={(v) => { setFilter(v); setShown(PAGE) }}
          ariaLabel={words.filesTitle}
          options={[
            { value: 'all', label: words.filterAll },
            { value: 'image', label: words.filterImage },
            { value: 'text', label: words.filterText },
            { value: 'other', label: words.filterOther },
          ]}
        />
      }
      trailing={
        hasNotes && onSwitchToNotes ? (
          <TopSegmentedTabs
            value="files"
            onChange={(v) => { if (v === 'notes') onSwitchToNotes() }}
            ariaLabel={words.filesTitle}
            options={[
              { value: 'files', label: words.resourcesFiles },
              { value: 'notes', label: words.notesTitle },
            ]}
          />
        ) : undefined
      }
    >
      {error && <StatusBanner message={error} action={<Button size="sm" variant="ghost" onClick={retry}>{words.retry}</Button>} />}
          {!loaded ? (
            <p role="status" className="py-12 text-center text-[12px] text-[var(--text-secondary)]">{words.loading}</p>
          ) : entries.length === 0 && !error ? (
            <p className="py-12 text-center text-[13px] text-[var(--text-secondary)]">{words.filesEmpty}</p>
          ) : (
            <>
              {recent.length > 0 && (
                <section aria-label={words.recent} className="space-y-3">
                  <h2 className="section-heading-things">{words.recent}</h2>
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-4">{recent.map((e) => card(e, `r:${e.source}:${e.path}`))}</div>
                </section>
              )}
              {remaining.length > 0 && (
                <section aria-label={words.all} className="space-y-3">
                  {recent.length > 0 && <h2 className="section-heading-things">{words.all}</h2>}
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-4">{remaining.slice(0, shown).map((e) => card(e, `a:${e.source}:${e.path}`))}</div>
                  {remaining.length > shown && (
                    <div className="pt-2 text-center"><Button size="sm" variant="ghost" onClick={() => setShown((n) => n + PAGE)}>{words.loadMore}</Button></div>
                  )}
                </section>
              )}
            </>
          )}
    </PageShell>
  )
}

function FileDetail({ selection, refreshTick, onBack, onOpenExternal, onOpenGoal, onOpenMessage }: {
  selection: FilesSelection
  refreshTick?: number
  onBack: () => void
  onOpenExternal: (path: string) => void
  onOpenGoal: (goalId: string) => void
  onOpenMessage: (ref: { sessionId: string; seq: number }) => void
}) {
  const locale = libraryLocale()
  const words = libraryMessages[locale]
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
  const when = (iso?: string | null) => (iso ? formatShortTime(iso, locale) : '')

  return (
    <div className="elevated-panel flex-1 min-w-0 h-full flex flex-col overflow-hidden relative">
      <ViewTopBar
        leading={
          <ChromePill onClick={onBack} aria-label={words.back} className="px-3 text-[12.5px] font-medium">
            <ArrowLeft className="h-3.5 w-3.5 -ml-0.5 shrink-0" />
            <span>{words.back}</span>
          </ChromePill>
        }
        center={
          <span className="text-[13.5px] font-semibold text-[var(--text-primary)] truncate max-w-[260px]">
            {file?.title || file?.name || ''}
          </span>
        }
        trailing={
          file ? (
            <>
              <Button size="sm" variant="secondary" onClick={() => onOpenExternal(file.absPath.replace(/\/[^/]*$/, '') || '/')}>
                <FolderOpen className="h-3.5 w-3.5" />
                {words.revealFolder}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => onOpenExternal(file.absPath)}>
                <ExternalLink className="h-3.5 w-3.5" />
                {words.openExternal}
              </Button>
            </>
          ) : undefined
        }
      />
      <ScrollArea topInset={56} viewportClassName="px-6 pb-8 pt-[64px]">
        <div className="mx-auto max-w-[720px] space-y-4">
          {error ? (
            <StatusBanner message={error} />
          ) : !file ? (
            <p role="status" className="py-12 text-center text-[12px] text-[var(--text-secondary)]">{words.loading}</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={file.origin === 'delivered' ? 'accent' : 'neutral'}>{file.origin === 'delivered' ? words.originDelivered : words.originReceived}</Badge>
                {file.goal && (
                  <button type="button" onClick={() => onOpenGoal(file.goal!.id)} className="text-[12px] text-[var(--accent-primary)] hover:underline cursor-pointer">
                    {words.ownerGoal(file.goal.title || file.goal.id)}
                  </button>
                )}
              </div>
              {file.summary && <p className="text-[13px] text-[var(--text-secondary)]">{file.summary}</p>}
              {(file.origins?.length ?? 0) > 0 && (
                <section aria-label={file.origin === 'delivered' ? words.delivery : words.receipts} className="space-y-1">
                  <h2 className="px-1 text-[11px] font-medium text-[var(--text-secondary)]">{file.origin === 'delivered' ? words.delivery : words.receipts}</h2>
                  <div className="glass-surface rounded-[14px] divide-y divide-[var(--border-hairline)] overflow-hidden">
                    {file.origins!.map((o, i) => (
                      <div key={i} className="px-4 py-2 flex items-center justify-between gap-3 text-[12px]">
                        <span className="text-[var(--text-secondary)]">{[when(o.at), o.channel ? words.viaChannel(o.channel) : ''].filter(Boolean).join(' · ')}</span>
                        {o.ref && <Button size="sm" variant="ghost" onClick={() => onOpenMessage(o.ref!)}>{file.origin === 'delivered' ? words.viewDelivery : words.viewMessage}</Button>}
                      </div>
                    ))}
                  </div>
                </section>
              )}
              <div className={cn(file.kind === 'image' && 'pt-1')}><SourcePreview file={file} /></div>
            </>
          )}
        </div>
      </ScrollArea>
    </div>
  )
}
