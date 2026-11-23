// Durable Task & WorkStore persistence with pull/event observation and stall detection.
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  TASK_STATUS,
  VALID_TASK_STATUSES,
  STALL_POLLS,
  isStalled,
  needsAttention,
  deriveTaskStatus,
  formatWork,
  normalizeFacts,
  mergeFacts,
  mergeArtifacts,
  normalizeTodos,
  normalizeArtifactRefs,
} from '../../protocol/task.mjs'

export { STALL_POLLS, isStalled, needsAttention, formatWork }

const stores = new Map()
/** One store per index file, so host polling and every Agent scope serialize on the same queue. */
export function workStoreFor(home) {
  let store = stores.get(home)
  if (!store) {
    store = new WorkStore(home)
    stores.set(home, store)
  }
  return store
}

/** Synchronous snapshot for prompt assembly; an unreadable index is reported, never silently emptied. */
export function readWorkSync(home) {
  try {
    const value = JSON.parse(readFileSync(join(home, 'work-index.json'), 'utf8'))
    return formatWork(Array.isArray(value.items) ? value.items : [])
  } catch (error) {
    return error.code === 'ENOENT' ? formatWork([]) : '（工作索引暂时读不到；用 worker_read 查看）'
  }
}

function applyObserveEvents(item, events) {
  let sawInterrupted = false
  for (const ev of events) {
    if (!ev || typeof ev !== 'object') continue
    if (ev.type === 'worker/turn_completed') {
      if (ev.seq <= item.observedSeq || item.pending.some((p) => p.endSeq === ev.seq)) continue
      item.pending.push({
        turn: ev.turn ?? item.pending.length + 1,
        endSeq: ev.seq,
        text: ev.text ?? '',
        final: ev.final !== false,
        ...(ev.handoffSummary ? { handoffSummary: ev.handoffSummary } : {}),
        ...(ev.artifacts?.length ? { artifacts: ev.artifacts } : {}),
        ...(ev.at ? { at: ev.at } : {}),
      })
      if (ev.artifacts?.length) item.artifacts = mergeArtifacts(item.artifacts, ev.artifacts)
      if (ev.handoffSummary) item.handoffSummary = String(ev.handoffSummary)
      delete item.blocked
      delete item.interrupted
    } else if (ev.type === 'worker/blocked') {
      const nextSeq = ev.seq ?? (item.blocked?.seq ?? 0) + 1
      if (!item.blocked || nextSeq > (item.blocked.seq ?? -1)) {
        item.blocked = {
          reason: ev.reason || 'question',
          prompt: ev.prompt || '',
          ...(Array.isArray(ev.options) ? { options: ev.options } : {}),
          ...(ev.seq !== undefined ? { seq: ev.seq } : {}),
          ...(ev.at ? { at: ev.at } : {}),
        }
      }
      delete item.interrupted
    } else if (ev.type === 'worker/interrupted') {
      sawInterrupted = true
      item.interrupted = true
      if (ev.reason) item.error = String(ev.reason).slice(0, 300)
    } else if (ev.type === 'worker/started' || ev.type === 'worker/progress') {
      delete item.interrupted
    }
  }
  return sawInterrupted
}

export class WorkStore {
  constructor(home) {
    this.path = join(home, 'work-index.json')
    this.tail = Promise.resolve()
  }

  async read() {
    try {
      const value = JSON.parse(await readFile(this.path, 'utf8'))
      if (value.schema !== 'work/1' || !Array.isArray(value.items)) throw new Error('Unsupported work index')
      return value
    } catch (error) {
      if (error.code === 'ENOENT') return { schema: 'work/1', items: [] }
      throw error // Never replace a corrupt index with an empty one.
    }
  }

  change(fn) {
    const run = this.tail.then(async () => {
      const state = await this.read()
      const result = await fn(state)
      await mkdir(dirname(this.path), { recursive: true })
      const temp = `${this.path}.tmp-${process.pid}`
      await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
      await rename(temp, this.path)
      return result
    })
    this.tail = run.catch(() => {})
    return run
  }

  async list() {
    await this.tail
    return (await this.read()).items
  }

