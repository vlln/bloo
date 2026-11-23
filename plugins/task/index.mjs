// Cordis host plugin: provides ctx.tasks (Issue/PR-style TaskStore) decoupled from Worker execution sessions.
import { homedir } from 'node:os'
import { createHash, randomUUID } from 'node:crypto'
import { join, dirname, basename } from 'node:path'
import { existsSync, realpathSync } from 'node:fs'
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import { captureEvidence, readEvidence } from './artifacts.mjs'
import { durationBetween, retryDelay } from '../../protocol/run-safety.mjs'
import { failureKey } from '../../protocol/delivery-failure.mjs'
import { resultView } from './finished.mjs'
import {
  ISSUE_STATUS,
  workReviewFeedback,
  createTaskRecord,
  updateTaskRecord,
  normalizeArtifactRefs,
  normalizeFacts,
} from '../../protocol/task.mjs'

function workError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode })
}

function saveWorkCard(task, card, status) {
  const cards = [...(task.cards ?? []).filter((entry) => entry.id !== card.id), card]
  return { ...updateTaskRecord(task, { status }), revision: (task.revision ?? 0) + 1, cards, currentCardId: card.id }
}

function nextWorkSeq(state) {
  state.workSeq = (state.workSeq ?? 0) + 1
  return state.workSeq
}

function openRootCause(state, task, finding) {
  if (task.deliveryEscalation) return task.deliveryEscalation
  const id = `root-cause-${task.id}`
  if (!state.items.some((item) => item.id === id)) state.items.push({ ...createTaskRecord({ id, parentTaskId: task.id, ownerAgentId: task.ownerAgentId,
    sourceChannelId: task.sourceChannelId, workspaceDir: task.workspaceDir, labels: ['root-cause'],
    title: `根因调查：${task.title.slice(0, 160)}`,
    goal: `调查原任务中反复出现的问题，先解释原因并提出防复发验证，不再重复修补：${finding}` }),
  ...(task.sourceChannel ? { sourceChannel: task.sourceChannel } : {}), revision: 1 })
  return (task.deliveryEscalation = { taskId: id, finding })
}

function workDecisionView(decision) {
  if (!decision) return undefined
  const { actionId, replyStatus, at, rootCauseTaskId } = decision
  return { actionId, at, ...(replyStatus ? { replyStatus } : {}), ...(rootCauseTaskId ? { rootCauseTaskId } : {}) }
}

function workCardView({ id, taskId, kind, text, at, artifactRefs, options, decision, nativeQuestion, quality }) {
  return { id, taskId, kind, text, at, artifactRefs, options, decision: workDecisionView(decision),
    ...(quality ? { quality } : {}),
    ...(nativeQuestion?.targetOrigin ? {
      answerHint: '若 DSH 停机取消了原补问，你的答复会作为补充消息发回原 Worker 会话，不会新建 Worker。',
    } : {}) }
}

function dispatchTargetView(target) {
  try {
    const url = new URL(target)
    return ['http:', 'https:'].includes(url.protocol) ? url.origin : null
  } catch {
    return null
  }
}

function taskDiagnostics(task, work, card) {
  const dispatch = task.dispatch
  if (!dispatch) return undefined
  const baseline = work?.baseline
  const counts = baseline?.counts ?? {}
  const turns = Object.values(counts).reduce((sum, count) => sum + count, 0)
  const classifiedTurns = turns - (counts.unknown ?? 0)
  const usage = baseline?.usage
  const finishedAt = task.status === ISSUE_STATUS.DONE && card?.decision?.actionId === 'accept' ? card.decision.at
    : task.status === ISSUE_STATUS.CANCELLED ? (task.cancelledAt ?? task.updatedAt) : undefined
  return {
    runId: dispatch.runId,
    sessionId: typeof dispatch.sessionId === 'string' && /^[\w.-]{1,180}$/.test(dispatch.sessionId) ? dispatch.sessionId : null,
    target: dispatchTargetView(dispatch.target),
    dispatchRef: createHash('sha256').update(String(dispatch.requestId ?? dispatch.runId)).digest('hex').slice(0, 16),
    promptRequestId: `whale-start-${dispatch.runId}`,
    phase: dispatch.phase === 'planned' ? 'queued' : dispatch.phase,
    phaseAt: dispatch.phaseAt,
    acceptedAt: dispatch.acceptedAt,
    finishedAt,
    taskDurationMs: finishedAt ? durationBetween(task.createdAt, finishedAt) : null,
    dispatchIssue: dispatch.issue ?? dispatch.lastIssue,
    dispatchIssues: dispatch.issueCount ?? 0,
    dispatchTimeouts: dispatch.timeoutCount ?? 0,
    replyIssue: card?.decision?.issue,
    pollIssue: work?.pollIssue,
    pollFailures: work?.pollFailures ?? 0,
    pollTimeouts: work?.pollTimeouts ?? 0,
    lastCheckedAt: work?.lastCheckedAt,
    lastObservation: work?.lastObservation,
    running: work?.running === true,
    lastTurn: baseline?.lastTurn,
    turns, counts,
    successRate: classifiedTurns ? (counts.success ?? 0) / classifiedTurns : null,
    meanTurnDurationMs: baseline?.durationSamples ? Math.round(baseline.durationTotalMs / baseline.durationSamples) : null,
    usage: usage?.meteredSteps ? {
      status: usage.meteredSteps === usage.steps ? 'available' : 'partial',
      ...usage,
    } : { status: 'unavailable', ...(usage ? { steps: usage.steps } : {}) },
  }
}

