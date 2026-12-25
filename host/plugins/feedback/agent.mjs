// Agent-scope plugin for `plugins/feedback`:
// Exposes `feedback_inspect` and `feedback_propose` for local trajectory reflection with mandatory approval.
import { feedbackToolSpecs } from './index.mjs'

export const name = 'whale-feedback-agent'
export const inject = ['tools', 'feedback']

export function apply(ctx) {
  const getApproval = () => (typeof ctx.get === 'function' ? ctx.get('approval') : ctx.approval) ?? null
  const specs = feedbackToolSpecs(ctx.feedback, { getApproval })
  const disposers = specs.map((spec) => ctx.tools.register(spec))
  const dispose = () => {
    for (const fn of disposers) {
      if (typeof fn === 'function') fn()
    }
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, 'whale-feedback-agent: tools')
  }
  return dispose
}
