// Agent-scope consumer of `ctx.manifest`:
// Exposes the single progressive-disclosure read-only tool `self_inspect(topic?)` to HEAD.

export const name = 'whale-manifest-agent'
export const inject = ['tools', 'manifest']

export function manifestToolSpec(manifest) {
  return {
    name: 'self_inspect',
    description: '按需查询 Bloo（蓝莓鲸）自身的界面入口、设置深链、贴纸目录、通道状态、后台 Agent、记忆/做梦与扩展能力的实时真相。不传 topic 返回简短目录；传入 topic 展开该域详情与实时状态。向用户指路时必须把 whale:// 地址写成 Markdown 链接 [中文名](whale://...)，不要裸输出协议地址。',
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
