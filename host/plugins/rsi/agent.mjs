// Cordis Agent-scope plugin: mounts rsi_* self-improvement tools onto ctx.tools.
import { defineTool } from '@deepseek-ai/dsh-tools'
import { rsiEngineFor } from './index.mjs'

const output = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
}

export function registerRsiTools(ctx, rsi) {
  const engine = rsi ?? rsiEngineFor('default')
  const specs = [
    [
      'rsi_record_feedback',
      '记录 Task 验收结果或用户纠正反馈，生成候选执行改进条目。',
      {
        taskId: { type: 'string', description: '关联 Task id' },
        driver: { type: 'string', description: 'Worker 驱动类型' },
        goal: { type: 'string', description: '任务目标摘要' },
        outcome: { type: 'string', description: '结果：accepted / rejected / corrected', required: true },
        feedback: { type: 'string', description: '具体经验教训或用户纠正说明' },
      },
      (args) => engine.recordOutcome(args),
    ],
    [
      'rsi_list_candidates',
      '列出当前自演进候选改进列表，可按状态过滤（proposed / verified / applied / discarded）。',
      {
        status: { type: 'string', description: '状态过滤' },
      },
      async ({ status } = {}) => ({ candidates: engine.listCandidates(status) }),
    ],
    [
      'rsi_apply_improvement',
      '评估并应用已验证的自演进改进条目到长期记忆与工作事实。',
      {
        candidateId: { type: 'string', description: '候选条目 id', required: true },
        passed: { type: 'boolean', description: '是否通过评估，默认 false' },
        notes: { type: 'string', description: '评估说明' },
        promoteToFacts: { type: 'boolean', description: '是否同步提升为全局工作事实' },
      },
      async ({ candidateId, passed = false, notes = '', promoteToFacts = false }) => {
        const evaluated = engine.evaluateCandidate(candidateId, { passed, notes })
        if (!passed) return { candidate: evaluated, applied: false }
        const applied = await engine.applyCandidate(candidateId, { promoteToFacts })
        return { candidate: applied, applied: true }
      },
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

export const name = 'whale-rsi-agent'
export const inject = ['tools', 'rsi']

export function apply(ctx) {
  const dispose = registerRsiTools(ctx, ctx.rsi)
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => dispose, 'whale-rsi-agent: tools')
  }
  return dispose
}
