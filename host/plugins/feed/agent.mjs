// Agent-scope plugin for `plugins/feed`:
// Injects incremental diffs of recent feed activity (`whale:feed-recent`, mode: 'diff')
// so HEAD stays aware of new owner posts, likes, and comments asynchronously without
// triggering an unprompted chat turn. Reading full history or liking uses `channel_action(channel="feed", ...)`.
import { registerContextInjector } from '../../protocol/context-injection.mjs'

export const name = 'whale-feed-agent'
export const inject = ['feed']

export function apply(ctx) {
  const dispose = registerContextInjector(ctx, {
    kind: 'whale:feed-recent',
    from: 'channel/feed',
    mode: 'diff',
    clearWhenEmpty: true,
    read: () => {
      const entries = ctx.feed?.list?.({ limit: 5 })?.entries || []
      if (!entries.length) return ''
      const rows = entries.map((e) => ({
        id: e.id,
        author: e.author || 'whale',
        ts: e.ts,
        body: String(e.body || '').slice(0, 80),
        ...(e.media?.length ? { media: e.media.length } : {}),
        ...(e.card?.title ? { card: e.card.title } : {}),
        ...(e.liked ? { liked: true } : {}),
        ...(e.comments?.length ? { comments: e.comments.length } : {}),
      }))
      return JSON.stringify(rows)
    },
  })
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, 'whale-feed-agent: context')
  }
  return dispose
}
