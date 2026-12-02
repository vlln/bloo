// Agent-scope plugin for `plugins/head`:
// 1. Registers the zero-argument `no_reply()` silence primitive.
// 2. Contributes `[Continuity]` rotate handoff context & `whale:turn` dynamic tail via `ctx.systemPrompt.context()`.
import { formatTurnContext } from '../../protocol/quote-reply.mjs'
import { createSilenceTracker, noReplyToolSpec } from './silence.mjs'

export const name = 'whale-head-agent'
export const inject = ['tools', 'head', 'systemPrompt']

export function apply(ctx) {
  const tracker = ctx.head?.silenceTracker ?? createSilenceTracker()
  if (ctx.head && !ctx.head.silenceTracker) ctx.head.silenceTracker = tracker

  const disposers = []
  const noReplyDispose = ctx.tools.register(noReplyToolSpec(tracker))
  if (typeof noReplyDispose === 'function') disposers.push(noReplyDispose)

  const sp = ctx.systemPrompt
  if (sp && typeof sp.context === 'function') {
    const continuityCtxDispose = sp.context({
      name: 'whale:continuity',
      order: 405,
      text: () => {
        const snap = ctx.head?.snapshot?.()
        const chain = snap?.chain
        if (!Array.isArray(chain) || chain.length < 2) return ''
        const prev = chain[1]
        if (!prev?.sessionId) return ''
        const prevAt = prev.createdAt ? `（${String(prev.createdAt).slice(0, 16).replace('T', ' ')}）` : ''
        const handoff = snap?.handoff
        if (handoff && handoff.prevSessionId === prev.sessionId && handoff.text) {
          const seqSuffix = Number.isSafeInteger(handoff.lastSeq) && handoff.lastSeq > 0 ? `#seq:${handoff.lastSeq}` : ''
          return [
            `[Continuity | ref: ${prev.sessionId}${seqSuffix}${prevAt}]`,
            '以下是紧邻此前的最近对话交接，你与用户正延续同一段日常相处；如需回忆更早的细节，直接调用 `history_read` 查阅：',
            handoff.text,
          ].join('\n')
        }
        return `[Continuity | ref: ${prev.sessionId}${prevAt}]\n你与用户处于同一段连续的日常相处中；需要回忆不久前聊过的具体内容时，直接调用 \`history_read\` 查阅并自然接话。`
      },
    })
    if (typeof continuityCtxDispose === 'function') disposers.push(continuityCtxDispose)

    const turnCtxDispose = sp.context({
      name: 'whale:turn',
      order: 900,
      text: () => formatTurnContext(ctx.head?.getTurnContext?.()),
    })
    if (typeof turnCtxDispose === 'function') disposers.push(turnCtxDispose)
  }

  const dispose = () => {
    for (const fn of disposers) fn()
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, 'whale-head-agent: silence & continuity')
  }
  return dispose
}
