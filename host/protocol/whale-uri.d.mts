export type WhaleKind = 'chat' | 'feed' | 'matter' | 'goal' | 'schedule' | 'worker' | 'agent' | 'files' | 'notes' | 'memory' | 'skill' | 'settings' | 'sticker'
export interface WhaleAddress {
  kind: WhaleKind
  id: string | null
  path: string[]
  anchor: string | null
  uri: string
}
export const WHALE_SCHEME: 'whale://'
export const WHALE_KINDS: readonly WhaleKind[]
export function isWhaleUri(input: unknown): boolean
export function parseWhaleUri(input: unknown): WhaleAddress | null
export function formatWhaleUri(kind: WhaleKind, segments?: string[], anchor?: string | null): string
export function whaleRefToId<T>(value: T, kind: WhaleKind): T | string
export function stripWhaleLinks(text: unknown): string
