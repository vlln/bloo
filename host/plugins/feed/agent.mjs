// Agent-scope plugin for `plugins/feed`:
// Injects recent liked feed entries passively via context injection (`agent/pre-step`)
// so HEAD knows the owner's preferences without waking an extra turn.
// Outbound replies/posts to `feed` go through the unified `channel_send(channel="feed", ...)` tool.
import { registerContextInjector } from '../../protocol/context-injection.mjs'

export const name = 'whale-feed-agent'
export const inject = ['feed']

export function apply(ctx) {
  const dispose = registerContextInjector(ctx, {
    name: 'whale-feed-likes',
    sourceKind: 'whale:feed-likes',
    mode: 'snapshot',
    render() {
      const entries = ctx.feed?.list?.({ limit: 30 })?.entries || []
      const liked = entries.filter((e) => e.liked).slice(0, 8)
      if (!liked.length) return ''
      const lines = liked.map((e) => `- [${e.kind}] ${e.title || e.id} (whale://feed/${e.id})`)
      return `[whale:feed-likes] 用户近期在「动态」点过喜欢的条目（静默偏好信号，无需专门回复）：\n${lines.join('\n')}`
    },
  })
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, 'whale-feed-agent: context')
  }
  return dispose
}
