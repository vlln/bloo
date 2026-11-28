// Standalone CQRS Memory plugin core (plugins/memory/cqrs)
// - Storage root: <DSH_HOME>/memory/ (configurable, decoupled from WHALE_HOME)
// - Layout: MEMORY.md (L1 Hot Cache + Index, < 300 lines), notes/<YYYY-MM-DD>.md (L2a), topics/<slug>.md (L2b)
// - HyperAgent gets 0 write tools; reads L1 via KV-cache-friendly injection and L2 via dsh-tool-fs.
// - Writes happen exclusively via cursorless Background Routines: memory:capture & memory:semantic.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { createHash, randomBytes, randomUUID } from 'node:crypto'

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

function extractVisibleMessages(events) {
  const out = []
  for (const ev of Array.isArray(events) ? events : []) {
    if (ev?.type !== 'user/message' && ev?.type !== 'assistant/message') continue
    if (ev.type === 'user/message' && ev?.data?.source?.kind && ev.data.source.kind !== 'user') continue
    const content = ev?.data?.message?.content ?? ev?.data?.content ?? []
    const text = Array.isArray(content)
      ? content.filter((p) => p?.type === 'text' && typeof p.text === 'string').map((p) => p.text).join(' ').trim()
      : ''
    if (!text) continue
    out.push({ role: ev.type === 'user/message' ? 'user' : 'assistant', text })
  }
  return out
}

function extractAssistantText(event) {
  const content = event?.data?.message?.content ?? event?.data?.content ?? []
  if (!Array.isArray(content)) return ''
  return content
    .filter((p) => p?.type === 'text' && typeof p.text === 'string')
    .map((p) => p.text)
    .join('\n')
    .trim()
}

/**
 * Runs a single background Memory Agent session using the dedicated `whale-memory` preset
 * under the `记忆整理` workspace (`cwd = memory.rootDir`), making every run visible in
 * DSH's left sidebar session tree and inspectable via native Chat / Trajectory.
 */
async function runMemorySession({
  ctx,
  getSessionController,
  getWorkspaceRegistry,
  memoryRoot,
  kind,
  title,
  prompt,
  timeoutMs = 120_000,
}) {
  const controller = typeof getSessionController === 'function' ? getSessionController() : null
  if (!controller?.create || !controller?.prompt) {
    return { skipped: true, reason: 'no_session_controller' }
  }
  const wsRegistry = typeof getWorkspaceRegistry === 'function' ? getWorkspaceRegistry() : null
  let workspaceId = ''
  if (typeof wsRegistry?.create === 'function') {
    try {
      const entity = await wsRegistry.create(memoryRoot, '记忆整理')
      workspaceId = entity?.id || ''
    } catch {
      workspaceId = ''
    }
  }

  const sessionId = `whale-memory-${kind}-${randomBytes(4).toString('hex')}`
  await controller.create(
    workspaceId
      ? { sessionId, workspaceId, agentPreset: 'whale-memory' }
      : { sessionId, cwd: memoryRoot, agentPreset: 'whale-memory' },
  )
  try {
    await controller.rename?.({ sessionId, title })
  } catch {
    // Cosmetic title rename is best-effort.
  }

  let lastSummary = ''
  let settled = false
  let resolveDone
  let rejectDone
  const donePromise = new Promise((resolve, reject) => {
    resolveDone = resolve
    rejectDone = reject
  })

  const timer = setTimeout(() => {
    if (settled) return
    settled = true
    unsub?.()
    resolveDone({ ok: true, sessionId, summary: lastSummary || 'timed_out_waiting_turn_end', timedOut: true })
  }, timeoutMs)
  timer.unref?.()

  const unsub = typeof ctx?.on === 'function'
    ? ctx.on('session/event', (session, event) => {
        if (settled || session?.header?.id !== sessionId) return
        if (event?.type === 'assistant/message') {
          const txt = extractAssistantText(event)
          if (txt) lastSummary = txt.slice(0, 400)
        } else if (event?.type === 'turn/end') {
          settled = true
          clearTimeout(timer)
          unsub?.()
          resolveDone({ ok: true, sessionId, summary: lastSummary || 'completed' })
        }
      })
    : null

  const ac = new AbortController()
  try {
    await controller.prompt(
      {
        sessionId,
        requestId: `${sessionId}-${randomUUID().slice(0, 8)}`,
        mode: 'queue',
        content: [{ type: 'text', text: prompt }],
      },
      ac.signal,
    )
    if (!unsub) {
      settled = true
      clearTimeout(timer)
      resolveDone({ ok: true, sessionId, summary: lastSummary || 'prompted' })
    }
  } catch (err) {
    if (!settled) {
      settled = true
      clearTimeout(timer)
      unsub?.()
      rejectDone(err)
    }
  }

  return donePromise
}