function sameChannelOwner(source, owner) {
  return source?.id === owner.id && source.appId === owner.appId && source.tenantKey === owner.tenantKey
    && source.openId === owner.openId
}

function currentPromise(task) {
  return task?.promises?.at(-1)
}

function openPromiseEntries(state) {
  return [...state.items.flatMap(task => {
    const promise = currentPromise(task)
    return promise ? [{ ...promise, taskId: task.id }] : []
  }), ...(state.reminders ?? [])].filter(promise => promise.status === 'open' && !promise.wakeAcceptedAt)
}

function deliveryForPromise(task, promise) {
  if (promise?.status !== 'open' || task.status === ISSUE_STATUS.CANCELLED) return null
  const card = task.cards?.find(({ id }) => id === task.currentCardId)
  if (card?.kind !== 'delivery' || card.id !== promise.pendingDeliveryId || card.runId !== task.dispatch?.runId
    || card.decision?.actionId === 'request_changes') return null
  return card
}

function promiseDueAt(value) {
  const date = Date.parse(value)
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)$/.test(value)
    || !Number.isFinite(date)) throw workError(400, 'Promise deadline must include a timezone')
  return new Date(date).toISOString()
}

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

export function defaultDataHome(config = {}) {
  if (config?.dataDir) return canonicalPath(config.dataDir)
  if (process.env.WHALE_HOME) return canonicalPath(process.env.WHALE_HOME)
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
  const legacy = join(dshHome, 'whale-girl')
  return canonicalPath(existsSync(legacy) ? legacy : join(homedir(), 'WhaleGirl', 'home'))
}

export class TaskStore {
  constructor(home) {
    this.home = home
    this.path = join(home, 'tasks', 'index.json')
    this.tail = Promise.resolve()
    this.promiseListeners = new Set()
  }

