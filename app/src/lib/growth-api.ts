/**
 * M5 Growth & Feed frontend API client (docs/3-architecture/growth-and-feed.md).
 * Calls the generic `/gateway/host/*` pass-through so Gateway needs zero per-route wrappers.
 */
import { fetchWork } from '@/lib/gateway'

export type FeedEntryKind = 'thought' | 'dream' | 'proposal'
export type ProposalStatus = 'pending' | 'accepted' | 'discarded'

export interface FeedProposalRef {
  draftId: string
  targetKind: 'skill' | 'worker-template'
  targetName: string
  status: ProposalStatus
  resolvedAt?: string
  appliedPath?: string
}

export interface FeedComment {
  id: string
  ts: string
  author: 'owner' | 'whale'
  body: string
}

export interface FeedEntry {
  id: string
  ts: string
  author: string
  kind: FeedEntryKind
  title?: string
  body: string
  image?: string
  liked?: boolean
  comments?: FeedComment[]
  refs?: string[]
  proposal?: FeedProposalRef
}

export interface FeedListResponse {
  ok: boolean
  entries: FeedEntry[]
  unreadCount: number
  readCursor: string | null
  nextCursor: string | null
}

export interface LearningDraft {
  draftId: string
  kind: 'skill' | 'worker-template'
  name: string
  summary: string
  content: string
  reason: string
  refs: string[]
  status: ProposalStatus
  createdAt: string
  resolvedAt?: string
  appliedPath?: string
  existingContent?: string | null
}

export interface SelfMemoryIndex {
  ok: boolean
  selfPath: string
  selfContent: string
  selfHash: string
  dreams: Array<{ name: string; date: string; path: string; size: number; mtime: string }>
}

export interface SelfFileResponse {
  ok: boolean
  path: string
  content: string
  hash: string
}

export async function fetchFeed(
  opts: { limit?: number; before?: string | null; kind?: FeedEntryKind | '' } = {},
  signal?: AbortSignal,
): Promise<FeedListResponse> {
  const params = new URLSearchParams()
  if (opts.limit) params.set('limit', String(opts.limit))
  if (opts.before) params.set('before', opts.before)
  if (opts.kind) params.set('kind', opts.kind)
  const qs = params.toString()
  return fetchWork<FeedListResponse>(`/gateway/host/feed${qs ? `?${qs}` : ''}`, { signal })
}

export async function markFeedRead(entryId?: string): Promise<{ ok: boolean; readCursor: string | null; unreadCount: number }> {
  return fetchWork('/gateway/host/feed/read', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(entryId ? { entryId } : {}),
  })
}

export async function toggleFeedLike(entryId: string, liked?: boolean): Promise<{ ok: boolean; entry: FeedEntry }> {
  return fetchWork('/gateway/host/feed/like', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(typeof liked === 'boolean' ? { entryId, liked } : { entryId }),
  })
}

export async function postFeedComment(entryId: string, body: string): Promise<{ ok: boolean; entry: FeedEntry; comment: FeedComment }> {
  return fetchWork('/gateway/host/feed/comment', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entryId, body }),
  })
}

export async function fetchFeedPreferences(signal?: AbortSignal): Promise<{ ok: boolean; content: string }> {
  return fetchWork('/gateway/host/feed/preferences', { signal })
}

export async function saveFeedPreferences(content: string): Promise<{ ok: boolean; content: string }> {
  return fetchWork('/gateway/host/feed/preferences', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content }),
  })
}

export async function resolveFeedProposal(
  entryId: string,
  decision: 'accept' | 'discard',
): Promise<{ ok: boolean; entry: FeedEntry; draft: LearningDraft }> {
  return fetchWork('/gateway/host/feed/proposal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entryId, decision }),
  })
}

export async function fetchLearningDraft(draftId: string, signal?: AbortSignal): Promise<LearningDraft> {
  const res = await fetchWork<{ ok: boolean; draft: LearningDraft }>(
    `/gateway/host/learning/draft?${new URLSearchParams({ id: draftId })}`,
    { signal },
  )
  return res.draft
}

export async function fetchSelfMemoryIndex(signal?: AbortSignal): Promise<SelfMemoryIndex> {
  return fetchWork<SelfMemoryIndex>('/gateway/host/self/index', { signal })
}

export async function readSelfMemoryFile(path: string, signal?: AbortSignal): Promise<SelfFileResponse> {
  return fetchWork<SelfFileResponse>(`/gateway/host/self/file?${new URLSearchParams({ path })}`, { signal })
}

export async function writeSelfMemoryFile(
  path: string,
  content: string,
  expectedHash?: string,
): Promise<{ ok: boolean; hash: string }> {
  return fetchWork('/gateway/host/self/file', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, content, expectedHash }),
  })
}
