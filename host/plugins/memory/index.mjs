// Standalone CQRS Memory plugin core (plugins/memory/cqrs)
// - Storage root: <DSH_HOME>/memory/ (configurable, decoupled from WHALE_HOME)
// - Layout: MEMORY.md (L1 Hot Cache + Index, < 300 lines), notes/<YYYY-MM-DD>.md (L2a), topics/<slug>.md (L2b)
// - HyperAgent gets 0 write tools; reads L1 via KV-cache-friendly injection and L2 via dsh-tool-fs.
// - Writes happen exclusively via cursorless Background Routines: memory:capture & memory:semantic.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

export const name = 'whale-memory'
export const HOT_CACHE_LINE_LIMIT = 300

function defaultMemoryRoot(config = {}) {
  if (config.rootDir) return resolve(config.rootDir)
  const dshHome = config.dshHome || process.env.DSH_HOME || join(homedir(), '.dsh')
  return resolve(join(dshHome, 'memory'))
}

function sha256(text) {
  return createHash('sha256').update(String(text)).digest('hex')
}

function countLines(text) {
  if (!text) return 0
  return String(text).replace(/\n$/, '').split('\n').length
}

function atomicWrite(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  writeFileSync(tmp, content, 'utf8')
  renameSync(tmp, filePath)
}

function sanitizeSlug(slug) {
  const clean = String(slug || '')
    .trim()
    .toLowerCase()
    .replace(/\.md$/i, '')
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (!clean) throw new Error(`Invalid topic slug: ${slug}`)
  return clean
}

function assertInside(rootDir, targetPath) {
  const absRoot = resolve(rootDir)
  const absTarget = resolve(targetPath)
  if (absTarget !== absRoot && !absTarget.startsWith(`${absRoot}${sep}`)) {
    throw new Error(`Path escapes memory root: ${targetPath}`)
  }
  return absTarget
}

function formatDate(ms) {
  return new Date(ms).toISOString().slice(0, 10)
}

function formatTime(ms) {
  return new Date(ms).toISOString().slice(11, 16)
}

