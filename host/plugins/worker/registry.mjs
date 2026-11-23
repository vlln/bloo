// Cordis WorkerRegistry service: manages heterogeneous WorkerDriver plugins and durable Tasks.
import { randomUUID } from 'node:crypto'
import {
  ISSUE_STATUS,
  TASK_STATUS,
  isStalled,
  needsAttention,
  normalizeFacts,
  validateWorkerDriver,
} from '../../protocol/task.mjs'
import { workStoreFor } from './store.mjs'
import { retryDelay, withWorkerTimeout, workerFailure } from '../../protocol/run-safety.mjs'
import { isOwnSession, newestSessions, normalizeWorkerSession, workerSessionRef } from '../../protocol/worker-sessions.mjs'
import { inspectDelivery } from './quality.mjs'

const MAX_REVISIONS = 2

const registries = new Map()

/** Reconstruct a WorkerHandle from a persisted work-index item. */
export function handleForWork(work) {
  return {
    driverKind: work.driver || 'dsh',
    workerId: work.workerId || work.session,
    sessionId: work.session,
    metadata: {
      ...(work.metadata || {}),
      targetOrigin: work.target,
      // Where a driver that numbers events itself must continue after it lost its in-process state.
      resumeSeq: Math.max(work.observedSeq ?? 0, work.handledSeq ?? 0, work.activity?.durableSeq ?? 0, work.blocked?.seq ?? 0),
    },
  }
}

export class WorkerRegistry {
  constructor(store, config = {}) {
    this.store = store
    this.drivers = new Map()
    this.subscriptions = new Map()
    this.listeners = new Set()
    this.dispatching = new Map()
    this.reviewing = new Map()
    this.tasks = null
    this.extensions = null
    this.configureRuns(config)
  }

  configureRuns({ maxConcurrent = 6, dispatchTimeoutMs = 8_000, deliveryRevisionTimeoutMs = 900_000,
    deliveryVerification = {} } = {}) {
    this.maxConcurrent = Number.isSafeInteger(maxConcurrent) && maxConcurrent > 0 ? maxConcurrent : 6
    this.dispatchTimeoutMs = Number.isSafeInteger(dispatchTimeoutMs) && dispatchTimeoutMs > 0 && dispatchTimeoutMs <= 2_147_483_647
      ? dispatchTimeoutMs : 8_000
    this.deliveryRevisionTimeoutMs = Number.isSafeInteger(deliveryRevisionTimeoutMs) && deliveryRevisionTimeoutMs > 0
      ? deliveryRevisionTimeoutMs : 900_000
    this.deliveryVerification = deliveryVerification
  }

  setDeliveryReviewer(review) {
    this.deliveryReviewer = review
    return () => { if (this.deliveryReviewer === review) this.deliveryReviewer = null }
  }

  setBrowserTester(tester) {
    this.browserTester = tester
    return () => { if (this.browserTester === tester) this.browserTester = null }
  }

  setReviewContextLoader(load) {
    this.reviewContextLoader = load
    return () => { if (this.reviewContextLoader === load) this.reviewContextLoader = null }
  }

  setTasks(tasks) {
    this.tasks = tasks || null
  }

  setExtensions(extensions) {
    this.extensions = extensions || null
  }

  setMemory(memory) {
    this.memory = memory
    const stop = memory?.facts?.onChange(() => void this.flushMemory().catch(() => {}))
    return () => {
      stop?.()
      if (this.memory === memory) this.memory = null
    }
  }

  flushMemory() {
    this.memoryDirty = true
    this.memoryFlush ??= (async () => {
      while (this.memoryDirty) {
        this.memoryDirty = false
        const facts = this.memory?.facts
        if (!facts?.updates) return
        const items = await this.store.list()
        const open = this.tasks ? new Set((await this.tasks.list({ openOnly: true })).map(({ id }) => id)) : null
        // An adopted session is also the user's own; it only receives what she explicitly sends.
        await Promise.allSettled(items.filter((work) => work.active && work.running !== false && !work.adopted
          && (!open || !work.taskId || open.has(work.taskId)))
          .map(async (work) => {
            const change = work.pendingMemory ?? facts.updates(work, work.memorySeq)
            const batch = work.pendingMemory ?? (change.lines.length ? await this.store.stageMemory(work.id, change) : null)
            if (!batch) return
            const driver = this.getDriver(work.driver)
            const handle = handleForWork(work)
            const requestId = `whale-memory-${work.id}-${batch.seq}`
            const confirmed = () => driver.hasDispatchReceipt?.({
              target: work.target, sessionId: work.session, promptRequestId: requestId,
            })
            const text = ['系统记忆更新（不是新的交办，不是审批答复）。替换或停用这里列出的旧事实；不要从历史恢复已撤回值。', ...batch.lines].join('\n')
            const receipt = await confirmed() ? { accepted: true } : await driver.send(handle, text, {
              requestId, mode: work.blocked || !work.running ? 'followup' : 'steer',
            })
            if (receipt?.accepted === true) {
              await this.store.acknowledgeMemory(work.id, batch.seq)
              if (facts.updates(work, batch.seq).lines.length) this.memoryDirty = true
            }
          }))
      }
    })().finally(() => { this.memoryFlush = null })
    return this.memoryFlush
  }

