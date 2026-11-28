// Agent-scope plugin for `plugins/goal`:
// 1. Registers HyperAgent's `goal_*` (4) and official-named `schedule_*` (4) tools.
// 2. Contributes KV-cache-friendly `[Active Goals]` summary via `ctx.systemPrompt.context()`.
import { goalToolSpecs } from './index.mjs'

export const name = 'whale-goal-agent'
export const inject = ['tools', 'whaleGoals']

export function apply(ctx, config = {}) {
  const role = config?.role === 'worker' ? 'worker' : 'hyperagent'
  const specs = goalToolSpecs(ctx.whaleGoals, { role })
  const disposers = specs.map((spec) => ctx.tools.register(spec))

  if (role !== 'worker') {
    const bindGoalsContext = (sp) => {
      if (!sp || typeof sp.context !== 'function') return null
      return sp.context({
        name: 'whale:goals',
        order: 410,
        text: () => {
          if (!ctx.whaleGoals?.activeSummaryLines) return ''
          const lines = ctx.whaleGoals.activeSummaryLines(15)
          return lines.length ? `[Active Goals]\n${lines.join('\n')}` : ''
        },
      })
    }
    const spNow = typeof ctx.get === 'function' ? ctx.get('systemPrompt') : ctx.systemPrompt
    if (spNow) {
      const d = bindGoalsContext(spNow)
      if (typeof d === 'function') disposers.push(d)
    } else if (typeof ctx.inject === 'function') {
      ctx.inject(['systemPrompt'], (scoped) => bindGoalsContext(scoped.systemPrompt) ?? undefined)
    }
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
