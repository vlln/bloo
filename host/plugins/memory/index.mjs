// Standalone CQRS Memory plugin core (plugins/memory/cqrs)
// - Storage root: <WHALE_HOME>/memory/ (default ~/.whale/memory, configurable via rootDir/whaleHome)
// - Layout: MEMORY.md (L1 Hot Cache + Index, < 300 lines), notes/<YYYY-MM-DD>.md (L2a), topics/<slug>.md (L2b)
// - HyperAgent gets 0 write tools; reads L1 via KV-cache-friendly injection and L2 via dsh-tool-fs.
// - Writes happen exclusively via cursorless Background Routines: memory:capture & memory:semantic.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { resolveWhaleHome } from '../../protocol/whale-home.mjs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { createHash, randomBytes, randomUUID } from 'node:crypto'

import { defineDescriptor } from '../../protocol/manifest.mjs'

export const name = 'whale-memory'
export const manifestDescriptor = defineDescriptor({
  id: 'memory',
  category: 'runtime',
  order: 30,
  uri: 'whale://memory',
  summary: '长期事实记忆（MEMORY.md、每日笔记、专题）与后台沉淀',
  doc: '长期记忆由后台 memory:capture 与 memory:semantic 静默整理到 MEMORY.md（热缓存）、notes/（每日笔记）与 topics/（专题），只记录无推测事实。用户可在 [记忆](whale://memory) 直接浏览与编辑。',
})
export const HOT_CACHE_LINE_LIMIT = 300

