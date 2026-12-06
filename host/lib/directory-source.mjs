// A read-only library source over one local directory (docs/3-architecture: 资源库数据源).
// Every path is resolved to its real location and must stay inside the root, so `..` and
// symlinks pointing out of the directory are refused. Hidden entries are never shown.
import { realpathSync, statSync, readdirSync, readFileSync } from 'node:fs'
import { extname, join, relative, resolve, sep } from 'node:path'

export const TEXT_LIMIT = 1024 * 1024
export const IMAGE_LIMIT = 10 * 1024 * 1024
export const SEARCH_SCAN_LIMIT = 5000
export const SEARCH_RESULT_LIMIT = 20

const TEXT_EXT = new Set(['.md', '.markdown', '.txt', '.org', '.json', '.yaml', '.yml', '.csv', '.tsv', '.log', '.html', '.xml', '.toml', '.ini'])
const IMAGE_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml' }

const hidden = (name) => name.startsWith('.')
const fail = (status, message) => Object.assign(new Error(message), { status })

/**
 * @param {{ id: string, title: string, root: string }} options `root` must exist.
 * @returns the source shape `ctx.librarySources.register()` takes.
 */
export function createDirectorySource({ id, title, root }) {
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
      const stat = statSync(abs)
      if (!stat.isFile()) throw fail(400, `Not a file: ${path}`)
      const ext = extname(abs).toLowerCase()
      const common = { path: relative(base, abs).split(sep).join('/'), absPath: abs, size: stat.size, mtime: stat.mtime.toISOString() }
      if (TEXT_EXT.has(ext)) {
        if (stat.size > TEXT_LIMIT) throw fail(413, `Text file over ${TEXT_LIMIT} bytes: ${path}`)
        return { ...common, kind: 'text', content: readFileSync(abs, 'utf8') }
      }
      if (IMAGE_MIME[ext]) {
        if (stat.size > IMAGE_LIMIT) throw fail(413, `Image over ${IMAGE_LIMIT} bytes: ${path}`)
        return { ...common, kind: 'image', dataUrl: `data:${IMAGE_MIME[ext]};base64,${readFileSync(abs).toString('base64')}` }
      }
      return { ...common, kind: 'other' }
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