  track({
    id,
    taskId,
    driver = 'dsh',
    target,
    session,
    workerId,
    goal,
    note = '',
    facts = [],
    todos = [],
    artifactRefs = [],
    ownerAgentId,
    sourceChannelId,
    parentTaskId,
    workspaceDir,
    handoffSummary = '',
    afterSeq = 0,
    metadata,
  } = {}) {
    if (!target || !session || !goal?.trim()) throw new Error('target, session and goal are required')
    const normalizedDriver = String(driver || 'dsh').trim() || 'dsh'
    const normalizedFacts = normalizeFacts(facts)
    const normalizedTodos = normalizeTodos(todos)
    const normalizedRefs = normalizeArtifactRefs(artifactRefs)
    const linkedTaskId = taskId ? String(taskId).trim() : ''
    const owner = ownerAgentId ? String(ownerAgentId).trim() : ''
    const sourceChannel = sourceChannelId ? String(sourceChannelId).trim() : ''
    const parentId = parentTaskId ? String(parentTaskId).trim() : ''
    const cwd = workspaceDir ? String(workspaceDir).trim() : ''
    const summary = String(handoffSummary || '').trim()
    return this.change((state) => {
      let item = state.items.find(
        (entry) =>
          (id && entry.id === id) ||
          (entry.target === target && entry.session === session && (entry.driver || 'dsh') === normalizedDriver),
      )
      if (item) {
        item.goal = goal
        item.note = note || item.note
        item.active = true
        item.driver = normalizedDriver
        if (workerId) item.workerId = workerId
        if (linkedTaskId) item.taskId = linkedTaskId
        if (owner) item.ownerAgentId = owner
        if (sourceChannel) item.sourceChannelId = sourceChannel
        if (parentId) item.parentTaskId = parentId
        if (cwd) item.workspaceDir = cwd
        if (summary) item.handoffSummary = summary
        if (normalizedFacts.length) item.facts = mergeFacts(item.facts, normalizedFacts)
        if (normalizedTodos.length) item.todos = normalizedTodos
        if (normalizedRefs.length) {
          item.artifactRefs = normalizeArtifactRefs([...(item.artifactRefs || []), ...normalizedRefs])
        }
        if (metadata) item.metadata = { ...(item.metadata || {}), ...metadata }
        delete item.interrupted
        item.status = deriveTaskStatus(item)
      } else {
        item = {
          id: id || randomUUID(),
          driver: normalizedDriver,
          target,
          session,
          ...(workerId ? { workerId } : {}),
          ...(linkedTaskId ? { taskId: linkedTaskId } : {}),
          ...(owner ? { ownerAgentId: owner } : {}),
          ...(sourceChannel ? { sourceChannelId: sourceChannel } : {}),
          ...(parentId ? { parentTaskId: parentId } : {}),
          ...(cwd ? { workspaceDir: cwd } : {}),
          goal,
          note,
          active: true,
          observedSeq: afterSeq,
          handledSeq: afterSeq,
          pending: [],
          ...(normalizedFacts.length ? { facts: normalizedFacts } : {}),
          ...(normalizedTodos.length ? { todos: normalizedTodos } : {}),
          ...(normalizedRefs.length ? { artifactRefs: normalizedRefs } : {}),
          ...(summary ? { handoffSummary: summary } : {}),
          ...(metadata ? { metadata } : {}),
          status: TASK_STATUS.DISPATCHED,
          createdAt: new Date().toISOString(),
        }
        state.items.push(item)
      }
      return structuredClone(item)
    })
  }

  update(id, {
    note,
    active,
    status,
    facts,
    factsDelta,
    todos,
    handoffSummary,
    artifacts,
    artifactRefs,
    ownerAgentId,
    sourceChannelId,
    parentTaskId,
    blocked,
    session,
    workerId,
    metadata,
  } = {}) {
    if (status !== undefined && !VALID_TASK_STATUSES.has(status)) {
      throw new Error(`Unsupported task status: ${status}`)
    }
    return this.change((state) => {
      const item = state.items.find((entry) => entry.id === id)
      if (!item) throw new Error('Unknown work')
      if (note !== undefined) item.note = String(note)
      if (active !== undefined) item.active = Boolean(active)
      if (session !== undefined) item.session = String(session)
      if (workerId !== undefined) item.workerId = String(workerId)
      if (ownerAgentId !== undefined) item.ownerAgentId = String(ownerAgentId)
      if (sourceChannelId !== undefined) item.sourceChannelId = String(sourceChannelId)
      if (parentTaskId !== undefined) item.parentTaskId = parentTaskId ? String(parentTaskId) : null
      if (metadata !== undefined) item.metadata = { ...(item.metadata || {}), ...metadata }
      if (facts !== undefined) {
        const nextFacts = normalizeFacts(facts)
        if (nextFacts.length) item.facts = nextFacts
        else delete item.facts
      }
      if (factsDelta !== undefined) {
        const merged = mergeFacts(item.facts, factsDelta)
        if (merged.length) item.facts = merged
      }
      if (todos !== undefined) {
        item.todos = normalizeTodos(todos)
      }
      if (artifacts !== undefined) {
        const merged = mergeArtifacts(item.artifacts, artifacts)
        if (merged.length) item.artifacts = merged
      }
      if (artifactRefs !== undefined) {
        item.artifactRefs = normalizeArtifactRefs([...(item.artifactRefs || []), ...(Array.isArray(artifactRefs) ? artifactRefs : [])])
      }
      if (handoffSummary !== undefined) item.handoffSummary = String(handoffSummary)
      if (blocked !== undefined) {
        if (blocked) item.blocked = blocked
        else delete item.blocked
      }
      if (status === TASK_STATUS.INTERRUPTED) item.interrupted = true
      else if (status !== undefined) delete item.interrupted

      item.status = deriveTaskStatus(item, status !== undefined ? { explicitStatus: status } : {})
      return structuredClone(item)
    })
  }

