// HTTP transport bridges connecting the standalone Gateway process to remote
// HyperAgent and Worker processes without importing DSH host internals.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

function readUiDiscovery(dataDir) {
  if (!dataDir) return null
  try {
    const raw = readFileSync(join(dataDir, 'ui.json'), 'utf8')
    const parsed = JSON.parse(raw)
    if (parsed?.origin) return parsed
  } catch {
    // Discovery file not ready yet.
  }
  return null
}

export function createDiscoveryBridge({
  dataDir = '',
  baseUrl = '',
  secret = '',
  prefix = '/whale',
  timeoutMs = 30_000,
} = {}) {
  const resolveTarget = () => {
    const explicitOrigin = String(baseUrl || '').replace(/\/+$/, '')
    if (explicitOrigin) {
      return {
        origin: explicitOrigin.endsWith(prefix) ? explicitOrigin : `${explicitOrigin}${prefix}`,
        headers: secret ? { 'x-whale-secret': secret } : {},
      }
    }
    const ui = readUiDiscovery(dataDir)
    if (!ui?.origin) {
      throw new Error('HyperAgent host origin unavailable (missing baseUrl and ui.json)')
    }
    const origin = String(ui.origin).replace(/\/+$/, '')
    const resolvedSecret = secret || ui.secret || ''
    return {
      origin: origin.endsWith(prefix) ? origin : `${origin}${prefix}`,
      headers: resolvedSecret ? { 'x-whale-secret': resolvedSecret } : {},
    }
  }

  async function requestWork(path, body, budget = timeoutMs) {
    let res
    try {
      const target = resolveTarget()
      res = await fetch(`${target.origin}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { ...target.headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(budget),
        redirect: 'error',
      })
    } catch {
      throw Object.assign(new Error('Task host unavailable'), { statusCode: 502 })
    }
    if (!res.ok) {
      const status = [400, 404, 409, 413].includes(res.status) ? res.status : 502
      const data = await res.json().catch(() => null)
      throw Object.assign(new Error(status === 502 ? 'Task host unavailable' : data?.error || 'Work action failed'), {
        statusCode: status,
      })
    }
    return res.json().catch(() => {
      throw Object.assign(new Error('Task host unavailable'), { statusCode: 502 })
    })
  }

  return {
    work: {
      read: (after) => requestWork(`/work?after=${encodeURIComponent(after)}`),
      readSettings: () => requestWork('/work/settings'),
      changeSettings: (input) => requestWork('/work/settings', input),
      readConfirmations: () => requestWork('/work/confirmations'),
      decideConfirmation: (input) => requestWork('/work/confirmations', input),
      readUsages: () => requestWork('/work/usages'),
      changeUsage: (input) => requestWork('/work/usages', input),
      activity: (taskId, runId, after) => requestWork(`/work/activity?${new URLSearchParams({ taskId, runId, after: String(after) })}`),
      activityArtifact: (taskId, runId, index) => requestWork(`/work/activity/artifact?${new URLSearchParams({ taskId, runId, index })}`),
      readEvidence: (taskId, cardId, index) => requestWork(
        `/work/evidence?${new URLSearchParams({ taskId, cardId, index })}`, undefined, Math.min(timeoutMs, 2_000)),
      act: (body) => requestWork('/work/actions', body),
      receive: (receipts) => requestWork('/work/receipts', { receipts }),
      readMemory: () => requestWork('/work/memory'),
      readMemoryCqrs: () => requestWork('/memory/cqrs'),
      readMemoryCqrsFile: (path) => requestWork(`/memory/cqrs/file?path=${encodeURIComponent(path)}`),
      writeMemoryCqrsFile: (input) => requestWork('/memory/cqrs/file', input),
      readPersona: () => requestWork('/persona'),
      writePersona: (input) => requestWork('/persona', input),
      readGoals: (status = 'all') => requestWork(`/goals?status=${encodeURIComponent(status)}`),
      readGoalDetail: (id) => requestWork(`/goals/detail?id=${encodeURIComponent(id)}`),
      updateGoalStatus: (input) => requestWork('/goals/status', input),
      readArtifacts: (goal, limit = 30) => requestWork(`/artifacts?${new URLSearchParams({ ...(goal ? { goal } : {}), limit: String(limit) })}`),
      readArtifactContent: (path) => requestWork(`/artifacts/read?path=${encodeURIComponent(path)}`),
      readModelAuth: () => requestWork('/model-auth'),
      updateModelAuth: (input) => requestWork('/model-auth', input),
      readSchedules: () => requestWork('/schedules'),
      actOnSchedule: (input) => requestWork('/schedules/action', input),
      readWorkers: (limit = 20) => requestWork(`/workers?limit=${encodeURIComponent(String(limit))}`),
      cancelWorker: (input) => requestWork('/workers/cancel', input),
      toggleRoutine: (input) => requestWork('/routines/toggle', input),
      readHeadContext: () => requestWork('/head/context'),
      readSystemSummary: () => requestWork('/system-summary'),
      changeMemory: (input) => requestWork('/work/memory', input),
      readFiles: () => requestWork('/work/files'),
      writeFile: (input) => requestWork('/work/files', input),
      presence: () => requestWork('/presence', undefined, Math.min(timeoutMs, 3_000)),
      connectionsAction: (input) => requestWork('/connections/action', input),
      resolveApproval: (id, input) => requestWork(`/approval/${encodeURIComponent(id)}`, input),
      fetchWhale: (pathAndSearch, options = {}) => {
        const target = resolveTarget()
        const suffix = String(pathAndSearch || '').startsWith('/whale')
          ? String(pathAndSearch).slice('/whale'.length)
          : String(pathAndSearch || '')
        const { headers: extraHeaders, method = 'GET', body, signal } = options || {}
        return fetch(`${target.origin}${suffix}`, {
          method,
          headers: { ...target.headers, ...(extraHeaders || {}) },
          ...(body !== undefined ? { body } : {}),
          signal: signal || AbortSignal.timeout(timeoutMs),
        })
      },
      feishu: {
        dispatch: (input) => requestWork('/work/feishu/dispatch', input),
        cards: (owner) => requestWork('/work/feishu/cards', owner),
        act: (input) => requestWork('/work/feishu/actions', input),
      },
    },
    hyperAgent: {
      readReplies: (after) => requestWork(`/outbox?after=${encodeURIComponent(after)}&ack=${encodeURIComponent(after)}`, undefined, Math.min(timeoutMs, 2_000)),
      async submitInput(envelope) {
        const target = resolveTarget()
        return createHttpHyperAgentClient({
          baseUrl: target.origin,
          headers: target.headers,
          timeoutMs,
        }).submitInput(envelope)
      },
    },
    workerRouter: {
      async send(targetRef, text, options = {}) {
        const target = resolveTarget()
        return createHttpWorkerRouter({
          baseUrl: target.origin,
          headers: target.headers,
          timeoutMs,
        }).send(targetRef, text, options)
      },
      async read(targetRef, options = {}) {
        const target = resolveTarget()
        return createHttpWorkerRouter({
          baseUrl: target.origin,
          headers: target.headers,
          timeoutMs,
        }).read(targetRef, options)
      },
    },
    async fetchWhale(pathAndSearch, options = {}) {
      const target = resolveTarget()
      const suffix = String(pathAndSearch || '').startsWith('/whale')
        ? String(pathAndSearch).slice('/whale'.length)
        : String(pathAndSearch || '')
      const { headers: extraHeaders, method = 'GET', body, signal } = options || {}
      return fetch(`${target.origin}${suffix}`, {
        method,
        headers: { ...target.headers, ...(extraHeaders || {}) },
        ...(body !== undefined ? { body } : {}),
        signal: signal || AbortSignal.timeout(timeoutMs),
      })
    },
  }
}

export function createHttpHyperAgentClient({
  baseUrl,
  endpoint = '/hyperagent/inbound',
  headers = {},
  timeoutMs = 30_000,
} = {}) {
  if (!baseUrl) throw new TypeError('createHttpHyperAgentClient requires baseUrl')
  const origin = String(baseUrl).replace(/\/+$/, '')

  return {
    async submitInput(envelope) {
      const res = await fetch(`${origin}${endpoint}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...headers,
        },
        body: JSON.stringify(envelope),
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!res.ok) {
        throw new Error(`HyperAgent HTTP ${res.status}`)
      }
      const data = await res.json()
      return data && Object.prototype.hasOwnProperty.call(data, 'reply') ? data.reply : data
    },
  }
}

