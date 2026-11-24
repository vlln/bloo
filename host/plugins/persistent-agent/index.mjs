// Cordis plugin: PersistentAgent (Sessionless external interface, internal room Session lifecycle,
// Sessionless background checks, fact sync, and Worker attention bridge).
import { mkdir, readFile, appendFile, writeFile } from 'node:fs/promises'
import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { TASK_STATUS, isStalled, needsAttention, workReviewFeedback } from '../../protocol/task.mjs'
import { createInboundEnvelope, createOutboundEnvelope, extractInboundText } from '../../protocol/envelope.mjs'
import { QUOTE_REPLY_HINT, withInboundQuoteContext } from '../../protocol/quote-reply.mjs'
import { appendJournal, compactJournal, writeRecoveryState } from '../../protocol/durable-log.mjs'

function canonicalPath(path) {
  try {
    return realpathSync(path)
  } catch {
    try {
      return join(realpathSync(dirname(path)), basename(path))
    } catch {
      return path
    }
  }
}

function defaultDataHome(config = {}) {
  if (config?.dataDir) return canonicalPath(config.dataDir)
  if (process.env.WHALE_HOME) return canonicalPath(process.env.WHALE_HOME)
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
  const legacy = join(dshHome, 'whale-girl')
  return canonicalPath(existsSync(legacy) ? legacy : join(homedir(), 'WhaleGirl', 'home'))
}

const agents = new Map()

const hashText = (raw) => createHash('sha256').update(String(raw)).digest('hex')

/** File-backed (or in-memory) deduplicated inbox queue preserving delivery watermarks. */
export class PersistentInbox {
  constructor(dataDir = '') {
    this.dataDir = dataDir
    this.inboxPath = dataDir ? join(dataDir, 'inbox.jsonl') : ''
    this.statePath = dataDir ? join(dataDir, 'inbox.state.json') : ''
    this.cache = null
    this.memoryEntries = []
  }

  async readState() {
    if (this.cache) return this.cache
    if (!this.statePath) {
      this.cache = { lastSeq: 0, seen: [], skipped: [] }
      return this.cache
    }
    try {
      const saved = JSON.parse(await readFile(this.statePath, 'utf8'))
      this.cache = {
        lastSeq: Number(saved?.lastSeq) || 0,
        seen: Array.isArray(saved?.seen) ? saved.seen.filter((s) => typeof s === 'string').slice(-200) : [],
        skipped: Array.isArray(saved?.skipped) ? saved.skipped.filter((n) => typeof n === 'number') : [],
      }
    } catch {
      this.cache = { lastSeq: 0, seen: [], skipped: [] }
    }
    return this.cache
  }

  async writeState(state) {
    const lastSeq = Math.max(Number(state.lastSeq) || 0, this.cache?.lastSeq ?? 0)
    const skipped = [...new Set([...(this.cache?.skipped ?? []), ...(state.skipped ?? [])])].filter((seq) => seq > lastSeq).slice(-500)
    this.cache = {
      lastSeq,
      seen: [...new Set([...(this.cache?.seen ?? []), ...(state.seen ?? [])])].slice(-200),
      skipped,
    }
    if (!this.statePath) return
    const committed = this.cache
    try {
      await mkdir(this.dataDir, { recursive: true })
      await writeRecoveryState(this.statePath, committed)
      await compactJournal(this.inboxPath, committed.lastSeq, 200)
    } catch {
      // A lost watermark only causes a bounded replay; id hashes still dedupe.
    }
  }

