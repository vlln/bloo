// Agent-scope plugin for `plugins/worker`:
// Registers the converged 4-action `worker_*` orchestration tools on HyperAgent's `ctx.tools`.
import { convergedWorkerToolSpecs } from './v2-tools.mjs'
import { defineDescriptor } from '../../protocol/manifest.mjs'

export const name = 'whale-worker-agent'
export const inject = ['tools']
export const manifestDescriptor = defineDescriptor({
  id: 'workers',
  category: 'runtime',
  order: 55,
  uri: 'whale://agent/head',
  summary: '异步后台执行器（Worker）的派发、状态与停止',
  tools: ['worker_spawn', 'worker_send', 'worker_list', 'worker_stop'],
  doc: '改代码、深度调研、多步排查或长耗时任务通过 worker_spawn 派给独立执行器在后台运行，绝不阻塞主对话、也不要轮询等待；完成后系统会自动唤醒你核实并汇报。用户可在 [后台](whale://agent/head) 查看过程或手动停止。',
})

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
    (typeof ctx.get === 'function' ? ctx.get('localWorkers') : ctx.localWorkers) ?? null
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
