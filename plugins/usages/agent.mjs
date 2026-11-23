// Cordis Agent-scope plugin: the `housekeeping` tool. It only works inside a run whose trigger
// holds the housekeeping permission (the built-in nightly cleanup, or a routine the user granted
// it to on a confirmation card); in any other turn the host refuses it.
import { defineTool } from '@deepseek-ai/dsh-tools'

const str = (description) => ({ type: 'string', description })
const output = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
}

/** The request id of the input this turn is answering: a trigger run carries its run id there. */
export function turnRequestId(execution) {
  const events = execution?.agent?.session?.snapshotEvents?.() ?? []
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const { type, data } = events[index]
    const messages = type === 'user/message' ? [data] : type === 'agent/inbox/spliced' ? [...(data?.inserted ?? [])].reverse() : []
    const message = messages.find((entry) => ['user', 'retry', 'sdk', 'headless'].includes(entry?.source?.kind))
    if (message) return message.source.rpcId ?? null
  }
  return null
}

export function registerHousekeepingTool(ctx, housekeeping) {
  if (!housekeeping) throw new Error('whale-usages-agent requires ctx.housekeeping service')
  const actions = ['review', 'close', 'file', 'report']
  return ctx.tools.register(defineTool({
    name: 'housekeeping',
    description: '例行清理专用，只在宿主的例行触发（如夜间清理）叫醒你并要求清理时使用；平时的对话里不要调用，会被拒绝。review 列出过期项、还开着的事项、没人注意的问题和最近说过的话；close 关掉 review 标为过期的一项；file 补记说过但没记录的事；report 报一件他该知道的问题（每次运行只能一件，由宿主在合适的时间提醒他）。',
    parameters: {
      action: { type: 'string', enum: actions, required: true },
      ref: str('close：review 的 stale 里那一项的 ref，原样照抄'),
      reason: str('close：一句话写清为什么关'),
      kind: { type: 'string', enum: ['reminder', 'task'], description: 'file：有明确时间的记成 reminder，否则记成 task' },
      text: str('file：要补记的事，一句话，保留人名、物件和时间'),
      dueAt: str('file reminder：带时区的 ISO 时间；不填用 review 返回的 defaultDueAt'),
      evidence: str('file：依据，照抄 said 里的那句话'),
      problem: str('report：一句话写清是哪件事、等了多久、需要他做什么'),
    },
    output,
    async execute(args, execution) {
      try {
        if (!actions.includes(args?.action)) throw new Error('Unknown housekeeping action')
        const run = await housekeeping.authorize(turnRequestId(execution))
        const { action, ...input } = args
        return JSON.parse(JSON.stringify({ ok: true, ...await housekeeping[action](run, input) }))
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) }
      }
    },
  }))
}

export const name = 'whale-usages-agent'
export const inject = ['tools', 'housekeeping']

export function apply(ctx) {
  const dispose = registerHousekeepingTool(ctx, ctx.housekeeping)
  if (typeof ctx?.effect === 'function') ctx.effect(() => () => dispose?.(), 'whale-usages-agent: tool')
  return dispose
}
