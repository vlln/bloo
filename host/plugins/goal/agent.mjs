// Agent-scope plugin for plugins/goal: registers HyperAgent's goal_* (4) and
// official-named schedule_* (4) tools on the Agent's own ctx.tools registry.
import { goalToolSpecs } from './index.mjs'

export const name = 'whale-goal-agent'
export const inject = ['tools', 'whaleGoals']

export function apply(ctx, config = {}) {
  const role = config?.role === 'worker' ? 'worker' : 'hyperagent'
  const specs = goalToolSpecs(ctx.whaleGoals, { role })
  const disposers = specs.map((spec) => ctx.tools.register(spec))
  const dispose = () => {
    for (const fn of disposers) {
      if (typeof fn === 'function') fn()
    }
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, 'whale-goal-agent: tools')
  }
  return dispose
}