/**
 * Default session-backed runners for memory:capture (fast, cursorless, factual)
 * and memory:semantic (daily semantic consolidation into topics/ + MEMORY.md < 300 lines).
 * Relies on the dedicated `whale-memory` Agent Preset and fs tools rather than brittle JSON parsing.
 */
export function createDefaultMemoryRunners({
  ctx,
  getSessionController,
  getWorkspaceRegistry,
  readVisibleContext,
} = {}) {
  return {
    async runCapture({ memory, payload }) {
      let visible = Array.isArray(payload?.visibleContext) ? payload.visibleContext : []
      if (visible.length === 0 && payload?.sessionId && typeof readVisibleContext === 'function') {
        visible = await readVisibleContext(payload.sessionId).catch(() => [])
      }
      if (visible.length === 0) return { skipped: true, reason: 'empty_context' }
      const transcript = visible.map((m) => `${m.role}: ${m.text}`).join('\n').slice(-16000)
      const nowMs = Date.now()
      const today = formatDate(nowMs)
      const hhmm = formatTime(nowMs)
      const srcSession = payload?.sessionId || 'unknown'
      const prompt = [
        `请执行一次快速事实记忆捕获（memory:capture，来源会话：\`${srcSession}\`，日期：\`${today}\`）。`,
        '',
        '任务步骤：',
        `1. 先读取当前目录下的 \`MEMORY.md\`（以及若存在则读取 \`notes/${today}.md\`），避免重复写入已有信息。`,
        '2. 从下方对话片段中提取明确的用户偏好、规则、稳定事实与关键决策（严禁推测，严禁记录临时任务进度）。',
        `3. 若有新信息，直接用文件工具追加到 \`notes/${today}.md\`（每条格式 \`- [${hhmm}] [pref|rule|fact|decision] [src: session:${srcSession}] ...\`），并在必要时同步更新 \`MEMORY.md\`（保持严格 < 300 行）。`,
        '4. 若没有值得长期记住的新信息，无需改动任何文件。',
        '',
        '--- 本段可见对话 ---',
        transcript,
      ].join('\n')

      return runMemorySession({
        ctx,
        getSessionController,
        getWorkspaceRegistry,
        memoryRoot: memory.rootDir,
        kind: 'capture',
        title: `记忆捕获 · ${today} ${hhmm}`,
        prompt,
      })
    },

    async runSemantic({ memory }) {
      const notes = memory.listNotes(7)
      if (notes.length === 0) return { skipped: true, reason: 'no_notes' }
      const today = formatDate(Date.now())
      const noteNames = notes.map((n) => `notes/${n.name}`).join(', ')
      const topicNames = memory.listTopics().map((t) => `topics/${t.name}`).join(', ') || '（暂无）'
      const prompt = [
        `请执行一次语义记忆整理（memory:semantic，日期：\`${today}\`）。`,
        '',
        `近期日志：${noteNames}`,
        `已有专题：${topicNames}`,
        '',
        '任务步骤：',
        '1. 读取 `MEMORY.md`、上述近期 `notes/*.md` 以及相关 `topics/*.md`。',
        '2. 将跨天沉淀的细节归类合并到 `topics/<english-slug>.md`，消除冲突与过时条目。',
        '3. 重构并更新 `MEMORY.md`，确保严格小于 300 行，保留「核心偏好与稳定事实」「专题索引」「近期日志索引」三节。',
      ].join('\n')

      return runMemorySession({
        ctx,
        getSessionController,
        getWorkspaceRegistry,
        memoryRoot: memory.rootDir,
        kind: 'semantic',
        title: `语义整理 · ${today}`,
        prompt,
      })
    },
  }
}

