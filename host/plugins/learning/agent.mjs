// Agent-scope plugin for `plugins/learning`:
// Exposes `learning_propose` to HyperAgent so she can propose SKILL.md or worker-template
// drafts to the Feed (draft-confirmed; never writes directly to live skills).
import { learningToolSpecs } from './index.mjs'

export const name = 'whale-learning-agent'
export const inject = ['tools', 'learning']

export function apply(ctx) {
  const specs = learningToolSpecs(ctx.learning)
  const disposers = specs.map((spec) => ctx.tools.register(spec))
  const dispose = () => {
    for (const fn of disposers) {
      if (typeof fn === 'function') fn()
    }
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, 'whale-learning-agent: tools')
  }
  return dispose
}
