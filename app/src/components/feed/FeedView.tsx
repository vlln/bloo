import * as React from 'react'
import {
  Check,
  ChevronDown,
  ChevronUp,
  FileCode2,
  MessageSquarePlus,
  Moon,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { StatusBanner } from '@/components/ui/status-banner'
import { MarkdownText } from '@/components/chat/MarkdownText'
import { feedLocale, feedMessages } from '@/components/feed/feed-text'
import { formatShortTime } from '@/lib/format-time'
import {
  fetchFeed,
  fetchLearningDraft,
  markFeedRead,
  resolveFeedProposal,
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

  const kindBadge = (kind: FeedEntryKind) => {
    if (kind === 'proposal') {
      return { label: t.badgeProposal, icon: <Wand2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" /> }
    }
    if (kind === 'dream') {
      return { label: t.badgeDream, icon: <Moon className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" /> }
    }
    return { label: t.badgeThought, icon: <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" /> }
  }

  const authorLabel = (author: string) => {
    if (author === 'dream') return t.authorDream
    if (author === 'learning') return t.authorLearning
    if (author === 'whale') return t.authorWhale
    return author
  }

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
    <div className="elevated-panel flex-1 min-w-0 h-full flex flex-col overflow-hidden">
      <header data-tauri-drag-region="deep" className="h-12 shrink-0 px-5 flex items-center justify-between gap-3 select-none">
        <h1 className="text-[15px] font-semibold text-[var(--text-primary)]">{t.title}</h1>
        <SegmentedControl<KindFilter>
          aria-label={t.title}
          value={filter}
          onValueChange={setFilter}
          options={[
            { value: 'all', label: t.filterAll },
            { value: 'proposal', label: t.filterProposal },
            { value: 'dream', label: t.filterDream },
            { value: 'thought', label: t.filterThought },
          ]}
        />
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto scroll-hover px-6 pb-8 pt-2">
        <div className="mx-auto max-w-[720px] space-y-4">
          {error && <StatusBanner message={error} />}

          {!loading && entries.length === 0 && !error && (
            <div className="py-16 text-center">
              <Sparkles className="h-5 w-5 mx-auto mb-2.5 text-[var(--text-muted)]" />
              <p className="text-[13px] font-medium text-[var(--text-primary)]">{t.emptyTitle}</p>
              <p className="mt-1 text-[12px] text-[var(--text-secondary)]">{t.emptyHint}</p>
            </div>
          )}

          {entries.map((entry) => {
            const badge = kindBadge(entry.kind)
            const isFocused = focusEntryId === entry.id
            const proposal = entry.proposal
            const draftPreview = proposal ? expandedDrafts[proposal.draftId] : undefined
            const busy = busyProposalId === entry.id

            return (
              <article
                key={entry.id}
                data-feed-id={entry.id}
                className={cn(
                  'rounded-[var(--radius-card)] border bg-[var(--bg-surface)] p-4 transition-colors',
                  isFocused ? 'border-[var(--accent-primary)]' : 'border-[var(--border-hairline)]',
                )}
              >
                <div className="flex items-center justify-between gap-3 mb-2">
                  <div className="flex items-center gap-2 min-w-0">
                    {badge.icon}
                    <span className="text-[12px] font-medium text-[var(--text-primary)] truncate">
                      {authorLabel(entry.author)}
                    </span>
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--bg-pill)] text-[var(--text-secondary)] shrink-0">
                      {badge.label}
                    </span>
                  </div>
                  <span className="text-[11px] text-[var(--text-muted)] shrink-0">
                    {formatShortTime(entry.ts, locale)}
                  </span>
                </div>

                {entry.title && (
                  <h2 className="text-[14px] font-semibold text-[var(--text-primary)] mb-1.5">
                    {entry.title}
                  </h2>
                )}

                <div className="text-[13px] leading-relaxed text-[var(--text-primary)]">
                  <MarkdownText text={entry.body} />
                </div>

                {entry.refs && entry.refs.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {entry.refs.map((ref) => (
                      <button
                        key={ref}
                        type="button"
                        onClick={() => openNav?.(ref)}
                        className="inline-flex items-center gap-1 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-pill)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        <FileCode2 className="h-3 w-3 shrink-0" />
                        <span className="truncate max-w-[240px]">{ref}</span>
                      </button>
                    ))}
                  </div>
                )}

                {proposal && (
                  <div className="mt-3 rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0 text-[12px]">
                        <span className="font-mono text-[var(--text-primary)] truncate">
                          {proposal.targetKind === 'skill' ? `skill/${proposal.targetName}` : proposal.targetName}
                        </span>
                        <span
                          className={cn(
                            'text-[11px] px-2 py-0.5 rounded-full shrink-0',
                            proposal.status === 'accepted'
                              ? 'bg-[var(--status-success)]/15 text-[var(--status-success)]'
                              : proposal.status === 'discarded'
                                ? 'bg-[var(--bg-pill)] text-[var(--text-muted)]'
                                : 'bg-[var(--accent-primary)]/15 text-[var(--accent-primary)]',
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

                <div className="mt-3 pt-2.5 border-t border-[var(--border-hairline)] flex items-center justify-end">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onBringToChat(entry)}
                  >
                    <MessageSquarePlus className="h-3.5 w-3.5 shrink-0 mr-1.5" />
                    {t.bringToChat}
                  </Button>
                </div>
              </article>
            )
          })}

          {nextCursor && (
            <div className="flex justify-center pt-1">
              <Button variant="ghost" size="sm" onClick={() => void loadFeed(true, nextCursor)} disabled={loading}>
                {t.loadMore}
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
