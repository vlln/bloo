// Zero-dependency Task state machine, WorkerDriver SPI validation, and snapshot helpers.

export const TASK_STATUS = Object.freeze({
  PENDING: 'pending',
  DISPATCHED: 'dispatched',
  RUNNING: 'running',
  WAITING_INPUT: 'waiting_input',
  DELIVERED: 'delivered',
  ACCEPTED: 'accepted',
  REJECTED: 'rejected',
  INTERRUPTED: 'interrupted',
})

export const VALID_TASK_STATUSES = new Set(Object.values(TASK_STATUS))

/** Polls an open, idle turn must stay unchanged before it counts as interrupted. */
export const STALL_POLLS = 3

/** Deduplicate and normalize an array of non-empty fact strings. */
export function normalizeFacts(input) {
  const list = Array.isArray(input) ? input : typeof input === 'string' ? [input] : []
  const seen = new Set()
  const out = []
  for (const raw of list) {
    const text = String(raw ?? '').trim()
    if (!text || seen.has(text)) continue
    seen.add(text)
    out.push(text)
  }
  return out
}

/** Merge incremental facts into existing facts without losing order or creating duplicates. */
export function mergeFacts(existing = [], delta = []) {
  return normalizeFacts([...(Array.isArray(existing) ? existing : []), ...(Array.isArray(delta) ? delta : [delta])])
}

/** Deduplicate artifact file paths or URIs. */
export function mergeArtifacts(existing = [], added = []) {
  return normalizeFacts([...(Array.isArray(existing) ? existing : []), ...(Array.isArray(added) ? added : [added])])
}

/** Normalize structured task todo items `{ id, text, done }`. */
export function normalizeTodos(input) {
  const list = Array.isArray(input) ? input : []
  const seen = new Set()
  const out = []
  for (let i = 0; i < list.length; i += 1) {
    const raw = list[i]
    const text = typeof raw === 'string' ? raw.trim() : String(raw?.text ?? raw?.title ?? '').trim()
    if (!text) continue
    const id = typeof raw === 'object' && raw?.id ? String(raw.id).trim() : `todo-${i + 1}`
    const dedupKey = `${id}::${text}`
    if (seen.has(dedupKey)) continue
    seen.add(dedupKey)
    out.push({
      id,
      text,
      done: Boolean(typeof raw === 'object' && raw?.done),
    })
  }
  return out
}

/** Normalize structured artifact/version references `{ path, version?, label? }`. */
export function normalizeArtifactRefs(input) {
  const list = Array.isArray(input) ? input : []
  const seen = new Set()
  const out = []
  for (const raw of list) {
    const path = typeof raw === 'string' ? raw.trim() : String(raw?.path ?? raw?.uri ?? '').trim()
    if (!path) continue
    const version = typeof raw === 'object' && raw?.version !== undefined ? String(raw.version).trim() : ''
    const label = typeof raw === 'object' && raw?.label !== undefined ? String(raw.label).trim() : ''
    const key = `${path}@${version}`
    if (seen.has(key)) continue
    seen.add(key)
    const evidence = normalizeArtifactEvidence(raw?.evidence)
    out.push({
      path,
      ...(version ? { version } : {}),
      ...(label ? { label } : {}),
      ...(evidence ? { evidence } : {}),
    })
  }
  return out
}

export function normalizeArtifactEvidence(raw) {
  if (!raw || typeof raw !== 'object') return
  const fields = raw.kind === 'patch' ? ['files', 'added', 'removed']
    : ['test', 'recording'].includes(raw.kind) ? ['passed', 'failed', 'skipped'] : null
  if (fields?.every((key) => Number.isSafeInteger(raw[key]) && raw[key] >= 0)) {
    return { kind: raw.kind, ...Object.fromEntries(fields.map((key) => [key, raw[key]])) }
  }
}

export const ISSUE_STATUS = Object.freeze({
  OPEN: 'open',
  IN_PROGRESS: 'in_progress',
  BLOCKED: 'blocked',
  IN_REVIEW: 'in_review',
  DONE: 'done',
  CANCELLED: 'cancelled',
})

