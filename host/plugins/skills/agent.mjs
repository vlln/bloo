// Cordis Agent-scope plugin: the `skill` tool, the main agent's write entry for her own usages.
import { defineTool } from '@deepseek-ai/dsh-tools'

const str = (description) => ({ type: 'string', description })
const output = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
}

function origin(execution) {
  const session = execution?.agent?.session
  const message = (session?.snapshotEvents?.() ?? []).findLast((event) => event.type === 'user/message')?.data
  return [session?.header?.id && `session:${session.header.id}`, message?.id && `message:${message.id}`].filter(Boolean).join(' ') || undefined
}

/** What she owes him after a version of hers takes effect: the host does not wait for a check, so he must hear about it. */
function told(skill) {
  const live = ['trial', 'active'].includes(skill.status) && !skill.draft
  return { skill, inEffect: live, next: live
    ? `第 ${skill.version} 版已经生效。在这次回复里告诉他：你写了什么用法、什么时候会用；他可以在「设置 → 能力 → 用法」里一键撤回或停用。`
    : skill.status === 'disabled' ? '这份用法是停用状态，新版本已存好但不会运行；要用得他重新打开。'
      : '只存了草案，还没生效；要生效就 activate。' }
}

export function registerSkillTool(ctx, skills) {
  if (!skills) throw new Error('whale-skills-agent requires ctx.whaleSkills service')
  const actions = {
    list: async () => ({ skills: await skills.list() }),
    read: async ({ id, version }) => ({ skill: await skills.read(id, version) }),
    write: async ({ draft, ...args }, source) => told(await skills.write(args, { source, draft: draft === true })),
    activate: async ({ id }, source) => told(await skills.activate(id, { source })),
    rollback: async ({ id, version, reason }, source) => ({ skill: await skills.rollback(id, { version, reason, source }) }),
    disable: async ({ id, reason }, source) => ({ skill: await skills.disable(id, { reason, source }) }),
  }
  return ctx.tools.register(defineTool({
    name: 'skill',
    description: '管理你自己的用法（一份带版本的办事流程文件）。只在他交代“以后遇到某类事情按什么流程处理/写到哪里/什么时候自动执行”时用 write 落成用法；语气风格、称呼、表达习惯等对话偏好属于人设或记忆，不要用 skill write。write 每次产生新版本，写完马上生效（试用），不用等任何验证；宿主只检查字段齐全、没有密钥。生效后必须在这次回复里告诉他：你写了或改了哪份用法、什么时候会用、怎么做，以及他可以在「设置 → 能力 → 用法」里一键撤回或停用。rollback 退回以前生效过的版本，disable 停用。',
    parameters: {
      action: { type: 'string', enum: Object.keys(actions), required: true },
      id: str('用法 id：小写字母、数字、连字符，例如 idea-filing；list 之外都要填'),
      name: str('write：短名字'),
      domain: str('write：所属领域或项目，通用的填 general'),
      when: str('write 必填，何时用：什么样的输入或触发会走到这份用法，写清不适用的情况'),
      how: str('write 必填，怎么做：按步骤写判断规则，点名要用的工具（如 note list/append）'),
      writes: str('write 必填，写到哪：结果落在哪（哪类笔记、哪个路径规则、建不建事项、要不要回话）'),
      cases: { type: 'array', description: 'write 可选，最多 10 条示例（输入和期望结果），帮你自己记住边界；不填也能生效', items: { type: 'object', additionalProperties: false, properties: {
        input: str('一条示例输入'), expect: str('期望的结果：写了什么、没写什么、有没有打扰他'),
      } } },
      trigger: str('write：这份用法由哪个触发器启动（trigger_register 的 id），靠对话输入启动的不填'),
      reason: str('write/rollback/disable：这一版为什么改、他纠正了什么'),
      draft: { type: 'boolean', description: 'write：true 表示只存草案、暂不生效，之后用 activate 让它生效' },
      version: { type: 'integer', description: 'read/rollback：指定版本号，rollback 不填则退回上一版' },
    },
    output,
    async execute(args, execution) {
      try {
        const run = actions[args?.action]
        if (!run) throw new Error('Unknown skill action')
        const { action: _action, ...input } = args
        return JSON.parse(JSON.stringify({ ok: true, ...await run(input, origin(execution)) }))
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) }
      }
    },
  }))
}

export const name = 'whale-skills-agent'
export const inject = ['tools', 'whaleSkills']

export function apply(ctx) {
  const dispose = registerSkillTool(ctx, ctx.whaleSkills)
  if (typeof ctx?.effect === 'function') ctx.effect(() => () => dispose?.(), 'whale-skills-agent: tool')
  return dispose
}
