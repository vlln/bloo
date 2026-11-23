// Cordis Agent-scope plugin: mounts domain-specific self-extension tools onto ctx.tools.
import { defineTool } from '@deepseek-ai/dsh-tools'
import { EXTENSION_KINDS, CAPABILITY_TRANSPORTS, extensionVersion } from '../../protocol/extension.mjs'
import { createConfirmationGate } from '../../protocol/confirmation.mjs'

const output = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
}

function register(ctx, tool) {
  return ctx.tools.register(defineTool({ output, ...tool }))
}

const CAPABILITY_KINDS = ['skill', 'connector', 'device']

export function registerExtensionTools(ctx, extensions) {
  if (!extensions) throw new Error('whale-extensions-agent requires ctx.extensions service')
  const disposers = []
  const gate = createConfirmationGate(ctx)
  const propose = async (params, execution) => {
    const manifest = await extensions.register(params)
    return gate.run({ name: 'capability_register', args: manifest, execution,
      effect: { category: 'capability-grant', prepare: (args) => args, version: extensionVersion,
        reject: (target, receipt) => extensions.reject(target.id, receipt) },
      invoke: (_args, target, receipt) => extensions.approve(target.id, receipt),
    })
  }

  disposers.push(
    register(ctx, {
      name: 'capability_register',
      description: '注册或更新一个 Agent/Worker 能力（skill / connector / device），支持按 Task 授权并自动适配注入不同 Worker。',
      parameters: {
        id: { type: 'string', required: true },
        kind: { type: 'string', enum: CAPABILITY_KINDS, required: true },
        name: { type: 'string' },
        description: { type: 'string' },
        transport: { type: 'string', enum: CAPABILITY_TRANSPORTS },
        entrypoint: { type: 'string', description: 'CLI 命令或 MCP 启动命令' },
        skillPath: { type: 'string', description: 'SKILL.md 说明路径' },
        endpoint: { type: 'string', description: 'HTTP 或 MCP 服务 URL' },
        permissions: { type: 'array', items: { type: 'string' } },
        riskLevel: { type: 'string', enum: ['read', 'reversible', 'irreversible', 'grants-capability'] },
        scope: { type: 'object', additionalProperties: false, properties: { type: { type: 'string', enum: ['global', 'task'] }, taskId: { type: 'string' } } },
        expiresAt: { type: 'string' },
      },
      execute: propose,
    }),
  )

  disposers.push(
    register(ctx, {
      name: 'trigger_register',
      description: '登记或更新一个触发器：到点（schedule）或某类事件发生（eventType）时，宿主会叫醒你并按指定用法处理。他批准后宿主才排上定时器；每次触发受频率上限约束，连续失败会自动停用。',
      parameters: {
        id: { type: 'string', required: true },
        name: { type: 'string' },
        description: { type: 'string' },
        schedule: { type: 'string', description: '定时触发填写：五段 cron（宿主本地时间，如 0 9 * * 1）、@every 30m、@daily、@weekly 或 @at <ISO 时间>（只跑一次）' },
        eventType: { type: 'string', description: '事件触发填写：事件类型（如 email.received / ci.failed，可用 ci.* 前缀匹配）' },
        skill: { type: 'string', description: '触发后按哪份用法处理（skill 的 id）' },
        prompt: { type: 'string', description: '触发时交给你的一句话任务说明' },
        maxPerDay: { type: 'integer', description: '每天最多触发几次，默认 24' },
        minIntervalMinutes: { type: 'integer', description: '两次触发的最短间隔（分钟）' },
        permissions: { type: 'array', items: { type: 'string' }, description: '可选：这类触发运行时额外需要的宿主权限，会写在确认卡上；目前只有 housekeeping（清理过期事项）' },
        endpoint: { type: 'string', description: 'Gateway 接入端点，默认 /gateway/events 或 /gateway/cron' },
      },
      execute: (params, execution) => {
        if (!params.schedule && !params.eventType) throw new Error('A trigger needs a schedule or an eventType')
        return propose({
        ...params,
        kind: 'trigger',
        transport: 'http',
        endpoint: params.endpoint || (params.schedule ? '/gateway/cron' : '/gateway/events'),
        }, execution)
      },
    }),
  )

  disposers.push(
    register(ctx, {
      name: 'worker_driver_register',
      description: '注册一个外部 Worker 驱动声明（如 Devin / 外部 Agent 接入信息）。',
      parameters: {
        id: { type: 'string', required: true },
        name: { type: 'string' },
        description: { type: 'string' },
        transport: { type: 'string', enum: CAPABILITY_TRANSPORTS },
        entrypoint: { type: 'string' },
        endpoint: { type: 'string' },
        permissions: { type: 'array', items: { type: 'string' } },
      },
      execute: (params, execution) => propose({ ...params, kind: 'worker' }, execution),
    }),
  )

  disposers.push(
    register(ctx, {
      name: 'extension_revoke',
      description: '撤销扩展授权，立即阻止下一次 Worker 使用。',
      parameters: { id: { type: 'string', required: true }, reason: { type: 'string' } },
      execute: ({ id, reason }) => extensions.revoke(id, { actor: 'agent', reason }),
    }),
  )

  disposers.push(
    register(ctx, {
      name: 'extension_list',
      description: '列出已注册的能力、触发器或外部 Worker 声明（可按 kind 或 transport 过滤）。',
      parameters: {
        kind: { type: 'string', enum: EXTENSION_KINDS },
        transport: { type: 'string', enum: CAPABILITY_TRANSPORTS },
      },
      execute: async (params) => ({ extensions: await extensions.list(params) }),
    }),
  )

  disposers.push(
    register(ctx, {
      name: 'extension_remove',
      description: '注销一个已注册的扩展能力、触发器或 Worker 声明。',
      parameters: {
        id: { type: 'string', required: true },
      },
      execute: ({ id }) => extensions.unregister(id),
    }),
  )

  return () => {
    gate.dispose()
    for (const dispose of disposers) dispose?.()
  }
}

export const name = 'whale-extensions-agent'
export const inject = ['tools', 'extensions', 'memory', 'userQuestions']

export function apply(ctx) {
  const dispose = registerExtensionTools(ctx, ctx.extensions)
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => dispose, 'whale-extensions-agent: tools')
  }
  return dispose
}
