// Agent-scope plugin for plugins/head: registers the zero-argument no_reply() silence primitive.
import { createSilenceTracker, noReplyToolSpec } from './silence.mjs'

export const name = 'whale-head-agent'
export const inject = ['tools', 'head']

export function apply(ctx) {
  const tracker = ctx.head?.silenceTracker ?? createSilenceTracker()
  if (ctx.head && !ctx.head.silenceTracker) ctx.head.silenceTracker = tracker
  const dispose = ctx.tools.register(noReplyToolSpec(tracker))
  if (typeof ctx.effect === 'function' && typeof dispose === 'function') {
    ctx.effect(() => dispose, 'whale-head-agent: no_reply')
  }
  return dispose
}
