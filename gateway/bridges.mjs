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

  return {
    hyperAgent: {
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
    async fetchWhale(pathAndSearch) {
      const target = resolveTarget()
      const suffix = String(pathAndSearch || '').startsWith('/whale')
        ? String(pathAndSearch).slice('/whale'.length)
        : String(pathAndSearch || '')
      return fetch(`${target.origin}${suffix}`, {
        method: 'GET',
        headers: target.headers,
        signal: AbortSignal.timeout(timeoutMs),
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
