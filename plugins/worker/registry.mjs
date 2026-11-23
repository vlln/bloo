// Cordis WorkerRegistry service: manages heterogeneous WorkerDriver plugins and durable Tasks.
import { randomUUID } from 'node:crypto'
import {
  TASK_STATUS,
  isStalled,
  needsAttention,
  normalizeFacts,
  validateWorkerDriver,
} from '../../protocol/task.mjs'
import { workStoreFor } from './store.mjs'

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
    },
  }
}

export class WorkerRegistry {
  constructor(store) {
    this.store = store
    this.drivers = new Map()
    this.subscriptions = new Map()
    this.listeners = new Set()
    this.tasks = null
    this.extensions = null
  }

  setTasks(tasks) {
    this.tasks = tasks || null
  }

  setExtensions(extensions) {
    this.extensions = extensions || null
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
      const running = event.type === 'worker/started' || event.type === 'worker/progress'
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
    })
    if (typeof unsub === 'function') this.subscriptions.set(work.id, unsub)
  }

  async dispatch({ driver: kind = 'dsh', target, goal, text, facts = [], cwd, taskId, requiredCapabilities = [] } = {}) {
    if (!goal?.trim() || !text?.trim()) {
      throw new Error('goal and text are required')
    }
    const driver = this.getDriver(kind)
    const runId = randomUUID()
    const normalizedFacts = normalizeFacts(facts)

    let resolvedCwd = cwd
    let capIds = normalizeFacts(requiredCapabilities)
    if (taskId && typeof this.tasks?.get === 'function') {
      const linkedTask = await this.tasks.get(taskId).catch(() => null)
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
      const resolvedExt = await this.extensions.resolveForTask(capIds).catch(() => null)
      if (Array.isArray(resolvedExt?.capabilities)) {
        grantedCapabilities = resolvedExt.capabilities
      }
      if (resolvedExt?.brief) {
        promptText = `${text}\n\n## 可用扩展能力（按 Task 授权）\n${resolvedExt.brief}`
      }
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
          error: '投递未确认；不要重新创建，使用worker_send和同一requestId重试。',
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

  async send({ work: id, text, requestId, mode = 'steer', factsDelta = [] } = {}) {
    const work = (await this.store.list()).find((entry) => entry.id === id)
    if (!work) throw new Error('Unknown work')
    const driver = this.getDriver(work.driver || 'dsh')
    const handle = handleForWork(work)
    const deliveryId = requestId || `whale-input-${randomUUID()}`
    const normalizedDelta = normalizeFacts(factsDelta)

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

  async readForWork(work, { afterSeq = work.handledSeq, offset = 0 } = {}) {
    const driver = this.getDriver(work.driver || 'dsh')
    return driver.read(handleForWork(work), { afterSeq, offset })
  }

  async read({ work: id, offset = 0 } = {}) {
    const works = await this.store.list()
    if (!id) return { works, drivers: this.listDrivers() }
    const work = works.find((entry) => entry.id === id)
    if (!work) throw new Error('Unknown work')
    const result = await this.readForWork(work, { afterSeq: work.handledSeq, offset })
    return { work, ...result, interrupted: isStalled(work) }
  }

  async track({ driver = 'dsh', target, session, workerId, goal, note = '', facts = [] } = {}) {
    const drv = this.getDriver(driver)
    if (typeof drv.verifySession === 'function') {
      await drv.verifySession({ targetId: target, sessionId: session })
    }
    const work = await this.store.track({
      driver: drv.kind,
      target: target || drv.kind,
      session,
      workerId: workerId || session,
      goal,
      note,
      facts,
    })
    return { work }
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
