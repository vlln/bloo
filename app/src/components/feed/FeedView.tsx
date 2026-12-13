import * as React from 'react'
import {
  Heart,
  MessageCircle,
  Quote,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react'
import whaleAvatarUrl from '@/assets/whale-avatar.png'
import { Button, IconAction } from '@/components/ui/button'
import { PageShell } from '@/components/ui/page-shell'
import { PopoverMenu } from '@/components/ui/popover-menu'
import { ContentUnavailable } from '@/components/ui/content-unavailable'
import { TopSegmentedTabs } from '@/components/ui/view-top-bar'
import { MarkdownText } from '@/components/chat/MarkdownText'
import { RichCard } from '@/components/chat/RichCard'
import { ActivityTimeline } from '@/components/feed/ActivityTimeline'
import { feedLocale, feedMessages } from '@/components/feed/feed-text'
import { formatShortTime } from '@/lib/format-time'
import {
  fetchFeed,
  fetchFeedPreferences,
  markFeedRead,
  postFeedComment,
  saveFeedPreferences,
  toggleFeedLike,
  type FeedEntry,
  type FeedMedia,
} from '@/lib/growth-api'
import { cn } from '@/lib/utils'

export interface FeedViewProps {
  connected: boolean
  focusEntryId?: string | null
  focusTab?: { tab: 'posts' | 'activity'; nonce: number } | null
  refreshTick?: number
  onBringToChat: (entry: FeedEntry) => void
  onOpenMatter?: (id: string) => void
  onUnreadChange?: (count: number) => void
  onToast?: (msg: string) => void
}

function formatFeedAgo(iso: string, locale: string, t: (typeof feedMessages)['zh']): string {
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

function isLongFeedBody(body: string): boolean {
  const trimmed = body.trim()
  if (!trimmed) return false
  const lineBreaks = (trimmed.match(/\n/g) || []).length
  return trimmed.length > 220 || lineBreaks >= 5
}

function FeedMediaGrid({ media }: { media: FeedMedia[] }) {
  if (!media.length) return null
  if (media.length === 1) {
    const item = media[0]
    if (item.kind === 'video') {
      return (
        <div className="mt-2.5 overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-black/5">
          <video
            src={item.url}
            controls
            playsInline
            preload="metadata"
            className="w-full max-h-[380px] object-contain"
          />
        </div>
      )
    }
    return (
      <div className="mt-2.5 overflow-hidden rounded-xl border border-[var(--border-hairline)]">
        <img
          src={item.url}
          alt={item.alt || ''}
          className="w-full max-h-[380px] object-cover"
          loading="lazy"
        />
      </div>
    )
  }

  return (
    <div className="mt-2.5 grid grid-cols-2 gap-1.5">
      {media.slice(0, 4).map((item, idx) => (
        <div
          key={`${item.url}-${idx}`}
          className="overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)]"
        >
          {item.kind === 'video' ? (
            <video
              src={item.url}
              controls
              playsInline
              preload="metadata"
              className="w-full aspect-[4/3] object-cover"
            />
          ) : (
            <img
              src={item.url}
              alt={item.alt || ''}
              className="w-full aspect-[4/3] object-cover"
              loading="lazy"
            />
          )}
        </div>
      ))}
    </div>
  )
}

export function FeedView({
  connected,
  focusEntryId,
  focusTab,
  refreshTick = 0,
  onBringToChat,
  onOpenMatter,
  onUnreadChange,
  onToast,
}: FeedViewProps) {
  const locale = feedLocale()
  const t = feedMessages[locale]

  const [tab, setTab] = React.useState<'posts' | 'activity'>('posts')
  React.useEffect(() => {
    if (focusTab?.tab) setTab(focusTab.tab)
  }, [focusTab])
  const [entries, setEntries] = React.useState<FeedEntry[]>([])
  const [nextCursor, setNextCursor] = React.useState<string | null>(null)
  const [loading, setLoading] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [expandedBodies, setExpandedBodies] = React.useState<Record<string, boolean>>({})
  const [openComments, setOpenComments] = React.useState<Record<string, boolean>>({})
  const [commentDrafts, setCommentDrafts] = React.useState<Record<string, string>>({})
  const [sendingCommentId, setSendingCommentId] = React.useState<string | null>(null)

  // Feed preferences anchored popover state
  const [prefsOpen, setPrefsOpen] = React.useState(false)
  const [prefsDraft, setPrefsDraft] = React.useState('')
  const [prefsSaving, setPrefsSaving] = React.useState(false)

  React.useEffect(() => {
    if (!prefsOpen) return
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (target?.closest('[data-feed-prefs-popover], [data-feed-prefs-trigger]')) return
      setPrefsOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPrefsOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [prefsOpen])

  const loadFeed = React.useCallback(async (append = false, cursor?: string | null) => {
    if (!connected) return
    setLoading(true)
    setError(null)
    try {
      const res = await fetchFeed({ limit: 30, before: append ? cursor : null })
      setEntries((prev) => (append ? [...prev, ...res.entries] : res.entries))
      setNextCursor(res.nextCursor)
      onUnreadChange?.(res.unreadCount)
      if (!append && res.unreadCount > 0 && res.entries.length > 0) {
        markFeedRead(res.entries[0].id)
          .then((r) => onUnreadChange?.(r.unreadCount))
          .catch(() => {})
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [connected, onUnreadChange])

  React.useEffect(() => {
    void loadFeed(false)
  }, [loadFeed, refreshTick])

  React.useEffect(() => {
    if (!focusEntryId) return
    const el = document.querySelector(`[data-feed-id="${CSS.escape(focusEntryId)}"]`)
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [focusEntryId, entries])

  const handleOpenPrefs = async () => {
    if (prefsOpen) {
      setPrefsOpen(false)
      return
    }
    setPrefsOpen(true)
    try {
      const res = await fetchFeedPreferences()
      setPrefsDraft(res.content || '')
    } catch {
      // Keep existing draft on transient error
    }
  }

  const handleSavePrefs = async () => {
    setPrefsSaving(true)
    try {
      await saveFeedPreferences(prefsDraft)
      setPrefsOpen(false)
      onToast?.(t.prefsSaved)
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : t.toastFailed)
    } finally {
      setPrefsSaving(false)
    }
  }

  const handleToggleLike = async (entry: FeedEntry) => {
    const nextLiked = !entry.liked
    setEntries((prev) => prev.map((e) => (e.id === entry.id ? { ...e, liked: nextLiked } : e)))
    try {
      const res = await toggleFeedLike(entry.id, nextLiked)
      setEntries((prev) => prev.map((e) => (e.id === entry.id ? res.entry : e)))
    } catch (err) {
      setEntries((prev) => prev.map((e) => (e.id === entry.id ? { ...e, liked: !nextLiked } : e)))
      onToast?.(err instanceof Error ? err.message : t.toastFailed)
    }
  }

  const handleSubmitComment = async (entryId: string) => {
    const text = (commentDrafts[entryId] || '').trim()
    if (!text || sendingCommentId === entryId) return
    setSendingCommentId(entryId)
    try {
      const res = await postFeedComment(entryId, text)
      setEntries((prev) => prev.map((e) => (e.id === entryId ? res.entry : e)))
      setCommentDrafts((prev) => ({ ...prev, [entryId]: '' }))
      setOpenComments((prev) => ({ ...prev, [entryId]: true }))
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : t.toastFailed)
    } finally {
      setSendingCommentId(null)
    }
  }

  return (
    <PageShell
      title={t.title}
      icon={<Sparkles className="h-[22px] w-[22px]" strokeWidth={2.1} />}
      iconColor="var(--nav-feed)"
      center={
        <TopSegmentedTabs
          value={tab}
          onChange={setTab}
          ariaLabel={t.title}
          options={[
            { value: 'posts', label: t.tabPosts },
            { value: 'activity', label: t.tabActivity },
          ]}
        />
      }
      trailing={
        tab === 'posts' ? (
        <div className="relative flex items-center">
          <Button
            variant="chrome"
            size="icon"
            data-feed-prefs-trigger
            aria-expanded={prefsOpen}
            onClick={() => void handleOpenPrefs()}
            title={t.prefsButton}
            aria-label={t.prefsButton}
            className={cn(prefsOpen && 'text-[var(--text-primary)]')}
          >
            <SlidersHorizontal className="h-4 w-4" />
          </Button>

          {prefsOpen && (
            <PopoverMenu
              role="region"
              aria-label={t.prefsTitle}
              data-feed-prefs-popover
              className="absolute right-0 top-[44px] z-40 w-[340px] max-w-[calc(100vw-32px)] p-0 overflow-hidden"
            >
              <div className="px-4 pt-3.5 pb-1">
                <div className="text-[13px] font-semibold text-[var(--text-primary)]">{t.prefsTitle}</div>
                <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--text-muted)]">{t.prefsHint}</p>
              </div>
              <div className="px-4 py-2.5">
                <textarea
                  value={prefsDraft}
                  onChange={(e) => setPrefsDraft(e.target.value)}
                  placeholder={t.prefsPlaceholder}
                  rows={5}
                  className="w-full resize-none rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-3 py-2 text-[12.5px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
                />
              </div>
              <div className="flex items-center justify-end gap-2 px-4 pb-3.5 pt-0.5">
                <Button variant="ghost" size="sm" onClick={() => setPrefsOpen(false)} disabled={prefsSaving}>
                  {t.cancel}
                </Button>
                <Button variant="primary" size="sm" onClick={() => void handleSavePrefs()} disabled={prefsSaving}>
                  {prefsSaving ? t.saving : t.save}
                </Button>
              </div>
            </PopoverMenu>
          )}
        </div>
        ) : undefined
      }
    >
      {tab === 'activity' ? (
        <ActivityTimeline
          connected={connected}
          refreshTick={refreshTick}
          onOpenMatter={onOpenMatter}
          onToast={onToast}
        />
      ) : (
        <>
          {error && entries.length === 0 && (
            <ContentUnavailable title={error} />
          )}

          {!loading && entries.length === 0 && !error && (
            <div className="py-16 text-center">
              <Sparkles className="h-5 w-5 mx-auto mb-2.5 text-[var(--text-muted)]" />
              <p className="text-[14px] font-medium text-[var(--text-primary)]">{t.emptyTitle}</p>
            </div>
          )}

          <div className="divide-y divide-[var(--border-hairline)]">
            {entries.map((entry) => {
              const comments = entry.comments ?? []
              const commentOpen = Boolean(openComments[entry.id])
              const bodyText = entry.body?.trim() || ''
              const foldable = isLongFeedBody(bodyText)
              const bodyExpanded = Boolean(expandedBodies[entry.id])

              return (
                <article
                  key={entry.id}
                  data-feed-id={entry.id}
                  className={cn(
                    'py-5 flex items-start gap-3 transition-colors',
                    focusEntryId === entry.id && 'animate-card-pulse',
                  )}
                >
                  <img
                    src={whaleAvatarUrl}
                    alt=""
                    className="h-10 w-10 rounded-full object-cover shrink-0 border border-[var(--border-hairline)]"
                  />

                  <div className="min-w-0 flex-1">
                    {/* Author name (left) + Ivory-style timestamp (right) */}
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="text-[13px] font-bold text-[var(--text-primary)] truncate">
                        {t.commentWhale}
                      </span>
                      <span className="text-[12px] text-[var(--text-muted)] shrink-0 tabular-nums">
                        {formatFeedAgo(entry.ts, locale, t)}
                      </span>
                    </div>

                    {/* Natural Moments-style body with Show more collapse for long text */}
                    {bodyText && (
                      <div className="mt-1">
                        <div
                          className={cn(
                            'text-[14px] leading-[1.6] text-[var(--text-primary)]',
                            foldable && !bodyExpanded && 'line-clamp-5',
                          )}
                        >
                          <MarkdownText text={bodyText} />
                        </div>
                        {foldable && (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedBodies((prev) => ({ ...prev, [entry.id]: !prev[entry.id] }))
                            }
                            className="mt-1 text-[12.5px] font-medium text-[var(--accent-primary)] hover:underline cursor-pointer"
                          >
                            {bodyExpanded ? t.showLess : t.showMore}
                          </button>
                        )}
                      </div>
                    )}

                    {/* Optional photo / video attachments */}
                    {entry.media && entry.media.length > 0 && (
                      <FeedMediaGrid media={entry.media} />
                    )}

                    {/* Optional embedded RichCard */}
                    {entry.card && (
                      <div className="mt-2.5">
                        <RichCard card={entry.card} />
                      </div>
                    )}

                    {/* Spaced bottom action bar: comment + like + share to chat */}
                    <div className="mt-3 -ml-1.5 flex items-center gap-10">
                      <IconAction
                        label={t.comment}
                        data-feed-comment-trigger={entry.id}
                        active={commentOpen}
                        aria-expanded={commentOpen}
                        badge={comments.length > 0 ? <span className="text-[12px] tabular-nums">{comments.length}</span> : undefined}
                        onClick={() => setOpenComments((prev) => (prev[entry.id] ? {} : { [entry.id]: true }))}
                      >
                        <MessageCircle className="h-4 w-4 shrink-0" />
                      </IconAction>
                      <IconAction
                        label={t.like}
                        tone="danger"
                        active={Boolean(entry.liked)}
                        aria-pressed={Boolean(entry.liked)}
                        onClick={() => void handleToggleLike(entry)}
                      >
                        <Heart className={cn('h-4 w-4 shrink-0', entry.liked && 'fill-current')} />
                      </IconAction>
                      <IconAction
                        label={t.discuss}
                        onClick={() => onBringToChat(entry)}
                      >
                        <Quote className="h-4 w-4 shrink-0" />
                      </IconAction>
                    </div>

                    {/* Borderless reply composer separated from historical comment timeline */}
                    {commentOpen && (
                      <div
                        data-feed-comment-box={entry.id}
                        className="mt-3 border-t border-[var(--border-hairline)] pt-3 animate-fade-up"
                      >
                        <form
                          className="flex items-center gap-2"
                          onSubmit={(e) => {
                            e.preventDefault()
                            void handleSubmitComment(entry.id)
                          }}
                        >
                          <span className="h-6 w-6 rounded-full bg-[var(--bg-active)] text-[var(--text-secondary)] text-[10.5px] font-medium flex items-center justify-center shrink-0">
                            {t.commentOwner}
                          </span>
                          <input
                            type="text"
                            autoFocus
                            aria-label={t.comment}
                            placeholder={t.commentPlaceholder}
                            value={commentDrafts[entry.id] || ''}
                            onChange={(e) => setCommentDrafts((prev) => ({ ...prev, [entry.id]: e.target.value }))}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') {
                                e.preventDefault()
                                setOpenComments((prev) => ({ ...prev, [entry.id]: false }))
                              }
                            }}
                            disabled={sendingCommentId === entry.id || !connected}
                            className="flex-1 min-w-0 bg-transparent py-1 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
                          />
                          {(commentDrafts[entry.id] || '').trim().length > 0 && (
                            <Button
                              type="submit"
                              variant="solid"
                              size="sm"
                              disabled={sendingCommentId === entry.id || !connected}
                              className="h-7 rounded-full px-3 text-[12px] shrink-0"
                            >
                              {t.send}
                            </Button>
                          )}
                        </form>

                        {comments.length > 0 && (
                          <div className="mt-3 border-t border-[var(--border-hairline)] pt-3">
                            {comments.map((c, idx) => {
                              const hasNext = idx < comments.length - 1
                              return (
                                <div key={c.id} className="flex items-stretch gap-2">
                                  <div className="flex flex-col items-center shrink-0">
                                    {c.author === 'whale' ? (
                                      <img
                                        src={whaleAvatarUrl}
                                        alt=""
                                        className="mt-0.5 h-6 w-6 rounded-full object-cover shrink-0 border border-[var(--border-hairline)]"
                                      />
                                    ) : (
                                      <span className="mt-0.5 h-6 w-6 rounded-full bg-[var(--bg-active)] text-[var(--text-secondary)] text-[10.5px] font-medium flex items-center justify-center shrink-0">
                                        {t.commentOwner}
                                      </span>
                                    )}
                                    {hasNext && (
                                      <span aria-hidden className="my-1 w-[1.5px] flex-1 rounded-full bg-[var(--border-subtle)]" />
                                    )}
                                  </div>
                                  <div className={cn('min-w-0 flex-1', hasNext && 'pb-3')}>
                                    <div className="flex items-baseline justify-between gap-2">
                                      <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                                        {c.author === 'whale' ? t.commentWhale : t.commentOwner}
                                      </span>
                                      {c.ts && (
                                        <span className="text-[11.5px] text-[var(--text-muted)] shrink-0 tabular-nums">
                                          {formatFeedAgo(c.ts, locale, t)}
                                        </span>
                                      )}
                                    </div>
                                    <p className="mt-0.5 text-[13px] leading-[1.55] text-[var(--text-secondary)] whitespace-pre-wrap break-words">
                                      {c.body}
                                    </p>
                                  </div>
                                </div>
                              )
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </article>
              )
            })}
          </div>

          {nextCursor && (
            <div className="flex justify-center pt-4">
              <Button variant="ghost" size="sm" onClick={() => void loadFeed(true, nextCursor)} disabled={loading}>
                {t.loadMore}
              </Button>
            </div>
          )}
        </>
      )}
    </PageShell>
  )
}
