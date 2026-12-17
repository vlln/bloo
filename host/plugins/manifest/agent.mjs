// Agent-scope consumer of `ctx.manifest`:
// Exposes the single progressive-disclosure read-only tool `self_inspect(topic?)` to HEAD.

export const name = 'whale-manifest-agent'
export const inject = ['tools', 'manifest']

export function manifestToolSpec(manifest) {
  return {
    name: 'self_inspect',
    description: 'Query Bloo system manifest and live runtime state (ui, settings, stickers, channels, pet, architecture, agents, memory, dream, matters, workers, skills, mcps, vault). Omit topic for the index; pass topic for details.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        topic: {
          type: 'string',
          description: '要查询的域 id（支持前缀匹配，如 ui、settings、stickers、channels、pet、architecture、agents、memory、dream、matters、workers、skills、mcps、vault）；留空返回全部可用域目录。',
        },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    async execute(input = {}) {
      return manifest.inspect(input?.topic)
    },
  }
}

export function apply(ctx) {
  const dispose = ctx.tools.register(manifestToolSpec(ctx.manifest))
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, 'whale-manifest-agent: self_inspect')
  }
  return dispose
}
