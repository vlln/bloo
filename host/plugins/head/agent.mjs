// Agent-scope plugin for plugins/head:
// 1. Registers the zero-argument no_reply() silence primitive.
// 2. Contributes KV-cache-friendly runtime context snapshots (MEMORY.md + active Goals)
//    via dsh's native ctx.systemPrompt.context() mechanism (never mutates static System Prompt prefix).
import { createSilenceTracker, noReplyToolSpec } from './silence.mjs'

export const name = 'whale-head-agent'
export const inject = ['tools', 'head', 'systemPrompt']

export function apply(ctx) {
  const tracker = ctx.head?.silenceTracker ?? createSilenceTracker()
  if (ctx.head && !ctx.head.silenceTracker) ctx.head.silenceTracker = tracker

  const disposers = []
  const toolDispose = ctx.tools.register(noReplyToolSpec(tracker))
  if (typeof toolDispose === 'function') disposers.push(toolDispose)

  const sp = ctx.systemPrompt
  if (sp && typeof sp.context === 'function') {
    let memorySvc = typeof ctx.get === 'function' ? ctx.get('memoryCqrs') : ctx.memoryCqrs
    let goalsSvc = typeof ctx.get === 'function' ? ctx.get('whaleGoals') : ctx.whaleGoals
    if (typeof ctx.inject === 'function') {
      ctx.inject(['memoryCqrs'], (scoped) => { memorySvc = scoped.memoryCqrs; return () => { memorySvc = null } })
      ctx.inject(['whaleGoals'], (scoped) => { goalsSvc = scoped.whaleGoals; return () => { goalsSvc = null } })
    }
    const memCtxDispose = sp.context({
      name: 'whale:memory',
      order: 400,
      text: () => {
        if (!memorySvc?.readHotCache) return ''
        const hot = memorySvc.readHotCache()
        return `[Memory Hot Cache | root: ${hot.rootDir} (read-only via fs tools; use session_event_read(sessionId, seq, before, after) for #seq anchors in notes/)]\n${hot.content.trimEnd()}`
      },
    })
    if (typeof memCtxDispose === 'function') disposers.push(memCtxDispose)

    const goalCtxDispose = sp.context({
      name: 'whale:goals',
      order: 410,
      text: () => {
        if (!goalsSvc?.activeSummaryLines) return ''
        const lines = goalsSvc.activeSummaryLines(15)
        return lines.length ? `[Active Goals]\n${lines.join('\n')}` : ''
      },
    })
    if (typeof goalCtxDispose === 'function') disposers.push(goalCtxDispose)
  }

  const dispose = () => {
    for (const fn of disposers) fn()
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, 'whale-head-agent: tools & runtime-context')
  }
  return dispose
}
