// How a library source shows one local file: its type, a short excerpt for cards, and a
// bounded preview (text content or an image data URL). Shared by every source.
import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import { basename, extname } from 'node:path'

export const TEXT_LIMIT = 1024 * 1024
export const IMAGE_LIMIT = 10 * 1024 * 1024
const EXCERPT_CHARS = 240

const TEXT_EXT = new Set(['.md', '.markdown', '.txt', '.org', '.json', '.yaml', '.yml', '.csv', '.tsv', '.log', '.html', '.xml', '.toml', '.ini', '.py', '.js', '.mjs', '.ts', '.tsx', '.sh', '.css'])
const IMAGE_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml' }

const fail = (status, message) => Object.assign(new Error(message), { status })

/** `image`, `text` or `other`, by extension. */
export function fileType(absPath) {
  const ext = extname(absPath).toLowerCase()
  return IMAGE_MIME[ext] ? 'image' : TEXT_EXT.has(ext) ? 'text' : 'other'
}

/** The first few hundred characters of a text file, for a card; undefined otherwise. */
export function excerptOf(absPath) {
  if (fileType(absPath) !== 'text') return undefined
  const fd = openSync(absPath, 'r')
  try {
    const buf = Buffer.alloc(EXCERPT_CHARS * 4)
    const n = readSync(fd, buf, 0, buf.length, 0)
    return buf.subarray(0, n).toString('utf8').replace(/\uFFFD+$/, '').slice(0, EXCERPT_CHARS)
  } finally {
    closeSync(fd)
  }
}

/** One file as a list entry: `path` is the source's own id for it. */
export function fileEntry(id, absPath, extra = {}) {
  const stat = statSync(absPath)
  const type = fileType(absPath)
  return {
    name: basename(absPath),
    path: id,
    kind: 'file',
    type,
    size: stat.size,
    mtime: stat.mtime.toISOString(),
    absPath,
    ...(type === 'text' ? { excerpt: excerptOf(absPath) } : {}),
    ...extra,
  }
}

/** Text content or an image data URL within the size caps; other files only by location. */
export function readPreview(absPath) {
  const stat = statSync(absPath)
  if (!stat.isFile()) throw fail(400, `Not a file: ${basename(absPath)}`)
  const type = fileType(absPath)
  const common = { absPath, size: stat.size, mtime: stat.mtime.toISOString() }
  if (type === 'text') {
    if (stat.size > TEXT_LIMIT) throw fail(413, `Text file over ${TEXT_LIMIT} bytes: ${basename(absPath)}`)
    return { ...common, kind: 'text', content: readFileSync(absPath, 'utf8') }
  }
  if (type === 'image') {
    if (stat.size > IMAGE_LIMIT) throw fail(413, `Image over ${IMAGE_LIMIT} bytes: ${basename(absPath)}`)
    return { ...common, kind: 'image', dataUrl: `data:${IMAGE_MIME[extname(absPath).toLowerCase()]};base64,${readFileSync(absPath).toString('base64')}` }
  }
  return { ...common, kind: 'other' }
}