export function createHttpWorkerRouter({
  baseUrl,
  headers = {},
  timeoutMs = 30_000,
} = {}) {
  if (!baseUrl) throw new TypeError('createHttpWorkerRouter requires baseUrl')
  const origin = String(baseUrl).replace(/\/+$/, '')

  return {
    async send(target, text, options = {}) {
      const workerId = encodeURIComponent(String(target?.workerId || ''))
      const res = await fetch(`${origin}/workers/${workerId}/send`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...headers,
        },
        body: JSON.stringify({
          sessionId: target?.sessionId,
          text,
          ...options,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!res.ok) {
        throw new Error(`Worker HTTP ${res.status}`)
      }
      return res.json()
    },

    async read(target, options = {}) {
      const workerId = encodeURIComponent(String(target?.workerId || ''))
      const params = new URLSearchParams()
      if (target?.sessionId) params.set('sessionId', target.sessionId)
      if (options.afterSeq !== undefined) params.set('afterSeq', String(options.afterSeq))
      if (options.offset !== undefined) params.set('offset', String(options.offset))
      const qs = params.toString()
      const res = await fetch(`${origin}/workers/${workerId}/read${qs ? `?${qs}` : ''}`, {
        method: 'GET',
        headers: { ...headers },
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!res.ok) {
        throw new Error(`Worker HTTP ${res.status}`)
      }
      return res.json()
    },
  }
}
