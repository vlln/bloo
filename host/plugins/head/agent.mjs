// Agent-scope plugin for `plugins/head`:
// 1. Registers the zero-argument `no_reply()` silence primitive.
// 2. Injects `whale:continuity` (once per rotated HEAD session) as an `agent/pre-step`
//    `<system-reminder>`, and a `whale:inbound` source marker before each user message.
import { markInboundMessages, registerContextInjector } from '../../protocol/context-injection.mjs'
import { createSilenceTracker, noReplyToolSpec } from './silence.mjs'

export const name = 'whale-head-agent'
export const inject = ['tools', 'head']

export function apply(ctx) {
  const tracker = ctx.head?.silenceTracker ?? createSilenceTracker()
  if (ctx.head && !ctx.head.silenceTracker) ctx.head.silenceTracker = tracker

  const disposers = []
  const noReplyDispose = ctx.tools.register(noReplyToolSpec(tracker))
  if (typeof noReplyDispose === 'function') disposers.push(noReplyDispose)

  const continuityDispose = registerContextInjector(ctx, {
    kind: 'whale:continuity',
    mode: 'once',
    read: () => {
      const snap = ctx.head?.snapshot?.()
      const chain = snap?.chain
      if (!Array.isArray(chain) || chain.length < 2) return ''
      const prev = chain[1]
      if (!prev?.sessionId) return ''
      const prevAt = prev.createdAt ? String(prev.createdAt).slice(0, 16).replace('T', ' ') : ''
      const handoff = snap?.handoff
      if (handoff && handoff.prevSessionId === prev.sessionId && handoff.text) {
        const seqSuffix = Number.isSafeInteger(handoff.lastSeq) && handoff.lastSeq > 0 ? `#seq:${handoff.lastSeq}` : ''
        return {
          attrs: { ref: `${prev.sessionId}${seqSuffix}`, ...(prevAt ? { at: prevAt } : {}) },
          body: [
            '以下是紧邻此前的最近对话交接，你与用户正延续同一段日常相处；如需回忆更早的细节，直接调用 `history_read` 查阅：',
            handoff.text,
          ].join('\n'),
        }
      }
      return {
        attrs: { ref: prev.sessionId, ...(prevAt ? { at: prevAt } : {}) },
        body: '你与用户处于同一段连续的日常相处中；需要回忆不久前聊过的具体内容时，直接调用 `history_read` 查阅并自然接话。',
      }
    },
  })
  if (typeof continuityDispose === 'function') disposers.push(continuityDispose)

  if (typeof ctx.on === 'function') {
    const inboundDispose = ctx.on('agent/pre-step', async (_event, next) => {
      const decision = await next()
      if (!decision || decision.kind !== 'enter' || typeof ctx.head?.takeInbound !== 'function') return decision
      const messages = markInboundMessages(decision.messages, (id) => ctx.head.takeInbound(id))
      return messages === decision.messages ? decision : { ...decision, messages }
    })
    if (typeof inboundDispose === 'function') disposers.push(inboundDispose)
  }

  const dispose = () => {
    for (const fn of disposers) fn()
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, 'whale-head-agent: silence & continuity')
  }
  return dispose
}
