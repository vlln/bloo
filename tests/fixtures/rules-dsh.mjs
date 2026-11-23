import { MemoryService } from '../../host/plugins/memory/index.mjs'
import { createWorkspaceMemoryProvider } from '../../host/plugins/memory-workspace/index.mjs'
import { memoryToolSpecs } from '../../host/plugins/memory/agent.mjs'
import { registerMainTools } from '../../host/plugins/worker/tools.mjs'
import { TaskStore } from '../../host/plugins/task/index.mjs'
import { PersistentAgentService } from '../../host/plugins/persistent-agent/index.mjs'

export const name = 'rules-e2e'
export const inject = ['tools', 'systemPrompt']
export async function apply(ctx) {
  const memory = new MemoryService()
  const provider = createWorkspaceMemoryProvider({ workspace: process.env.WHALE_HOME })
  memory.registerProvider(provider)
  await memory.ready
  await provider.init()
  const tasks = new TaskStore(process.env.WHALE_HOME)
  await tasks.create({ id: 'login-task', title: '登录修复', status: 'in_progress', handoffSummary: '正在跑回归测试' })
  const run = { id: 'login-run', taskId: 'login-task', session: 'worker-session', active: true, status: 'running' }
  const registry = {
    tasks, store: { list: async () => [run] }, drivers: new Map([['dsh', {}]]),
    listDrivers: () => ['dsh'], listTargets: async () => [{ connected: true, name: '测试 Worker' }],
    dispatch: async ({ goal }) => ({ taskId: 'new-task', goal, status: 'running' }),
    send: async () => ({ sent: true }), stop: async () => ({ stopped: true }),
  }
  const services = { tools: ctx.tools, memory, tasks }
  const release = registerMainTools(services, registry, { memorySpecs: memoryToolSpecs(services) })
  const pa = new PersistentAgentService({ memory, tasks })
  await pa.buildBootstrapAsync()
  ctx.on('system-prompt/assemble', async (assembly, { agent }, next) => {
    await pa.refreshBootstrapAssembly(assembly, agent)
    return next()
  })
  ctx.effect(() => () => { release(); pa.dispose() })
}
