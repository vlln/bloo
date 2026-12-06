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

  // Machine-readable failure classification for the host round-trip.
  // `code` is the stable contract (frontends translate by code); `message`
  // stays an english diagnostic string and must never be treated as user copy.
  const makeHostError = (code, message, extra = {}) => Object.assign(
    new Error(message),
    { code, statusCode: 502, ...extra },
  )

  // Exponential backoff schedule between attempts (~300ms/800ms/2s/4s after
  // the first try). Jitter is deliberately absent: polling callers must keep
  // a predictable cadence.
  const RETRY_DELAYS = [300, 800, 2000, 4000]

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

  async function requestWork(path, body, budget = timeoutMs) {
    // Callers with a small budget (readReplies / readEvidence / presence
    // polling) cannot afford a multi-second retry ladder; give them a single
    // attempt so their cadence stays intact. Larger budgets retry transient
    // host failures.
    const maxAttempts = budget <= 5_000 ? 1 : RETRY_DELAYS.length + 1

    const attempt = async () => {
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
        // resolveTarget failure (ui.json missing), connection refused, or an
        // aborted/timed-out fetch: the host process is not answering at all.
        throw makeHostError('host_unreachable', 'Task host unreachable')
      }
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        if (res.status === 503) {
          // The host answers but its services are not mounted yet (or the
          // target service failed while the host was still starting).
          const retryAfter = Number(res.headers.get('retry-after'))
          throw makeHostError('host_starting', 'Task host is still starting', {
            ...(Number.isFinite(retryAfter) && retryAfter >= 0 ? { retryAfter } : {}),
            ...(typeof data?.error === 'string' && data.error ? { hostError: data.error } : {}),
          })
        }
        if (typeof data?.error === 'string' && /starting|boot/i.test(data.error)) {
          throw makeHostError('host_starting', 'Task host is still starting', { hostError: data.error })
        }
        // Any other 4xx is the host answering "no" (bad input, forbidden, not found, conflict):
        // pass it through unchanged and never retry it as if the host were unreachable.
        if (res.status >= 400 && res.status < 500) {
          throw Object.assign(new Error(data?.error || 'Work action failed'), { statusCode: res.status })
        }
        throw makeHostError('host_unreachable', 'Task host unreachable')
      }
      if (data === null) {
        // HTTP 200 with a non-JSON body is the webServer SPA fallback, meaning
        // the whale plugin routes are not mounted yet: the host is starting.
        throw makeHostError('host_starting', 'Task host is still starting')
      }
      return data
    }

    let lastError
    for (let i = 0; i < maxAttempts; i++) {
      try {
        return await attempt()
      } catch (error) {
        lastError = error
        if (!['host_starting', 'host_unreachable'].includes(error?.code)) throw error
        if (i + 1 >= maxAttempts) break
        await sleep(RETRY_DELAYS[Math.min(i, RETRY_DELAYS.length - 1)])
      }
    }
    throw lastError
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
      readLibrary: (route, params = {}) => requestWork(`/library/${encodeURIComponent(route)}?${new URLSearchParams(params)}`),
      readVault: () => requestWork('/vault'),
      updateVault: (input) => requestWork('/vault', input),
      readModelAuth: () => requestWork('/model-auth'),
      updateModelAuth: (input) => requestWork('/model-auth', input),
      readSchedules: () => requestWork('/schedules'),
      actOnSchedule: (input) => requestWork('/schedules/action', input),
      readWorkers: (limit = 20) => requestWork(`/workers?limit=${encodeURIComponent(String(limit))}`),
      cancelWorker: (input) => requestWork('/workers/cancel', input),
      toggleRoutine: (input) => requestWork('/routines/toggle', input),
      readHeadContext: () => requestWork('/head/context'),
      readAgents: () => requestWork('/agents'),
      readAgentDetail: (id) => requestWork(`/agents/detail?id=${encodeURIComponent(id)}`),
      readSkill: (name) => requestWork(`/skills/read?name=${encodeURIComponent(name)}`),
      readSystemSummary: () => requestWork('/system-summary'),
      changeMemory: (input) => requestWork('/work/memory', input),
      readFiles: () => requestWork('/work/files'),
      writeFile: (input) => requestWork('/work/files', input),
      presence: () => requestWork('/presence', undefined, Math.min(timeoutMs, 3_000)),
      turnFacts: (after) => requestWork(`/turn-facts?after=${encodeURIComponent(after)}`, undefined, Math.min(timeoutMs, 2_000)),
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
        // Keep the host's own failure (DSH's code and message), not just the status.
        const body = await res.json().catch(() => null)
        throw Object.assign(new Error(body?.error || `HyperAgent HTTP ${res.status}`), {
          statusCode: res.status,
          ...(typeof body?.code === 'string' ? { code: body.code } : {}),
        })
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
