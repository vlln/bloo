// Agent-scope plugin for `plugins/worker`:
// Registers the converged 4-action `worker_*` orchestration tools on HyperAgent's `ctx.tools`.
import { convergedWorkerToolSpecs } from './v2-tools.mjs'
import { workerProposeToolSpec } from './worker-registry.mjs'
import { defineDescriptor } from '../../protocol/manifest.mjs'

export const name = 'whale-worker-agent'
export const inject = ['tools']
export const manifestDescriptor = defineDescriptor({
  id: 'workers',
  category: 'runtime',
  order: 55,
  uri: 'whale://agent/head',
  summary: '后台 Worker Agent 的派发、状态、停止与外部 ACP 扩展',
  tools: ['worker_spawn', 'worker_send', 'worker_list', 'worker_stop', 'worker_inspect', 'worker_propose'],
  doc: [
    '改代码、深度调研、多步排查、批量抓取或长耗时任务通过 worker_spawn 派给独立 Worker Agent（含内置与已批准的外部 ACP Agent）在后台运行；完成后系统自动唤醒汇报。可通过 worker_propose 提议接入新的外部 ACP Agent（须经用户确认卡批准）。用户可在 [后台](whale://agent/head) 查看过程或手动停止。',
    '- `~/.whale/workers/<id>.json` schema：`{ id: "worker-*", name, command, args?: string[], defaultModel? }`（批准与启用状态单独存在 runtime 目录，默认模型亦可在后台详情页调整）。',
  ].join('\n'),
})

function createWorkerRuntimeAdapter(getLocalWorkers = () => null) {
  const requireLocal = () => {
    const localWorkers = (typeof getLocalWorkers === 'function' ? getLocalWorkers() : getLocalWorkers) ?? null
    if (!localWorkers) throw new Error('Local Worker runtime is not initialized yet.')
    return localWorkers
  }
  return {
    async spawn({ title, prompt, type, workspace, model }) {
      return requireLocal().spawn({ title, prompt, type, workspace, model })
    },
    async send({ id, worker_id, message, interrupt, model }) {
      return requireLocal().send({ id: id ?? worker_id, message, interrupt, model })
    },
    async resume({ id, worker_id }) {
      return requireLocal().resume({ id: id ?? worker_id })
    },
    async list({ limit = 20 } = {}) {
      const localWorkers = (typeof getLocalWorkers === 'function' ? getLocalWorkers() : getLocalWorkers) ?? null
      return localWorkers?.list ? localWorkers.list({ limit }) : []
    },
    async listExternal({ limit = 20, driver } = {}) {
      const localWorkers = (typeof getLocalWorkers === 'function' ? getLocalWorkers() : getLocalWorkers) ?? null
      return localWorkers?.listExternal ? localWorkers.listExternal({ limit, driver }) : []
    },
    async stop({ id, worker_id }) {
      return requireLocal().stop({ id: id ?? worker_id })
    },
    async inspect({ type, id } = {}) {
      return requireLocal().inspect({ type, id })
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
  const getWorkerRegistry = () =>
    (typeof ctx.get === 'function' ? ctx.get('workerRegistry') : ctx.workerRegistry) ?? null
  const getApproval = () =>
    (typeof ctx.get === 'function' ? ctx.get('approval') : ctx.approval) ?? null
  specs.push(workerProposeToolSpec(getWorkerRegistry, { getApproval }))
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
