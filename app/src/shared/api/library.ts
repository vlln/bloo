import { apiUrl, fetchWork } from './client'

export interface ArtifactRecord {
  artifact_id: string
  path: string
  name: string
  title: string
  summary?: string
  goal_id?: string
  goal_title?: string
  size?: number
  created_at: string
}

export interface ArtifactContentResponse extends ArtifactRecord {
  ok: boolean
  content: string
}

/** One registered 资源库 data source (a mounted note library; later the attachments view). */
export interface LibrarySource {
  id: string
  title: string
  /** Which L1 view shows it: 「文件」 (work inputs and outputs) or 「笔记」 (note libraries). */
  section: 'files' | 'notes'
  root?: string
}

export interface LibraryEntry {
  name: string
  /** Relative to the source root, `/`-separated. */
  path: string
  kind: 'dir' | 'file'
  size?: number
  mtime: string
}

/** Where a file came from: a receipt (attachments) or a delivery (artifacts). */
export interface LibraryFileOrigin {
  at: string | null
  channel?: string
  ref?: { sessionId: string; seq: number }
  goal?: { id: string; title: string }
}

/** A 「文件」 entry: one file of a file source, with what its card shows. */
export interface LibraryFileEntry extends LibraryEntry {
  kind: 'file'
  type: 'image' | 'text' | 'other'
  absPath: string
  title?: string
  excerpt?: string
  origin?: 'received' | 'delivered'
  addedAt?: string | null
  goal?: { id: string; title: string }
}

export type LibraryFile = {
  path: string
  absPath: string
  size: number
  mtime: string
  name?: string
  title?: string
  origin?: 'received' | 'delivered'
  goal?: { id: string; title: string }
  summary?: string
  origins?: LibraryFileOrigin[]
} & (
  | { kind: 'text'; content: string }
  | { kind: 'image'; dataUrl: string }
  | { kind: 'other' }
)

export interface LibrarySearchHit extends LibraryEntry {
  source: string
  absPath: string
}

/** The mounted note library as the host checked it; `error` when the folder no longer holds up. */
export interface VaultMount {
  name: string
  path: string
  root?: string
  writable?: string
  writableDir?: string | null
  error?: string
}

/** A served preview of a local image file (before it is sent), or null for non-images. */
export async function localImagePreview(path: string): Promise<string | null> {
  if (!/\.(png|jpe?g|webp|gif)$/i.test(path)) return null
  const res = await fetchWork<{ url: string }>('/gateway/preview', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path }),
  }).catch(() => null)
  return res?.url ? apiUrl(res.url) : null
}

export async function fetchArtifacts(goal?: string, limit = 30, signal?: AbortSignal): Promise<{ ok: boolean; artifacts: ArtifactRecord[] }> {
  const qs = new URLSearchParams({ limit: String(limit), ...(goal ? { goal } : {}) })
  return fetchWork<{ ok: boolean; artifacts: ArtifactRecord[] }>(`/gateway/artifacts?${qs}`, { signal })
}

export async function readArtifactContent(path: string, signal?: AbortSignal): Promise<ArtifactContentResponse> {
  return fetchWork<ArtifactContentResponse>(`/gateway/artifacts/read?path=${encodeURIComponent(path)}`, { signal })
}

const libraryQuery = (route: string, params: Record<string, string>) => `/gateway/library/${route}?${new URLSearchParams(params)}`

export async function fetchLibrarySources(signal?: AbortSignal): Promise<LibrarySource[]> {
  return (await fetchWork<{ ok: boolean; sources: LibrarySource[] }>('/gateway/library/sources', { signal })).sources ?? []
}

export async function fetchLibraryList(source: string, dir: string, signal?: AbortSignal): Promise<LibraryEntry[]> {
  return (await fetchWork<{ ok: boolean; entries: LibraryEntry[] }>(libraryQuery('list', { source, dir }), { signal })).entries ?? []
}

export async function readLibraryFile(source: string, path: string, signal?: AbortSignal): Promise<LibraryFile> {
  return fetchWork<LibraryFile & { ok: boolean }>(libraryQuery('read', { source, path }), { signal })
}

/**
 * A served address for a library image's card picture. Only files a registered source names
 * are served, with the media type the store verified (copies may have no extension).
 */
export async function libraryThumb(source: string, path: string): Promise<string | null> {
  const res = await fetchWork<{ url: string }>('/gateway/library/thumb', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ source, path }),
  })
  return res?.url ? apiUrl(res.url) : null
}

export async function searchLibrary(q: string, signal?: AbortSignal): Promise<LibrarySearchHit[]> {
  return (await fetchWork<{ ok: boolean; results: LibrarySearchHit[] }>(libraryQuery('search', { q }), { signal })).results ?? []
}

export async function fetchVault(signal?: AbortSignal): Promise<VaultMount | null> {
  return (await fetchWork<{ ok: boolean; vault: VaultMount | null }>('/gateway/vault', { signal })).vault ?? null
}

export async function updateVault(input: { path: string; writable?: string } | { remove: true }): Promise<VaultMount | null> {
  return (await fetchWork<{ ok: boolean; vault: VaultMount | null }>('/gateway/vault', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })).vault ?? null
}