  async append(via, raw, { consume = false } = {}) {
    const state = await this.readState()
    const hash = hashText(raw)
    if (state.seen.includes(hash)) return { duplicate: true, state }
    const text = String(raw ?? '')
    let seq = state.lastSeq + 1
    if (this.inboxPath) {
      try {
        const existing = await readFile(this.inboxPath, 'utf8')
        const last = existing.trim().split('\n').filter(Boolean).at(-1)
        if (last) seq = Math.max(seq, (JSON.parse(last).seq ?? 0) + 1)
      } catch {
        // First inbox item.
      }
    } else if (this.memoryEntries.length) {
      seq = Math.max(seq, (this.memoryEntries.at(-1)?.seq ?? 0) + 1)
    }

    const entry = { seq, at: new Date().toISOString(), via: String(via || 'event'), raw: text }
    if (this.inboxPath) {
      await mkdir(this.dataDir, { recursive: true })
      await appendJournal(this.inboxPath, entry)
    } else {
      this.memoryEntries.push(entry)
    }

    const next = {
      lastSeq: state.lastSeq,
      seen: [...state.seen, hash].slice(-200),
      skipped: consume ? [...(state.skipped ?? []), seq] : state.skipped ?? [],
    }
    await this.writeState(next)
    return { duplicate: false, entry, state: next }
  }

  async readNew(lastSeq, limit = 5) {
    const state = await this.readState()
    const skipped = new Set(state.skipped ?? [])
    let entries = []
    if (this.inboxPath) {
      let raw = ''
      try {
        raw = await readFile(this.inboxPath, 'utf8')
      } catch {
        return []
      }
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue
        try {
          const parsed = JSON.parse(line)
          entries.push(parsed)
        } catch {
          // Skip malformed lines.
        }
      }
    } else {
      entries = [...this.memoryEntries]
    }
    return entries
      .filter((e) => typeof e?.seq === 'number' && e.seq > lastSeq && !skipped.has(e.seq))
      .slice(0, limit)
      .map((e) => ({
        seq: e.seq,
        at: String(e.at ?? ''),
        via: String(e.via ?? 'event'),
        raw: String(e.raw ?? ''),
      }))
  }

  async prune(maxKeep = 5) {
    const state = await this.readState()
    const pending = await this.readNew(state.lastSeq, Number.MAX_SAFE_INTEGER)
    if (pending.length <= maxKeep) return 0
    const keep = pending.slice(-maxKeep)
    const dropped = pending.length - keep.length
    await this.writeState({ ...state, lastSeq: keep[0].seq - 1 })
    return dropped
  }
}

function isSilenceReply(text) {
  const clean = String(text ?? '').trim()
  if (!clean) return true
  if (clean === '<silence/>' || clean === '<silence />') return true
  return /^[（(]\s*无事\s*[）)]$/.test(clean)
}

export class PersistentAgentService {
  constructor(options = {}) {
    this.dataDir = options.dataDir || ''
    this.roomSessionId = options.roomSession || 'whale-room'
    this.roomPreset = options.roomPreset || 'whale'
    this.workers = options.workers || null
    this.tasks = options.tasks || null
    this.extensions = options.extensions || null
    this.memory = options.memory || null
    this.persona = options.persona || null
    this.sessionController = options.sessionController || null
    this.sessionProjections = options.sessionProjections || null
    this.askModelFn = typeof options.askModel === 'function' ? options.askModel : null
    this.runTurnFn = typeof options.runTurn === 'function' ? options.runTurn : null
    this.screenWorkerEvents = Boolean(options.screenWorkerEvents)

    this.inbox = new PersistentInbox(this.dataDir)
    this.running = false
    this.ensuredSession = false
    this.lastActiveChannelId = options.defaultChannelId || 'desktop:pet'
    this.sections = new Map()
    this.bootstrapTasks = []
    this.bootstrapError = false
    this.outboundListeners = new Set()
    this.presenceListeners = new Set()
    this.lastAttentionKey = new Map()
    this.disposers = []

    this.#bindServices()
  }

