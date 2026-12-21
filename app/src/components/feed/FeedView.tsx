import * as React from 'react'
import {
  Heart,
  Image as ImageIcon,
  ChatCircle as MessageCircle,
  Plus,
  Quotes as Quote,
  Sparkle as Sparkles,
  X,
} from '@phosphor-icons/react'
import whaleAvatarUrl from '@/assets/whale-avatar.png'
import { Avatar } from '@/components/ui/avatar'
import { Button, IconAction } from '@/components/ui/button'
import { FadeImage } from '@/components/ui/fade-image'
import { PageShell } from '@/components/ui/page-shell'
import { ImageLightbox } from '@/components/ui/reading-modal'
import { ViewStateGate } from '@/components/ui/view-state'
import { TopSegmentedTabs } from '@/components/ui/view-top-bar'
import { Timeline, TimelineItem } from '@/components/ui/timeline'
import { MarkdownText } from '@/components/chat/MarkdownText'
import { RichCard } from '@/components/chat/RichCard'
import { ActivityTimeline } from '@/components/feed/ActivityTimeline'
import { feedLocale, feedMessages } from '@/components/feed/feed-text'
import { useEscapeLayer } from '@/lib/escape-stack'
import { formatShortTime } from '@/lib/format-time'
import { apiUrl } from '@/lib/gateway'
import { humanizeError } from '@/lib/humanize-error'
import {
  fetchFeed,
  markFeedRead,
  postFeedComment,
  postFeedEntry,
  submitFeedCardAction,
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

function resolveMediaSrc(rawUrl: string): string {
  const url = String(rawUrl || '').trim()
  if (!url) return ''
  return url.startsWith('/') ? apiUrl(url) : url
}

function readImageAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('Failed to read image'))
    reader.readAsDataURL(file)
  })
}

