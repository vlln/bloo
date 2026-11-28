// Agent-scope plugin for plugins/head:
// 1. Registers `no_reply()` silence primitive and unified `history_read` read-only history tool.
// 2. Contributes KV-cache-friendly runtime context snapshots (MEMORY.md, Continuity handoff, active Goals)
//    via dsh's native ctx.systemPrompt.context() mechanism (never mutates static System Prompt prefix).
import { createSilenceTracker, noReplyToolSpec } from './silence.mjs'
import { historyReadToolSpec } from '../../lib/history-read.mjs'

export const name = 'whale-head-agent'
export const inject = ['tools', 'head', 'systemPrompt']

export function apply(ctx) {
  const tracker = ctx.head?.silenceTracker ?? createSilenceTracker()
  if (ctx.head && !ctx.head.silenceTracker) ctx.head.silenceTracker = tracker

  const disposers = []
  const noReplyDispose = ctx.tools.register(noReplyToolSpec(tracker))
  if (typeof noReplyDispose === 'function') disposers.push(noReplyDispose)
  const historyDispose = ctx.tools.register(historyReadToolSpec(ctx))
  if (typeof historyDispose === 'function') disposers.push(historyDispose)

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
        return `[Memory Hot Cache | root: ${hot.rootDir} (read-only via fs tools; use history_read(ref="<id>#seq:<n>") for #seq anchors in notes/)]\n${hot.content.trimEnd()}`
      },
    })
    if (typeof memCtxDispose === 'function') disposers.push(memCtxDispose)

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
