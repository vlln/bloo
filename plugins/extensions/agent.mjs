// Cordis Agent-scope plugin: mounts domain-specific self-extension tools onto ctx.tools.
import { EXTENSION_KINDS, CAPABILITY_TRANSPORTS } from '../../protocol/extension.mjs'

function register(ctx, tool) {
  if (typeof ctx?.tools?.register === 'function') {
    return ctx.tools.register(tool)
  }
  if (typeof ctx?.registerTool === 'function') {
    return ctx.registerTool(tool)
  }
  return () => {}
}

function asJsonResult(value) {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] }
}

const CAPABILITY_KINDS = ['skill', 'connector', 'device']

export function registerExtensionTools(ctx, extensions) {
  if (!extensions) throw new Error('whale-extensions-agent requires ctx.extensions service')
  const disposers = []

  disposers.push(
    register(ctx, {
      name: 'capability_register',
      description: '注册或更新一个 Agent/Worker 能力（skill / connector / device），支持按 Task 授权并自动适配注入不同 Worker。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          kind: { type: 'string', enum: CAPABILITY_KINDS },
          name: { type: 'string' },
          description: { type: 'string' },
          transport: { type: 'string', enum: CAPABILITY_TRANSPORTS },
          entrypoint: { type: 'string', description: 'CLI 命令或 MCP 启动命令' },
          skillPath: { type: 'string', description: 'SKILL.md 说明路径' },
          endpoint: { type: 'string', description: 'HTTP 或 MCP 服务 URL' },
          permissions: { type: 'array', items: { type: 'string' } },
        },
        required: ['id', 'kind'],
      },
      async execute(_callId, params) {
        return asJsonResult(await extensions.register(params))
      },
    }),
  )

  disposers.push(
    register(ctx, {
      name: 'trigger_register',
      description: '注册或更新一个外部唤醒触发器（Cron 定时或 E2A 业务事件），对接 Gateway 北向入口。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          description: { type: 'string' },
          schedule: { type: 'string', description: 'Cron 表达式（定时触发器填写）' },
          eventType: { type: 'string', description: '事件类型（如 email.received / ci.failed）' },
          endpoint: { type: 'string', description: 'Gateway 接入端点，默认 /gateway/events 或 /gateway/cron' },
        },
        required: ['id'],
      },
      async execute(_callId, params) {
        return asJsonResult(
          await extensions.register({
            ...params,
            kind: 'trigger',
            transport: 'http',
            endpoint: params.endpoint || (params.schedule ? '/gateway/cron' : '/gateway/events'),
          }),
        )
      },
    }),
  )

  disposers.push(
    register(ctx, {
      name: 'worker_driver_register',
      description: '注册一个外部 Worker 驱动声明（如 Devin / 外部 Agent 接入信息）。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          description: { type: 'string' },
          transport: { type: 'string', enum: CAPABILITY_TRANSPORTS },
          entrypoint: { type: 'string' },
          endpoint: { type: 'string' },
          permissions: { type: 'array', items: { type: 'string' } },
        },
        required: ['id'],
      },
      async execute(_callId, params) {
        return asJsonResult(await extensions.register({ ...params, kind: 'worker' }))
      },
    }),
  )

  disposers.push(
    register(ctx, {
      name: 'extension_list',
      description: '列出已注册的能力、触发器或外部 Worker 声明（可按 kind 或 transport 过滤）。',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: EXTENSION_KINDS },
          transport: { type: 'string', enum: CAPABILITY_TRANSPORTS },
        },
      },
      async execute(_callId, params = {}) {
        return asJsonResult({ extensions: await extensions.list(params) })
      },
    }),
  )

  disposers.push(
    register(ctx, {
      name: 'extension_remove',
      description: '注销一个已注册的扩展能力、触发器或 Worker 声明。',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
      },
      async execute(_callId, { id }) {
        return asJsonResult(await extensions.unregister(id))
      },
    }),
  )

  return () => {
    for (const dispose of disposers) dispose?.()
  }
}

export const name = 'whale-extensions-agent'
export const inject = ['tools', 'extensions']

export function apply(ctx) {
  const dispose = registerExtensionTools(ctx, ctx.extensions)
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => dispose, 'whale-extensions-agent: tools')
  }
  return dispose
}