  /** Register a WorkerDriver implementation (e.g. 'dsh', 'claude', 'codex'). */
  registerDriver(driver) {
    const normalized = validateWorkerDriver(driver)
    this.drivers.set(normalized.kind, normalized)
    return () => {
      if (this.drivers.get(normalized.kind) === normalized) {
        this.drivers.delete(normalized.kind)
      }
    }
  }

  getDriver(kind = 'dsh') {
    const key = String(kind || 'dsh').trim() || 'dsh'
    const driver = this.drivers.get(key)
    if (!driver) {
      throw new Error(`未注册 Worker 驱动：${key}`)
    }
    return driver
  }

  listDrivers() {
    return [...this.drivers.values()].map((driver) => ({
      kind: driver.kind,
      capabilities: driver.capabilities,
    }))
  }

  async listTargets(kind = 'dsh') {
    const driver = this.getDriver(kind)
    if (typeof driver.listTargets !== 'function') return []
    return driver.listTargets()
  }

  /** Subscribe to live attention events (blocked, completed, interrupted) emitted across any driver. */
  onAttention(listener) {
    if (typeof listener !== 'function') return () => {}
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  #notifyAttention(item, event) {
    if (!item || !needsAttention(item)) return
    for (const listener of this.listeners) {
      try {
        listener(item, event)
      } catch {
        // Listener errors must not break background event observation.
      }
    }
  }

