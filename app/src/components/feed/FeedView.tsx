import * as React from 'react'
import {
  Check,
  ChevronDown,
  ChevronUp,
  FileCode2,
  Heart,
  MessageCircle,
  MessageSquarePlus,
  Send,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react'
import whaleAvatarUrl from '@/assets/whale-avatar.png'
import { Button } from '@/components/ui/button'
import { StatusBanner } from '@/components/ui/status-banner'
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

function dedupeFeedBody(title: string | undefined, body: string): string {
  const cleanTitle = (title || '').trim()
  const cleanBody = (body || '').trim()
  if (!cleanTitle || !cleanBody) return cleanBody
  const firstBreak = cleanBody.search(/\n\s*\n/)
  const firstPara = (firstBreak >= 0 ? cleanBody.slice(0, firstBreak) : cleanBody).trim()
  const norm = (s: string) => s.replace(/[\s「」『』""''.,，。:：;；!?！？`*_~#]/g, '').toLowerCase()
  if (firstBreak >= 0 && norm(firstPara) === norm(cleanTitle)) {
    return cleanBody.slice(firstBreak).trim()
  }
  return cleanBody
}

function humanizeFeedRef(ref: string, t: (typeof feedMessages)['zh']): string {
  const clean = ref.replace(/^whale:\/\/[^/]+\//i, '').trim()
  if (/^MEMORY\.md$/i.test(clean)) return t.refCoreMemory
  const noteMatch = clean.match(/notes\/(\d{4}-)?(\d{2}-\d{2})\.md$/i)
  if (noteMatch) return t.refNoteDay(noteMatch[2])
  const chatMatch = clean.match(/whale-(\d{4})(\d{2})(\d{2})-/i)
  if (chatMatch) return t.refChatDay(`${chatMatch[2]}-${chatMatch[3]}`)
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
      <header
        data-tauri-drag-region="deep"
        className="h-14 shrink-0 px-6 flex items-center justify-between gap-3 select-none"
      >
        <div className="w-8 shrink-0" />
        <div className="liquid-glass rounded-full p-1 inline-flex items-center gap-0.5">
          {([
            { value: 'all', label: t.filterAll },
            { value: 'proposal', label: t.filterProposal },
            { value: 'dream', label: t.filterDream },
            { value: 'thought', label: t.filterThought },
          ] as Array<{ value: KindFilter; label: string }>).map((opt) => {
            const active = filter === opt.value
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(opt.value)}
                className={cn(
                  'px-3.5 py-1 rounded-full text-[13px] transition-all cursor-pointer',
                  active
                    ? 'bg-[var(--glass-pill-active)] text-[var(--text-primary)] font-semibold shadow-[var(--shadow-control)]'
                    : 'text-[var(--text-secondary)] font-medium hover:text-[var(--text-primary)]',
                )}
              >
                {opt.label}
              </button>
            )
          })}
        </div>
        <button
          type="button"
          data-feed-prefs-trigger="true"
          onClick={() => (prefsOpen ? setPrefsOpen(false) : void openPreferences())}
          aria-label={t.prefsButton}
          aria-expanded={prefsOpen}
          title={t.prefsButton}
          className="liquid-glass-btn flex h-8 w-8 items-center justify-center rounded-full cursor-pointer shrink-0"
        >
          <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
        </button>
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto scroll-hover px-8 pb-14 pt-3">
        <div className="mx-auto max-w-[640px]">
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

          <div className="space-y-6">
            {entries.map((entry) => {
              const proposal = entry.proposal
              const draftPreview = proposal ? expandedDrafts[proposal.draftId] : undefined
              const isFocused = focusEntryId === entry.id || Boolean(openComments[entry.id]) || Boolean(draftPreview)
              const busy = busyProposalId === entry.id
              const displayBody = dedupeFeedBody(entry.title, entry.body)

              return (
                <article
                  key={entry.id}
                  data-feed-id={entry.id}
                  className={cn(
                    'focus-card -mx-4 px-4 py-4 flex items-start gap-3.5',
                    isFocused && 'focus-card-active',
                  )}
                >
                  <img
                    src={whaleAvatarUrl}
                    alt=""
                    className="h-8 w-8 rounded-full object-cover shrink-0 mt-0.5 border border-[var(--border-hairline)]"
                  />
                  <div className="min-w-0 flex-1">
                    {/* Headline + relative time */}
                    <div className="flex items-baseline justify-between gap-3">
                      {entry.title ? (
                        <h2 className="text-[15.5px] font-bold text-[var(--text-primary)] leading-snug">
                          {entry.title}
                        </h2>
                      ) : (
                        <span className="text-[14px] font-semibold text-[var(--text-primary)]">{t.title}</span>
                      )}
                      <span className="text-[12px] text-[var(--text-muted)] shrink-0 tabular-nums">
                        {formatFeedAgo(entry.ts, locale, t)}
                      </span>
                    </div>

                    {/* Concise post body (deduplicated against title) */}
                    <div className="mt-2 text-[14.5px] leading-[1.72] text-[var(--text-body)]">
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

                    {/* Clean human-readable outlined tags (Things 3 style) */}
                    {entry.refs && entry.refs.length > 0 && (
                      <div className="mt-3 flex flex-wrap gap-1.5">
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

                    {/* Inline compact draft attachment for learning proposals */}
                    {proposal && (
                      <div className="mt-3 rounded-[10px] bg-[var(--bg-panel)] p-3">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0 text-[12.5px]">
                            <span className="font-mono text-[var(--text-primary)] truncate">
                              {proposal.targetKind === 'skill' ? `skill/${proposal.targetName}` : proposal.targetName}
                            </span>
                            <span
                              className={cn(
                                'text-[11.5px] px-2.5 py-0.5 rounded-full shrink-0 font-medium',
                                proposal.status === 'accepted'
                                  ? 'bg-[var(--status-success-soft)] text-[var(--status-success)]'
                                  : proposal.status === 'discarded'
                                    ? 'bg-[var(--bg-pill)] text-[var(--text-muted)]'
                                    : 'bg-[var(--status-success-soft)] text-[var(--status-success)]',
                              )}
                            >
                              {proposal.status === 'accepted' ? t.statusAccepted : proposal.status === 'discarded' ? t.statusDiscarded : t.statusPending}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => void toggleDraftPreview(proposal.draftId)}
                            className="inline-flex items-center gap-1 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
                          >
                            <span>{draftPreview ? t.hideDraft : t.viewDraft}</span>
                            {draftPreview ? <ChevronUp className="h-3.5 w-3.5 shrink-0" /> : <ChevronDown className="h-3.5 w-3.5 shrink-0" />}
                          </button>
                        </div>

                        {draftPreview === 'loading' && (
                          <p className="mt-2 text-[12px] text-[var(--text-muted)]">{t.draftLoading}</p>
                        )}
                        {draftPreview === 'error' && (
                          <p className="mt-2 text-[12px] text-[var(--status-danger)]">{t.draftError}</p>
                        )}
                        {draftPreview && typeof draftPreview === 'object' && (
                          <div className="mt-2.5 border-t border-[var(--border-hairline)] pt-2.5 space-y-2">
                            {draftPreview.reason && (
                              <p className="text-[12px] text-[var(--text-secondary)]">{t.draftReason(draftPreview.reason)}</p>
                            )}
                            <pre className="max-h-60 overflow-auto rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-2.5 text-[12px] font-mono text-[var(--text-primary)] whitespace-pre-wrap">
                              {draftPreview.content}
                            </pre>
                          </div>
                        )}

                        {proposal.status === 'pending' && (
                          <div className="mt-3 flex items-center gap-2">
                            <Button
                              size="sm"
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

                    {/* Subtle icon-only ghost action row (matching chat copy/quote buttons) */}
                    <div className="mt-2.5 flex items-center gap-1.5 text-[var(--text-muted)]">
                      <button
                        type="button"
                        aria-label={t.like}
                        title={t.like}
                        aria-pressed={Boolean(entry.liked)}
                        onClick={() => void handleToggleLike(entry)}
                        className={cn(
                          'inline-flex h-6 w-6 items-center justify-center rounded-full hover:bg-[var(--bg-pill)] hover:shadow-[var(--shadow-ghost-lift)] active:shadow-none cursor-pointer transition-all',
                          entry.liked
                            ? 'text-[var(--status-danger)] hover:text-[var(--status-danger)]'
                            : 'hover:text-[var(--text-primary)]',
                        )}
                      >
                        <Heart className={cn('h-3.5 w-3.5 shrink-0', entry.liked && 'fill-current')} />
                      </button>
                      <button
                        type="button"
                        data-feed-comment-trigger={entry.id}
                        aria-label={t.comment}
                        title={t.comment}
                        aria-expanded={Boolean(openComments[entry.id])}
                        onClick={() => setOpenComments((prev) => (prev[entry.id] ? {} : { [entry.id]: true }))}
                        className={cn(
                          'inline-flex h-6 items-center justify-center gap-1 rounded-full hover:bg-[var(--bg-pill)] hover:text-[var(--text-primary)] hover:shadow-[var(--shadow-ghost-lift)] active:shadow-none cursor-pointer transition-all',
                          (entry.comments?.length ?? 0) > 0 ? 'px-1.5' : 'w-6',
                          openComments[entry.id] && 'bg-[var(--bg-pill)] text-[var(--text-primary)]',
                        )}
                      >
                        <MessageCircle className="h-3.5 w-3.5 shrink-0" />
                        {(entry.comments?.length ?? 0) > 0 && (
                          <span className="text-[11px] font-mono leading-none">{entry.comments!.length}</span>
                        )}
                      </button>
                      <button
                        type="button"
                        aria-label={t.discuss}
                        title={t.discuss}
                        onClick={() => onBringToChat(entry)}
                        className="inline-flex h-6 w-6 items-center justify-center rounded-full hover:bg-[var(--bg-pill)] hover:text-[var(--text-primary)] hover:shadow-[var(--shadow-ghost-lift)] active:shadow-none cursor-pointer transition-all"
                      >
                        <MessageSquarePlus className="h-3.5 w-3.5 shrink-0" />
                      </button>
                    </div>

                    {/* In-place comment thread */}
                    {(entry.comments?.length ?? 0) > 0 && (
                      <div className="mt-2.5 rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/55 px-3.5 py-2.5 space-y-2">
                        {(entry.comments ?? []).map((c) => (
                          <div key={c.id} className="text-[12.5px] leading-relaxed">
                            <span className="font-medium text-[var(--text-primary)] mr-1.5">
                              {c.author === 'whale' ? t.commentWhale : t.commentOwner}
                            </span>
                            <span className="text-[var(--text-secondary)]">{c.body}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Standalone elevated comment composer (auto-closes on submit / outside click / Esc) */}
                    {openComments[entry.id] && (
                      <form
                        data-feed-comment-box={entry.id}
                        className="mt-2.5 flex items-center gap-2 rounded-[12px] border border-[var(--border-subtle)] bg-[var(--bg-surface-solid)] pl-3 pr-1.5 py-1.5 shadow-[var(--shadow-control)] transition-all focus-within:border-[var(--accent-primary)] focus-within:ring-2 focus-within:ring-[var(--accent-primary)]/15"
                        onSubmit={(e) => {
                          e.preventDefault()
                          void handleSubmitComment(entry.id)
                        }}
                      >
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
                          className="flex-1 min-w-0 bg-transparent text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
                        />
                        <Button
                          type="submit"
                          size="sm"
                          variant="primary"
                          disabled={sendingCommentId === entry.id || !connected || !(commentDrafts[entry.id] || '').trim()}
                          className="h-7 px-3 rounded-[8px]"
                        >
                          <Send className="h-3 w-3 shrink-0" />
                          <span>{t.send}</span>
                        </Button>
                      </form>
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

      {/* Feed Preferences Anchored Liquid Glass Popover (No heavy full-screen dark backdrop!) */}
      {prefsOpen && (
        <div
          role="dialog"
          aria-label={t.prefsTitle}
          data-feed-prefs-popover="true"
          className="liquid-glass-sheet absolute top-14 right-6 z-40 w-[380px] max-w-[calc(100%-32px)] p-5 animate-fade-up"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-[15px] font-bold text-[var(--text-primary)]">{t.prefsTitle}</h2>
              <p className="mt-1 text-[12px] leading-relaxed text-[var(--text-secondary)]">{t.prefsHint}</p>
            </div>
            <button
              type="button"
              aria-label={t.cancel}
              onClick={() => setPrefsOpen(false)}
              className="h-7 w-7 rounded-full flex items-center justify-center bg-[var(--bg-pill)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
            >
              <X className="h-4 w-4 shrink-0" />
            </button>
          </div>
          <textarea
            value={prefsDraft}
            onChange={(e) => setPrefsDraft(e.target.value)}
            placeholder={t.prefsPlaceholder}
            className="mt-3.5 w-full min-h-[128px] rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3 text-[13px] leading-relaxed text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)] resize-y"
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
