// A read-only library source over one local directory (docs/3-architecture: 资源库数据源).
// Every path is resolved to its real location and must stay inside the root, so `..` and
// symlinks pointing out of the directory are refused. Hidden entries are never shown.
import { realpathSync, statSync, readdirSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { imageMime, readPreview } from './file-preview.mjs'

export { IMAGE_LIMIT, TEXT_LIMIT } from './file-preview.mjs'
export const SEARCH_SCAN_LIMIT = 5000
export const SEARCH_RESULT_LIMIT = 20

const hidden = (name) => name.startsWith('.')
const fail = (status, message) => Object.assign(new Error(message), { status })

/**
 * @param {{ id: string, title: string, root: string, section?: 'files' | 'notes' }} options `root` must exist.
 * @returns the source shape `ctx.librarySources.register()` takes.
 */
export function createDirectorySource({ id, title, root, section = 'notes' }) {
  const base = realpathSync(resolve(root))
  const inside = (abs) => abs === base || abs.startsWith(base + sep)

  /** A relative path, as its real absolute location inside the root; throws otherwise. */
  const locate = (rel = '') => {
    const clean = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '')
    if (clean.split('/').some((seg) => seg === '..' || hidden(seg))) throw fail(400, `Path not allowed: ${rel}`)
    let abs
    try {
      abs = realpathSync(join(base, clean))
    } catch {
      throw fail(404, `Not found: ${rel}`)
    }
    if (!inside(abs)) throw fail(400, `Path leaves the library: ${rel}`)
    return abs
  }

  const entry = (dirAbs, dirent) => {
    const abs = join(dirAbs, dirent.name)
    let real
    let stat
    try {
      real = realpathSync(abs)
      stat = statSync(real)
    } catch {
      return null
    }
    if (!inside(real)) return null
    return {
      name: dirent.name,
      path: relative(base, abs).split(sep).join('/'),
      kind: stat.isDirectory() ? 'dir' : 'file',
      ...(stat.isFile() ? { size: stat.size } : {}),
      mtime: stat.mtime.toISOString(),
    }
  }

  const listDir = (dirAbs) => readdirSync(dirAbs, { withFileTypes: true })
    .filter((d) => !hidden(d.name))
    .map((d) => entry(dirAbs, d))
    .filter(Boolean)

  return {
    id,
    title,
    section,
    root: base,

    /** One directory level: folders first, then files, by name. */
    list(dir = '') {
      const abs = locate(dir)
      if (!statSync(abs).isDirectory()) throw fail(400, `Not a directory: ${dir}`)
      return listDir(abs).sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'dir' ? -1 : 1))
    },

    /** A text file's content or an image as a data URL; anything else only its location. */
    read(path) {
      const abs = locate(path)
      return { ...readPreview(abs), path: relative(base, abs).split(sep).join('/') }
    },

    /** The file to serve for a thumbnail. */
    locate(path) {
      const abs = locate(path)
      return { absPath: abs, mime: imageMime(abs) }
    },

    /** Files whose name contains `query`, walking breadth-first; bounded, no index. */
    search(query, { limit = SEARCH_RESULT_LIMIT, scanLimit = SEARCH_SCAN_LIMIT } = {}) {
      const want = String(query || '').trim().toLowerCase()
      if (!want) return []
      const found = []
      const queue = [base]
      let scanned = 0
      while (queue.length && found.length < limit && scanned < scanLimit) {
        const dirAbs = queue.shift()
        let items
        try {
          items = listDir(dirAbs)
        } catch {
          continue
        }
        for (const item of items) {
          if (++scanned > scanLimit || found.length >= limit) break
          if (item.kind === 'dir') queue.push(join(base, item.path))
          else if (item.name.toLowerCase().includes(want)) found.push({ ...item, absPath: join(base, item.path) })
        }
      }
      return found
    },
  }
}
