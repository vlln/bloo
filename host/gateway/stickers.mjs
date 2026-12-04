// Sticker registry: resolves a sticker id or fuzzy keyword to a packaged image file.
// Stickers are her own expression layer (the IM-native replacement for parenthesized
// narration) — a small curated set, shipped inside the host package so every channel
// and every install sees the same identity.
//
// assets/stickers/manifest.json: [{ id, file, label, keywords[] }]
// Resolution order: exact id -> exact label -> keyword substring match.

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const STICKER_DIR = join(here, '..', 'assets', 'stickers')

let cache = null

export function loadStickers(dir = STICKER_DIR) {
  if (cache) return cache
  const manifestPath = join(dir, 'manifest.json')
  if (!existsSync(manifestPath)) {
    cache = { dir, entries: [] }
    return cache
  }
  try {
    const entries = JSON.parse(readFileSync(manifestPath, 'utf8'))
    cache = {
      dir,
      entries: (Array.isArray(entries) ? entries : [])
        .filter((e) => e && typeof e.id === 'string' && typeof e.file === 'string' && existsSync(join(dir, e.file)))
        .map((e) => ({
          id: e.id,
          file: e.file,
          label: typeof e.label === 'string' ? e.label : e.id,
          keywords: Array.isArray(e.keywords) ? e.keywords.filter((k) => typeof k === 'string') : [],
        })),
    }
  } catch {
    cache = { dir, entries: [] }
  }
  return cache
}

/** Test hook: drop the memoized manifest so a fixture dir is re-read. */
export function resetStickerCache() {
  cache = null
}

export function listStickers(dir) {
  return loadStickers(dir).entries.map(({ id, label, keywords }) => ({ id, label, keywords }))
}

/**
 * Resolve a user/agent-facing sticker reference to an absolute image path.
 * Returns null when nothing matches (caller must surface the error, never silently degrade).
 */
export function resolveSticker(query, dir) {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return null
  const { dir: base, entries } = loadStickers(dir)
  const byId = entries.find((e) => e.id.toLowerCase() === q)
  if (byId) return join(base, byId.file)
  const byLabel = entries.find((e) => e.label === query.trim())
  if (byLabel) return join(base, byLabel.file)
  const byKeyword = entries.find((e) => e.keywords.some((k) => k.toLowerCase() === q || q.includes(k.toLowerCase())))
  if (byKeyword) return join(base, byKeyword.file)
  return null
}
