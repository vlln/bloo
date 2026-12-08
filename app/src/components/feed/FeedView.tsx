import * as React from 'react'
import {
  Check,
  ChevronDown,
  ChevronUp,
  FileCode2,
  MessageSquarePlus,
  Moon,
  RefreshCw,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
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

type KindFilter = '' | FeedEntryKind

export function FeedView({
  connected,
  focusEntryId = null,
  refreshTick = 0,
  onBringToChat,
  onUnreadChange,
  onToast,
}: FeedViewProps) {
  const t = feedMessages[feedLocale()]
  const openNav = useWhaleNav()
  const [filter, setFilter] = React.useState<KindFilter>('')
  const [entries, setEntries] = React.useState<FeedEntry[]>([])
  const [nextCursor, setNextCursor] = React.useState<string | null>(null)
  const [loading, setLoading] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [expandedDrafts, setExpandedDrafts] = React.useState<Record<string, LearningDraft | 'loading' | 'error'>>({})
  const [busyProposalId, setBusyProposalId] = React.useState<string | null>(null)

  const filterTabs: Array<{ id: KindFilter; label: string }> = [
    { id: '', label: t.filterAll },
    { id: 'proposal', label: t.filterProposal },
    { id: 'dream', label: t.filterDream },
    { id: 'thought', label: t.filterThought },
  ]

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
      const res = await fetchFeed({ limit: 30, before: append ? cursor : null, kind: filter })
      setEntries((prev) => (append ? [...prev, ...res.entries] : res.entries))
      setNextCursor(res.nextCursor)
      onUnreadChange?.(res.unreadCount)
      if (!append && res.unreadCount > 0 && res.entries.length > 0 && !filter) {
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
    <div className="flex-1 min-w-0 h-full flex flex-col bg-[var(--bg-canvas)]">
      <header className="shrink-0 h-14 px-6 border-b border-[var(--border-subtle)] flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <h1 className="text-[15px] font-semibold text-[var(--text-primary)] truncate">{t.title}</h1>
          <div className="flex items-center gap-1 rounded-[10px] bg-[var(--bg-pill)] p-1">
            {filterTabs.map((tab) => (
              <button
                key={tab.id || 'all'}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={cn(
                  'px-2.5 py-1 rounded-[8px] text-[12px] font-medium transition-colors cursor-pointer',
                  filter === tab.id
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-control)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void loadFeed(false)}
          disabled={loading || !connected}
          aria-label={t.refresh}
        >
          <RefreshCw className={cn('h-3.5 w-3.5 shrink-0', loading && 'animate-spin')} />
        </Button>
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5">
        <div className="max-w-2xl mx-auto flex flex-col gap-4">
          {error && (
            <div className="rounded-[12px] border border-[var(--status-error)]/30 bg-[var(--status-error)]/10 px-4 py-3 text-[13px] text-[var(--status-error)]">
              {error}
            </div>
          )}

          {!loading && entries.length === 0 && !error && (
            <div className="rounded-[16px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-10 text-center">
              <Sparkles className="h-6 w-6 mx-auto mb-3 text-[var(--text-tertiary)]" />
              <p className="text-[14px] font-medium text-[var(--text-primary)]">{t.emptyTitle}</p>
              <p className="mt-1.5 text-[12px] text-[var(--text-secondary)]">{t.emptyHint}</p>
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
                  'rounded-[16px] border bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-card)] transition-colors',
                  isFocused ? 'border-[var(--accent-primary)]' : 'border-[var(--border-subtle)]',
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
                  <span className="text-[11px] text-[var(--text-tertiary)] shrink-0">
                    {formatShortTime(entry.ts, feedLocale())}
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
                        className="inline-flex items-center gap-1 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-pill)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        <FileCode2 className="h-3 w-3 shrink-0" />
                        <span className="truncate max-w-[240px]">{ref}</span>
                      </button>
                    ))}
                  </div>
                )}

                {proposal && (
                  <div className="mt-3 rounded-[12px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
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
                                ? 'bg-[var(--bg-pill)] text-[var(--text-tertiary)]'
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
                      <p className="mt-2 text-[12px] text-[var(--text-tertiary)]">{t.draftLoading}</p>
                    )}
                    {draftPreview === 'error' && (
                      <p className="mt-2 text-[12px] text-[var(--status-error)]">{t.draftError}</p>
                    )}
                    {draftPreview && typeof draftPreview === 'object' && (
                      <div className="mt-2.5 border-t border-[var(--border-subtle)] pt-2.5 flex flex-col gap-2">
                        {draftPreview.reason && (
                          <p className="text-[12px] text-[var(--text-secondary)]">{t.draftReason(draftPreview.reason)}</p>
                        )}
                        <pre className="max-h-60 overflow-auto rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 text-[12px] font-mono text-[var(--text-primary)] whitespace-pre-wrap">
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

                <div className="mt-3 pt-2.5 border-t border-[var(--border-subtle)] flex items-center justify-end">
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
