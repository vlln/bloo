import * as React from 'react'
import {
  Heart,
  ChatCircle as MessageCircle,
  Quotes as Quote,
  Sparkle as Sparkles,
} from '@phosphor-icons/react'
import whaleAvatarUrl from '@/assets/whale-avatar.png'
import { Avatar } from '@/components/ui/avatar'
import { Button, IconAction } from '@/components/ui/button'
import { FadeImage } from '@/components/ui/fade-image'
import { PageShell } from '@/components/ui/page-shell'
import { ViewStateGate } from '@/components/ui/view-state'
import { TopSegmentedTabs } from '@/components/ui/view-top-bar'
import { Timeline, TimelineItem } from '@/components/ui/timeline'
import { MarkdownText } from '@/components/chat/MarkdownText'
import { RichCard } from '@/components/chat/RichCard'
import { ActivityTimeline } from '@/components/feed/ActivityTimeline'
import { feedLocale, feedMessages } from '@/components/feed/feed-text'
import { formatShortTime } from '@/lib/format-time'
import { humanizeError } from '@/lib/humanize-error'
import {
  fetchFeed,
  markFeedRead,
  postFeedComment,
  toggleFeedLike,
  type FeedEntry,
  type FeedMedia,
} from '@/lib/growth-api'
import { cn } from '@/lib/utils'
import type { UserProfileSnapshot } from '@/shared/api/profile'

export interface FeedViewProps {
  connected: boolean
  focusEntryId?: string | null
  focusTab?: { tab: 'posts' | 'activity'; activityId?: string; nonce: number } | null
  refreshTick?: number
  onBringToChat: (entry: FeedEntry) => void
  onOpenMatter?: (id: string) => void
  onOpenAgent?: (agentId: string) => void
  onUnreadChange?: (count: number) => void
  onToast?: (msg: string) => void
  userProfile?: UserProfileSnapshot | null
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
        <FadeImage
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
            <FadeImage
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
  onOpenAgent,
  onUnreadChange,
  onToast,
  userProfile = null,
}: FeedViewProps) {
  const locale = feedLocale()
  const t = feedMessages[locale]
  const ownerDisplayName = userProfile?.name || t.commentOwner
  const ownerInitial = ownerDisplayName.slice(0, 1)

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
      setError(humanizeError(err))
    } finally {
      setLoading(false)
    }
  }, [connected, onUnreadChange])

  React.useEffect(() => {
    void loadFeed(false)
  }, [loadFeed, refreshTick])

  const [pulsingEntryId, setPulsingEntryId] = React.useState<string | null>(null)
  React.useEffect(() => {
    if (!focusEntryId) {
      setPulsingEntryId(null)
      return
    }
    setPulsingEntryId(focusEntryId)
    const el = document.querySelector(`[data-feed-id="${CSS.escape(focusEntryId)}"]`)
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    const timer = window.setTimeout(() => setPulsingEntryId((cur) => (cur === focusEntryId ? null : cur)), 1200)
    return () => window.clearTimeout(timer)
  }, [focusEntryId, entries])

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
      title={tab === 'activity' ? t.tabActivity : t.tabPosts}
      icon={<Sparkles className="h-[22px] w-[22px]" weight="duotone" />}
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
    >
      {tab === 'activity' ? (
        <ActivityTimeline
          connected={connected}
          refreshTick={refreshTick}
          focusActivity={focusTab?.tab === 'activity' && focusTab.activityId ? { id: focusTab.activityId, nonce: focusTab.nonce } : null}
          onOpenMatter={onOpenMatter}
          onOpenAgent={onOpenAgent}
          onToast={onToast}
        />
      ) : (
        <ViewStateGate
          connected={connected}
          loading={loading}
          error={error}
          empty={entries.length === 0}
          emptyIcon={<Sparkles className="h-8 w-8" />}
          emptyTitle={t.emptyTitle}
        >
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
                    'flex items-start gap-3 py-5 -mx-3 px-3 transition-colors duration-200 rounded-[10px]',
                    pulsingEntryId === entry.id && 'bg-[var(--accent-soft)]',
                  )}
                >
                  <Avatar src={whaleAvatarUrl} size="md" className="mt-0.5" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="truncate text-[14px] font-medium leading-snug text-[var(--text-primary)]">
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
                            className="mt-1 text-[12px] font-medium text-[var(--accent-primary)] hover:underline cursor-pointer"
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
                        className="mt-3 rounded-[12px] bg-[var(--bg-surface)] px-3.5 py-2.5 animate-fade-up"
                      >
                        <form
                          className="flex items-center gap-2"
                          onSubmit={(e) => {
                            e.preventDefault()
                            void handleSubmitComment(entry.id)
                          }}
                        >
                          <Avatar src={userProfile?.avatarDataUrl} fallback={ownerInitial} size="sm" />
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
                              variant="primary"
                              size="sm"
                              disabled={sendingCommentId === entry.id || !connected}
                              className="h-7 rounded-full px-3 text-[12px] shrink-0"
                            >
                              {t.send}
                            </Button>
                          )}
                        </form>

                        {comments.length > 0 && (
                          <Timeline className="mt-3 border-t border-[var(--border-hairline)] pt-3">
                            {comments.map((c, idx) => (
                              <TimelineItem
                                key={c.id}
                                hasNext={idx < comments.length - 1}
                                timeAlign="end"
                                title={c.author === 'whale' ? t.commentWhale : ownerDisplayName}
                                time={c.ts ? formatFeedAgo(c.ts, locale, t) : undefined}
                                node={
                                  c.author === 'whale' ? (
                                    <Avatar src={whaleAvatarUrl} size="sm" className="mt-0.5" />
                                  ) : (
                                    <Avatar src={userProfile?.avatarDataUrl} fallback={ownerInitial} size="sm" className="mt-0.5" />
                                  )
                                }
                              >
                                <p className="mt-0.5 text-[13px] leading-[1.55] text-[var(--text-secondary)] whitespace-pre-wrap break-words">
                                  {c.body}
                                </p>
                              </TimelineItem>
                            ))}
                          </Timeline>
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
        </ViewStateGate>
      )}
    </PageShell>
  )
}
