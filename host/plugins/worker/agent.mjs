// Agent-scope plugin for `plugins/worker`:
// Registers the converged 4-action `worker_*` orchestration tools on HyperAgent's `ctx.tools`.
import { convergedWorkerToolSpecs } from './v2-tools.mjs'

export const name = 'whale-worker-agent'
export const inject = ['tools']

function createWorkerRuntimeAdapter(getLocalWorkers = () => null) {
  const requireLocal = () => {
    const localWorkers = (typeof getLocalWorkers === 'function' ? getLocalWorkers() : getLocalWorkers) ?? null
    if (!localWorkers) throw new Error('Local Worker runtime is not initialized yet.')
    return localWorkers
  }
  return {
    async spawn({ prompt, type, workspace }) {
      return requireLocal().spawn({ prompt, type, workspace })
    },
    async send({ id, worker_id, message, interrupt }) {
      return requireLocal().send({ id: id ?? worker_id, message, interrupt })
    },
    async resume({ id, worker_id }) {
      return requireLocal().resume({ id: id ?? worker_id })
    },
    async list({ limit = 20 } = {}) {
      const localWorkers = (typeof getLocalWorkers === 'function' ? getLocalWorkers() : getLocalWorkers) ?? null
      return localWorkers?.list ? localWorkers.list({ limit }) : []
    },
    async stop({ id, worker_id }) {
      return requireLocal().stop({ id: id ?? worker_id })
    },
  }
}

export function apply(ctx) {
  const getLocalWorkers = () =>
    (typeof ctx.get === 'function' ? ctx.get('localWorkers') : ctx.localWorkers) ??
    globalThis.__whaleGirlLife?.localWorkers ??
    null
  // The host reads the installed types once it has booted (awaiting the preset registry here,
  // inside a preset's own mount, could wait on itself); the tool text reads that list when
  // projected, and it only changes when a preset is installed.
  const specs = convergedWorkerToolSpecs(createWorkerRuntimeAdapter(getLocalWorkers), {
    types: () => getLocalWorkers()?.knownTypes?.() ?? [],
  })
  const disposers = specs.map((spec) => ctx.tools.register(spec))
  const dispose = () => {
    for (const fn of disposers) {
      if (typeof fn === 'function') fn()
    }
  }
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => dispose, 'whale-worker-agent: tools')
  }
  return dispose
}
