// Agent-scope plugin for `plugins/goal`:
// 1. Registers HyperAgent's `goal_*` (4) and official-named `schedule_*` (4) tools.
// 2. Injects active Goals summary via an independent `whale:goals` `agent/pre-step` event.
import { registerContextInjector } from '../../protocol/context-injection.mjs'
import { goalToolSpecs } from './index.mjs'

export const name = 'whale-goal-agent'
export const inject = ['tools', 'whaleGoals']

export function apply(ctx, config = {}) {
  const role = config?.role === 'worker' ? 'worker' : 'hyperagent'
  const specs = goalToolSpecs(ctx.whaleGoals, { role })
  const disposers = specs.map((spec) => ctx.tools.register(spec))

  if (role !== 'worker') {
    const disposeGoals = registerContextInjector(ctx, {
      kind: 'whale:goals',
      mode: 'snapshot',
      clearWhenEmpty: true,
      emptyNotice: 'Active Goals: none.',
      read: () => {
        if (!ctx.whaleGoals?.activeSummaryLines) return ''
        const lines = ctx.whaleGoals.activeSummaryLines(15)
        return lines.length ? `Active Goals:\n${lines.join('\n')}` : ''
      },
    })
    if (typeof disposeGoals === 'function') disposers.push(disposeGoals)
  }

  const dispose = () => {
    for (const fn of disposers) {
      if (typeof fn === 'function') fn()
    }
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, 'whale-goal-agent: tools & goals-context')
  }
  return dispose
}
