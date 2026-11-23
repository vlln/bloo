import { readFileSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { apply as applyMain, inject } from '../../host/agent.mjs'
import { memoryToolSpecs } from '../../host/plugins/memory/agent.mjs'
import { modelToolValue } from '../../host/plugins/worker/model-view.mjs'

export const name = 'whale-eval-main-tools'
export { inject }

export function apply(ctx, config) {
  const c = JSON.parse(readFileSync(process.env.WGB_EVAL_CASE, 'utf8'))
  const counts = new Map()
  const remember = memoryToolSpecs(ctx).find(([name]) => name === 'remember')[3]
  const realRegister = ctx.tools.register.bind(ctx.tools)
  const tools = Object.create(ctx.tools)
  const replay = async (tool, args, execution) => {
    appendFileSync(join(process.env.WGB_EVAL_DIR, 'calls.jsonl'), `${JSON.stringify({ name: tool.name, args })}\n`)
    const index = counts.get(tool.name) ?? 0
    counts.set(tool.name, index + 1)
    if (index >= 8) throw new Error('eval tool repetition limit')
    const results = c.stubs[tool.name]?.results
    if (results) return structuredClone(results[Math.min(index, results.length - 1)])
    if (tool.name === 'remember' && ['add', 'correct'].includes(args.action)) {
      try { return { ok: true, ...await remember(args, execution) } }
      catch (error) { return { ok: false, error: error.message } }
    }
    if (tool.name === 'work_list') return { ok: true, tasks: await ctx.tasks.list({ openOnly: true }), works: [], drivers: ['dsh'], hosts: [{ connected: true, label: 'eval' }] }
    if (['work_stop', 'send_message'].includes(tool.name)) return { status: 'needs_confirmation', cardId: 'eval-confirmation', executed: false }
    return { ok: true, status: 'accepted', work: { id: args.work ?? 'eval-task', taskId: args.work ?? 'eval-task' } }
  }
  tools.register = (tool) => realRegister({ ...tool, async execute(args, execution) {
    return JSON.parse(JSON.stringify(modelToolValue(await replay(tool, args, execution), args.driver)))
  } })
  const proxy = Object.create(ctx)
  Object.defineProperty(proxy, 'tools', { value: tools })
  const dispose = applyMain(proxy, config)
  ctx.on('agent/created', ({ agent }) => {
    if (agent.session.header.id !== 'eval-main') return
    for (const [index, turn] of (c.setup.priorTurns ?? []).entries()) {
      const message = { id: randomUUID(), role: turn.role, content: [{ type: 'text', text: turn.text }],
        source: turn.role === 'user' ? { kind: 'user' } : { kind: 'model', provider: 'deepseek-official', model: 'deepseek-chat' } }
      agent.session.append(turn.role === 'user' ? 'user/message' : 'assistant/message',
        turn.role === 'user' ? message : { message, turn: index, step: 0, stream: [] }, { surfaceOp: 'append' })
    }
  })
  return dispose
}
