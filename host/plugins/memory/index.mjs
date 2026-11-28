// Standalone CQRS Memory plugin core (plugins/memory/cqrs)
// - Storage root: <DSH_HOME>/memory/ (configurable, decoupled from WHALE_HOME)
// - Layout: MEMORY.md (L1 Hot Cache + Index, < 300 lines), notes/<YYYY-MM-DD>.md (L2a), topics/<slug>.md (L2b)
// - HyperAgent gets 0 write tools; reads L1 via KV-cache-friendly injection and L2 via dsh-tool-fs.
// - Writes happen exclusively via cursorless Background Routines: memory:capture & memory:semantic.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm'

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

function extractJsonObject(raw) {
  const text = String(raw || '').trim()
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1].trim() : text
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start === -1 || end <= start) return null
  try {
    return JSON.parse(candidate.slice(start, end + 1))
  } catch {
    return null
  }
}

async function runHeadlessLlmJson(llm, defaultModel, systemPrompt, userPrompt, { purpose = 'whale-memory' } = {}) {
  if (!llm) return null
  if (typeof llm.prepareCall === 'function') {
    const selection = typeof defaultModel?.currentSelection === 'function' ? defaultModel.currentSelection() : null
    if (!selection?.provider || !selection?.model) return null
    const signal = AbortSignal.timeout(90_000)
    const call = await llm.prepareCall({ provider: selection.provider, model: selection.model, maxTokens: 8192 }, signal)
    const assembler = new BlockAssembler()
    const messages = [createUserMessage({ content: [{ type: 'text', text: userPrompt }], source: { kind: purpose } })]
    for await (const chunk of call.stream({
      ...call.config,
      messages,
      system: systemPrompt,
      purpose,
      signal,
    })) {
      assembler.push(chunk)
    }
    const text = assembler.blocks()
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('')
      .trim()
    const parsed = extractJsonObject(text)
    return parsed ? { ok: true, parsed } : { ok: false, rawPreview: text.slice(0, 240) }
  }
  if (typeof llm.complete === 'function') {
    const model = typeof defaultModel?.get === 'function' ? await defaultModel.get().catch(() => undefined) : undefined
    const res = await llm.complete({
      ...(model ? { model } : {}),
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    })
    const text = typeof res === 'string'
      ? res
      : (res?.text ?? res?.content?.map?.((c) => c?.text || '').join('') ?? '')
    const parsed = extractJsonObject(text)
    return parsed ? { ok: true, parsed } : { ok: false, rawPreview: text.slice(0, 240) }
  }
  return { ok: false, rawPreview: '' }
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

/**
 * Default headless LLM runners for memory:capture (fast, cursorless, factual)
 * and memory:semantic (daily semantic consolidation into topics/ + MEMORY.md < 300 lines).
 */
export function createDefaultMemoryRunners({ getLlm, getDefaultModel, readVisibleContext } = {}) {
  return {
    async runCapture({ memory, payload }) {
      const llm = typeof getLlm === 'function' ? getLlm() : null
      let visible = Array.isArray(payload?.visibleContext) ? payload.visibleContext : []
      if (visible.length === 0 && payload?.sessionId && typeof readVisibleContext === 'function') {
        visible = await readVisibleContext(payload.sessionId).catch(() => [])
      }
      if (!llm || visible.length === 0) return { skipped: true, reason: !llm ? 'no_llm' : 'empty_context' }
      const hot = memory.readHotCache()
      const transcript = visible.map((m) => `${m.role}: ${m.text}`).join('\n').slice(-12000)
      const llmRes = await runHeadlessLlmJson(
        llm,
        typeof getDefaultModel === 'function' ? getDefaultModel() : null,
        '你是无推测的事实记忆整理器。仅从给定对话中提取明确的用户偏好、规则与稳定事实，严禁推测，严禁记录临时任务进度。只输出一个严格合法的 JSON 对象，不要输出其他任何文字：{"notes":[{"kind":"pref|rule|fact|decision","text":"..."}]}（仅当需要更新 MEMORY.md 时才附带 "hotCache":"..." 字段，否则省略）。无新信息时输出 {"notes":[]}。',
        `当前 MEMORY.md：\n${hot.content}\n\n本段可见对话（session=${payload?.sessionId || 'unknown'}）：\n${transcript}`,
        { purpose: 'whale-memory-capture' },
      )
      if (!llmRes?.ok) return { skipped: true, reason: 'invalid_json', rawPreview: llmRes?.rawPreview || '' }
      const parsed = llmRes.parsed
      let added = 0
      for (const item of Array.isArray(parsed.notes) ? parsed.notes : []) {
        if (item?.text) {
          memory.appendDailyNote({
            kind: item.kind || 'fact',
            src: `session:${payload?.sessionId || 'unknown'}`,
            text: item.text,
          })
          added += 1
        }
      }
      if (typeof parsed.hotCache === 'string' && parsed.hotCache.trim()) {
        memory.writeHotCache(parsed.hotCache)
      }
      return { ok: true, added }
    },

    async runSemantic({ memory }) {
      const llm = typeof getLlm === 'function' ? getLlm() : null
      const notes = memory.listNotes(7)
      if (!llm || notes.length === 0) return { skipped: true, reason: !llm ? 'no_llm' : 'no_notes' }
      const hot = memory.readHotCache()
      const notesBody = notes.map((n) => `--- ${n.name} ---\n${readFileSync(n.path, 'utf8')}`).join('\n').slice(-16000)
      const topicsList = memory.listTopics().map((t) => t.slug).join(', ')
      const llmRes = await runHeadlessLlmJson(
        llm,
        typeof getDefaultModel === 'function' ? getDefaultModel() : null,
        '你是每日语义记忆整理器。将近期按天记录归类沉淀到专题 topics/<slug>.md，合并冲突与过时条目，并保持 MEMORY.md 严格小于 300 行（高频核心事实 + topics/ 与近期 notes/ 索引）。只输出一个严格合法的 JSON 对象，不要输出其他任何文字：{"topics":[{"slug":"...","content":"..."}],"hotCache":"更新后的完整MEMORY.md"}。',
        `当前 MEMORY.md：\n${hot.content}\n\n已有专题：${topicsList || '无'}\n\n近期按天记录：\n${notesBody}`,
        { purpose: 'whale-memory-semantic' },
      )
      if (!llmRes?.ok) return { skipped: true, reason: 'invalid_json', rawPreview: llmRes?.rawPreview || '' }
      const parsed = llmRes.parsed
      let topicsUpdated = 0
      for (const t of Array.isArray(parsed.topics) ? parsed.topics : []) {
        if (t?.slug && t?.content) {
          memory.writeTopic(t.slug, t.content)
          topicsUpdated += 1
        }
      }
      if (typeof parsed.hotCache === 'string' && parsed.hotCache.trim()) {
        memory.writeHotCache(parsed.hotCache)
      }
      return { ok: true, topicsUpdated }
    },
  }
}

export function apply(ctx, config = {}) {
  const service = createMemoryCqrsService(config)
  if (typeof ctx.provide === 'function') ctx.provide('memoryCqrs', service)
  else ctx.memoryCqrs = service

  let llmSvc = typeof ctx.get === 'function' ? ctx.get('llm') : ctx.llm
  let modelSvc = typeof ctx.get === 'function' ? ctx.get('agentDefaultModel') : ctx.agentDefaultModel
  let agentsSvc = typeof ctx.get === 'function' ? ctx.get('agents') : ctx.agents
  let sessionsSvc = typeof ctx.get === 'function' ? ctx.get('sessions') : ctx.sessions
  let persistenceSvc = typeof ctx.get === 'function' ? ctx.get('sessionPersistence') : ctx.sessionPersistence
  let controllerSvc = typeof ctx.get === 'function' ? ctx.get('sessionController') : ctx.sessionController
  if (typeof ctx.inject === 'function') {
    ctx.inject(['llm'], (scoped) => { llmSvc = scoped.llm; return () => { llmSvc = null } })
    ctx.inject(['agentDefaultModel'], (scoped) => { modelSvc = scoped.agentDefaultModel; return () => { modelSvc = null } })
    ctx.inject(['agents'], (scoped) => { agentsSvc = scoped.agents; return () => { agentsSvc = null } })
    ctx.inject(['sessions'], (scoped) => { sessionsSvc = scoped.sessions; return () => { sessionsSvc = null } })
    ctx.inject(['sessionPersistence'], (scoped) => { persistenceSvc = scoped.sessionPersistence; return () => { persistenceSvc = null } })
    ctx.inject(['sessionController'], (scoped) => { controllerSvc = scoped.sessionController; return () => { controllerSvc = null } })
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
    getLlm: () => llmSvc,
    getDefaultModel: () => modelSvc,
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