function defaultMemoryRoot(config = {}) {
  if (config.rootDir) return resolve(config.rootDir)
  return resolve(join(resolveWhaleHome(config), 'memory'))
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
          `[Memory Hot Cache | root: ${rootDir} (read-only via fs tools; use history_read(ref="<id>#seq:<n>") for #seq anchors in notes/)]`,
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
/** Both memory routines run as one Agent in 「后台」. */
const MEMORY_AGENT = { id: 'memory', title: '记忆整理' }

export function registerMemoryRoutines(routines, memoryService, handlers = {}) {
  if (!routines?.register) return () => {}
  const unsubs = []

  unsubs.push(routines.register({
    key: 'memory:capture',
    agent: MEMORY_AGENT,
    title: '记忆即时沉淀',
    description: '换窗或压缩前，把对话里的新事实整理进每日笔记与核心记忆',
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
    agent: MEMORY_AGENT,
    title: '记忆每日整理',
    description: '每天归并近期笔记、更新专题，并让核心记忆保持精简',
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
      const entity = await wsRegistry.create(memoryRoot, '记忆')
      workspaceId = entity?.id || ''
      if (workspaceId && entity?.name && entity.name !== '记忆' && typeof wsRegistry.rename === 'function') {
        await wsRegistry.rename(workspaceId, '记忆').catch(() => {})
      }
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
} = {}) {
  return {
    async runCapture({ memory, payload }) {
      const srcSession = String(payload?.sessionId || '').trim()
      if (!srcSession) return { skipped: true, reason: 'missing_session_id' }
      const nowMs = Date.now()
      const today = formatDate(nowMs)
      const hhmm = formatTime(nowMs)
      const prompt = [
        `请对历史记录 \`${srcSession}\` 执行一次事实记忆捕获（memory:capture，日期：\`${today}\`）。`,
        '',
        '请自主完成以下步骤：',
        `1. 调用 \`history_read(ref="${srcSession}", afterSeq=0)\` 按顺序分页查阅对话与工具摘要（每条自带 \`seq\` 序号）。`,
        `2. 读取当前目录下的 \`MEMORY.md\`（以及若存在则读取 \`notes/${today}.md\`），核对已有条目。`,
        `3. 将新发现的明确用户偏好、规则、稳定事实或关键决策追加到 \`notes/${today}.md\`（每条附带精确坐标：\`- [${hhmm}] [pref|rule|fact|decision] [src: ${srcSession}#seq:<n>] ...\`），并在必要时同步更新 \`MEMORY.md\`（保持在 300 行以内）。`,
        '4. 若本次没有新事实需要写入，直接简短回复说明即可。',
      ].join('\n')

      return runMemorySession({
        ctx,
        getSessionController,
        getWorkspaceRegistry,
        memoryRoot: memory.rootDir,
        kind: 'capture',
        title: `捕获 · ${today} ${hhmm}`,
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
        '1. 读取 `MEMORY.md`、上述近期 `notes/*.md` 以及已有 `topics/*.md`。',
        '2. 提炼并合并关于用户本人及其现实世界的稳定偏好、事实与决定，淘汰过时、冲突或偏离用户记忆范围的旧条目，保持 `MEMORY.md` 简洁可读且严格小于 300 行。',
        '3. 当某个长期稳定实体（人、长期项目、稳定领域规范）已积累出适合独立成篇的稳定知识、或 `MEMORY.md` 接近 300 行时，按 Wiki 词条结构（概览 / 稳定偏好与规范 / 关键共识）沉淀至 `topics/<english-slug>.md` 并在 `MEMORY.md` 留一行索引；若暂无此类主题，仅更新 `MEMORY.md` 即可。',
      ].join('\n')

      return runMemorySession({
        ctx,
        getSessionController,
        getWorkspaceRegistry,
        memoryRoot: memory.rootDir,
        kind: 'semantic',
        title: `整理 · ${today}`,
        prompt,
      })
    },
  }
}

export async function handleMemoryHttp(req, res, url, { memoryCqrs, readBody } = {}) {
  const isSnapshot = req.method === 'GET' && url.pathname === '/whale/memory/cqrs'
  const isFile = url.pathname === '/whale/memory/cqrs/file' && ['GET', 'POST'].includes(req.method)
  if (!isSnapshot && !isFile) return false

  const reply = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
    return true
  }

  if (!memoryCqrs) return reply(503, { ok: false, error: 'CQRS memory service unavailable' })

  if (isSnapshot) {
    return reply(200, {
      ok: true,
      hot: memoryCqrs.readHotCache(),
      notes: memoryCqrs.listNotes(Infinity),
      topics: memoryCqrs.listTopics(),
    })
  }

  const resolveSafeMemPath = (rawRel) => {
    const rel = String(rawRel || '').replace(/^\/+/, '').trim()
    if (!rel || !/^(MEMORY\.md|(notes|topics)\/[^/\\]+\.md)$/.test(rel)) return null
    const root = resolve(memoryCqrs.rootDir)
    const abs = resolve(root, rel)
    const check = relative(root, abs)
    if (!check || check.startsWith('..') || check.includes('..')) return null
    return { rel, abs }
  }

  if (req.method === 'GET') {
    const target = resolveSafeMemPath(url.searchParams.get('path'))
    if (!target) return reply(400, { ok: false, error: 'Invalid memory file path' })
    if (target.rel === 'MEMORY.md') {
      const hot = memoryCqrs.readHotCache()
      return reply(200, { ok: true, path: target.rel, content: hot.content, lines: hot.lines, hash: hot.hash })
    }
    if (!existsSync(target.abs)) return reply(404, { ok: false, error: 'Memory file not found' })
    const content = readFileSync(target.abs, 'utf8')
    return reply(200, {
      ok: true,
      path: target.rel,
      content,
      lines: content ? content.split('\n').length : 0,
      hash: sha256(content),
    })
  }

  const input = await readBody(req, 512 * 1024)
  const target = resolveSafeMemPath(input?.path)
  if (!target || typeof input?.content !== 'string') return reply(400, { ok: false, error: 'Invalid memory file write' })
  if (typeof input.baseHash === 'string') {
    const current = target.rel === 'MEMORY.md'
      ? memoryCqrs.readHotCache()
      : (() => {
          const content = existsSync(target.abs) ? readFileSync(target.abs, 'utf8') : ''
          return { content, lines: content ? content.split('\n').length : 0, hash: sha256(content) }
        })()
    if (current.hash !== input.baseHash) {
      return reply(409, { ok: false, conflict: true, error: 'Memory file changed since it was loaded', path: target.rel, content: current.content, lines: current.lines, hash: current.hash })
    }
  }
  if (target.rel === 'MEMORY.md') {
    const saved = memoryCqrs.writeHotCache(input.content)
    return reply(200, { ok: true, path: target.rel, content: saved?.content ?? input.content, lines: saved.lines, hash: saved.hash })
  }
  atomicWrite(target.abs, input.content)
  return reply(200, {
    ok: true,
    path: target.rel,
    content: input.content,
    lines: input.content ? input.content.split('\n').length : 0,
    hash: sha256(input.content),
  })
}

export function apply(ctx, config = {}) {
  const service = createMemoryCqrsService(config)
  if (typeof ctx.provide === 'function') ctx.provide('memoryCqrs', service)
  else ctx.memoryCqrs = service

  let controllerSvc = typeof ctx.get === 'function' ? ctx.get('sessionController') : ctx.sessionController
  let wsRegistrySvc = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : ctx.workspaceRegistry
  if (typeof ctx.inject === 'function') {
    ctx.inject(['sessionController'], (scoped) => { controllerSvc = scoped.sessionController; return () => { controllerSvc = null } })
    ctx.inject(['workspaceRegistry'], (scoped) => { wsRegistrySvc = scoped.workspaceRegistry; return () => { wsRegistrySvc = null } })
  }

  const defaultRunners = createDefaultMemoryRunners({
    ctx,
    getSessionController: () => controllerSvc,
    getWorkspaceRegistry: () => wsRegistrySvc,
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
    ctx.inject(['whaleHttp'], (scoped) => scoped.whaleHttp.register(
      (req, res, url, { readBody }) => handleMemoryHttp(req, res, url, { memoryCqrs: service, readBody }),
    ))
    ctx.inject(['manifest'], (scoped) => scoped.manifest.register({
      ...manifestDescriptor,
      state: () => {
        const snap = service.snapshot()
        return {
          hotLines: snap.hot?.lines ?? 0,
          noteCount: snap.notes?.length ?? 0,
          topicCount: snap.topics?.length ?? 0,
        }
      },
    }))
  } else {
    if (ctx.routines) bindRoutines(ctx.routines)
    if (ctx.whaleHttp?.register) {
      ctx.whaleHttp.register((req, res, url, { readBody }) => handleMemoryHttp(req, res, url, { memoryCqrs: service, readBody }))
    }
  }
  return service
}
