// Whale Girl — Agent half (M2 converged surface).
// Mounted only by the whale preset's own plugin list, so orchestration tools reach
// HyperAgent's Agent scope and never leak into ordinary Worker Sessions.
// Together with plugins/goal/agent (8 tools) and plugins/head/agent (1 tool),
// HyperAgent receives the exact 16-tool M2 surface (0 memory write tools).
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { defaultDataHome, workStoreFor, workerRegistryFor } from './plugins/worker/index.mjs'
import { convergedWorkerToolSpecs } from './plugins/worker/v2-tools.mjs'
import { channelToolSpecs } from './gateway/channel-tools.mjs'

export const name = 'whale-girl-bot-agent'
export const inject = ['tools']

function createWorkerRuntimeAdapter(registry, getLocalWorkers = () => null) {
  const resolveLocal = () => (typeof getLocalWorkers === 'function' ? getLocalWorkers() : getLocalWorkers) ?? null
  const useLocalByDefault = (driver) => {
    const d = String(driver || '').trim().toLowerCase()
    return !d || d === 'local' || d === 'dsh'
  }
  return {
    async spawn({ prompt, driver, workspace }) {
      const localWorkers = resolveLocal()
      if (localWorkers && useLocalByDefault(driver)) {
        return localWorkers.spawn({ prompt, workspace })
      }
      const res = await registry.dispatch({
        goal: prompt.slice(0, 80),
        text: prompt,
        ...(driver ? { driver } : {}),
        ...(workspace ? { cwd: workspace } : {}),
        persist: true,
        ensureTask: false,
      })
      return {
        id: res?.run?.id || res?.id || res?.workerId,
        owner: { kind: 'chat', ref: 'desktop' },
      }
    },
    async send({ worker_id, message, interrupt }) {
      const localWorkers = resolveLocal()
      if (localWorkers?.has?.(worker_id)) {
        return localWorkers.send({ worker_id, message, interrupt })
      }
      return registry.send(worker_id, message, { mode: interrupt ? 'steer' : 'followup' })
    },
    async resume({ worker_id }) {
      const localWorkers = resolveLocal()
      if (localWorkers?.has?.(worker_id)) {
        return localWorkers.resume({ worker_id })
      }
      return registry.send(worker_id, '', { mode: 'followup' })
    },
    async list({ limit = 20 } = {}) {
      const localWorkers = resolveLocal()
      const localItems = localWorkers?.list ? localWorkers.list({ limit }) : []
      const remoteItems = registry?.store?.list ? await registry.store.list().catch(() => []) : []
      return [...localItems, ...remoteItems].slice(0, limit)
    },
    async stop({ worker_id }) {
      const localWorkers = resolveLocal()
      if (localWorkers?.has?.(worker_id)) {
        return localWorkers.stop({ worker_id })
      }
      return registry.stop(worker_id)
    },
  }
}

function readGatewayDiscovery(home) {
  try {
    const file = join(home, 'gateway.json')
    if (!existsSync(file)) return null
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (parsed?.origin && parsed?.secret) return parsed
  } catch {
    // Ignore malformed discovery file.
  }
  return null
}

function createGatewayFallbackAdapter(ctx, home) {
  const gw = (typeof ctx.get === 'function' ? ctx.get('gateway') : ctx.gateway) ?? globalThis.__whaleGirlGateway ?? null
  const callHttp = async (path, body) => {
    const disc = readGatewayDiscovery(home)
    if (!disc) return null
    const res = await fetch(`${disc.origin}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${disc.secret}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) return null
    return res.json()
  }
  return {
    async listChannelStates() {
      if (typeof gw?.listChannelStates === 'function') return gw.listChannelStates()
      const data = await callHttp('/gateway/channels')
      return Array.isArray(data?.channels) ? data.channels : []
    },
    async sendToChannel(req) {
      if (typeof gw?.sendToChannel === 'function') return gw.sendToChannel(req)
      const data = await callHttp('/gateway/send', req)
      return data ?? { delivered: false, channel_id: req.channelId, error: 'Gateway unavailable' }
    },
    async performChannelAction(req) {
      if (typeof gw?.performChannelAction === 'function') return gw.performChannelAction(req)
      const data = await callHttp('/gateway/action', req)
      return data ?? { ok: false, reason: 'gateway_unavailable' }
    },
  }
}

export function apply(ctx, config = {}) {
  const home = defaultDataHome(config)
  const store = globalThis.__whaleGirlLife?.workStore ?? workStoreFor(home)
  const workersSvc = typeof ctx.get === 'function' ? ctx.get('workers') : ctx.workers
  const registry = workersSvc ?? workerRegistryFor(home, store)

  const getLocalWorkers = () => (typeof ctx.get === 'function' ? ctx.get('localWorkers') : ctx.localWorkers) ?? globalThis.__whaleGirlLife?.localWorkers ?? null
  const specs = [
    ...convergedWorkerToolSpecs(createWorkerRuntimeAdapter(registry, getLocalWorkers)),
    ...channelToolSpecs(createGatewayFallbackAdapter(ctx, home)),
  ]
  const disposers = specs.map((spec) => ctx.tools.register(spec))
  const dispose = () => {
    for (const fn of disposers) {
      if (typeof fn === 'function') fn()
    }
  }
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => dispose, 'whale-girl-bot-agent: tools')
  }
  return dispose
}