function FeedMediaGrid({
  media,
  onPreviewImage,
}: {
  media: FeedMedia[]
  onPreviewImage: (src: string, alt: string) => void
}) {
  if (!media.length) return null
  if (media.length === 1) {
    const item = media[0]
    const src = resolveMediaSrc(item.url)
    if (item.kind === 'video') {
      return (
        <div className="mt-2.5 overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-black/5">
          <video
            src={src}
            controls
            playsInline
            preload="metadata"
            className="w-full max-h-[380px] object-contain"
          />
        </div>
      )
    }
    return (
      <button
        type="button"
        onClick={() => onPreviewImage(src, item.alt || '')}
        className="mt-2.5 block w-full overflow-hidden rounded-xl border border-[var(--border-hairline)] cursor-zoom-in text-left"
      >
        <FadeImage
          src={src}
          alt={item.alt || ''}
          className="w-full max-h-[380px] object-cover"
          loading="lazy"
        />
      </button>
    )
  }

  const shown = media.slice(0, 9)
  const colsClass = shown.length === 2 || shown.length === 4 ? 'grid-cols-2' : 'grid-cols-3'

  return (
    <div className={cn('mt-2.5 grid gap-1.5', colsClass)}>
      {shown.map((item, idx) => {
        const src = resolveMediaSrc(item.url)
        return (
          <div
            key={`${item.url}-${idx}`}
            className="overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)]"
          >
            {item.kind === 'video' ? (
              <video
                src={src}
                controls
                playsInline
                preload="metadata"
                className="w-full aspect-square object-cover"
              />
            ) : (
              <button
                type="button"
                onClick={() => onPreviewImage(src, item.alt || '')}
                className="block w-full cursor-zoom-in"
              >
                <FadeImage
                  src={src}
                  alt={item.alt || ''}
                  className="w-full aspect-square object-cover"
                  loading="lazy"
                />
              </button>
            )}
          </div>
        )
      })}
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
  const [lightboxImage, setLightboxImage] = React.useState<{ src: string; alt: string } | null>(null)
  const [composeOpen, setComposeOpen] = React.useState(false)
  const [composeText, setComposeText] = React.useState('')
  const [composePhotos, setComposePhotos] = React.useState<Array<{ id: string; dataUrl: string; alt: string }>>([])
  const [publishing, setPublishing] = React.useState(false)
  const photoInputRef = React.useRef<HTMLInputElement | null>(null)
  useEscapeLayer(composeOpen && !publishing, () => setComposeOpen(false))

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

  const handleSubmitCardAction = async (
    entryId: string,
    payload: {
      card_id: string
      action_id?: string
      label?: string
      values?: Record<string, unknown>
      summary?: string
    },
  ): Promise<{ ok: boolean; error?: string }> => {
    try {
      const action = payload.action_id || payload.label || 'submit'
      const res = await submitFeedCardAction(entryId, action, payload.values)
      setEntries((prev) => prev.map((e) => (e.id === entryId ? res.entry : e)))
      return { ok: true }
    } catch (err) {
      const msg = err instanceof Error ? err.message : t.toastFailed
      onToast?.(msg)
      return { ok: false, error: msg }
    }
  }

  const appendPhotoFiles = async (fileList: FileList | File[]) => {
    const incoming = Array.from(fileList).filter((f) => f.type.startsWith('image/'))
    if (!incoming.length) return
    const room = Math.max(0, 9 - composePhotos.length)
    if (room === 0) {
      onToast?.(t.photoLimit)
      return
    }
    const picked = incoming.slice(0, room)
    if (incoming.length > room) onToast?.(t.photoLimit)
    const next: Array<{ id: string; dataUrl: string; alt: string }> = []
    for (const file of picked) {
      if (file.size > 8 * 1024 * 1024) continue
      try {
        const dataUrl = await readImageAsDataUrl(file)
        if (dataUrl) next.push({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, dataUrl, alt: file.name })
      } catch {
        // Skip unreadable image.
      }
    }
    if (next.length) setComposePhotos((prev) => [...prev, ...next].slice(0, 9))
  }

  const handlePublishPost = async () => {
    const trimmed = composeText.trim()
    if ((!trimmed && composePhotos.length === 0) || publishing || !connected) return
    setPublishing(true)
    try {
      const res = await postFeedEntry({
        body: trimmed,
        media: composePhotos.map((p) => ({ kind: 'image', dataUrl: p.dataUrl, alt: p.alt })),
      })
      setEntries((prev) => [res.entry, ...prev])
      setComposeText('')
      setComposePhotos([])
      setComposeOpen(false)
      onToast?.(t.published)
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : t.toastFailed)
    } finally {
      setPublishing(false)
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
      trailing={
        tab === 'posts' && connected ? (
          <Button
            variant="chrome"
            aria-label={t.compose}
            aria-expanded={composeOpen}
            onClick={() => setComposeOpen((v) => !v)}
          >
            <Plus className={cn('h-4 w-4 transition-transform duration-150', composeOpen && 'rotate-45')} />
          </Button>
        ) : undefined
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
        <>
          {composeOpen && (
            <div className="mb-4 -mx-3 rounded-[14px] bg-[var(--bg-surface)] px-3.5 py-3.5 shadow-[var(--shadow-surface)] animate-fade-up">
              <div className="flex items-start gap-3">
                <Avatar src={userProfile?.avatarDataUrl} size="md" className="mt-0.5 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-[14px] font-medium leading-snug text-[var(--text-primary)]">
                    {ownerDisplayName}
                  </div>
                  <textarea
                    rows={3}
                    autoFocus
                    value={composeText}
                    onChange={(e) => setComposeText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                        e.preventDefault()
                        void handlePublishPost()
                      }
                    }}
                    onPaste={(e) => {
                      const files = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'))
                      if (files.length) {
                        e.preventDefault()
                        void appendPhotoFiles(files)
                      }
                    }}
                    placeholder={t.composePlaceholder}
                    disabled={publishing}
                    className="mt-1.5 w-full resize-none bg-transparent text-[15px] leading-[1.6] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
                  />

                  {composePhotos.length > 0 && (
                    <div className="mt-2 grid grid-cols-3 gap-2">
                      {composePhotos.map((photo) => (
                        <div
                          key={photo.id}
                          className="relative aspect-square overflow-hidden rounded-[10px] bg-[var(--bg-panel)]"
                        >
                          <img src={photo.dataUrl} alt={photo.alt} className="h-full w-full object-cover" />
                          <button
                            type="button"
                            aria-label={t.removePhoto}
                            onClick={() => setComposePhotos((prev) => prev.filter((p) => p.id !== photo.id))}
                            className="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-black/55 text-white cursor-pointer"
                          >
                            <X className="h-3 w-3" weight="bold" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="mt-3 flex items-center justify-between pt-2 border-t border-[var(--border-hairline)]">
                    <div className="flex items-center gap-2 -ml-1">
                      <input
                        ref={photoInputRef}
                        type="file"
                        accept="image/*"
                        multiple
                        className="hidden"
                        onChange={(e) => {
                          if (e.target.files) void appendPhotoFiles(e.target.files)
                          e.target.value = ''
                        }}
                      />
                      <IconAction
                        label={t.addPhotos}
                        size="md"
                        disabled={publishing || composePhotos.length >= 9}
                        onClick={() => photoInputRef.current?.click()}
                      >
                        <ImageIcon className="h-4 w-4" />
                      </IconAction>
                      {composePhotos.length > 0 && (
                        <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
                          {composePhotos.length} / 9
                        </span>
                      )}
                    </div>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={publishing || (!composeText.trim() && composePhotos.length === 0)}
                      onClick={() => void handlePublishPost()}
                    >
                      {publishing ? t.publishing : t.publish}
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          )}
          <ViewStateGate
            connected={connected}
            loading={loading}
            error={error}
            empty={!composeOpen && entries.length === 0}
            onRetry={() => void loadFeed(false)}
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
                  <Avatar
                    src={entry.author === 'owner' ? userProfile?.avatarDataUrl : whaleAvatarUrl}
                    size="md"
                    className="mt-0.5"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="truncate text-[14px] font-medium leading-snug text-[var(--text-primary)]">
                        {entry.author === 'owner' ? ownerDisplayName : t.commentWhale}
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
                      <FeedMediaGrid
                        media={entry.media}
                        onPreviewImage={(src, alt) => setLightboxImage({ src, alt })}
                      />
                    )}

                    {/* Optional embedded RichCard */}
                    {entry.card && (
                      <div className="mt-2.5">
                        <RichCard
                          card={entry.card}
                          disabled={!connected}
                          onSubmitAction={(payload) => handleSubmitCardAction(entry.id, payload)}
                        />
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
                          <Avatar src={userProfile?.avatarDataUrl} size="sm" />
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
                                    <Avatar src={userProfile?.avatarDataUrl} size="sm" className="mt-0.5" />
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
        </>
      )}

      {lightboxImage && (
        <ImageLightbox
          src={lightboxImage.src}
          alt={lightboxImage.alt}
          closeLabel={t.closeLightbox}
          onClose={() => setLightboxImage(null)}
        />
      )}
    </PageShell>
  )
}
