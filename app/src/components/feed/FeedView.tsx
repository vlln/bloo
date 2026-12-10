import * as React from 'react'
import {
  Check,
  ChevronDown,
  FileCode2,
  Heart,
  MessageCircle,
  MessageSquarePlus,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react'
import whaleAvatarUrl from '@/assets/whale-avatar.png'
import { Button, IconAction } from '@/components/ui/button'
import { StatusBanner } from '@/components/ui/status-banner'
import { TopSegmentedTabs, ViewTopBar } from '@/components/ui/view-top-bar'
import { MarkdownText } from '@/components/chat/MarkdownText'
import { feedLocale, feedMessages } from '@/components/feed/feed-text'
import { formatShortTime } from '@/lib/format-time'
import {
  fetchFeed,
  fetchFeedPreferences,
  fetchLearningDraft,
  markFeedRead,
  postFeedComment,
  resolveFeedProposal,
  saveFeedPreferences,
  toggleFeedLike,
  type FeedEntry,
  type FeedEntryKind,
  type LearningDraft,
} from '@/lib/growth-api'
import { useWhaleNav } from '@/lib/whale-nav'
import { cn } from '@/lib/utils'

export interface FeedViewProps {
  connected: boolean
  focusEntryId?: string | null
  refreshTick?: number
  onBringToChat: (entry: FeedEntry) => void
  onUnreadChange?: (count: number) => void
  onToast?: (msg: string) => void
}

type KindFilter = 'all' | FeedEntryKind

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

function normalizeForDedupe(s: string): string {
  return s.replace(/[\s「」『』""''.,，。:：;；!?！？`*_~#]/g, '').toLowerCase()
}

function dedupeFeedBody(title: string | undefined, body: string): string {
  const cleanTitle = (title || '').trim()
  const cleanBody = (body || '').trim()
  if (!cleanTitle || !cleanBody) return cleanBody
  const firstBreak = cleanBody.search(/\n\s*\n/)
  const firstPara = (firstBreak >= 0 ? cleanBody.slice(0, firstBreak) : cleanBody).trim()
  if (firstBreak >= 0 && normalizeForDedupe(firstPara) === normalizeForDedupe(cleanTitle)) {
    return cleanBody.slice(firstBreak).trim()
  }
  return cleanBody
}

function feedKindLabel(kind: string, t: (typeof feedMessages)['zh']): string {
  if (kind === 'proposal') return t.filterProposal
  if (kind === 'dream') return t.filterDream
  return t.filterThought
}

function humanizeFeedRef(ref: string, t: (typeof feedMessages)['zh']): string {
  const clean = ref.replace(/^whale:\/\/[^/]+\//i, '').trim()
  if (/^MEMORY\.md$/i.test(clean)) return t.refCoreMemory
  const noteMatch = clean.match(/notes\/(\d{4}-)?(\d{2}-\d{2})\.md$/i)
  if (noteMatch) return t.refNoteDay(noteMatch[2])
  const headChatMatch = clean.match(/whale-head-(\d{4})(\d{2})(\d{2})-/i)
  if (headChatMatch) return t.refChatDay(`${headChatMatch[2]}-${headChatMatch[3]}`)
  // COMPAT: legacy pre-v0.10 session IDs without `head-` infix (`whale-YYYYMMDD-...`). Remove at v1.0.0.
  const legacyChatMatch = clean.match(/whale-(\d{4})(\d{2})(\d{2})-/i)
  if (legacyChatMatch) return t.refChatDay(`${legacyChatMatch[2]}-${legacyChatMatch[3]}`)
  const topicMatch = clean.match(/topics\/([^/]+)\.md$/i)
  if (topicMatch) return topicMatch[1]
  return clean.split('/').pop() || clean
}

export function FeedView({
  connected,
  focusEntryId = null,
  refreshTick = 0,
  onBringToChat,
  onUnreadChange,
  onToast,
}: FeedViewProps) {
  const locale = feedLocale()
  const t = feedMessages[locale]
  const openNav = useWhaleNav()
  const [filter, setFilter] = React.useState<KindFilter>('all')
  const [entries, setEntries] = React.useState<FeedEntry[]>([])
  const [nextCursor, setNextCursor] = React.useState<string | null>(null)
  const [loading, setLoading] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [expandedDrafts, setExpandedDrafts] = React.useState<Record<string, LearningDraft | 'loading' | 'error'>>({})
  const [busyProposalId, setBusyProposalId] = React.useState<string | null>(null)
  const [openComments, setOpenComments] = React.useState<Record<string, boolean>>({})
  const [expandedAllComments, setExpandedAllComments] = React.useState<Record<string, boolean>>({})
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
      const apiKind = filter === 'all' ? '' : filter
      const res = await fetchFeed({ limit: 30, before: append ? cursor : null, kind: apiKind })
      setEntries((prev) => (append ? [...prev, ...res.entries] : res.entries))
      setNextCursor(res.nextCursor)
      onUnreadChange?.(res.unreadCount)
      if (!append && res.unreadCount > 0 && res.entries.length > 0 && filter === 'all') {
        markFeedRead(res.entries[0].id)
          .then((r) => onUnreadChange?.(r.unreadCount))
          .catch(() => {})
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [connected, filter, onUnreadChange])

  React.useEffect(() => {
    void loadFeed(false)
  }, [loadFeed, refreshTick])

  const hasOpenComment = Object.values(openComments).some(Boolean)
  React.useEffect(() => {
    if (!hasOpenComment) return
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (target?.closest('[data-feed-comment-box], [data-feed-comment-trigger]')) return
      setOpenComments({})
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [hasOpenComment])

  const openPreferences = async () => {
    setPrefsOpen(true)
    if (!connected) return
    try {
      const res = await fetchFeedPreferences()
      setPrefsDraft(res.content ?? '')
    } catch {
      // Keep current draft on transient error.
    }
  }

  const handleSavePreferences = async () => {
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
    const nextLiked = !Boolean(entry.liked)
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
    const body = (commentDrafts[entryId] || '').trim()
    if (!body || sendingCommentId === entryId) return
    setSendingCommentId(entryId)
    try {
      const res = await postFeedComment(entryId, body)
      setEntries((prev) => prev.map((e) => (e.id === entryId ? res.entry : e)))
      setCommentDrafts((prev) => ({ ...prev, [entryId]: '' }))
      setOpenComments((prev) => ({ ...prev, [entryId]: false }))
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : t.toastFailed)
    } finally {
      setSendingCommentId(null)
    }
  }

  const toggleDraftPreview = async (draftId: string) => {
    if (expandedDrafts[draftId]) {
      setExpandedDrafts((prev) => {
        const next = { ...prev }
        delete next[draftId]
        return next
      })
      return
    }
    setExpandedDrafts((prev) => ({ ...prev, [draftId]: 'loading' }))
    try {
      const draft = await fetchLearningDraft(draftId)
      setExpandedDrafts((prev) => ({ ...prev, [draftId]: draft }))
    } catch {
      setExpandedDrafts((prev) => ({ ...prev, [draftId]: 'error' }))
    }
  }

  const handleProposalDecision = async (entry: FeedEntry, decision: 'accept' | 'discard') => {
    setBusyProposalId(entry.id)
    try {
      const res = await resolveFeedProposal(entry.id, decision)
      setEntries((prev) => prev.map((e) => (e.id === entry.id ? res.entry : e)))
      onToast?.(decision === 'accept' ? t.toastAccepted(entry.proposal?.targetName ?? '') : t.toastDiscarded)
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : t.toastFailed)
    } finally {
      setBusyProposalId(null)
    }
  }

  return (
    <div className="elevated-panel flex-1 min-w-0 h-full flex flex-col overflow-hidden relative">
      {/* Layer 2: Top Floating Liquid Glass Chrome */}
      <ViewTopBar
        center={
          <TopSegmentedTabs
            value={filter}
            onChange={setFilter}
            ariaLabel={t.title}
            options={[
              { value: 'all', label: t.filterAll },
              { value: 'proposal', label: t.filterProposal },
              { value: 'dream', label: t.filterDream },
              { value: 'thought', label: t.filterThought },
            ]}
          />
        }
        trailing={
          <Button
            variant="chrome"
            data-feed-prefs-trigger="true"
            onClick={() => (prefsOpen ? setPrefsOpen(false) : void openPreferences())}
            aria-label={t.prefsButton}
            aria-expanded={prefsOpen}
            tooltip={t.prefsButton}
          >
            <SlidersHorizontal className="h-4 w-4 shrink-0" />
          </Button>
        }
      />

      <div className="flex-1 min-h-0 overflow-y-auto scroll-hover px-8 pb-14 pt-[64px]">
        <div key={filter} className="mx-auto max-w-[640px] animate-view-in">
          <h1 className="mb-6 flex items-center gap-2.5 text-[24px] font-bold tracking-tight text-[var(--text-primary)]">
            <Sparkles className="h-5 w-5 shrink-0" style={{ color: 'var(--nav-feed)' }} />
            <span>{t.title}</span>
          </h1>
          {error && <div className="mb-4"><StatusBanner message={error} /></div>}

          {!loading && entries.length === 0 && !error && (
            <div className="py-16 text-center">
              <Sparkles className="h-5 w-5 mx-auto mb-2.5 text-[var(--text-muted)]" />
              <p className="text-[14px] font-medium text-[var(--text-primary)]">{t.emptyTitle}</p>
            </div>
          )}

          <div className="divide-y divide-[var(--border-hairline)]">
            {entries.map((entry) => {
              const proposal = entry.proposal
              const draftPreview = proposal ? expandedDrafts[proposal.draftId] : undefined
              const busy = busyProposalId === entry.id
              const displayBody = dedupeFeedBody(entry.title, entry.body)
              const comments = entry.comments ?? []
              const commentOpen = Boolean(openComments[entry.id])
              const showAllComments = Boolean(expandedAllComments[entry.id])
              const hiddenCommentCount = !showAllComments && comments.length > 3 ? comments.length - 3 : 0
              const visibleComments = hiddenCommentCount > 0 ? comments.slice(-3) : comments
              const kindLabel = feedKindLabel(entry.kind, t)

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
                    {/* Identity eyebrow (left) + Ivory-style timestamp (right) */}
                    <div className="flex items-baseline justify-between gap-3">
                      <div className="flex min-w-0 items-baseline gap-1.5 text-[13px]">
                        <span className="font-bold text-[var(--text-primary)] truncate">
                          {t.commentWhale}
                        </span>
                        <span className="text-[var(--text-muted)] shrink-0">·</span>
                        <span className="text-[var(--text-muted)] shrink-0">{kindLabel}</span>
                      </div>
                      <span className="text-[12px] text-[var(--text-muted)] shrink-0 tabular-nums">
                        {formatFeedAgo(entry.ts, locale, t)}
                      </span>
                    </div>

                    {/* Optional lead title inside body flow */}
                    {entry.title && (
                      <h2 className="mt-1 text-[14.5px] font-semibold leading-snug text-[var(--text-primary)]">
                        {entry.title}
                      </h2>
                    )}

                    {/* Concise post body (deduplicated against title) */}
                    <div className="mt-1 text-[14px] leading-[1.68] text-[var(--text-body)]">
                      <MarkdownText text={displayBody} />
                    </div>

                    {/* Optional post image */}
                    {entry.image && (
                      <div className="mt-3">
                        <img
                          src={entry.image}
                          alt=""
                          loading="lazy"
                          className="max-h-[280px] rounded-[12px] border border-[var(--border-hairline)] object-cover"
                        />
                      </div>
                    )}

                    {/* Clean human-readable outlined tags */}
                    {entry.refs && entry.refs.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        {entry.refs.map((ref) => (
                          <button
                            key={ref}
                            type="button"
                            title={ref}
                            onClick={() => openNav?.(ref)}
                            className="inline-flex items-center gap-1 rounded-full border border-[var(--border-hairline)] px-2.5 py-0.5 text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)] transition-colors cursor-pointer"
                          >
                            <FileCode2 className="h-3 w-3 shrink-0" />
                            <span className="truncate max-w-[180px]">{humanizeFeedRef(ref, t)}</span>
                          </button>
                        ))}
                      </div>
                    )}

                    {/* Inline borderless proposal draft section */}
                    {proposal && (
                      <div className="mt-3 border-t border-[var(--border-hairline)] pt-2.5">
                        <button
                          type="button"
                          onClick={() => void toggleDraftPreview(proposal.draftId)}
                          className="group/draft w-[calc(100%+16px)] -mx-2 px-2 py-1 rounded-[8px] flex items-center justify-between gap-2 text-left transition-colors hover:bg-[var(--bg-surface-hover)] cursor-pointer"
                        >
                          <div className="flex items-center gap-2 min-w-0 text-[12.5px]">
                            <span className="font-medium text-[var(--text-primary)] truncate">
                              {proposal.targetName}
                            </span>
                            <span
                              className={cn(
                                'text-[11px] px-2 py-0.5 rounded-full shrink-0 font-medium',
                                proposal.status === 'accepted'
                                  ? 'bg-[var(--status-success-soft)] text-[var(--status-success)]'
                                  : proposal.status === 'discarded'
                                    ? 'bg-[var(--bg-pill)] text-[var(--text-muted)]'
                                    : 'bg-[var(--accent-soft)] text-[var(--accent-primary)]',
                              )}
                            >
                              {proposal.status === 'accepted' ? t.statusAccepted : proposal.status === 'discarded' ? t.statusDiscarded : t.statusPending}
                            </span>
                          </div>
                          <span className="inline-flex items-center gap-1 text-[12px] text-[var(--text-muted)] group-hover/draft:text-[var(--text-primary)] transition-colors shrink-0">
                            <span>{draftPreview ? t.hideDraft : t.viewDraft}</span>
                            <ChevronDown className={cn('h-3.5 w-3.5 shrink-0 transition-transform duration-150', draftPreview && 'rotate-180')} />
                          </span>
                        </button>

                        {draftPreview === 'loading' && (
                          <p className="mt-2 text-[12px] text-[var(--text-muted)]">{t.draftLoading}</p>
                        )}
                        {draftPreview === 'error' && (
                          <p className="mt-2 text-[12px] text-[var(--status-danger)]">{t.draftError}</p>
                        )}
                        {draftPreview && typeof draftPreview === 'object' && (
                          <div className="mt-2 border-l-2 border-[var(--border-hairline)] pl-3.5 space-y-2">
                            {draftPreview.reason && !normalizeForDedupe(displayBody).includes(normalizeForDedupe(draftPreview.reason)) && (
                              <p className="text-[12px] text-[var(--text-secondary)]">{t.draftReason(draftPreview.reason)}</p>
                            )}
                            <div className="max-h-72 overflow-y-auto scroll-hover pr-1 text-[13px] leading-[1.65] text-[var(--text-body)]">
                              <MarkdownText text={draftPreview.content} />
                            </div>
                          </div>
                        )}

                        {proposal.status === 'pending' && (
                          <div className="mt-3 flex items-center gap-2">
                            <Button
                              size="sm"
                              variant="solid"
                              onClick={() => void handleProposalDecision(entry, 'accept')}
                              disabled={busy}
                              className="rounded-full"
                            >
                              <Check className="h-3.5 w-3.5 shrink-0 mr-1" />
                              {t.accept}
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => void handleProposalDecision(entry, 'discard')}
                              disabled={busy}
                            >
                              <X className="h-3.5 w-3.5 shrink-0 mr-1" />
                              {t.discard}
                            </Button>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Spaced bottom action bar: comment + like + bring to chat */}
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
                        badge={entry.liked ? <span className="text-[12px] tabular-nums">1</span> : undefined}
                        onClick={() => void handleToggleLike(entry)}
                      >
                        <Heart className={cn('h-4 w-4 shrink-0', entry.liked && 'fill-current')} />
                      </IconAction>
                      <IconAction
                        label={t.discuss}
                        onClick={() => onBringToChat(entry)}
                      >
                        <MessageSquarePlus className="h-4 w-4 shrink-0" />
                      </IconAction>
                    </div>

                    {/* Borderless timeline comments with top reply composer */}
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

                        {(hiddenCommentCount > 0 || visibleComments.length > 0) && (
                          <div className="mt-2.5 border-t border-[var(--border-hairline)]/60 pt-3 space-y-3">
                            {hiddenCommentCount > 0 && (
                              <button
                                type="button"
                                onClick={() => setExpandedAllComments((prev) => ({ ...prev, [entry.id]: true }))}
                                className="pl-8 text-[12px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                              >
                                {t.earlierComments(String(hiddenCommentCount))}
                              </button>
                            )}
                            {visibleComments.map((c) => (
                              <div key={c.id} className="flex items-start gap-2">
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
                                <div className="min-w-0 flex-1">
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
                            ))}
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
        </div>
      </div>

      {/* Feed Preferences Anchored Liquid Glass Popover */}
      {prefsOpen && (
        <div
          role="dialog"
          aria-label={t.prefsTitle}
          data-feed-prefs-popover="true"
          className="liquid-glass-sheet absolute top-[56px] right-4 z-40 w-[460px] max-w-[calc(100%-32px)] p-5 origin-top-right animate-popover-in"
        >
          <div>
            <h2 className="text-[15px] font-bold text-[var(--text-primary)]">{t.prefsTitle}</h2>
            <p className="mt-1 text-[12px] leading-relaxed text-[var(--text-secondary)]">{t.prefsHint}</p>
          </div>
          <textarea
            value={prefsDraft}
            onChange={(e) => setPrefsDraft(e.target.value)}
            placeholder={t.prefsPlaceholder}
            className="mt-3.5 w-full min-h-[128px] overflow-y-auto scroll-hover rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3 text-[13px] leading-relaxed text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)] resize-y"
          />
          <div className="mt-3.5 flex items-center justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setPrefsOpen(false)} disabled={prefsSaving}>
              {t.cancel}
            </Button>
            <Button variant="primary" size="sm" className="rounded-full px-4" onClick={() => void handleSavePreferences()} disabled={prefsSaving}>
              {prefsSaving ? t.saving : t.save}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