export function apply(ctx, config = {}) {
  const service = createMemoryCqrsService(config)
  if (typeof ctx.provide === 'function') ctx.provide('memoryCqrs', service)
  else ctx.memoryCqrs = service

  let agentsSvc = typeof ctx.get === 'function' ? ctx.get('agents') : ctx.agents
  let sessionsSvc = typeof ctx.get === 'function' ? ctx.get('sessions') : ctx.sessions
  let persistenceSvc = typeof ctx.get === 'function' ? ctx.get('sessionPersistence') : ctx.sessionPersistence
  let controllerSvc = typeof ctx.get === 'function' ? ctx.get('sessionController') : ctx.sessionController
  let wsRegistrySvc = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : ctx.workspaceRegistry
  if (typeof ctx.inject === 'function') {
    ctx.inject(['agents'], (scoped) => { agentsSvc = scoped.agents; return () => { agentsSvc = null } })
    ctx.inject(['sessions'], (scoped) => { sessionsSvc = scoped.sessions; return () => { sessionsSvc = null } })
    ctx.inject(['sessionPersistence'], (scoped) => { persistenceSvc = scoped.sessionPersistence; return () => { persistenceSvc = null } })
    ctx.inject(['sessionController'], (scoped) => { controllerSvc = scoped.sessionController; return () => { controllerSvc = null } })
    ctx.inject(['workspaceRegistry'], (scoped) => { wsRegistrySvc = scoped.workspaceRegistry; return () => { wsRegistrySvc = null } })
  }

  const readVisibleContext = async (sessionId) => {
    const liveEvents = agentsSvc?.get?.(sessionId)?.session?.events ?? sessionsSvc?.get?.(sessionId)?.events
    if (Array.isArray(liveEvents) && liveEvents.length) return extractVisibleMessages(liveEvents)
    if (typeof persistenceSvc?.open === 'function') {
      const handle = await persistenceSvc.open(sessionId, 'read').catch((err) => {
        ctx.logger?.warn?.(`[whale-memory] sessionPersistence.open(${sessionId}, "read") failed:`, err?.message ?? err)
        return null
      })
      if (handle) {
        try {
          const loaded = await handle.read?.().catch((err) => {
            ctx.logger?.warn?.(`[whale-memory] sessionPersistence.read(${sessionId}) failed:`, err?.message ?? err)
            return null
          })
          if (Array.isArray(loaded?.events) && loaded.events.length) return extractVisibleMessages(loaded.events)
        } finally {
          await handle.close?.().catch(() => {})
        }
      }
    }
    if (typeof controllerSvc?.events === 'function') {
      const page = await controllerSvc.events(
        { address: { kind: 'session', sessionId }, maxMessages: 200 },
        new AbortController().signal,
      ).catch(() => null)
      if (Array.isArray(page?.events) && page.events.length) return extractVisibleMessages(page.events)
    }
    return []
  }

  const defaultRunners = createDefaultMemoryRunners({
    ctx,
    getSessionController: () => controllerSvc,
    getWorkspaceRegistry: () => wsRegistrySvc,
    readVisibleContext,
  })
  const effectiveHandlers = {
    runCapture: config.runCapture ?? defaultRunners.runCapture,
    runSemantic: config.runSemantic ?? defaultRunners.runSemantic,
  }

  const bindRoutines = (routines) => {
    if (!routines) return
    const dispose = registerMemoryRoutines(routines, service, effectiveHandlers)
    // Daily semantic consolidation timer (24h, unref'd so it never blocks shutdown).
    const dailyTimer = setInterval(() => {
      void routines.trigger('memory:semantic', {}, 'cron:daily')
    }, 24 * 60 * 60 * 1000)
    dailyTimer.unref?.()
    const cleanup = () => {
      clearInterval(dailyTimer)
      dispose()
    }
    ctx.on?.('dispose', cleanup)
    ctx.on?.('head/rotated', ({ prevSessionId, visibleContext } = {}) => {
      if (prevSessionId) void routines.trigger('memory:capture', { sessionId: prevSessionId, visibleContext }, 'head/rotated')
    })
    return cleanup
  }
  if (typeof ctx.inject === 'function') {
    ctx.inject(['routines'], (scoped) => bindRoutines(scoped.routines))
  } else if (ctx.routines) {
    bindRoutines(ctx.routines)
  }
  return service
}