  observe(id, result = {}) {
    return this.change((state) => {
      const item = state.items.find((entry) => entry.id === id)
      if (!item || !item.active) return

      for (const turn of result.turns ?? []) {
        if (turn.endSeq <= item.observedSeq || item.pending.some((p) => p.endSeq === turn.endSeq)) continue
        item.pending.push({ ...turn })
        if (turn.artifacts?.length) item.artifacts = mergeArtifacts(item.artifacts, turn.artifacts)
        if (turn.handoffSummary) item.handoffSummary = String(turn.handoffSummary)
        delete item.blocked
        delete item.interrupted
      }

      const sawInterrupted = Array.isArray(result.events) ? applyObserveEvents(item, result.events) : false

      // Only completed turns advance observedSeq, never an open partial turn.
      item.observedSeq = Math.max(item.observedSeq, ...item.pending.map((p) => p.endSeq))
      item.running = result.running
      if (result.running) delete item.interrupted
      if (result.sessionId && typeof result.sessionId === 'string') item.session = result.sessionId

      // An open turn that is not running and does not move across polls was cut off (host
      // crash or restart). Count the polls; a moving or running turn resets the count.
      const open = result.open
      if (open && !result.running) {
        const same = item.stall && item.stall.startSeq === open.startSeq && item.stall.lastSeq === open.lastSeq
        item.stall = { startSeq: open.startSeq, lastSeq: open.lastSeq, polls: same ? item.stall.polls + 1 : 1 }
      } else delete item.stall

      item.lastCheckedAt = new Date().toISOString()
      if (!sawInterrupted) item.error = ''
      item.status = deriveTaskStatus(item)
      return structuredClone(item)
    })
  }

  failed(id, error) {
    return this.change((state) => {
      const item = state.items.find((entry) => entry.id === id)
      if (item) item.error = String(error?.message ?? error).slice(0, 300)
    })
  }

  acknowledge(id, throughSeq, note, extra = {}) {
    if (extra.status !== undefined && !VALID_TASK_STATUSES.has(extra.status)) {
      throw new Error(`Unsupported task status: ${extra.status}`)
    }
    return this.change((state) => {
      const item = state.items.find((entry) => entry.id === id)
      if (!item) throw new Error('Unknown work')
      const matchesPending = item.pending.some((turn) => turn.endSeq === throughSeq)
      const matchesBlocked = item.blocked?.seq !== undefined && item.blocked.seq === throughSeq
      if (!Number.isInteger(throughSeq) || (throughSeq !== item.handledSeq && !matchesPending && !matchesBlocked)) {
        throw new Error('Invalid result cursor')
      }
      item.handledSeq = throughSeq
      item.pending = item.pending.filter((turn) => turn.endSeq > throughSeq)
      if (item.blocked && (item.blocked.seq === undefined || item.blocked.seq <= throughSeq)) {
        delete item.blocked
      }
      if (note !== undefined) item.note = String(note)
      if (extra.handoffSummary !== undefined) item.handoffSummary = String(extra.handoffSummary)
      item.status = deriveTaskStatus(item, extra.status !== undefined ? { explicitStatus: extra.status } : {})
      return structuredClone(item)
    })
  }

  async context() {
    return formatWork(await this.list())
  }
}

// Network/driver checks only; the caller decides how and when to wake the main Agent.
export async function pollWork(store, targetResolver) {
  const items = (await store.list()).filter((item) => item.active)
  const useRegistry = targetResolver && typeof targetResolver.readForWork === 'function'
  await Promise.all(
    items.map(async (item) => {
      if (!useRegistry && item.driver && item.driver !== 'dsh') return
      try {
        const result = useRegistry
          ? await targetResolver.readForWork(item, { afterSeq: item.observedSeq })
          : await (await targetResolver(item.target, item)).readTurns(item.session, { afterSeq: item.observedSeq })
        await store.observe(item.id, result)
      } catch (error) {
        await store.failed(item.id, error)
      }
    }),
  )
  return (await store.list()).filter(needsAttention)
}

export function startWorkPolling({ store, resolveRemote, registry, notify, intervalMs = 10_000, onError = () => {} }) {
  let stopped = false
  let timer
  let running
  const resolver = registry ?? resolveRemote
  const tick = () => {
    if (stopped) return Promise.resolve()
    if (running) return running
    running = (async () => {
      try {
        const pending = await pollWork(store, resolver)
        if (!stopped && pending.length) await notify(pending)
      } catch (error) {
        onError(error)
      } finally {
        running = undefined
        if (!stopped) {
          timer = setTimeout(tick, intervalMs)
          timer.unref?.()
        }
      }
    })()
    return running
  }
  void tick()
  return {
    tick,
    async stop() {
      stopped = true
      clearTimeout(timer)
      await running
    },
  }
}