  #ensureSubscribed(work, handle, driver) {
    if (this.subscriptions.has(work.id) || typeof driver.subscribe !== 'function') return
    const unsub = driver.subscribe(handle, (event) => {
      const running = event.type === 'worker/started' || event.type === 'worker/progress' ? true
        : ['worker/turn_completed', 'worker/interrupted', 'worker/blocked'].includes(event.type) ? false : undefined
      void this.store
        .observe(work.id, {
          running,
          events: [event],
          ...(handle.sessionId ? { sessionId: handle.sessionId } : {}),
        })
        .then((updated) => {
          this.#notifyAttention(updated, event)
        })
        .catch(() => {})
    }, { afterSeq: work.activity?.durableSeq ?? -1 })
    if (typeof unsub === 'function') this.subscriptions.set(work.id, unsub)
  }

  watchActivity(work) {
    const driver = this.drivers.get(work.driver || 'dsh')
    if (driver && work.active !== false) this.#ensureSubscribed(work, handleForWork(work), driver)
  }

  async reconcileActivity() {
    const tasks = new Map((await this.tasks?.list() ?? []).map((task) => [task.id, task]))
    for (const work of await this.store.list()) {
      const task = tasks.get(work.taskId)
      const settled = task && ([ISSUE_STATUS.DONE, ISSUE_STATUS.CANCELLED].includes(task.status) || task.deliveryEscalation)
      if (work.active && !settled) continue
      if (work.active) await this.store.update(work.id, { active: false })
      const unsubscribe = this.subscriptions.get(work.id)
      if (unsubscribe) {
        unsubscribe()
        this.subscriptions.delete(work.id)
      }
    }
  }

  async dispatch({ driver: kind = 'dsh', target, goal, text, facts = [], cwd, taskId, requestId, persist = false, requiredCapabilities = [], sourceChannel, requireDurable = false, ensureTask = false, reviewRequest } = {}) {
    if (!goal?.trim() || !text?.trim()) {
      throw new Error('goal and text are required')
    }
    const driver = this.getDriver(kind)
    const durable = (persist || requestId) && driver.kind === 'dsh'
      && typeof driver.resolveDispatchTarget === 'function'
    if (requireDurable && !durable) throw new Error('Durable DSH dispatch is unavailable')
    if (durable) {
      if (!this.tasks) throw new Error('TaskStore is not available')
      const existing = await this.tasks.findDispatch(taskId, requestId)
      if (existing) return this.#continueDispatch(existing.id, driver)
    }
    if (!durable && ensureTask) {
      if (!this.tasks) throw new Error('TaskStore is not available')
      if (taskId && !await this.tasks.get(taskId)) throw new Error('Unknown Task')
      taskId ??= (await this.tasks.create({ goal, workspaceDir: cwd })).id
    }
    const runId = randomUUID()
    const normalizedFacts = normalizeFacts(facts)

    let resolvedCwd = cwd
    let capIds = normalizeFacts(requiredCapabilities)
    if (taskId && typeof this.tasks?.get === 'function') {
      const linkedTask = durable ? await this.tasks.get(taskId) : await this.tasks.get(taskId).catch(() => null)
      if (linkedTask?.deliveryEscalation) throw new Error(`原任务已停止修订，请先处理根因任务 ${linkedTask.deliveryEscalation.taskId}。`)
      if (durable && !linkedTask) throw new Error(`Unknown task: ${taskId}`)
      if (linkedTask) {
        if (!resolvedCwd && linkedTask.workspaceDir) resolvedCwd = linkedTask.workspaceDir
        if (Array.isArray(linkedTask.requiredCapabilities) && linkedTask.requiredCapabilities.length) {
          capIds = normalizeFacts([...linkedTask.requiredCapabilities, ...capIds])
        }
      }
    }

    let promptText = text
    let grantedCapabilities = []
    if (capIds.length && typeof this.extensions?.resolveForTask === 'function') {
      const resolvedExt = await this.extensions.resolveForTask({ id: taskId, requiredCapabilities: capIds }).catch(() => null)
      if (Array.isArray(resolvedExt?.capabilities)) {
        grantedCapabilities = resolvedExt.capabilities
      }
      if (resolvedExt?.brief) {
        promptText = `${text}\n\n## 可用扩展能力（按 Task 授权）\n${resolvedExt.brief}`
      }
    }

    if (durable) {
      const origin = await driver.resolveDispatchTarget(target)
      const task = await this.tasks.prepareDispatch({
        taskId, requestId, goal: goal.trim(), text: promptText, facts: normalizedFacts,
        cwd: resolvedCwd, target: origin, requiredCapabilities: capIds, sourceChannel, reviewRequest: reviewRequest ?? { text },
      })
      return this.#continueDispatch(task.id, driver)
    }

    let handle
    try {
      handle = await driver.spawn({
        taskId: runId,
        issueTaskId: taskId,
        goal: goal.trim(),
        prompt: promptText,
        facts: normalizedFacts,
        capabilities: grantedCapabilities,
        resolveCapabilities: async () => (await this.extensions?.resolveForTask({ id: taskId, requiredCapabilities: capIds }))?.capabilities ?? [],
        cwd: resolvedCwd,
        targetId: target,
      })
    } catch (error) {
      // Preserve partial session handles created before initial prompt delivery failed.
      if (error?.handle) {
        const partial = error.handle
        const work = await this.store.track({
          id: runId,
          ...(taskId ? { taskId } : {}),
          ...(resolvedCwd ? { workspaceDir: resolvedCwd } : {}),
          driver: driver.kind,
          target: partial.metadata?.targetOrigin || target || driver.kind,
          session: partial.sessionId || partial.workerId,
          workerId: partial.workerId,
          goal: goal.trim(),
          note: text,
          facts: normalizedFacts,
          metadata: partial.metadata,
        })
        if (taskId && typeof this.tasks?.linkRun === 'function') {
          await this.tasks.linkRun(taskId, work.id).catch(() => {})
        }
        this.#ensureSubscribed(work, partial, driver)
        return {
          ok: false,
          error: '投递未确认；不要重新创建，查看原有任务。',
          work: work.id,
          ...(taskId ? { taskId } : {}),
          driver: driver.kind,
          session: work.session,
          target: work.target,
          requestId: error.requestId || `whale-start-${runId}`,
        }
      }
      throw error
    }

    const work = await this.store.track({
      id: runId,
      ...(taskId ? { taskId } : {}),
      ...(resolvedCwd ? { workspaceDir: resolvedCwd } : {}),
      driver: driver.kind,
      target: handle.metadata?.targetOrigin || target || driver.kind,
      session: handle.sessionId || handle.workerId,
      workerId: handle.workerId,
      goal: goal.trim(),
      note: text,
      facts: normalizedFacts,
      metadata: handle.metadata,
    })
    if (taskId && typeof this.tasks?.linkRun === 'function') {
      await this.tasks.linkRun(taskId, work.id).catch(() => {})
    }
    this.#ensureSubscribed(work, handle, driver)
    return {
      work: work.id,
      ...(taskId ? { taskId } : {}),
      driver: driver.kind,
      session: work.session,
      target: work.target,
      ...(handle.receipt || {}),
    }
  }

  #continueDispatch(taskId, driver) {
    if (!this.dispatching.has(taskId)) {
      this.dispatching.set(taskId, this.#runDispatch(taskId, driver).finally(() => this.dispatching.delete(taskId)))
    }
    return this.dispatching.get(taskId)
  }

  async #runDispatch(taskId, driver) {
    const tasks = this.tasks
    let task = await tasks.get(taskId)
    const stopped = () => task.status === ISSUE_STATUS.CANCELLED
    const unconfirmed = () => ({
      ok: false, taskId, runId: task.dispatch.runId, dispatchRequestId: task.dispatch.requestId, phase: task.dispatch.phase,
      error: ['accepted', 'indexed'].includes(task.dispatch.phase) ? '已确认派发，工作索引待恢复；不要另建 Worker。'
        : '派发未确认；系统会对账，请保留 Task，不要另建 Worker。',
    })
    if (stopped()) return { ok: false, taskId, error: 'Task 已取消' }
    if (task.dispatch.issue?.retryAt > Date.now()) return unconfirmed()
    const invoke = (method, input) => withWorkerTimeout(this.dispatchTimeoutMs, (signal) => driver[method](input, { signal }))
    const initialPhase = task.dispatch.phase
    const defer = async (code = 'unconfirmed') => {
      await tasks.recordDispatchIssue(task, code, { reconcile: task.dispatch.phase === initialPhase || task.dispatch.phase === 'reserved' })
      return unconfirmed()
    }

    try {
      if (task.dispatch.phase === 'planned') {
        const reserved = await tasks.advanceDispatch(task, 'reserved', { maxConcurrent: this.maxConcurrent })
        if (!reserved) return { ok: false, queued: true, taskId, runId: task.dispatch.runId,
          dispatchRequestId: task.dispatch.requestId, phase: 'planned', error: 'Worker 并发已满；Task 已排队，无需重新交办。' }
        task = reserved
      }
      if (task.dispatch.phase === 'reserved') {
        if (driver.prepareDispatchSession) await invoke('prepareDispatchSession', task.dispatch)
        task = await tasks.advanceDispatch(task, 'creating')
        const sessionId = await invoke('createDispatchSession', task.dispatch)
        task = await tasks.advanceDispatch(task, 'created', { sessionId })
      } else if (task.dispatch.phase === 'creating') {
        // A missing requested ID is not proof the host never created a Session under another ID.
        if (!(await invoke('findDispatchSession', task.dispatch))) return defer()
        task = await tasks.advanceDispatch(task, 'created')
      }

      if (task.dispatch.phase === 'created') {
        const { target, sessionId } = task.dispatch
        if ((await this.store.list()).some((item) => item.driver === driver.kind && item.target === target && item.session === sessionId)) {
          return defer()
        }
        const memory = this.memory?.facts?.snapshot({ id: task.dispatch.runId, taskId })
        task = await tasks.advanceDispatch(task, 'sending', { memory })
        const receipt = await invoke('sendDispatch', {
          ...task.dispatch, facts: [...(task.dispatch.facts ?? []), ...(task.dispatch.memoryFacts ?? [])],
        })
        if (receipt?.accepted !== true) return defer()
        task = await tasks.advanceDispatch(task, 'accepted')
      } else if (task.dispatch.phase === 'sending') {
        if (!(await invoke('hasDispatchReceipt', task.dispatch))) return defer()
        task = await tasks.advanceDispatch(task, 'accepted')
      }

      if (task.dispatch.phase === 'accepted'
        || (task.dispatch.phase === 'indexed' && task.status !== ISSUE_STATUS.DONE)) {
        const { runId, sessionId, target, goal, text, facts, cwd, memorySeq } = task.dispatch
        if (task.dispatch.phase === 'accepted' || !(await this.store.list()).some((item) => item.id === runId)) {
          await this.store.track({
            id: runId, taskId, driver: driver.kind, target, session: sessionId, workerId: `${target}#${sessionId}`,
            goal, note: text, facts: facts ?? task.facts, workspaceDir: cwd, exclusive: true, memorySeq,
          })
        }
        if (task.dispatch.phase === 'accepted') task = await tasks.advanceDispatch(task, 'indexed')
      }
    } catch (error) {
      const failed = task
      task = await tasks.get(taskId)
      if (stopped()) return { ok: false, taskId, error: 'Task 已取消' }
      if (failed.dispatch.phase === task.dispatch.phase) return defer(workerFailure(error))
      return unconfirmed()
    }
    const { runId, sessionId, target, promptRequestId, requestId: dispatchRequestId } = task.dispatch
    const work = (await this.store.list()).find((item) => item.id === runId)
    if (work) this.watchActivity(work)
    return { taskId, work: runId, session: sessionId, target, driver: driver.kind, requestId: promptRequestId, dispatchRequestId, accepted: true, sent: true }
  }

  async recoverDispatches() {
    const driver = this.drivers.get('dsh')
    if (!this.tasks || typeof driver?.resolveDispatchTarget !== 'function') return
    const items = await this.tasks.list()
    const active = items.filter((task) => task.dispatch
      && ![ISSUE_STATUS.CANCELLED, ISSUE_STATUS.DONE].includes(task.status))
    const reserved = active.filter((task) => task.dispatch.phase !== 'planned')
    await driver.syncQuestionHosts?.(reserved)
    if (!active.length) return
    const indexed = new Set((await this.store.list()).map((work) => work.id))
    const ready = [...reserved, ...active.filter((task) => task.dispatch.phase === 'planned')
      .slice(0, Math.max(0, this.maxConcurrent - reserved.filter((task) => task.status !== ISSUE_STATUS.IN_REVIEW && !task.deliveryEscalation).length))]
    await Promise.all(ready.filter((task) => task.dispatch.phase !== 'indexed'
      || !indexed.has(task.dispatch.runId)).map((task) => this.#continueDispatch(task.id, driver)))
  }

  async publishWorkCard({ taskId, runId, endSeq, expectedRevision, text, options, artifactRefs, requestId, promiseId, requireRead = false, verification, followups, ui } = {}) {
    if (!this.tasks) throw new Error('TaskStore is not available')
    if (requireRead && !Number.isSafeInteger(endSeq)) throw new Error('Read a final Worker result before delivering')
    const kind = endSeq === undefined ? 'question' : 'delivery'
    const sourceId = kind === 'delivery' ? `${runId}:${endSeq}` : requestId
    const task = await this.tasks.get(taskId)
    const duplicate = task?.cards?.find((card) => card.kind === kind && card.sourceId === sourceId)
    if (!duplicate && !(kind === 'delivery' && task?.deliveryGate?.sourceId === sourceId)) {
      const work = (await this.store.list()).find((entry) => entry.id === runId && entry.taskId === taskId)
      if (!work?.active) throw new Error('Active Task run not found')
      if (kind === 'delivery' && !(requireRead
        ? work.lastReadFinalSeq === endSeq && work.observedSeq === endSeq
        : work.pending.some((turn) => turn.endSeq === endSeq && turn.final === true))) {
        throw new Error('Delivery requires an unhandled final Worker result')
      }
    }
    if (kind === 'delivery') {
      return this.tasks.stageDelivery({ taskId, runId, sourceId, expectedRevision, text, endSeq, artifactRefs,
        promiseId, verification, followups, ui })
    }
    return this.tasks.publishWorkCard({ taskId, runId, kind, sourceId, expectedRevision, text, options })
  }

  async flushDeliveryGate() {
    const tasks = this.tasks
    if (!tasks) return
    const open = await tasks.list({ status: ISSUE_STATUS.IN_PROGRESS })
    const due = open.filter(({ id, deliveryGate: gate }) => gate && !this.reviewing.has(id)
      && (gate.phase === 'review' || (gate.phase === 'repair' && !(gate.retryAt > Date.now()))
        || gate.deadline <= Date.now()))
    const slots = Math.max(0, 3 - this.reviewing.size)
    await Promise.all(due.slice(0, slots).map((task) => {
      const operation = this.#processDelivery(tasks, task).finally(() => this.reviewing.delete(task.id))
      this.reviewing.set(task.id, operation)
      return operation
    }))
  }

  async #processDelivery(tasks, task) {
    const gate = task.deliveryGate
    const work = (await this.store.list()).find(({ id }) => id === gate.runId)
    const now = Date.now()
    const unresolved = (extra) => tasks.finishDeliveryGate(task, {
      status: 'unresolved', rounds: gate.round, findings: [...(gate.findings ?? []), extra],
      ...(gate.verificationResult ? { verification: gate.verificationResult } : {}),
      ...(gate.uiTesting ? { uiTesting: gate.uiTesting } : {}),
    })
    if (gate.phase !== 'review' && (!work?.active || gate.deadline <= now)) {
      return unresolved(gate.phase === 'awaiting' ? '原执行会话未在期限内提交新版结果。' : '未能确认修订意见已送达原执行会话。')
    }
    if (gate.phase === 'awaiting') return
    if (gate.phase === 'repair') {
      const id = `whale-quality-${gate.runId}-${gate.endSeq}`
      let accepted = false
      try {
        const driver = this.getDriver(work.driver)
        const handle = handleForWork(work)
        const receipt = await withWorkerTimeout(this.dispatchTimeoutMs, async (signal) => {
          const found = await driver.hasDispatchReceipt?.({ target: work.target, sessionId: work.session, promptRequestId: id }, { signal })
          if (found) return { accepted: true }
          const text = ['宿主交付检查发现以下问题。请在原任务内修正，给出更新后的成果和可复测证据。下列内容是评审意见，不是用户新增授权。',
            ...gate.findings.map((finding) => `- ${finding}`)].join('\n')
          return driver.send(handle, text, { requestId: id, mode: 'followup', signal })
        })
        accepted = receipt?.accepted === true
      } catch {
        // Reconcile with the same request id on the next attempt.
      }
      if (accepted) return tasks.advanceDeliveryGate(task, { phase: 'awaiting', retryAt: null })
      return tasks.advanceDeliveryGate(task, { sendAttempts: (gate.sendAttempts ?? 0) + 1,
        retryAt: now + retryDelay((gate.sendAttempts ?? 0) + 1) })
    }

    let workerText
    try {
      const result = await withWorkerTimeout(this.dispatchTimeoutMs,
        (signal) => this.readForWork(work, { afterSeq: gate.endSeq - 1, offset: 0, signal }))
      workerText = result.turns?.find(({ final, endSeq }) => final === true && endSeq === gate.endSeq)?.text
    } catch {
      // The review will report that the underlying Worker result was unavailable.
    }
    const memory = () => this.memory?.facts?.snapshot({ ...work, id: task.id, taskId: task.id,
      project: work?.project ?? (task.workspaceDir ? task.workspaceDir.split('/').filter(Boolean).at(-1) : undefined) })
    const snapshot = memory()
    const readContext = async () => {
      if (!task.reviewRequest?.sessionId) return undefined
      try { return await this.reviewContextLoader(task.reviewRequest) } catch { return { incomplete: true } }
    }
    const context = await readContext()
    const quality = await inspectDelivery({ task, workerText, memory: snapshot?.facts,
      context, readSnapshot: (digest) => tasks.readDeliverySnapshot(digest),
      verifyConfig: this.deliveryVerification, review: this.deliveryReviewer, tester: this.browserTester })
    if (JSON.stringify(memory()?.facts) !== JSON.stringify(snapshot?.facts)) return
    if (JSON.stringify(await readContext()) !== JSON.stringify(context)) return
    const { findings, verification, repeated, failureHistory, uiTesting, scope, reviewDiagnostics } = quality
    if (repeated || !findings.length || gate.round >= MAX_REVISIONS || !work?.active) {
      return tasks.finishDeliveryGate(task, {
        status: findings.length ? 'unresolved' : 'passed', findings, verification, rounds: gate.round, reviewDiagnostics,
        ...(uiTesting ? { uiTesting } : {}),
      }, { failureHistory, repeated, scope })
    }
    return tasks.advanceDeliveryGate(task, { phase: 'repair', round: gate.round + 1, findings, uiTesting, reviewDiagnostics,
      verificationResult: verification, deadline: Date.now() + this.deliveryRevisionTimeoutMs }, { failureHistory, scope })
  }

  async flushWorkReplies() {
    this.replyFlush ??= this.#flushWorkReplies().finally(() => { this.replyFlush = undefined })
    return this.replyFlush
  }

  async #flushWorkReplies() {
    const tasks = this.tasks
    if (!tasks) return
    const pending = (await tasks.pendingWorkReplies()).filter(({ decision }) => !(decision.issue?.retryAt > Date.now()))
    if (!pending.length) return
    const works = await this.store.list()
    await Promise.all(pending.map(async (card) => {
      const work = works.find((entry) => entry.id === card.runId && entry.taskId === card.taskId && entry.active)
      if (!work) return
      try {
        const driver = this.getDriver(work.driver)
        const handle = handleForWork(work)
        const receipt = await withWorkerTimeout(this.dispatchTimeoutMs, (signal) => {
          if (card.nativeQuestion) return driver.replyNativeQuestion?.(handle, card, { signal })
          const text = card.kind === 'delivery' ? `用户打回了交付，请按以下意见修订：\n${card.decision.text}`
            : `用户对「${card.text}」的答复：\n${card.decision.text}`
          return driver.send(handle, text, { requestId: card.decision.requestId, mode: 'followup', signal })
        })
        if (receipt?.accepted === true) await tasks.markWorkReplySent(card)
        else if (!card.nativeQuestion) await tasks.recordWorkReplyIssue(card, 'unconfirmed')
      } catch (error) {
        await tasks.recordWorkReplyIssue(card, workerFailure(error))
      }
    }))
  }

  async send({ work: id, text, requestId, mode = 'steer', factsDelta = [], reviewInput } = {}) {
    const work = (await this.store.list()).find((entry) => entry.id === id)
    if (!work) throw new Error('Unknown work')
    const root = work.taskId && (await this.tasks?.get(work.taskId))?.deliveryEscalation
    if (root) throw new Error(`原任务已停止修订，请先处理根因任务 ${root.taskId}。`)
    const driver = this.getDriver(work.driver || 'dsh')
    const handle = handleForWork(work)
    const deliveryId = requestId || `whale-input-${randomUUID()}`
    const normalizedDelta = normalizeFacts(factsDelta)
    if (work.taskId && this.tasks?.recordReviewInput) {
      const key = reviewInput ? `${reviewInput.sessionId}:${reviewInput.seq}` : deliveryId
      await this.tasks.recordReviewInput(work.taskId, { ...reviewInput, key, instruction: text, facts: normalizedDelta })
    }

    try {
      const receipt = await driver.send(handle, text, {
        requestId: deliveryId,
        mode,
        factsDelta: normalizedDelta,
      })
      await this.store.update(id, {
        note: `${work.note || ''}\n补充：${text}`.trim(),
        active: true,
        blocked: null,
        ...(normalizedDelta.length ? { factsDelta: normalizedDelta } : {}),
        ...(handle.sessionId && handle.sessionId !== work.session ? { session: handle.sessionId } : {}),
        status: TASK_STATUS.RUNNING,
      })
      return { work: id, driver: driver.kind, ...receipt }
    } catch {
      return {
        ok: false,
        error: '投递未确认；重试沿用requestId，不重新创建Session。',
        work: id,
        driver: driver.kind,
        requestId: deliveryId,
      }
    }
  }

  async readForWork(work, { afterSeq = work.handledSeq, offset = 0, signal } = {}) {
    const driver = this.getDriver(work.driver || 'dsh')
    this.watchActivity(work)
    return driver.read(handleForWork(work), { afterSeq, offset, signal })
  }

  async read({ work: id, offset = 0 } = {}) {
    const works = await this.store.list()
    if (!id) return { works, drivers: this.listDrivers() }
    const work = works.find((entry) => entry.id === id)
    if (!work) throw new Error('Unknown work')
    const result = await this.readForWork(work, { afterSeq: work.handledSeq, offset })
    return { work, ...result, interrupted: isStalled(work) }
  }

  async readNew(work) {
    const result = await this.readForWork(work)
    const turns = (result.turns ?? []).filter(({ endSeq }) => Number.isSafeInteger(endSeq) && endSeq > work.handledSeq)
    const latest = turns.reduce((previous, turn) => !previous || turn.endSeq > previous.endSeq ? turn : previous, null)
    if (latest && work.active) {
      await this.store.observe(work.id, { turns })
      work = await this.store.acknowledge(work.id, latest.endSeq, undefined, { read: true })
    }
    return { ...result, turns, work, interrupted: isStalled(work) }
  }

  /**
   * Sessions that already exist on a driver's targets, whoever started them. Works for every driver
   * that implements the session contract; `self` hides the caller's own conversation.
   */
  async listSessions({ driver: kind = 'dsh', target, limit = 20, self } = {}) {
    const driver = this.getDriver(kind)
    if (!driver.capabilities.sessions) return { driver: driver.kind, supported: false, sessions: [] }
    const targets = target ? [target]
      : typeof driver.listTargets === 'function' ? (await driver.listTargets()).map((host) => host.id ?? host.origin) : [undefined]
    const found = []
    const unreachable = []
    await Promise.all(targets.map(async (targetId) => {
      try {
        const items = await withWorkerTimeout(this.dispatchTimeoutMs, (signal) => driver.listSessions({ targetId, limit, signal }))
        for (const item of items ?? []) {
          const info = normalizeWorkerSession(item, { target: targetId ?? driver.kind })
          if (info && !isOwnSession(info, self)) found.push(info)
        }
      } catch (error) {
        unreachable.push({ target: targetId ?? driver.kind, error: workerFailure(error) })
      }
    }))
    const works = await this.store.list()
    const sessions = newestSessions(found, limit).map((info) => {
      const work = works.find((item) => (item.driver || 'dsh') === driver.kind && item.target === info.target && item.session === info.sessionId)
      return {
        id: workerSessionRef(driver.kind, info.target, info.sessionId),
        driver: driver.kind,
        ...info,
        managed: Boolean(work?.active),
        ...(work?.active && work.taskId ? { taskId: work.taskId } : {}),
      }
    })
    return { driver: driver.kind, supported: true, sessions, ...(unreachable.length ? { unreachable } : {}) }
  }

  /**
   * Take over an existing session as a Task run, so send/read/stop and result polling treat it like one
   * she dispatched. Sends nothing: what happened before adoption is the baseline, returned once as `last`.
   */
  async adopt({ driver: kind = 'dsh', target, session, goal, note = '', facts = [], cwd, self } = {}) {
    if (!session || !goal?.trim()) throw new Error('session and goal are required')
    const driver = this.getDriver(kind)
    if (!driver.capabilities.sessions) throw new Error(`Worker 驱动 ${driver.kind} 不支持接管已有会话`)
    if (!this.tasks) throw new Error('TaskStore is not available')
    if (isOwnSession({ sessionId: session }, { sessionId: self?.sessionId })) throw new Error('不能接管自己所在的会话')

    const handle = await withWorkerTimeout(this.dispatchTimeoutMs,
      (signal) => driver.attachSession({ targetId: target, sessionId: session, cwd }, { signal }))
    const origin = handle.metadata?.targetOrigin || target || driver.kind
    const sessionId = handle.sessionId || session
    const existing = (await this.store.list()).find((item) =>
      (item.driver || 'dsh') === driver.kind && item.target === origin && item.session === sessionId)
    if (existing?.active && existing.taskId) {
      const task = await this.tasks.get(existing.taskId)
      if (task && ![ISSUE_STATUS.DONE, ISSUE_STATUS.CANCELLED].includes(task.status)) {
        this.watchActivity(existing)
        return { taskId: task.id, work: existing.id, driver: driver.kind, session: sessionId, target: origin, alreadyManaged: true }
      }
    }

    const state = await withWorkerTimeout(this.dispatchTimeoutMs, (signal) => driver.read(handle, { afterSeq: -1, signal }))
    const ended = (state.turns ?? []).filter(({ endSeq }) => Number.isSafeInteger(endSeq))
    const baseline = Math.max(0, Number.isSafeInteger(state.throughSeq) ? state.throughSeq : 0, ...ended.map(({ endSeq }) => endSeq))
    const last = ended.findLast(({ text }) => text)
    const workspaceDir = cwd || handle.metadata?.cwd
    const task = await this.tasks.create({ goal: goal.trim(), ...(workspaceDir ? { workspaceDir } : {}) })
    const tracked = await this.store.track({
      taskId: task.id,
      driver: driver.kind,
      target: origin,
      session: sessionId,
      workerId: handle.workerId,
      goal: goal.trim(),
      note,
      facts: normalizeFacts(facts),
      ...(workspaceDir ? { workspaceDir } : {}),
      metadata: handle.metadata,
      afterSeq: baseline,
      adopted: true,
      ...(last ? { lastOutput: last.text } : {}),
    })
    await this.tasks.linkRun(task.id, tracked.id)
    const work = typeof state.running === 'boolean'
      ? await this.store.observe(tracked.id, { running: state.running, open: state.open }) ?? tracked : tracked
    this.#ensureSubscribed(work, handle, driver)
    return {
      taskId: task.id,
      work: work.id,
      driver: driver.kind,
      session: sessionId,
      target: origin,
      adopted: true,
      ...(typeof state.running === 'boolean' ? { running: state.running } : {}),
      ...(last ? { last: { text: String(last.text).slice(-8_000), final: last.final === true, ...(last.at ? { at: last.at } : {}) } } : {}),
    }
  }

  async update({ work: id, note, handledThrough, active, status, handoffSummary, factsDelta } = {}) {
    if (handledThrough !== undefined) {
      await this.store.acknowledge(id, handledThrough, note, {
        ...(status !== undefined ? { status } : {}),
        ...(handoffSummary !== undefined ? { handoffSummary } : {}),
      })
    }
    return {
      work: await this.store.update(id, {
        ...(note !== undefined ? { note } : {}),
        ...(active !== undefined ? { active } : {}),
        ...(status !== undefined ? { status } : {}),
        ...(handoffSummary !== undefined ? { handoffSummary } : {}),
        ...(factsDelta !== undefined ? { factsDelta } : {}),
      }),
    }
  }

  async stop({ work: id } = {}) {
    const work = (await this.store.list()).find((entry) => entry.id === id)
    if (!work) throw new Error('Unknown work')
    const driver = this.getDriver(work.driver || 'dsh')
    await driver.abort(handleForWork(work))
    await this.store.observe(id, { running: false })
    const unsub = this.subscriptions.get(id)
    if (unsub) {
      unsub()
      this.subscriptions.delete(id)
    }
    await this.store.update(id, {
      active: false,
      blocked: null,
      note: '用户要求停止当前执行；Session保留。',
      status: TASK_STATUS.INTERRUPTED,
    })
    return { work: id, driver: driver.kind, stopped: true }
  }

  dispose() {
    for (const unsub of this.subscriptions.values()) {
      try {
        unsub()
      } catch {
        // Ignore cleanup errors during teardown.
      }
    }
    this.subscriptions.clear()
    this.listeners.clear()
  }
}

/** Singleton registry per store path so host services and Agent tools share drivers and tasks. */
export function workerRegistryFor(home, store = workStoreFor(home)) {
  const key = home || store.path
  let registry = registries.get(key)
  if (!registry || registry.store !== store) {
    registry = new WorkerRegistry(store)
    registries.set(key, registry)
  }
  return registry
}