export function createMemoryCqrsService(options = {}) {
  const rootDir = defaultMemoryRoot(options)
  const hotPath = join(rootDir, 'MEMORY.md')
  const notesDir = join(rootDir, 'notes')
  const topicsDir = join(rootDir, 'topics')
  const now = () => Number(options.now?.() ?? Date.now())

  function ensureLayout() {
    mkdirSync(rootDir, { recursive: true })
    mkdirSync(notesDir, { recursive: true })
    mkdirSync(topicsDir, { recursive: true })
    if (!existsSync(hotPath)) {
      atomicWrite(hotPath, '# MEMORY\n\n## 核心偏好与稳定事实\n\n## 专题索引\n\n## 近期日志索引\n')
    }
  }

  ensureLayout()

  const service = {
    rootDir,
    hotPath,
    notesDir,
    topicsDir,

    readHotCache() {
      const content = existsSync(hotPath) ? readFileSync(hotPath, 'utf8') : ''
      const lines = countLines(content)
      return {
        rootDir,
        path: hotPath,
        content,
        lines,
        overLimit: lines >= HOT_CACHE_LINE_LIMIT,
        hash: sha256(content),
      }
    },

    /**
     * KV-cache-friendly dynamic context injection:
     * Returns null when MEMORY.md has not changed since lastHash (avoiding prefix busting).
     */
    buildContextInjection({ lastHash } = {}) {
      const hot = service.readHotCache()
      if (lastHash && hot.hash === lastHash) return null
      return {
        hash: hot.hash,
        lines: hot.lines,
        text: [
          `[Memory Hot Cache | root: ${rootDir} (read-only via fs tools)]`,
          hot.content.trimEnd(),
        ].join('\n'),
      }
    },

    // --- Write APIs (exclusively for headless consolidator routines, never exposed to HyperAgent) ---

    writeHotCache(content) {
      const text = `${String(content ?? '').trimEnd()}\n`
      atomicWrite(hotPath, text)
      const lines = countLines(text)
      return {
        path: hotPath,
        lines,
        overLimit: lines >= HOT_CACHE_LINE_LIMIT,
        hash: sha256(text),
      }
    },

    appendDailyNote({ date, time, kind = 'fact', src = 'session:unknown', text } = {}) {
      const cleanText = String(text || '').trim()
      if (!cleanText) throw new Error('appendDailyNote requires non-empty text')
      const ts = now()
      const day = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : formatDate(ts)
      const hhmm = typeof time === 'string' && time.trim() ? time.trim() : formatTime(ts)
      const filePath = assertInside(notesDir, join(notesDir, `${day}.md`))
      mkdirSync(notesDir, { recursive: true })
      const line = `- [${hhmm}] [${kind}] [src: ${src}] ${cleanText}\n`
      if (!existsSync(filePath)) {
        atomicWrite(filePath, `# ${day}\n\n${line}`)
      } else {
        appendFileSync(filePath, line, 'utf8')
      }
      return { path: filePath, date: day, line: line.trimEnd() }
    },

    listNotes(limit = 14) {
      if (!existsSync(notesDir)) return []
      return readdirSync(notesDir)
        .filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))
        .sort()
        .reverse()
        .slice(0, Math.max(0, limit))
        .map((f) => ({ name: f, path: join(notesDir, f) }))
    },

    writeTopic(slug, content) {
      const clean = sanitizeSlug(slug)
      const filePath = assertInside(topicsDir, join(topicsDir, `${clean}.md`))
      const text = `${String(content ?? '').trimEnd()}\n`
      atomicWrite(filePath, text)
      return { slug: clean, path: filePath, lines: countLines(text) }
    },

    listTopics() {
      if (!existsSync(topicsDir)) return []
      return readdirSync(topicsDir)
        .filter((f) => f.endsWith('.md'))
        .sort()
        .map((f) => ({ slug: f.slice(0, -3), name: f, path: join(topicsDir, f) }))
    },
  }

  return service
}

/**
 * Mounts cursorless memory:capture (fast) and memory:semantic (daily) onto ctx.routines.
 */
export function registerMemoryRoutines(routines, memoryService, handlers = {}) {
  if (!routines?.register) return () => {}
  const unsubs = []

  unsubs.push(routines.register({
    key: 'memory:capture',
    deliver: 'silent',
    async run({ trigger, payload }) {
      if (typeof handlers.runCapture === 'function') {
        return handlers.runCapture({ memory: memoryService, trigger, payload })
      }
      // Default no-op when no LLM runner is attached yet.
      return { skipped: true, reason: 'no_capture_runner' }
    },
  }))

  unsubs.push(routines.register({
    key: 'memory:semantic',
    deliver: 'silent',
    async run({ trigger, payload }) {
      if (typeof handlers.runSemantic === 'function') {
        return handlers.runSemantic({ memory: memoryService, trigger, payload })
      }
      return { skipped: true, reason: 'no_semantic_runner' }
    },
  }))

  return () => {
    for (const fn of unsubs) fn()
  }
}

export function apply(ctx, config = {}) {
  const service = createMemoryCqrsService(config)
  if (typeof ctx.provide === 'function') ctx.provide('memoryCqrs', service)
  else ctx.memoryCqrs = service

  const bindRoutines = (routines) => {
    if (!routines) return
    const dispose = registerMemoryRoutines(routines, service, config)
    ctx.on?.('dispose', dispose)
    ctx.on?.('head/rotated', ({ prevSessionId } = {}) => {
      if (prevSessionId) void routines.trigger('memory:capture', { sessionId: prevSessionId }, 'head/rotated')
    })
    return dispose
  }
  if (typeof ctx.inject === 'function') {
    ctx.inject(['routines'], (scoped) => bindRoutines(scoped.routines))
  } else if (ctx.routines) {
    bindRoutines(ctx.routines)
  }
  return service
}