  async read() {
    let raw
    try {
      raw = await readFile(this.path, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return { version: 1, items: [] }
      throw error
    }
    const parsed = JSON.parse(raw)
    return {
      version: Number(parsed?.version || 1),
      items: Array.isArray(parsed?.items) ? parsed.items : [],
      workSeq: Number(parsed?.workSeq || 0),
      ...(Array.isArray(parsed?.reminders) ? { reminders: parsed.reminders } : {}),
      ...(parsed?.promiseWake ? { promiseWake: parsed.promiseWake } : {}),
      ...(parsed?.promiseWakeNotBefore ? { promiseWakeNotBefore: parsed.promiseWakeNotBefore } : {}),
    }
  }

  change(fn) {
    const run = this.tail.then(async () => {
      const state = await this.read()
      const result = await fn(state)
      await mkdir(dirname(this.path), { recursive: true })
      const temp = `${this.path}.tmp.${process.pid}.${Date.now()}`
      await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
      await rename(temp, this.path)
      return result
    })
    this.tail = run.catch(() => {})
    return run
  }

  async list(filter = {}) {
    await this.tail
    const { items } = await this.read()
    return items.filter((item) => {
      if (filter.ownerAgentId && item.ownerAgentId !== filter.ownerAgentId) return false
      if (filter.status && item.status !== filter.status) return false
      if (filter.workspaceDir && item.workspaceDir !== filter.workspaceDir) return false
      if (filter.openOnly && (item.status === ISSUE_STATUS.DONE || item.status === ISSUE_STATUS.CANCELLED)) return false
      return true
    })
  }

  onPromiseChange(listener) {
    this.promiseListeners.add(listener)
    return () => this.promiseListeners.delete(listener)
  }

  async listReminders() { return structuredClone((await this.read()).reminders ?? []) }

  markReminderReply(batchId, replyId) {
    return this.changePromise(state => {
      let changed = 0
      for (const promise of state.reminders ?? []) if (promise.status === 'open' && promise.wakeRequestId === batchId) {
        Object.assign(promise, { status: 'delivered', replyId, closedAt: new Date().toISOString() })
        changed++
      }
      return changed
    })
  }

  async changePromise(fn) {
    const value = await this.change(fn)
    if (value) for (const listener of this.promiseListeners) listener()
    return value
  }

  setPromise({ taskId, dueAt, outcome, messageRef, requestId, replaces } = {}) {
    if (taskId !== undefined && (typeof taskId !== 'string' || !taskId.trim())) throw workError(400, 'Invalid Task ID')
    const deadline = promiseDueAt(dueAt)
    const body = typeof outcome === 'string' ? outcome.trim() : ''
    const reference = typeof messageRef === 'string' ? messageRef.trim() : ''
    if (!body || body.length > 2000 || !reference || reference.length > 1000 || !requestId) {
      throw workError(400, 'Promise needs an outcome and a reference to the promised message')
    }
    return this.changePromise((state) => {
      const task = taskId ? state.items.find(({ id }) => id === taskId) : { promises: state.reminders ??= [] }
      if (!task) throw workError(404, 'Task not found')
      const previous = taskId ? currentPromise(task) : task.promises.find(promise => promise.id === replaces)
      const replay = task.promises?.find((promise) => promise.requestId === requestId)
      if (replay) return structuredClone(replay)
      if (taskId && (!task.dispatch || [ISSUE_STATUS.DONE, ISSUE_STATUS.CANCELLED].includes(task.status))) {
        throw workError(409, 'A promise requires a durable Task that is still open')
      }
      if (previous?.status === 'open' ? previous.id !== replaces : replaces !== undefined) {
        throw workError(409, 'Replace the current open promise by its ID')
      }
      if (previous?.status === 'open' && previous.outcome !== body) {
        throw workError(409, 'A new outcome requires withdrawing the previous promise')
      }
      const now = new Date().toISOString()
      const pendingDeliveryId = previous?.status === 'open' ? previous.pendingDeliveryId : undefined
      if (previous?.status === 'open') Object.assign(previous, { status: 'superseded', closedAt: now })
      const promise = { id: randomUUID(), requestId, outcome: body, messageRef: reference, dueAt: deadline,
        surface: 'web', status: 'open', createdAt: now, ...(replaces ? { replaces } : {}),
        ...(pendingDeliveryId ? { pendingDeliveryId } : {}) }
      if (taskId) task.promises = [...(task.promises ?? []), promise]
      else state.reminders.push(promise)
      return structuredClone(promise)
    })
  }

  withdrawPromise({ taskId, promiseId, reason } = {}) {
    const note = typeof reason === 'string' ? reason.trim() : ''
    if (!note || note.length > 2000) throw workError(400, 'A withdrawal needs a reason')
    return this.changePromise((state) => {
      const task = state.items.find(({ id }) => id === taskId)
      const promise = taskId ? currentPromise(task) : state.reminders?.find(promise => promise.id === promiseId)
      if (!promise || promise.id !== promiseId || !['open', 'withdrawn'].includes(promise.status)) {
        throw workError(409, 'Promise is no longer open')
      }
      if (promise.status === 'open') {
        Object.assign(promise, { status: 'withdrawn', closedAt: new Date().toISOString(), reason: note })
      }
      return structuredClone(promise)
    })
  }

  receiveDeliveries(receipts) {
    if (!Array.isArray(receipts) || !receipts.length || receipts.length > 100
      || receipts.some((receipt) => typeof receipt?.taskId !== 'string' || typeof receipt?.cardId !== 'string')) {
      throw workError(400, 'Invalid delivery receipts')
    }
    return this.changePromise((state) => {
      let fulfilled = 0
      const tasks = new Map(state.items.map((task) => [task.id, task]))
      for (const { taskId, cardId } of receipts) {
        const task = tasks.get(taskId)
        const promise = currentPromise(task)
        const card = deliveryForPromise(task, promise)
        if (!card || card.id !== cardId) continue
        Object.assign(promise, { status: 'delivered', closedAt: new Date().toISOString(), deliveryId: card.id })
        fulfilled++
      }
      return fulfilled
    })
  }

  async nextPromiseWakeAt() {
    await this.tail
    const state = await this.read()
    if (state.promiseWake) return 0
    const times = openPromiseEntries(state)
      .map((promise) => Date.parse(promise.dueAt))
    return times.length ? Math.max(Math.min(...times), state.promiseWakeNotBefore ?? 0) : null
  }

  beginPromiseWake(now) {
    return this.change((state) => {
      const open = new Map(openPromiseEntries(state).map(promise => [promise.id, {
        ...(promise.taskId ? { taskId: promise.taskId } : {}), promiseId: promise.id, dueAt: promise.dueAt, outcome: promise.outcome,
      }]))
      if (state.promiseWake && state.promiseWake.entries.some((entry) => open.has(entry.promiseId))) {
        return structuredClone(state.promiseWake)
      }
      delete state.promiseWake
      if (now < (state.promiseWakeNotBefore ?? 0)) return null
      const entries = Array.from(open.values()).filter((entry) => Date.parse(entry.dueAt) <= now)
        .sort((a, b) => a.dueAt.localeCompare(b.dueAt))
      if (!entries.length) return null
      const batch = { id: `whale-promise-${randomUUID()}`, dueThrough: new Date(now).toISOString(), entries }
      state.promiseWake = batch
      return structuredClone(batch)
    })
  }

  finishPromiseWake(batchId, now, cooldownMs) {
    return this.change((state) => {
      if (state.promiseWake?.id !== batchId) return
      const tasks = new Map(state.items.map((task) => [task.id, task]))
      for (const { taskId, promiseId } of state.promiseWake.entries) {
        const promise = (taskId ? tasks.get(taskId)?.promises : state.reminders)?.find(({ id }) => id === promiseId)
        if (promise) Object.assign(promise, { wakeAcceptedAt: new Date(now).toISOString(), wakeRequestId: batchId })
      }
      delete state.promiseWake
      state.promiseWakeNotBefore = now + cooldownMs
    })
  }

  async get(id) {
    const items = await this.list()
    return items.find((item) => item.id === id) ?? null
  }

  create(input = {}) {
    const record = createTaskRecord(input)
    return this.change((state) => {
      const existing = state.items.find((entry) => entry.id === record.id)
      if (existing) {
        throw new Error(`Task already exists: ${record.id}`)
      }
      state.items.push(record)
      return structuredClone(record)
    })
  }

  update(id, patch = {}) {
    return this.change((state) => {
      const idx = state.items.findIndex((entry) => entry.id === id)
      if (idx < 0) throw new Error(`Unknown task: ${id}`)
      const current = state.items[idx]
      if (patch.expectedRevision !== undefined && patch.expectedRevision !== (current.revision ?? 0)) {
        throw new Error('Task revision changed')
      }
      if (current.dispatch && patch.status !== undefined && patch.status !== current.status
        && (current.currentCardId || [ISSUE_STATUS.IN_REVIEW, ISSUE_STATUS.DONE].includes(patch.status))
        && patch.status !== ISSUE_STATUS.CANCELLED) {
        throw new Error('Use the versioned work card to change review status')
      }
      const next = updateTaskRecord(current, patch)
      if (next.status === ISSUE_STATUS.CANCELLED && current.status !== ISSUE_STATUS.CANCELLED) {
        next.cancelledAt = next.updatedAt
      }
      next.revision = (current.revision ?? 0) + 1
      state.items[idx] = next
      return structuredClone(next)
    })
  }

  publishWorkCard({ taskId, runId, sourceId, kind, expectedRevision, text, options, nativeQuestion } = {}) {
    const body = typeof text === 'string' ? text.trim() : ''
    const choices = normalizeFacts(options)
    if (!body || body.length > 16_000 || !sourceId || kind !== 'question'
      || choices.length > 4 || choices.some((choice) => choice.length > 240)) {
      throw workError(400, 'Invalid work card')
    }
    return this.change((state) => {
      const idx = state.items.findIndex((item) => item.id === taskId)
      const task = state.items[idx]
      if (!task || task.dispatch?.runId !== runId || task.dispatch.phase !== 'indexed') {
        throw workError(404, 'Task run not found')
      }
      const prior = task.cards?.find((card) => card.sourceId === sourceId && card.kind === kind)
      if (prior) return structuredClone(prior)
      const current = task.cards?.find((card) => card.id === task.currentCardId)
      if (task.status !== ISSUE_STATUS.IN_PROGRESS || (task.revision ?? 0) !== expectedRevision
        || current?.decision?.replyStatus === 'pending') {
        throw workError(409, 'Task revision, run result, or review status changed')
      }
      const card = {
        id: randomUUID(), taskId, runId, kind, sourceId, text: body, at: new Date().toISOString(),
        seq: nextWorkSeq(state), options: choices,
        ...(nativeQuestion ? { nativeQuestion } : {}),
      }
      state.items[idx] = saveWorkCard(task, card, ISSUE_STATUS.BLOCKED)
      return structuredClone(card)
    })
  }

  stageDelivery({ taskId, runId, sourceId, expectedRevision, endSeq, text, artifactRefs, promiseId, verification, followups, ui }) {
    const body = typeof text === 'string' ? text.trim() : ''
    const refs = normalizeArtifactRefs(artifactRefs)
    if (!body || body.length > 16_000 || !sourceId || refs.length > 8 || !Number.isSafeInteger(endSeq) || endSeq < 1) {
      throw workError(400, 'Invalid delivery candidate')
    }
    return this.change(async (state) => {
      const task = state.items.find(({ id }) => id === taskId)
      if (task?.dispatch?.runId !== runId || task.dispatch.phase !== 'indexed') throw workError(404, 'Task run not found')
      const prior = task.cards?.find((card) => card.kind === 'delivery' && card.sourceId === sourceId)
      if (prior?.decision?.actionId === 'request_changes') {
        throw workError(409, 'This delivery was rejected. Use work_read to read a new completed Worker revision, then deliver again even if its content is unchanged.')
      }
      if (prior) return { status: 'published', card: structuredClone(prior) }
      const gate = task.deliveryGate
      if (gate?.sourceId === sourceId) return { status: gate.phase === 'review' ? 'checking' : 'revising' }
      const current = task.cards?.find(({ id }) => id === task.currentCardId)
      if (task.status !== ISSUE_STATUS.IN_PROGRESS || task.revision !== expectedRevision || task.deliveryEscalation
        || current?.decision?.replyStatus === 'pending'
        || task.cards?.some((card) => card.kind === 'delivery' && card.endSeq >= endSeq)
        || (gate && gate.endSeq >= endSeq)) {
        throw workError(409, 'Task revision, run result, or review status changed')
      }
      if (promiseId !== undefined && (currentPromise(task)?.id !== promiseId || currentPromise(task)?.status !== 'open')) {
        throw workError(409, 'Delivery must reference the current open promise')
      }
      task.deliveryGate = {
        taskId, runId, sourceId, endSeq, text: body, phase: 'review',
        round: gate?.round ?? 0,
        artifactRefs: await captureEvidence(this.home, refs, { documents: true }),
        ...(verification ? { verification } : {}),
        ...(ui ? { ui } : {}),
        ...(followups?.length ? { followups } : {}),
        ...((promiseId ?? gate?.promiseId) ? { promiseId: promiseId ?? gate.promiseId } : {}),
      }
      task.revision++
      return { status: 'checking' }
    })
  }

  recordReviewInput(taskId, input) {
    return this.change((state) => {
      const task = state.items.find(({ id }) => id === taskId)
      if (!task || task.reviewInputs?.some(({ key }) => key === input.key)) return
      const inputs = [...(task.reviewInputs ?? []), input]
      task.reviewInputs = inputs.slice(-30)
      if (inputs.length > 30) task.reviewInputsTruncated = true
      task.revision++
    })
  }

  advanceDeliveryGate(snapshot, patch, { failureHistory, scope } = {}) {
    return this.change((state) => {
      const task = state.items.find(({ id }) => id === snapshot.id)
      if (!this.#currentDeliveryGate(task, snapshot)) return false
      Object.assign(task.deliveryGate, patch)
      if (failureHistory) task.failureHistory = failureHistory
      if (scope && scope !== 'none') task.deliveryUIScope = scope
      task.revision++
      return true
    })
  }

  #currentDeliveryGate(task, snapshot) {
    return task?.revision === snapshot.revision && task.status === ISSUE_STATUS.IN_PROGRESS
      && task.dispatch?.runId === snapshot.deliveryGate.runId && task.deliveryGate?.sourceId === snapshot.deliveryGate.sourceId
      && !task.cards?.some((card) => card.id === task.currentCardId && card.decision?.replyStatus === 'pending')
  }

  finishDeliveryGate(snapshot, quality, { failureHistory, repeated, scope } = {}) {
    return this.change((state) => {
      const index = state.items.findIndex(({ id }) => id === snapshot.id)
      const task = state.items[index]
      if (!this.#currentDeliveryGate(task, snapshot)) return
      if (failureHistory) task.failureHistory = failureHistory
      if (scope && scope !== 'none') task.deliveryUIScope = scope
      if (repeated) {
        const root = openRootCause(state, task, repeated)
        quality = { ...quality, rootCauseTaskId: root.taskId,
          findings: [...quality.findings, `同一问题第二次出现，停止重试并创建根因任务 ${root.taskId}：${root.finding}`] }
      }
      const { taskId, runId, sourceId, endSeq, text, artifactRefs, promiseId } = task.deliveryGate
      const promise = currentPromise(task)
      const fulfills = quality.status === 'passed' && promiseId && promise?.id === promiseId && promise.status === 'open'
      const caveat = quality.status === 'unresolved'
        ? ['交付尚有未解决项（以下交付说明未获完整核实）：', ...quality.findings.map((finding) => `• ${finding}`)].join('\n')
        : ''
      const card = {
        id: randomUUID(), taskId, runId, sourceId, endSeq, kind: 'delivery', quality, artifactRefs,
        text: [caveat, quality.verification, text].filter(Boolean).join('\n\n'),
        at: new Date().toISOString(), seq: nextWorkSeq(state),
        ...(fulfills ? { promiseId } : {}),
      }
      if (fulfills) promise.pendingDeliveryId = card.id
      const next = saveWorkCard(task, card, ISSUE_STATUS.IN_REVIEW)
      delete next.deliveryGate
      state.items[index] = next
      return structuredClone(card)
    })
  }

  async readWorkEvidence(taskId, cardId, index) {
    const task = await this.get(taskId)
    const card = task?.cards?.find(({ id, kind }) => id === cardId && kind === 'delivery')
    const snapshot = card?.artifactRefs?.[index]?.evidenceSnapshot
    return snapshot ? readEvidence(this.home, snapshot.digest) : undefined
  }

  readDeliverySnapshot(digest) {
    return readEvidence(this.home, digest)
  }

  actOnWorkCard({ taskId, cardId, actionId, comment } = {}, channel, { reportReplay = false } = {}) {
    const note = typeof comment === 'string' ? comment.trim() : ''
    if (!taskId || !cardId || typeof actionId !== 'string' || note.length > 16_000) throw workError(400, 'Invalid work action')
    return this.change((state) => {
      const idx = state.items.findIndex((item) => item.id === taskId)
      const task = state.items[idx]
      if (!task) throw workError(404, 'Task not found')
      if (channel && (!sameChannelOwner(task.sourceChannel, channel)
        || task.sourceChannel.chatId !== channel.chatId)) throw workError(404, 'Task not found')
      const card = task.cards?.find((entry) => entry.id === cardId)
      if (!card || task.currentCardId !== cardId || task.dispatch?.runId !== card.runId
        || task.dispatch.phase !== 'indexed' || task.status === ISSUE_STATUS.CANCELLED) {
        throw workError(409, 'This work card is no longer current')
      }
      const selected = card.kind === 'question' && card.options?.find((_, index) => actionId === `opt-${index + 1}`)
      const valid = card.kind === 'delivery'
        ? actionId === 'accept' || (actionId === 'request_changes' && note)
        : (actionId === 'answer' && note) || selected
      if (!valid) throw workError(400, 'Invalid work action')
      const answer = selected ? [selected, note].filter(Boolean).join('：') : note
      if (card.decision) {
        if (card.decision.actionId === actionId && card.decision.text === answer) {
          return { ...workDecisionView(card.decision), ...(reportReplay && { replayed: true }) }
        }
        throw workError(409, 'This work card has already been decided')
      }
      const accept = actionId === 'accept'
      const repeated = actionId === 'request_changes' && (task.cards ?? []).some((previous) =>
        previous.decision?.actionId === 'request_changes'
        && failureKey('user', previous.decision.text) === failureKey('user', answer))
      const root = !accept && (task.deliveryEscalation || (repeated && openRootCause(state, task, answer.slice(0, 450))))
      const decision = {
        actionId, text: answer, at: new Date().toISOString(),
        ...(root ? { rootCauseTaskId: root.taskId } : {}),
        ...(card.nativeQuestion ? { nativeAnswer: { id: card.nativeQuestion.questionId, selected: selected ? [selected] : [],
          ...(note ? { custom: note } : {}) } } : {}),
        ...(accept || root ? {} : { replyStatus: 'pending', requestId: `whale-card-${card.id}` }),
      }
      state.items[idx] = saveWorkCard(task, { ...card, decision, seq: nextWorkSeq(state),
        ...(root && !card.quality?.rootCauseTaskId ? {
          quality: { ...card.quality, status: 'unresolved', rootCauseTaskId: root.taskId,
            findings: [...(card.quality?.findings ?? []), `同一问题第二次被退回，停止重试并创建根因任务 ${root.taskId}。`] },
          text: `同一问题第二次被退回，停止重试并创建根因任务 ${root.taskId}。\n\n${card.text}`,
        } : {}) }, accept ? ISSUE_STATUS.DONE : root ? ISSUE_STATUS.BLOCKED : ISSUE_STATUS.IN_PROGRESS)
      return workDecisionView(decision)
    }).then(async (decision) => {
      if (actionId === 'request_changes' && !decision.rootCauseTaskId && this.memory?.facts) {
        const ref = `request_changes:${taskId}:${cardId}`
        if (!this.memory.facts.records().some((entry) => entry.sources?.some((source) => source.ref === ref))) {
          await this.memory.facts.change({ op: 'create', text: `交付需改进：${note}`, kind: 'rule', scope: 'global' },
            { kind: 'agent_inferred', taskId, ref })
        }
      }
      return decision
    })
  }

  async pendingWorkReplies() {
    const tasks = await this.list({ openOnly: true })
    return tasks.flatMap((task) => (task.cards ?? []).filter((card) =>
      card.id === task.currentCardId && card.decision?.replyStatus === 'pending'))
  }

  recordWorkReplyIssue(card, code) {
    return this.change((state) => {
      const item = state.items.find(({ id }) => id === card.taskId)
      const current = item?.cards?.find(({ id }) => id === item.currentCardId)
      const decision = current?.decision
      if (item?.status === ISSUE_STATUS.CANCELLED || current?.id !== card.id
        || decision?.requestId !== card.decision.requestId || decision.replyStatus !== 'pending') return
      const attempts = (decision.issue?.attempts ?? 0) + 1
      const now = Date.now()
      decision.issue = { code, attempts, at: new Date(now).toISOString(),
        ...(attempts > 1 ? { retryAt: now + retryDelay(attempts - 1) } : {}) }
    })
  }

  markWorkReplySent(card) {
    return this.change((state) => {
      const idx = state.items.findIndex((item) => item.id === card.taskId)
      const task = state.items[idx]
      const current = task?.cards?.find((entry) => entry.id === card.id)
      if (task?.currentCardId !== card.id || current?.decision?.requestId !== card.decision.requestId
        || current.decision.replyStatus !== 'pending') return
      const decision = { ...current.decision, replyStatus: 'sent' }
      if (decision.issue) {
        const { retryAt: _retryAt, ...issue } = decision.issue
        decision.issue = issue
      }
      state.items[idx] = saveWorkCard(task, { ...current, decision, seq: nextWorkSeq(state) }, task.status)
    })
  }

  async readWork(after = 0, works = []) {
    const items = await this.list()
    const reviews = items.map((task) => {
      const deliveries = (task.cards ?? []).filter((card) => card.kind === 'delivery')
      const decided = deliveries.filter((card) => ['accept', 'request_changes'].includes(card.decision?.actionId))
      const accepted = decided.filter((card) => card.decision.actionId === 'accept').length
      const firstPassAccepted = decided[0]?.decision.actionId === 'accept' ? 1 : 0
      const interruptions = (task.cards ?? []).filter((card) => card.kind === 'question' && !card.nativeQuestion).length
      return { accepted, decided: decided.length, firstPassAccepted, reviewedTasks: decided.length ? 1 : 0, interruptions }
    })
    const totals = reviews.reduce((sum, review) => Object.fromEntries(Object.keys(review).map((key) =>
      [key, (sum[key] ?? 0) + review[key]])), { accepted: 0, decided: 0, firstPassAccepted: 0, reviewedTasks: 0, interruptions: 0 })
    const byRun = new Map(works.map((work) => [work.id, work]))
    const events = items.flatMap((task) => (task.cards ?? []).filter((card) => card.seq > after))
      .sort((a, b) => a.seq - b.seq).slice(0, 100)
    return {
      reviewMetrics: {
        ...totals,
        acceptanceRate: totals.decided ? totals.accepted / totals.decided : null,
        firstPassAcceptanceRate: totals.reviewedTasks ? totals.firstPassAccepted / totals.reviewedTasks : null,
        interruptionsPerTask: items.length ? totals.interruptions / items.length : null,
      },
      after: events.at(-1)?.seq ?? after,
      events: events.map(workCardView),
      reminders: await this.listReminders(),
      tasks: items.map((task) => {
        const card = task.cards?.find((entry) => entry.id === task.currentCardId)
        const promise = currentPromise(task)
        const work = byRun.get(task.dispatch?.runId)
        return {
          id: task.id, title: task.title, status: task.status, updatedAt: task.updatedAt,
          diagnostics: taskDiagnostics(task, work?.taskId === task.id ? work : undefined, card),
          handoffSummary: card?.kind === 'delivery' ? card.text : task.handoffSummary,
          ...resultView(task, card, task.status === ISSUE_STATUS.DONE),
          artifactRefs: card?.kind === 'delivery' ? card.artifactRefs : task.artifactRefs,
          ...(card ? { currentCard: { id: card.id, kind: card.kind, decision: workDecisionView(card.decision) } } : {}),
          ...(task.status === ISSUE_STATUS.BLOCKED && card?.kind === 'question' ? { waitingReason: card.text } : {}),
          ...(promise ? { promise: { dueAt: promise.dueAt, status: promise.status, overdue: Boolean(promise.wakeAcceptedAt) } } : {}),
          ...(deliveryForPromise(task, promise) ? { deliveryReceipt: card.id } : {}),
        }
      }),
    }
  }

  async readChannelWork(owner) {
    const tasks = (await this.list()).filter((task) => sameChannelOwner(task.sourceChannel, owner)
      && task.status !== ISSUE_STATUS.CANCELLED)
    return tasks.flatMap((task) => {
      const card = task.cards?.find(({ id }) => id === task.currentCardId)
      if (!card) return []
      return [{ ...workCardView(card), sourceChannel: task.sourceChannel, deliveryReceipt: Boolean(
        deliveryForPromise(task, currentPromise(task)),
      ), ...(card.kind === 'delivery' && { deliveryVersion: card.endSeq }) }]
    })
  }

  async findDispatch(taskId, requestId) {
    const items = await this.list()
    const task = items.find((item) => item.id === taskId)
    const requested = requestId && items.find((item) => item.dispatch?.requestId === requestId)
    if (requested && taskId && requested.id !== taskId) throw new Error('Dispatch request already belongs to another task')
    return requested || (task?.dispatch ? task : null)
  }

  prepareDispatch({ taskId, requestId, goal, text, facts, cwd, target, requiredCapabilities, sourceChannel, reviewRequest }) {
    return this.change((state) => {
      const requested = requestId && state.items.find((item) => item.dispatch?.requestId === requestId)
      if (requested && taskId && requested.id !== taskId) throw new Error('Dispatch request already belongs to another task')
      const current = requested || (taskId && state.items.find((item) => item.id === taskId))
      if (taskId && !current) throw new Error(`Unknown task: ${taskId}`)
      if (current?.dispatch) return structuredClone(current)
      if (current && (current.status !== ISSUE_STATUS.OPEN || current.runIds.length)) {
        throw new Error('Task already has work or is not open; continue the existing run')
      }
      const task = current ?? createTaskRecord({ goal, workspaceDir: cwd, facts, requiredCapabilities })
      const runId = randomUUID()
      const next = {
        ...updateTaskRecord(task, { runIds: [runId] }),
        ...(!current && sourceChannel ? { sourceChannelId: sourceChannel.id, sourceChannel } : {}),
        reviewRequest: reviewRequest ?? { text },
        revision: (task.revision ?? 0) + 1,
        dispatch: {
          phase: 'planned',
          phaseAt: new Date().toISOString(),
          runId,
          requestId: requestId || runId,
          promptRequestId: `whale-start-${runId}`,
          sessionId: `whale-work-${runId}`,
          goal,
          text,
          facts,
          target,
          ...(cwd ? { cwd } : {}),
        },
      }
      if (current) state.items[state.items.indexOf(current)] = next
      else state.items.push(next)
      return structuredClone(next)
    })
  }

  advanceDispatch(task, phase, { sessionId = task.dispatch.sessionId, memory, maxConcurrent = Infinity } = {}) {
    const transitions = { planned: 'reserved', reserved: 'creating', creating: 'created', created: 'sending', sending: 'accepted', accepted: 'indexed' }
    if (transitions[task.dispatch.phase] !== phase) throw new Error('Invalid dispatch transition')
    return this.change((state) => {
      const idx = state.items.findIndex((item) => item.id === task.id)
      const current = state.items[idx]
      if (current?.revision !== task.revision || current?.dispatch?.runId !== task.dispatch.runId
        || current.dispatch.phase !== task.dispatch.phase || current.status === ISSUE_STATUS.CANCELLED) {
        throw new Error('Dispatch state changed')
      }
      if (phase === 'reserved') {
        const open = state.items.filter((item) => item.dispatch
          && ![ISSUE_STATUS.DONE, ISSUE_STATUS.CANCELLED].includes(item.status))
        const reserved = open.filter((item) => item.dispatch.phase !== 'planned' && item.status !== ISSUE_STATUS.IN_REVIEW && !item.deliveryEscalation).length
        const position = open.filter((item) => item.dispatch.phase === 'planned').indexOf(current)
        if (reserved + position >= maxConcurrent) return null
      }
      if (phase === 'created' && state.items.some((item) => item !== current
        && item.dispatch?.target === current.dispatch.target && item.dispatch.sessionId === sessionId)) {
        throw new Error('DSH Session belongs to another task')
      }
      const status = phase === 'accepted' && current.status === ISSUE_STATUS.OPEN ? ISSUE_STATUS.IN_PROGRESS : current.status
      const dispatch = { ...current.dispatch, phase, sessionId }
      delete dispatch.issue
      dispatch.phaseAt = new Date().toISOString()
      if (phase === 'accepted') dispatch.acceptedAt = new Date().toISOString()
      if (memory) {
        dispatch.memorySeq = memory.seq
        dispatch.memoryFacts = memory.facts
      }
      if (phase === 'indexed') {
        delete dispatch.text
        delete dispatch.facts
        delete dispatch.memoryFacts
      }
      const next = { ...updateTaskRecord(current, { status }), revision: current.revision + 1, dispatch }
      state.items[idx] = next
      return structuredClone(next)
    })
  }

  recordDispatchIssue(task, code, { reconcile = false, now = Date.now() } = {}) {
    return this.change((state) => {
      const item = state.items.find(({ id }) => id === task.id)
      const dispatch = item?.dispatch
      if (!dispatch || dispatch.runId !== task.dispatch.runId || dispatch.phase !== task.dispatch.phase
        || [ISSUE_STATUS.DONE, ISSUE_STATUS.CANCELLED].includes(item.status)) return
      const attempts = (dispatch.issue?.attempts ?? 0) + 1
      const lastIssue = { code, phase: dispatch.phase, at: new Date(now).toISOString() }
      dispatch.lastIssue = lastIssue
      dispatch.issueCount = (dispatch.issueCount ?? 0) + 1
      if (code === 'timeout') dispatch.timeoutCount = (dispatch.timeoutCount ?? 0) + 1
      dispatch.issue = { ...lastIssue, attempts, ...(reconcile ? { retryAt: now + retryDelay(attempts - 1) } : {}) }
    })
  }

  linkRun(taskId, runId) {
    if (!taskId || !runId) throw new TypeError('linkRun requires taskId and runId')
    return this.change((state) => {
      const idx = state.items.findIndex((entry) => entry.id === taskId)
      if (idx < 0) throw new Error(`Unknown task: ${taskId}`)
      const current = state.items[idx]
      const runIds = normalizeFacts([...(current.runIds || []), String(runId)])
      const nextStatus = current.status === ISSUE_STATUS.OPEN ? ISSUE_STATUS.IN_PROGRESS : current.status
      const next = updateTaskRecord(current, { runIds, status: nextStatus })
      next.revision = (current.revision ?? 0) + 1
      state.items[idx] = next
      return structuredClone(next)
    })
  }

  addComment(taskId, { author = 'whale', body = '' } = {}) {
    const text = String(body ?? '').trim()
    if (!text) throw new Error('Comment body cannot be empty')
    return this.change((state) => {
      const idx = state.items.findIndex((entry) => entry.id === taskId)
      if (idx < 0) throw new Error(`Unknown task: ${taskId}`)
      const current = state.items[idx]
      const comments = [
        ...(Array.isArray(current.comments) ? current.comments : []),
        {
          id: `c_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          author: String(author || 'whale'),
          body: text,
          at: new Date().toISOString(),
        },
      ]
      const next = updateTaskRecord(current, { comments })
      next.revision = (current.revision ?? 0) + 1
      state.items[idx] = next
      return structuredClone(next)
    })
  }

  async formatSnapshot(filter = { openOnly: true }) {
    const items = await this.list(filter)
    const reminders = (await this.listReminders()).filter(promise => promise.status === 'open')
    const lines = items
      .map((item) =>
        JSON.stringify({
          task: item.id,
          title: item.title,
          status: item.status,
          ownerAgentId: item.ownerAgentId,
          ...(item.workspaceDir ? { workspaceDir: item.workspaceDir } : {}),
          ...(item.todos?.length ? { todos: item.todos } : {}),
          ...(item.handoffSummary ? { handoffSummary: item.handoffSummary } : {}),
          ...(item.artifactRefs?.length ? { artifactRefs: item.artifactRefs } : {}),
          ...(item.runIds?.length ? { runIds: item.runIds } : {}),
          ...(item.deliveryGate ? { deliveryQuality: item.deliveryGate.phase === 'review' ? 'checking' : 'revising' } : {}),
          ...(workReviewFeedback(item) ? { reviewFeedback: workReviewFeedback(item) } : {}),
          ...(currentPromise(item)?.status === 'open' ? { promise: currentPromise(item) } : {}),
        }),
      )
    return [...lines, ...reminders.map(reminder => JSON.stringify({ reminder }))].join('\n') || '（当前没有进行中的 Task/Issue）'
  }
}

const stores = new Map()
export function taskStoreFor(home) {
  let store = stores.get(home)
  if (!store) {
    store = new TaskStore(home)
    stores.set(home, store)
  }
  return store
}

export const name = 'whale-task'

export function apply(ctx, config = {}) {
  const home = defaultDataHome(config)
  const store = taskStoreFor(home)
  if (typeof ctx.inject === 'function') ctx.inject(['memory'], (scoped) => {
    store.memory = scoped.memory
    return () => { store.memory = null }
  })
  else if (ctx.memory) store.memory = ctx.memory
  if (typeof ctx?.provide === 'function') {
    ctx.provide('tasks', store)
  }
  return store
}
