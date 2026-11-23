// Cordis Agent-scope plugin: mounts unified Worker/Task orchestration tools onto ctx.tools.
import { registerWorkerTools, registerTaskTools } from './tools.mjs'
import { defaultDataHome, workStoreFor, workerRegistryFor } from './index.mjs'

export const name = 'whale-worker-agent'
export const inject = ['tools', 'workers']

export function apply(ctx, config = {}) {
  const home = defaultDataHome(config)
  const store = globalThis.__whaleGirlLife?.workStore ?? workStoreFor(home)
  const registry = ctx.workers ?? workerRegistryFor(home, store)
  const register = config?.toolset === 'task' ? registerTaskTools : registerWorkerTools
  const dispose = register(ctx, registry)
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => dispose, 'whale-worker-agent: tools')
  }
  return dispose
}
