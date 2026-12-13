// Sticker registry: resolves a sticker id or fuzzy keyword to a packaged or user-added image file.
// Stickers are her own expression layer (the IM-native replacement for parenthesized
// narration). Built-in stickers live in assets/stickers/; user/custom stickers overlay
// from $WHALE_HOME/stickers/ (default ~/.whale/stickers/) and hot-reload on manifest change.
//
// manifest.json: [{ id, file, label, keywords[] }]
// Resolution order: exact id -> exact label -> keyword substring match.

import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const STICKER_DIR = join(here, 'assets', 'stickers')

let cache = null

function defaultUserStickerDir() {
  const home = process.env.WHALE_HOME?.trim() || join(homedir(), '.whale')
  return join(home, 'stickers')
}

function manifestSig(dir) {
  if (!dir) return ''
  const manifestPath = join(dir, 'manifest.json')
  try {
    const st = statSync(manifestPath)
    return `${dir}:${st.mtimeMs}:${st.size}`
  } catch {
    return `${dir}:missing`
  }
}

function readManifestDir(dir) {
  if (!dir) return []
  const manifestPath = join(dir, 'manifest.json')
  if (!existsSync(manifestPath)) return []
  try {
    const raw = JSON.parse(readFileSync(manifestPath, 'utf8'))
    if (!Array.isArray(raw)) return []
    const base = resolve(dir)
    const out = []
    for (const e of raw) {
      if (!e || typeof e.id !== 'string' || typeof e.file !== 'string') continue
      const fullPath = resolve(base, e.file)
      const rel = relative(base, fullPath)
      if (!rel || rel.startsWith('..') || !existsSync(fullPath)) continue
      out.push({
        id: e.id,
        file: e.file,
        path: fullPath,
        label: typeof e.label === 'string' ? e.label : e.id,
        keywords: Array.isArray(e.keywords) ? e.keywords.filter((k) => typeof k === 'string') : [],
      })
    }
    return out
  } catch {
    return []
  }
}

export function loadStickers(dir = STICKER_DIR, options = {}) {
  const userDir = options.userDir !== undefined
    ? options.userDir
    : dir === STICKER_DIR
      ? defaultUserStickerDir()
      : null
  const sig = `${manifestSig(dir)}|${manifestSig(userDir)}`
  if (cache && cache.sig === sig) return cache

  const merged = new Map()
  for (const entry of readManifestDir(dir)) {
    merged.set(entry.id.toLowerCase(), entry)
  }
  for (const entry of readManifestDir(userDir)) {
    merged.set(entry.id.toLowerCase(), entry)
  }
  cache = { sig, dir, userDir, entries: [...merged.values()] }
  return cache
}

/** Test hook: drop the memoized manifest so a fixture dir is re-read. */
export function resetStickerCache() {
  cache = null
}

export function listStickers(dir, options) {
  return loadStickers(dir, options).entries.map(({ id, label, keywords }) => ({ id, label, keywords }))
}

/**
 * Resolve a user/agent-facing sticker reference to an absolute image path.
 * Returns null when nothing matches (caller must surface the error, never silently degrade).
 */
export function resolveSticker(query, dir, options) {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return null
  const { entries } = loadStickers(dir, options)
  const hit = entries.find((e) => e.id.toLowerCase() === q)
    || entries.find((e) => e.label === String(query || '').trim())
    || entries.find((e) => e.keywords.some((k) => k.toLowerCase() === q || q.includes(k.toLowerCase())))
  return hit ? { id: hit.id, label: hit.label, path: hit.path } : null
}
