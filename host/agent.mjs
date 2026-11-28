// Whale Girl — Agent half (M2 converged surface).
// Mounted only by the whale preset's own plugin list, so orchestration tools reach
// HyperAgent's Agent scope and never leak into ordinary Worker Sessions.
// Together with plugins/goal/agent (8 tools) and plugins/head/agent (1 tool),
// HyperAgent receives the exact 16-tool M2 surface (0 memory write tools).
import { defaultDataHome, workStoreFor, workerRegistryFor } from './plugins/worker/index.mjs'
import { convergedWorkerToolSpecs } from './plugins/worker/v2-tools.mjs'
import { channelToolSpecs } from './gateway/channel-tools.mjs'

export const name = 'whale-girl-bot-agent'
export const inject = ['tools']

function createWorkerRuntimeAdapter(registry) {
  return {
    async spawn({ prompt, driver, workspace }) {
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
      return registry.send(worker_id, message, { mode: interrupt ? 'steer' : 'followup' })
    },
    async resume({ worker_id }) {
      return registry.send(worker_id, '', { mode: 'followup' })
    },
    async list({ limit = 20 } = {}) {
      const items = await registry.store.list()
      return items.slice(0, limit)
    },
    async stop({ worker_id }) {
      return registry.stop(worker_id)
    },
  }
}

function createGatewayFallbackAdapter(ctx) {
  const gw = (typeof ctx.get === 'function' ? ctx.get('gateway') : ctx.gateway) ?? globalThis.__whaleGirlGateway ?? null
  return {
    async listChannelStates() {
      if (typeof gw?.listChannelStates === 'function') return gw.listChannelStates()
      return []
    },
    async sendToChannel(req) {
      if (typeof gw?.sendToChannel === 'function') return gw.sendToChannel(req)
      return { delivered: false, channel_id: req.channelId, error: 'Gateway unavailable' }
    },
    async performChannelAction(req) {
      if (typeof gw?.performChannelAction === 'function') return gw.performChannelAction(req)
      return { ok: false, reason: 'gateway_unavailable' }
    },
  }
}

export function apply(ctx, config = {}) {
  const home = defaultDataHome(config)
  const store = globalThis.__whaleGirlLife?.workStore ?? workStoreFor(home)
  const workersSvc = typeof ctx.get === 'function' ? ctx.get('workers') : ctx.workers
  const registry = workersSvc ?? workerRegistryFor(home, store)

  const specs = [
    ...convergedWorkerToolSpecs(createWorkerRuntimeAdapter(registry)),
    ...channelToolSpecs(createGatewayFallbackAdapter(ctx)),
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
