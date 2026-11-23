// Zero-dependency controlled notes store: Markdown files with a small validated header inside one
// configured directory (for example an Obsidian vault). It is not a general file system: only
// visible `.md` files under the root can be read or written, and every write leaves a version.
import { createHash } from 'node:crypto'
import { appendFile, lstat, mkdir, readFile, readdir, realpath, rename, stat, writeFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'

export const NOTE_TYPES = Object.freeze(['idea', 'journal', 'excerpt', 'record', 'doc'])
export const NOTE_STATUSES = Object.freeze(['inbox', 'filed'])
export const NOTE_LIMITS = Object.freeze({ bodyBytes: 256 * 1024, appendBytes: 32 * 1024, readBytes: 64 * 1024, list: 200, pathChars: 240 })

const fail = (message) => Object.assign(new Error(message), { statusCode: 400 })
const sha = (text) => createHash('sha256').update(text).digest('hex')

/** Reject content that looks like a credential; notes are plain text another tool may sync. */
export const CREDENTIAL = /(?:sk-[\w-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY|\b(?:api[_ -]?key|password|passwd|secret|token|密码|密钥)\s*[:：=]\s*\S{6,})/i
export function rejectSecretNote(text) {
  if (CREDENTIAL.test(String(text ?? ''))) {
    throw fail('Likely credential; notes cannot store secrets')
  }
}

/** Normalize a model-supplied path to a visible relative `.md` path, or throw. */
export function notePath(raw) {
  const value = String(raw ?? '').trim().replaceAll('\\', '/').replace(/^\.\//, '')
  if (!value || value.length > NOTE_LIMITS.pathChars) throw fail('Note path is required and must be short')
  if (value.startsWith('/') || /^[a-z]:/i.test(value) || value.includes('\0')) throw fail('Note path must be relative to the notes store')
  const parts = value.split('/')
  if (parts.some((part) => !part || part === '..' || part.startsWith('.') || /[<>:"|?*\n\r]/.test(part))) {
    throw fail('Note path cannot leave the notes store or touch hidden folders')
  }
  if (!/\.md$/i.test(parts.at(-1))) throw fail('Notes are Markdown files; the path must end with .md')
  return parts.join('/')
}

const slug = (text) => [...String(text ?? '').trim().replace(/[\\/<>:"|?*\n\r\t.]+/g, ' ').replace(/\s+/g, ' ')].slice(0, 60).join('').trim()

// ---- header (front matter) -------------------------------------------------------------------
// Line based on purpose: keys this store does not own are kept byte for byte.
const scalar = (value) => /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value) || (/^[\p{L}\p{N}_][\p{L}\p{N}_ ./+-]*$/u.test(value) && !/^(?:true|false|null|yes|no|~|\d[\d.]*)$/i.test(value))
  ? value : JSON.stringify(value)
const render = (value) => Array.isArray(value) ? `[${value.map((item) => JSON.stringify(String(item))).join(', ')}]` : scalar(String(value))

function parseValue(raw) {
  const text = raw.trim()
  if (text.startsWith('[') && text.endsWith(']')) {
    try { return JSON.parse(text).map(String) } catch { return text.slice(1, -1).split(',').map((item) => item.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean) }
  }
  if (/^".*"$/.test(text)) { try { return JSON.parse(text) } catch { return text.slice(1, -1) } }
  return text.replace(/^'(.*)'$/, '$1')
}

export function parseNote(text) {
  const source = String(text ?? '')
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/)
  if (!match) return { header: [], frontmatter: {}, body: source }
  const header = []
  for (const line of match[1].split(/\r?\n/)) {
    const pair = line.match(/^([A-Za-z_][\w-]*):(.*)$/)
    if (pair) header.push({ key: pair[1], lines: [line] })
    else if (header.length) header.at(-1).lines.push(line)
    else header.push({ key: null, lines: [line] })
  }
  const frontmatter = {}
  for (const { key, lines } of header) {
    if (!key) continue
    const inline = lines[0].slice(key.length + 1)
    const items = lines.slice(1).map((line) => line.match(/^\s*-\s+(.*)$/)?.[1]).filter((item) => item !== undefined)
    frontmatter[key] = !inline.trim() && items.length ? items.map(parseValue) : parseValue(inline)
  }
  return { header, frontmatter, body: source.slice(match[0].length) }
}

export function formatNote({ header = [], body = '' }, changes = {}) {
  const entries = header.map((entry) => ({ ...entry }))
  for (const [key, value] of Object.entries(changes)) {
    const line = `${key}: ${render(value)}`
    const existing = entries.find((entry) => entry.key === key)
    if (value === undefined || value === null) continue
    if (existing) existing.lines = [line]
    else entries.push({ key, lines: [line] })
  }
  if (!entries.length) return body
  return `---\n${entries.flatMap(({ lines }) => lines).join('\n')}\n---\n${body}`
}

/** Header rules for notes this store manages (those carrying an `id`). */
export function validateNoteHeader(frontmatter) {
  if (!/^note-[a-z0-9-]{6,}$/.test(String(frontmatter.id ?? ''))) throw fail('Note header requires an id')
  if (!NOTE_TYPES.includes(frontmatter.type)) throw fail(`Note type must be one of ${NOTE_TYPES.join(', ')}`)
  if (!NOTE_STATUSES.includes(frontmatter.status)) throw fail(`Note status must be one of ${NOTE_STATUSES.join(', ')}`)
  if (!String(frontmatter.domain ?? '').trim()) throw fail('Note header requires a domain')
  for (const key of ['created', 'updated']) if (!Number.isFinite(Date.parse(frontmatter[key]))) throw fail(`Note header requires ${key}`)
  if (frontmatter.links !== undefined && !Array.isArray(frontmatter.links)) throw fail('Note links must be a list')
  return frontmatter
}

export class NotesStore {
  constructor({ root, historyDir, now = () => new Date() } = {}) {
    if (!root || !historyDir) throw new TypeError('NotesStore requires root and historyDir')
    this.root = root
    this.historyDir = historyDir
    this.now = now
    this.tail = Promise.resolve()
    this.listeners = new Set()
  }

  onChange(listener) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Absolute path for a note, refusing symlinks or folders that resolve outside the root. */
  async locate(raw, { mustExist = false } = {}) {
    const path = notePath(raw)
    await mkdir(this.root, { recursive: true })
    const root = await realpath(this.root)
    const target = join(root, ...path.split('/'))
    let probe = dirname(target)
    for (;;) {
      try { probe = await realpath(probe); break } catch (error) {
        if (error.code !== 'ENOENT') throw error
        probe = dirname(probe)
      }
    }
    const inside = (candidate) => { const rel = relative(root, candidate); return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !rel.startsWith(sep)) }
    if (!inside(probe)) throw fail('Note path resolves outside the notes store')
    const info = await lstat(target).catch((error) => { if (error.code === 'ENOENT') return null; throw error })
    if (info && !info.isFile()) throw fail('Note path is not a regular file')
    if (!info && mustExist) throw Object.assign(new Error(`Note not found: ${path}`), { statusCode: 404 })
    return { path, target, exists: Boolean(info) }
  }

  async list({ dir = '', query = '', limit = NOTE_LIMITS.list } = {}) {
    await mkdir(this.root, { recursive: true })
    const base = dir ? notePath(`${String(dir).replace(/\/+$/, '')}/x.md`).slice(0, -5) : ''
    const needle = String(query ?? '').trim().toLowerCase()
    const max = Math.min(Math.max(1, Number(limit) || NOTE_LIMITS.list), NOTE_LIMITS.list)
    const notes = []
    let truncated = false
    const walk = async (rel) => {
      const entries = await readdir(join(this.root, rel), { withFileTypes: true }).catch((error) => { if (error.code === 'ENOENT') return []; throw error })
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.name.startsWith('.')) continue
        const path = rel ? `${rel}/${entry.name}` : entry.name
        if (entry.isDirectory()) { await walk(path); continue }
        if (!entry.isFile() || !/\.md$/i.test(entry.name)) continue
        const text = await readFile(join(this.root, path), 'utf8')
        if (needle && !path.toLowerCase().includes(needle) && !text.toLowerCase().includes(needle)) continue
        if (notes.length >= max) { truncated = true; return }
        const { frontmatter, body } = parseNote(text)
        const info = await stat(join(this.root, path))
        notes.push({ path, title: body.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? entry.name.replace(/\.md$/i, ''),
          ...(frontmatter.type && { type: frontmatter.type }), ...(frontmatter.domain && { domain: frontmatter.domain }),
          ...(frontmatter.status && { status: frontmatter.status }), bytes: info.size, updated: frontmatter.updated ?? info.mtime.toISOString() })
      }
    }
    await walk(base)
    return { notes, ...(truncated && { truncated: true }) }
  }

  async read(raw) {
    const { path, target } = await this.locate(raw, { mustExist: true })
    const text = await readFile(target, 'utf8')
    const { frontmatter, body } = parseNote(text)
    const clipped = Buffer.byteLength(body) > NOTE_LIMITS.readBytes
    return { path, frontmatter, body: clipped ? Buffer.from(body).subarray(0, NOTE_LIMITS.readBytes).toString('utf8') : body, ...(clipped && { truncated: true }) }
  }

  // ---- writes: one queue, validate, keep the previous version, then replace atomically ---------
  #write(op, raw, build, { source, mustExist = true, from } = {}) {
    const run = this.tail.then(async () => {
      const { path, target, exists } = await this.locate(raw, { mustExist })
      if (!mustExist && exists) throw fail(`Note already exists: ${path}; use append or update`)
      const before = exists ? await readFile(target, 'utf8') : null
      const after = await build(before === null ? null : parseNote(before), path)
      const parsed = parseNote(after)
      if (parsed.frontmatter.id) validateNoteHeader(parsed.frontmatter)
      if (Buffer.byteLength(parsed.body) > NOTE_LIMITS.bodyBytes) throw fail('Note is too large')
      rejectSecretNote(after)
      if (after === before) return { path, version: await this.#version(path), unchanged: true }
      await mkdir(join(this.historyDir, 'blobs'), { recursive: true })
      for (const text of [before, after]) if (text !== null) await writeFile(join(this.historyDir, 'blobs', `${sha(text)}.md`), text, { mode: 0o600 })
      await mkdir(dirname(target), { recursive: true })
      const temp = `${target}.tmp-${process.pid}-${Date.now()}`
      await writeFile(temp, after, 'utf8')
      await rename(temp, target)
      const version = (await this.#version(path)) + 1
      const entry = { at: this.now().toISOString(), op, path, version, before: before === null ? null : sha(before), after: sha(after),
        ...(from && { from }), ...(source && { source }) }
      await appendFile(join(this.historyDir, 'journal.jsonl'), `${JSON.stringify(entry)}\n`)
      for (const listener of this.listeners) { try { listener(entry) } catch { /* listeners never break a write */ } }
      return { path, version, op, ...(parsed.frontmatter.id && { id: parsed.frontmatter.id, status: parsed.frontmatter.status, domain: parsed.frontmatter.domain }) }
    })
    this.tail = run.catch(() => {})
    return run
  }

  async #journal() {
    const raw = await readFile(join(this.historyDir, 'journal.jsonl'), 'utf8').catch((error) => { if (error.code === 'ENOENT') return ''; throw error })
    return raw.split('\n').filter(Boolean).map((line) => JSON.parse(line))
  }

  async #version(path) {
    return (await this.#journal()).filter((entry) => entry.path === path).length
  }

  async history(raw) {
    const path = notePath(raw)
    return { path, versions: (await this.#journal()).filter((entry) => entry.path === path)
      .map(({ version, at, op, from, source }) => ({ version, at, op, ...(from && { from }), ...(source && { source }) })) }
  }

  async create({ path, title, type, domain, text = '', status, links, source } = {}) {
    const name = slug(title)
    if (!path && !name) throw fail('A new note needs a path or a title')
    const area = String(domain ?? '').trim()
    if (!NOTE_TYPES.includes(type)) throw fail(`Note type must be one of ${NOTE_TYPES.join(', ')}`)
    if (!area) throw fail('A new note needs a domain (project or area name)')
    const target = path ?? `${slug(area) || 'Inbox'}/${name}.md`
    const stamp = this.now().toISOString()
    const body = `${title && !/^#\s/m.test(text) ? `# ${String(title).trim()}\n\n` : ''}${String(text).replace(/\s+$/, '')}\n`
    return this.#write('create', target, () => formatNote({ body }, {
      id: `note-${sha(`${target}\n${stamp}\n${Math.random()}`).slice(0, 12)}`, type, domain: area,
      status: NOTE_STATUSES.includes(status) ? status : 'filed', created: stamp, updated: stamp,
      ...(source && { source }), ...(links?.length && { links: links.map(String) }),
    }), { source, mustExist: false })
  }

  async append({ path, text, source } = {}) {
    const addition = String(text ?? '').replace(/\s+$/, '')
    if (!addition.trim()) throw fail('Nothing to append')
    if (Buffer.byteLength(addition) > NOTE_LIMITS.appendBytes) throw fail('Appended text is too large')
    return this.#write('append', path, (note) => formatNote({ header: note.header,
      body: `${note.body.replace(/\s+$/, '')}${note.body.trim() ? '\n' : ''}${addition}\n` },
    note.frontmatter.id ? { updated: this.now().toISOString() } : {}), { source })
  }

  async update({ path, text, source } = {}) {
    if (!String(text ?? '').trim()) throw fail('Updated note body cannot be empty')
    return this.#write('update', path, (note) => formatNote({ header: note.header, body: `${String(text).replace(/\s+$/, '')}\n` },
      note.frontmatter.id ? { updated: this.now().toISOString() } : {}), { source })
  }

  /** Move to another path and/or re-file under a domain or status; the old path stops existing. */
  async move({ path, to, domain, status, source } = {}) {
    if (status !== undefined && !NOTE_STATUSES.includes(status)) throw fail(`Note status must be one of ${NOTE_STATUSES.join(', ')}`)
    const origin = await this.locate(path, { mustExist: true })
    const changes = (note) => note.frontmatter.id || domain || status ? {
      ...(domain && { domain: String(domain).trim() }), ...(status && { status }), ...(note.frontmatter.id && { updated: this.now().toISOString() }),
    } : {}
    if (!to || notePath(to) === origin.path) {
      if (!domain && !status) throw fail('Move needs a new path, domain or status')
      return this.#write('move', origin.path, (note) => {
        if (!note.frontmatter.id) throw fail('Only notes with a header can change domain or status; move the file instead')
        return formatNote(note, changes(note))
      }, { source })
    }
    const text = await readFile(origin.target, 'utf8')
    const result = await this.#write('move', to, () => { const note = parseNote(text); return formatNote(note, note.frontmatter.id ? changes(note) : {}) },
      { source, mustExist: false, from: origin.path })
    await rename(origin.target, join(this.historyDir, 'blobs', `${sha(text)}.md`))
    await appendFile(join(this.historyDir, 'journal.jsonl'), `${JSON.stringify({ at: this.now().toISOString(), op: 'moved-away', path: origin.path,
      version: (await this.#version(origin.path)) + 1, before: sha(text), after: null, to: result.path, ...(source && { source }) })}\n`)
    return { ...result, from: origin.path }
  }

  /** Add relations to other notes (by path) or to Tasks (`task:<id>`). */
  async link({ path, links, source } = {}) {
    const wanted = [...new Set((links ?? []).map((item) => String(item).trim()).filter(Boolean))]
    if (!wanted.length) throw fail('Link needs at least one target')
    for (const item of wanted) if (!/^task:[\w.-]+$/.test(item)) await this.locate(item, { mustExist: true })
    return this.#write('link', path, (note) => formatNote(note, {
      links: [...new Set([...(Array.isArray(note.frontmatter.links) ? note.frontmatter.links : []), ...wanted])],
      ...(note.frontmatter.id && { updated: this.now().toISOString() }),
    }), { source })
  }

  /** Put back the content a note had at an earlier version; this is itself a new version. */
  async restore({ path, version, source } = {}) {
    const target = notePath(path)
    const entry = (await this.#journal()).find((item) => item.path === target && item.version === Number(version))
    if (!entry?.after) throw fail('Unknown note version')
    const text = await readFile(join(this.historyDir, 'blobs', `${entry.after}.md`), 'utf8')
    const { exists } = await this.locate(target)
    return this.#write('restore', target, () => text, { source, mustExist: exists })
  }
}
