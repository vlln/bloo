// Cordis Agent-scope plugin: mounts swarm_* collaboration tools onto ctx.tools.
import { defineTool } from '@deepseek-ai/dsh-tools'
import { swarmEngineFor } from './index.mjs'

const output = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
}

export function registerSwarmTools(ctx, swarm) {
  const engine = swarm ?? swarmEngineFor('default')
  const specs = [
    [
      'swarm_pipeline',
      '在多个异构 Worker 之间按顺序编排协作流水线（如 codex 实现 -> claude 审查），自动传递交接摘要与产物。',
      {
        goal: { type: 'string', description: '整体任务目标', required: true },
        stages: {
          type: 'array',
          description: '阶段列表，每项包含 name, driver, prompt, exportFact',
          items: { type: 'object', additionalProperties: true },
          required: true,
        },
        facts: { type: 'array', items: { type: 'string' }, description: '初始共享工作事实' },
        cwd: { type: 'string', description: '工作目录' },
      },
      (args) => engine.runPipeline(args),
    ],
    [
      'swarm_fanout',
      '向多个 Worker 并行派发子任务分支并汇合结果与产物。',
      {
        goal: { type: 'string', description: '整体任务目标', required: true },
        branches: {
          type: 'array',
          description: '并行分支列表，每项包含 name, driver, prompt, facts',
          items: { type: 'object', additionalProperties: true },
          required: true,
        },
        facts: { type: 'array', items: { type: 'string' }, description: '共享工作事实' },
        cwd: { type: 'string', description: '工作目录' },
        wait: { type: 'boolean', description: '是否等待全部分支完成，默认 true' },
      },
      (args) => engine.fanOut(args),
    ],
    [
      'swarm_status',
      '查询已有 Swarm 协作运行状态或列表。',
      {
        swarmId: { type: 'string', description: '省略列出全部，填写查看指定 swarmId' },
      },
      async ({ swarmId } = {}) =>
        swarmId ? { swarm: engine.getSwarm(swarmId) } : { swarms: engine.listSwarms() },
    ],
  ]

  const releases = specs.map(([name, description, parameters, execute]) =>
    ctx.tools.register(
      defineTool({
        name,
        description,
        parameters,
        output,
        async execute(args) {
          try {
            const value = await execute(args ?? {})
            return { ok: true, ...value }
          } catch (error) {
            return { ok: false, error: String(error?.message ?? error) }
          }
        },
      }),
    ),
  )

  return () => {
    for (const release of releases) {
      if (typeof release === 'function') release()
    }
  }
}

export const name = 'whale-swarm-agent'
export const inject = ['tools', 'swarm']

export function apply(ctx) {
  const dispose = registerSwarmTools(ctx, ctx.swarm)
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => dispose, 'whale-swarm-agent: tools')
  }
  return dispose
}
