import { fetchWork } from './client'

/** One file he reads and edits directly: a view of her memory ledger, or one of her persona files. */
export interface EditableFile {
  id: string
  kind: 'memory' | 'persona'
  content: string
  /** Names the content this copy was read at; a save is refused when the host's copy has moved on. */
  revision: string
  changes?: { created: number; corrected: number; revoked: number }
}

/** One change she made to a persona file herself. It is in effect at once unless it fails a cheap check; he can undo it. */
export interface PersonaChange {
  id: number
  file: string
  /** `pending` / `blocked` only come from records an earlier release left behind. */
  state: 'pending' | 'blocked' | 'accepted' | 'rejected' | 'superseded' | 'reverted'
  /** The file still stands on this change, so one click puts back what it replaced. */
  undoable?: boolean
  /** `tool`: her write or edit of the file; `direct`: the file was changed some other way (a Worker, a shell command). */
  origin?: 'tool' | 'direct'
  createdAt: string
  settledAt?: string
  diff?: { added: string[]; removed: string[]; addedCount: number; removedCount: number }
  report?: { summary?: string; reason?: string; baseline?: { cases?: number; regressed?: string[] } }
}

export interface MemoryCqrsSnapshot {
  ok: boolean
  hot: { rootDir: string; path: string; content: string; lines: number; overLimit: boolean; hash: string }
  notes: Array<{ name: string; path: string }>
  topics: Array<{ slug: string; name: string; path: string }>
}

export interface MemoryCqrsFileResponse {
  ok: boolean
  path: string
  content: string
  lines: number
  hash: string
}

export type PersonaFileName = 'IDENTITY.md' | 'WORLD.md' | 'VALUES.md' | 'SOUL.md'

export interface PersonaFilesSnapshot {
  ok: boolean
  identity: string
  world?: string
  values?: string
  soul: string
  summary: string
}

export async function fetchFiles(signal?: AbortSignal) {
  const body = await fetchWork<{ files: EditableFile[]; changes?: PersonaChange[] }>('/gateway/work/files', { signal })
  return { files: body.files, changes: body.changes ?? [] }
}

export async function saveFile(input: Pick<EditableFile, 'id' | 'content' | 'revision'>) {
  return (await fetchWork<{ file: EditableFile }>('/gateway/work/files', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
  }, true)).file
}

/** His one-click undo of a persona change of hers; answers with the file as it stands again. */
export function undoPersonaChange(id: number) {
  return fetchWork<{ change: PersonaChange; file: EditableFile }>('/gateway/work/files', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ undo: id }),
  }, true)
}

export async function fetchPersonaFiles(signal?: AbortSignal): Promise<PersonaFilesSnapshot> {
  return fetchWork<PersonaFilesSnapshot>('/gateway/persona', { signal })
}

export async function savePersonaFile(file: PersonaFileName, content: string): Promise<{ ok: boolean; file: string; content: string }> {
  return fetchWork<{ ok: boolean; file: string; content: string }>('/gateway/persona', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ file, content }),
  })
}

export async function fetchMemoryCqrs(signal?: AbortSignal): Promise<MemoryCqrsSnapshot> {
  return fetchWork<MemoryCqrsSnapshot>('/gateway/memory/cqrs', { signal })
}

export async function fetchMemoryCqrsFile(relPath: string, signal?: AbortSignal): Promise<MemoryCqrsFileResponse> {
  return fetchWork<MemoryCqrsFileResponse>(`/gateway/memory/cqrs/file?path=${encodeURIComponent(relPath)}`, { signal })
}

/** `baseHash` makes the host refuse (409) a save over content she changed since it was loaded. */
export async function saveMemoryCqrsFile(relPath: string, content: string, baseHash?: string): Promise<MemoryCqrsFileResponse> {
  return fetchWork<MemoryCqrsFileResponse>('/gateway/memory/cqrs/file', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: relPath, content, ...(baseHash ? { baseHash } : {}) }),
  })
}
