// Agent-scope Cordis plugin for `plugins/feed`:
// Gives HyperAgent `feed_reply` so she can reply directly under a Feed post when the owner
// leaves a comment on the `feed` surface, keeping the interaction in-place.

export const name = 'whale-feed-agent'
export const inject = ['tools', 'feed']

const DEFAULT_OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
}

export function apply(ctx) {
  const disposeTool = ctx.tools.register({
    name: 'feed_reply',
    description: 'Reply directly under a Feed post (in-place on the feed surface) when the owner leaves a comment there.',
    parameters: {
      type: 'object',
      properties: {
        entryId: { type: 'string', description: 'Feed entry id (e.g. fd_...) or whale://feed/<id>.' },
        body: { type: 'string', description: 'Short, natural reply to post as a comment under that feed entry.' },
      },
      required: ['entryId', 'body'],
      additionalProperties: false,
    },
    output: DEFAULT_OUTPUT,
    async execute(args) {
      const rawId = String(args?.entryId || '').trim().replace(/^whale:\/\/feed\//i, '')
      const { comment } = ctx.feed.addComment(rawId, { author: 'whale', body: args?.body })
      return { ok: true, entryId: rawId, commentId: comment.id }
    },
  })
  const dispose = () => {
    if (typeof disposeTool === 'function') disposeTool()
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, 'whale-feed-agent: tools')
  }
  return dispose
}