  #bindServices() {
    if (this.memory?.facts?.onChange) {
      this.disposers.push(
        this.memory.facts.onChange(() => {
          if (this.sections.has(this.roomSessionId)) {
            this.remountBootstrap(this.roomSessionId)
          }
        }),
      )
    }
    if (this.workers?.onAttention) {
      this.disposers.push(
        this.workers.onAttention((item, event) => {
          void this.handleWorkerAttention(item, event).catch(() => {})
        }),
      )
    }
  }

  registerPersona(persona) {
    this.persona = persona
    if (persona?.preset) this.roomPreset = persona.preset
    void this.emitPresence()
  }

  onOutbound(listener) {
    if (typeof listener !== 'function') return () => {}
    this.outboundListeners.add(listener)
    return () => this.outboundListeners.delete(listener)
  }

  onPresence(listener) {
    if (typeof listener !== 'function') return () => {}
    this.presenceListeners.add(listener)
    return () => this.presenceListeners.delete(listener)
  }

  #emitOutbound(envelope) {
    for (const listener of this.outboundListeners) {
      try {
        listener(envelope)
      } catch {
        // Outbound listener errors must not break internal agent execution.
      }
    }
    return envelope
  }

  async emitPresence(extra = {}) {
    const tasks = this.workers?.store ? await this.workers.store.list().catch(() => []) : []
    const quiet = this.persona?.isQuiet ? this.persona.isQuiet(new Date()) : false
    const state = this.persona?.derivePresenceState
      ? this.persona.derivePresenceState({ running: this.running, tasks, quiet, ...extra })
      : {
          running: this.running,
          busy: Boolean(this.running || tasks.some((t) => t.active)),
          activeTasks: tasks.filter((t) => t.active).length,
          quiet,
          motionSlot: this.running ? 'thinking' : 'idle',
          ...extra,
        }
    for (const listener of this.presenceListeners) {
      try {
        listener(state)
      } catch {
        // Ignore listener errors.
      }
    }
    return state
  }

  getBootstrapText({ workItems } = {}) {
    const items = workItems ?? this.bootstrapTasks
    const compactTaskSnapshot = items.map((item) => {
      const feedback = workReviewFeedback(item)
      return `- ${item.title || item.goal}：${item.status}${feedback ? `；Task ${item.id} 用户退修：${feedback.text}；work_read 后重新 deliver，即使结果相同` : ''}`
    }).join('\n') || '（没有未完成的事）'
    const taskSnapshot = this.bootstrapError ? '（当前任务快照读取失败，请用 work_list 核实）' : items.map((item) => {
      const cards = (item.cards ?? []).filter((card) => !card.decision && ['question', 'delivery', 'permission'].includes(card.kind))
      const promise = item.promises?.findLast((entry) => entry.status === 'open')
      return JSON.stringify({
        task: item.id, title: item.title || item.goal, status: item.status,
        ...(workReviewFeedback(item) ? { reviewFeedback: workReviewFeedback(item) } : {}),
        ...(item.handoffSummary || item.note ? { waitingOn: item.handoffSummary || item.note } : {}),
        ...(promise ? { promiseDue: promise.dueAt, promised: promise.outcome } : {}),
        ...(cards.length ? { pendingForHim: cards.map((card) => ({ kind: card.kind, text: card.text })) } : {}),
      })
    }).join('\n') || '（没有未完成的事）'
    const base = this.memory?.renderBootstrap
      ? this.memory.renderBootstrap({ taskSnapshot, compactTaskSnapshot })
      : `# 现在开着的事\n${taskSnapshot}`
    return `${base}\n\n${QUOTE_REPLY_HINT}`
  }

  async buildBootstrapAsync() {
    try {
      this.bootstrapTasks = this.tasks?.list
        ? await this.tasks.list({ openOnly: true })
        : this.workers?.store ? (await this.workers.store.list()).filter((item) => item.active) : []
      this.bootstrapError = false
    } catch {
      this.bootstrapError = true
    }
    return this.getBootstrapText()
  }

  async refreshBootstrapAssembly(assembly, agent) {
    const text = await this.buildBootstrapAsync()
    this.mountBootstrap(agent?.ctx, agent?.session?.header?.id || this.roomSessionId)
    const section = assembly.sections.find((entry) => entry.name === 'whale-girl:workspace')
    if (section) section.text = text
    else assembly.sections.push({ name: 'whale-girl:workspace', order: 100, text })
    return assembly
  }

  /** Ensure internal room session exists without exposing sessionId to callers. */
  async ensureSession() {
    if (this.ensuredSession) return this.roomSessionId
    if (this.sessionController?.create) {
      let exists = false
      if (typeof this.sessionController.list === 'function') {
        const listed = await this.sessionController.list({}, new AbortController().signal).catch(() => null)
        exists = Boolean((listed?.items ?? []).find((item) => item?.sessionId === this.roomSessionId))
      }
      if (!exists) {
        await this.sessionController.create({
          sessionId: this.roomSessionId,
          agentPreset: this.roomPreset,
          ...(this.dataDir ? { cwd: join(this.dataDir, 'workspace') } : {}),
        })
      }
    }
    this.ensuredSession = true
    return this.roomSessionId
  }

  mountBootstrap(scoped, sessionId = this.roomSessionId, { force = false } = {}) {
    if (!scoped?.systemPrompt?.section) return false
    const existing = this.sections.get(sessionId)
    const text = this.getBootstrapText()
    if (!force && existing?.ctx === scoped && existing.text === text) return false
    if (existing) {
      try {
        existing.dispose?.()
      } catch {
        // Already disposed.
      }
    }
    const dispose = scoped.systemPrompt.section({
      name: 'whale-girl:workspace',
      order: 100,
      text,
    })
    this.sections.set(sessionId, { dispose, ctx: scoped, text })
    return true
  }

  /** Rebuild frozen bootstrap after compaction/end or working-fact mutation. */
  remountBootstrap(sessionId = this.roomSessionId) {
    const entry = this.sections.get(sessionId)
    if (!entry) return false
    return this.mountBootstrap(entry.ctx, sessionId, { force: true })
  }

  async handleCompactionEnd(sessionId = this.roomSessionId) {
    await this.buildBootstrapAsync()
    return this.remountBootstrap(sessionId)
  }

  /**
   * Sessionless external submission point for Gateway Path A (HyperAgent intent route).
   * Callers pass an InboundEnvelope (no sessionId required) and receive an OutboundEnvelope reply.
   */
  async submitInput(rawInput) {
    const envelope = createInboundEnvelope(rawInput)
    const text = extractInboundText(envelope)
    const images = envelope.content.filter((c) => c.type === 'image')
    const files = envelope.content.filter((c) => c.type === 'file')
    this.lastActiveChannelId = envelope.channelId

    if (!text && images.length === 0 && files.length === 0 && !envelope.replyTo?.actionId) {
      throw new Error('Inbound input cannot be empty')
    }

    // Direct reply to a blocked/running Worker question: forward via WorkerRegistry without rebuilding session.
    if (envelope.replyTo?.taskId && this.workers?.store && envelope.replyTo?.forwardToWorker !== false) {
      const tasks = await this.workers.store.list().catch(() => [])
      const task = tasks.find((t) => t.id === envelope.replyTo.taskId)
      if (task && (task.status === TASK_STATUS.WAITING_INPUT || task.status === TASK_STATUS.RUNNING)) {
        const answer = text || envelope.replyTo.actionId || ''
        const receipt = await this.workers.send({
          work: task.id,
          text: answer,
          requestId: envelope.id,
          mode: task.status === TASK_STATUS.WAITING_INPUT ? 'followup' : 'steer',
        })
        await this.emitPresence()
        const outbound = createOutboundEnvelope({
          taskId: task.id,
          sourceChannelId: envelope.channelId,
          form: 'line',
          urgency: 'now',
          text: `已转达给后台任务「${task.goal}」继续推进。`,
          refs: [`task:${task.id}`],
        })
        return this.#emitOutbound(outbound)
      }
    }

    await this.ensureSession()
    const wasRunning = this.running
    this.running = true
    await this.emitPresence()

    try {
      const bootstrap = await this.buildBootstrapAsync()
      let result
      if (this.runTurnFn) {
        result = await this.runTurnFn({
          sessionId: this.roomSessionId,
          envelope,
          text,
          images,
          files,
          channelId: envelope.channelId,
          replyTo: envelope.replyTo,
          bootstrap,
        })
      } else if (this.sessionController?.prompt) {
        const mode = wasRunning ? 'steer' : 'queue'
        result = await this.sessionController.prompt(
          {
            sessionId: this.roomSessionId,
            requestId: envelope.id,
            mode,
            content: withInboundQuoteContext(envelope.content, envelope),
          },
          new AbortController().signal,
        )
      } else {
        throw new Error('PersistentAgent has neither runTurn handler nor sessionController configured')
      }

      if (!result) return null
      if (
        typeof result === 'object' &&
        typeof result.text !== 'string' &&
        (!Array.isArray(result.blocks) || result.blocks.length === 0)
      ) {
        return null
      }
      const outbound =
        typeof result === 'string'
          ? createOutboundEnvelope({
              sourceChannelId: envelope.channelId,
              form: 'line',
              urgency: 'now',
              text: result,
            })
          : createOutboundEnvelope({
              sourceChannelId: envelope.channelId,
              form: result.form || 'line',
              urgency: result.urgency || 'now',
              ...result,
            })
      return this.#emitOutbound(outbound)
    } finally {
      this.running = false
      await this.emitPresence()
    }
  }

  /**
   * Sessionless background execution (heartbeat checks, worker event screening, dreaming).
   * Never injects pseudo-user `[wg]` messages into the main room session.
   */
  async runSessionlessCheck({
    kind = 'heartbeat',
    prompt,
    system,
    maxTokens = 400,
    urgent = false,
    ignoreQuiet = false,
    taskId,
    targetChannelId,
    form,
    actions,
    now = new Date(),
  } = {}) {
    if (!prompt?.trim()) throw new Error('prompt is required for runSessionlessCheck')

    if (!urgent && !ignoreQuiet) {
      const quiet = this.persona?.isQuiet ? this.persona.isQuiet(now) : false
      const muted = this.persona?.mutedToday ? await this.persona.mutedToday(this.dataDir) : false
      if (quiet || muted) {
        return { skipped: true, reason: quiet ? 'quiet-hours' : 'muted-today', sessionless: true }
      }
    }

    if (!this.askModelFn) {
      throw new Error('askModel handler is required for Sessionless execution')
    }

    const effectiveSystem = system ?? (await this.buildBootstrapAsync())
    const rawText = await this.askModelFn({
      kind,
      system: effectiveSystem,
      prompt,
      maxTokens,
      sessionless: true,
    })

    if (isSilenceReply(rawText)) {
      return { skipped: false, silent: true, sessionless: true, rawText }
    }

    const cleanText = String(rawText).trim()
    const outbound = createOutboundEnvelope({
      ...(taskId ? { taskId } : {}),
      ...(targetChannelId ? { targetChannelId } : {}),
      form: form || (actions?.length ? 'question' : urgent ? 'card' : 'line'),
      urgency: urgent ? 'now' : 'when-free',
      text: cleanText,
      ...(actions?.length ? { actions } : {}),
      refs: [`sessionless:${kind}`],
    })
    this.#emitOutbound(outbound)
    return { skipped: false, silent: false, sessionless: true, envelope: outbound }
  }

  /** Heartbeat wake over inbox queue using pure Sessionless evaluation. */
  async wake({ via = 'clock', now = new Date() } = {}) {
    if (this.running) return { skipped: true, reason: 'conversation-active' }
    const state = await this.inbox.readState()
    const entries = await this.inbox.readNew(state.lastSeq, 5)
    if (!entries.length) {
      return { skipped: true, reason: 'inbox-empty' }
    }

    const material = entries.map((e) => `#${e.seq} ${e.at} [${e.via}]\n${e.raw}`).join('\n\n')
    const prompt = [
      `背景巡检（${via}，Sessionless 回合，不进入主对话历史）：`,
      material,
      '',
      '仅在确实有值得打断用户的新进展或确认事项时输出一两句话；无事只输出 <silence/>。',
    ].join('\n')

    const res = await this.runSessionlessCheck({ kind: 'heartbeat', prompt, now })
    if (!res.skipped) {
      const latest = entries.at(-1)?.seq ?? state.lastSeq
      await this.inbox.writeState({ ...state, lastSeq: Math.max(state.lastSeq, latest) })
    }
    return res
  }

  /** Run Sessionless nightly memory consolidation via ctx.memory.dream(). */
  async dream(day) {
    if (!this.memory?.dream) return { skipped: true, reason: 'no-memory' }
    if (!this.askModelFn) throw new Error('askModel handler is required for Sessionless dream')
    return this.memory.dream(day, (prompt, system, maxTokens) =>
      this.askModelFn({ kind: 'dream', prompt, system, maxTokens, sessionless: true }),
    )
  }

  /** Convert Worker attention events into user-facing OutboundEnvelopes without breaking quiet restraint. */
  async handleWorkerAttention(item, _event) {
    if (!item || !needsAttention(item)) return null
    const pendingSeqs = (item.pending ?? []).map((p) => p.endSeq).join(',')
    const key = `${item.status}:${pendingSeqs}:${item.blocked?.seq ?? ''}:${isStalled(item)}`
    if (this.lastAttentionKey.get(item.id) === key) return null
    this.lastAttentionKey.set(item.id, key)

    if (item.status === TASK_STATUS.WAITING_INPUT && item.blocked) {
      const actions = Array.isArray(item.blocked.options)
        ? item.blocked.options.map((label, idx) => ({
            id: `opt-${idx + 1}`,
            label: String(label),
            style: idx === 0 ? 'primary' : undefined,
          }))
        : undefined
      const outbound = createOutboundEnvelope({
        taskId: item.id,
        form: 'question',
        urgency: 'now',
        text: `任务「${item.goal}」需要你确认：${item.blocked.prompt || '请提供下一步指示'}`,
        ...(actions?.length ? { actions } : {}),
        refs: [`task:${item.id}`],
      })
      return this.#emitOutbound(outbound)
    }

    if (item.status === TASK_STATUS.DELIVERED && (item.pending?.length ?? 0) > 0) {
      const latest = item.pending.at(-1)
      const summary = item.handoffSummary || latest?.text || '已完成一轮执行。'
      if (this.screenWorkerEvents && this.askModelFn) {
        const screened = await this.runSessionlessCheck({
          kind: 'worker_event',
          taskId: item.id,
          form: 'card',
          prompt: `Worker 任务「${item.goal}」产出了新结果：\n${summary}\n如果要向用户汇报，请整理为简短卡片正文；若无需打扰，回复 <silence/>。`,
        })
        return screened.envelope ?? null
      }
      const outbound = createOutboundEnvelope({
        taskId: item.id,
        form: 'card',
        urgency: 'when-free',
        text: `任务「${item.goal}」有新结果：\n${summary.slice(0, 500)}`,
        files: item.artifacts?.map((path) => ({ pathOrUrl: path, name: path.split('/').pop() || 'artifact' })),
        refs: [`task:${item.id}`],
      })
      return this.#emitOutbound(outbound)
    }

    if (isStalled(item)) {
      const outbound = createOutboundEnvelope({
        taskId: item.id,
        form: 'card',
        urgency: 'when-free',
        text: `任务「${item.goal}」已中断${item.error ? `（${item.error}）` : ''}，可在原任务上下文恢复继续。`,
        refs: [`task:${item.id}`],
      })
      return this.#emitOutbound(outbound)
    }
    return null
  }

  dispose() {
    for (const dispose of this.disposers) {
      try {
        dispose()
      } catch {
        // Ignore cleanup errors.
      }
    }
    this.disposers = []
    for (const entry of this.sections.values()) {
      try {
        entry.dispose?.()
      } catch {
        // Ignore cleanup errors.
      }
    }
    this.sections.clear()
    this.outboundListeners.clear()
    this.presenceListeners.clear()
  }
}