export const VALID_ISSUE_STATUSES = new Set(Object.values(ISSUE_STATUS))

/** Construct a structured Issue/PR-style Task record (decoupled from Worker execution sessions). */
export function createTaskRecord(input = {}) {
  const goal = String(input?.goal ?? input?.title ?? '').trim()
  if (!goal) throw new Error('Task requires a non-empty goal or title')
  const title = String(input?.title ?? goal).trim()
  const status = input?.status ? String(input.status) : ISSUE_STATUS.OPEN
  if (!VALID_ISSUE_STATUSES.has(status) && !VALID_TASK_STATUSES.has(status)) {
    throw new Error(`Unsupported task status: ${status}`)
  }
  const now = new Date().toISOString()
  const workspaceDir = input?.workspaceDir ? String(input.workspaceDir).trim() : ''
  return {
    id: String(input?.id || '').trim() || `task_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    ownerAgentId: String(input?.ownerAgentId || 'whale').trim() || 'whale',
    sourceChannelId: String(input?.sourceChannelId || 'desktop:pet').trim() || 'desktop:pet',
    parentTaskId: input?.parentTaskId ? String(input.parentTaskId).trim() : null,
    title,
    goal,
    ...(workspaceDir ? { workspaceDir } : {}),
    labels: normalizeFacts(input?.labels),
    requiredCapabilities: normalizeFacts(input?.requiredCapabilities),
    status,
    todos: normalizeTodos(input?.todos),
    facts: normalizeFacts(input?.facts),
    artifacts: mergeArtifacts([], input?.artifacts),
    artifactRefs: normalizeArtifactRefs(input?.artifactRefs),
    handoffSummary: String(input?.handoffSummary ?? '').trim(),
    runIds: normalizeFacts(input?.runIds),
    comments: Array.isArray(input?.comments) ? structuredClone(input.comments) : [],
    createdAt: input?.createdAt ? String(input.createdAt) : now,
    updatedAt: input?.updatedAt ? String(input.updatedAt) : now,
  }
}

/** Immutably update a structured Task record with merged todos, facts, artifacts, runs, and handoff summary. */
export function updateTaskRecord(existing, patch = {}) {
  if (!existing || typeof existing !== 'object') {
    throw new TypeError('updateTaskRecord requires an existing task object')
  }
  const nextStatus = patch?.status !== undefined ? String(patch.status) : existing.status
  if (!VALID_ISSUE_STATUSES.has(nextStatus) && !VALID_TASK_STATUSES.has(nextStatus)) {
    throw new Error(`Unsupported task status: ${nextStatus}`)
  }
  const nextWorkspace = patch?.workspaceDir !== undefined ? String(patch.workspaceDir || '').trim() : existing.workspaceDir
  const now = new Date().toISOString()
  const next = {
    ...existing,
    ...(patch?.title !== undefined && String(patch.title).trim() ? { title: String(patch.title).trim() } : {}),
    ...(patch?.goal !== undefined && String(patch.goal).trim() ? { goal: String(patch.goal).trim() } : {}),
    ...(nextWorkspace ? { workspaceDir: nextWorkspace } : {}),
    labels: patch?.labels !== undefined ? normalizeFacts(patch.labels) : normalizeFacts(existing.labels),
    requiredCapabilities: patch?.requiredCapabilities !== undefined
      ? normalizeFacts(patch.requiredCapabilities)
      : normalizeFacts(existing.requiredCapabilities),
    status: nextStatus,
    todos: patch?.todos !== undefined ? normalizeTodos(patch.todos) : normalizeTodos(existing.todos),
    facts: patch?.factsDelta !== undefined
      ? mergeFacts(existing.facts, patch.factsDelta)
      : patch?.facts !== undefined
        ? normalizeFacts(patch.facts)
        : normalizeFacts(existing.facts),
    artifacts: patch?.artifacts !== undefined
      ? mergeArtifacts(existing.artifacts, patch.artifacts)
      : mergeArtifacts([], existing.artifacts),
    artifactRefs: patch?.artifactRefs !== undefined
      ? normalizeArtifactRefs([...(existing.artifactRefs || []), ...(Array.isArray(patch.artifactRefs) ? patch.artifactRefs : [])])
      : normalizeArtifactRefs(existing.artifactRefs),
    handoffSummary: patch?.handoffSummary !== undefined
      ? String(patch.handoffSummary).trim()
      : String(existing.handoffSummary ?? '').trim(),
    runIds: patch?.runIds !== undefined
      ? normalizeFacts([...(existing.runIds || []), ...(Array.isArray(patch.runIds) ? patch.runIds : [patch.runIds])])
      : normalizeFacts(existing.runIds),
    comments: Array.isArray(patch?.comments) ? patch.comments : Array.isArray(existing.comments) ? existing.comments : [],
    // When it was finished, kept apart from `updatedAt`: a later comment must not move it to another day.
    updatedAt: now,
  }
  delete next.doneAt
  if (nextStatus === ISSUE_STATUS.DONE) next.doneAt = existing.status === ISSUE_STATUS.DONE && existing.doneAt ? existing.doneAt : now
  return next
}

export const isStalled = (item) =>
  Boolean((item?.stall?.polls ?? 0) >= STALL_POLLS || item?.interrupted === true || item?.status === TASK_STATUS.INTERRUPTED)

/** Items the main Agent should look at: new ended turns, stalled turns, or blocked inputs. */
export const needsAttention = (item) =>
  Boolean(
    item &&
      ((item.pending?.length ?? 0) > 0 ||
        (item.active && isStalled(item)) ||
        (item.active && item.status === TASK_STATUS.WAITING_INPUT)),
  )

/** Derive durable Task status from live runtime signals and explicit acceptance states. */
export function deriveTaskStatus(item, { explicitStatus } = {}) {
  if (explicitStatus !== undefined) {
    if (!VALID_TASK_STATUSES.has(explicitStatus)) {
      throw new Error(`Unsupported task status: ${explicitStatus}`)
    }
    return explicitStatus
  }
  if (item?.running) return TASK_STATUS.RUNNING
  if (item?.blocked) return TASK_STATUS.WAITING_INPUT
  if ((item?.stall?.polls ?? 0) >= STALL_POLLS || item?.interrupted === true) return TASK_STATUS.INTERRUPTED
  if ((item?.pending?.length ?? 0) > 0) return TASK_STATUS.DELIVERED
  if (item?.status === TASK_STATUS.ACCEPTED || item?.status === TASK_STATUS.REJECTED) return item.status
  if (item?.status === TASK_STATUS.INTERRUPTED) return TASK_STATUS.INTERRUPTED
  if (item?.session || item?.workerId) return TASK_STATUS.DISPATCHED
  return TASK_STATUS.PENDING
}

export function normalizeWorkerCapabilities(caps = {}) {
  const transports = Array.isArray(caps?.supportedTransports) && caps.supportedTransports.length
    ? normalizeFacts(caps.supportedTransports)
    : ['skill', 'cli', 'http']
  return Object.freeze({
    steer: Boolean(caps?.steer),
    followup: Boolean(caps?.followup),
    askUser: Boolean(caps?.askUser),
    streamingEvents: Boolean(caps?.streamingEvents),
    artifacts: Boolean(caps?.artifacts),
    ...(caps?.screen === true ? { screen: true } : {}),
    ...(caps?.sessions === true ? { sessions: true } : {}),
    supportedTransports: Object.freeze(transports),
  })
}

const REQUIRED_DRIVER_METHODS = ['spawn', 'send', 'read', 'abort']

/** Optional pair that lets a driver manage sessions it did not spawn; contract in worker-sessions.mjs. */
export const SESSION_METHODS = Object.freeze(['listSessions', 'attachSession'])
export const supportsSessions = (driver) => SESSION_METHODS.every((method) => typeof driver?.[method] === 'function')

/**
 * Validate a WorkerDriver before registering it on ctx.workers.
 * Optional captureScreen(handle) returns { mime: image/png|jpeg|webp, data: Buffer } or null.
 * A screen_frame event { path|data(base64), mime, at } is an optional image artifact hint.
 * Optional listSessions() + attachSession() let existing sessions be adopted; see worker-sessions.mjs.
 */
export function validateWorkerDriver(driver) {
  if (!driver || typeof driver !== 'object') {
    throw new TypeError('WorkerDriver must be an object')
  }
  const kind = typeof driver.kind === 'string' ? driver.kind.trim() : ''
  if (!kind) {
    throw new TypeError('WorkerDriver requires a non-empty string kind')
  }
  for (const method of REQUIRED_DRIVER_METHODS) {
    if (typeof driver[method] !== 'function') {
      throw new TypeError(`WorkerDriver(${kind}) must implement ${method}()`)
    }
  }
  if (driver.subscribe !== undefined && typeof driver.subscribe !== 'function') {
    throw new TypeError(`WorkerDriver(${kind}).subscribe must be a function when provided`)
  }
  if (driver.captureScreen !== undefined && typeof driver.captureScreen !== 'function') {
    throw new TypeError(`WorkerDriver(${kind}).captureScreen must be a function when provided`)
  }
  if (driver.listTargets !== undefined && typeof driver.listTargets !== 'function') {
    throw new TypeError(`WorkerDriver(${kind}).listTargets must be a function when provided`)
  }
  const provided = SESSION_METHODS.filter((method) => driver[method] !== undefined)
  if (provided.length && !supportsSessions(driver)) {
    throw new TypeError(`WorkerDriver(${kind}) must implement listSessions() and attachSession() together`)
  }
  return {
    ...driver,
    kind,
    // Derived, never declared: a driver manages existing sessions exactly when it implements the contract.
    capabilities: normalizeWorkerCapabilities({ ...driver.capabilities, sessions: provided.length > 0 }),
  }
}

/** Model-facing summary of active work; shared by bootstrap snapshots and wake notices. */
export function workReviewFeedback(task) {
  const card = task?.cards?.find(({ id }) => id === task.currentCardId)
  if (task?.status !== ISSUE_STATUS.IN_PROGRESS || card?.runId !== task.dispatch?.runId
    || card?.kind !== 'delivery' || card.decision?.actionId !== 'request_changes') return undefined
  const { actionId, text, at, replyStatus } = card.decision
  return { cardId: card.id, endSeq: card.endSeq, actionId, text, at, replyStatus,
    nextStep: '用户尚未验收。等待退修后的新版完整结果，work_read 后必须重新 deliver 进入宿主质量检查，即使结果内容相同；不要用 work_update 代替重新交付。' }
}

export function formatWork(items) {
  const shown = items.filter((item) => item.active || (item.pending?.length ?? 0) > 0)
  if (!shown.length) return '（没有正在跟进的 Worker 工作）'
  return shown
    .map((item) =>
      JSON.stringify({
        work: item.taskId ?? item.id,
        ...(item.ownerAgentId ? { ownerAgentId: item.ownerAgentId } : {}),
        ...(item.sourceChannelId ? { sourceChannelId: item.sourceChannelId } : {}),
        ...(item.driver && item.driver !== 'dsh' ? { driver: item.driver } : {}),
        ...(item.adopted ? { adopted: true } : {}),
        ...(item.status ? { status: item.status } : {}),
        goal: item.goal,
        target: item.target,
        session: item.session,
        note: item.note,
        active: item.active,
        running: item.running,
        error: item.error || undefined,
        ...(item.todos?.length ? { todos: item.todos } : {}),
        ...(item.requiredCapabilities?.length ? { requiredCapabilities: item.requiredCapabilities } : {}),
        ...(item.facts?.length ? { facts: item.facts } : {}),
        ...(item.blocked ? { blocked: item.blocked } : {}),
        ...(item.handoffSummary ? { handoffSummary: item.handoffSummary } : {}),
        ...(item.artifacts?.length ? { artifacts: item.artifacts } : {}),
        ...(item.artifactRefs?.length ? { artifactRefs: item.artifactRefs } : {}),
        interrupted: isStalled(item) ? '当前回合中断且未再运行；不是结果。需要时用 work_send 继续。' : undefined,
        pending: (item.pending ?? []).map((turn) => ({
          turn: turn.turn,
          endSeq: turn.endSeq,
          preview: turn.text?.slice(0, 180),
        })),
      }),
    )
    .join('\n')
}