export function createPersistentAgent(options = {}) {
  return new PersistentAgentService(options)
}

export function persistentAgentFor(key = 'default', options = {}) {
  const id = String(key || 'default')
  let service = agents.get(id)
  if (!service) {
    service = new PersistentAgentService(options)
    agents.set(id, service)
  }
  return service
}

export const name = 'whale-persistent-agent'
export const inject = ['workers', 'memory', 'persona']

export function apply(ctx, config = {}) {
  const dataDir = defaultDataHome(config)
  const key = dataDir || config?.roomSession || 'default'
  const hasInject = typeof ctx?.inject === 'function'
  const service = persistentAgentFor(key, {
    ...config,
    dataDir,
    workers: ctx.workers,
    ...(!hasInject ? { tasks: ctx.tasks } : {}),
    memory: ctx.memory,
    persona: ctx.persona,
    ...(!hasInject ? { sessionController: ctx.sessionController, sessionProjections: ctx.sessionProjections } : {}),
  })

  if (hasInject) {
    ctx.inject(['tasks'], (scoped) => {
      service.tasks = scoped.tasks
    })
    ctx.inject(['extensions'], (scoped) => {
      service.extensions = scoped.extensions
    })
    ctx.inject(['sessionController'], (scoped) => {
      service.sessionController = scoped.sessionController
    })
    ctx.inject(['sessionProjections'], (scoped) => {
      service.sessionProjections = scoped.sessionProjections
    })
  }

  if (typeof ctx?.provide === 'function') {
    ctx.provide('persistentAgent', service)
  }

  if (typeof ctx?.on === 'function') {
    ctx.on('session/event', (session, event) => {
      if (event?.type === 'compaction/end' && session?.header?.id) {
        void service.handleCompactionEnd(session.header.id)
      }
    })
    ctx.on('agent/created', async ({ agent } = {}) => {
      const header = agent?.session?.header ?? {}
      if (header.agentPreset === service.roomPreset && (header.delegationDepth ?? 0) === 0) {
        await service.buildBootstrapAsync()
        service.mountBootstrap(agent?.ctx, header.id || service.roomSessionId)
      }
    })
  }

  if (typeof ctx?.on === 'function') {
    ctx.on('system-prompt/assemble', async (assembly, context, next) => {
      const agent = context?.agent
      const header = agent?.session?.header ?? {}
      const preset = service.sessionProjections?.stateOf?.(agent?.session, 'agentPreset') ?? header.agentPreset
      if (agent && (header.delegationDepth ?? 0) === 0 && preset === service.roomPreset) {
        await service.refreshBootstrapAssembly(assembly, agent)
      }
      return next()
    })
    ctx.on('agent/pre-step', async ({ agent } = {}, next) => {
      const header = agent?.session?.header ?? {}
      const preset = service.sessionProjections?.stateOf?.(agent?.session, 'agentPreset') ?? header.agentPreset
      if ((header.delegationDepth ?? 0) === 0 && preset === service.roomPreset) {
        await service.buildBootstrapAsync()
        service.mountBootstrap(agent?.ctx, header.id || service.roomSessionId)
      }
      return next()
    })
  }

  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => () => service.dispose(), 'whale-persistent-agent: service')
  }
  return service
}
