// Cordis Agent-scope plugin: the `note` tool. It only reaches the configured notes store.
import { defineTool } from '@deepseek-ai/dsh-tools'
import { NOTE_STATUSES, NOTE_TYPES } from '../../protocol/notes.mjs'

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

export function registerNoteTool(ctx, notes) {
  if (!notes) throw new Error('whale-notes-agent requires ctx.notes service')
  const actions = {
    list: ({ dir, query, limit }) => notes.list({ dir, query, limit }),
    read: ({ path }) => notes.read(path),
    history: ({ path }) => notes.history(path),
    create: ({ path, title, type, domain, text, status, links }, source) => notes.create({ path, title, type, domain, text, status, links, source }),
    append: ({ path, text }, source) => notes.append({ path, text, source }),
    update: ({ path, text }, source) => notes.update({ path, text, source }),
    move: ({ path, to, domain, status }, source) => notes.move({ path, to, domain, status, source }),
    link: ({ path, links }, source) => notes.link({ path, links, source }),
    restore: ({ path, version }, source) => notes.restore({ path, version, source }),
  }
  return ctx.tools.register(defineTool({
    name: 'note',
    description: '读写他的笔记库（一个配置好的 Markdown 目录，可以是 Obsidian vault）。只碰笔记，不碰代码、配置和工作区。往已有笔记里记东西用 append，先 list 找到对的那篇再写，不要凭印象编路径；没有合适的才 create。每次改动宿主都留版本，写错了用 history + restore 退回。不能删除。',
    parameters: {
      action: { type: 'string', enum: Object.keys(actions), required: true },
      path: str('笔记相对路径，以 .md 结尾，例如 Projects/whale-girl-bot.md；list 之外的操作都要填（create 可只给 title + domain）'),
      text: str('create/append/update 的正文（Markdown）。append 只写要追加的那几行'),
      title: str('create：标题'),
      type: { type: 'string', enum: NOTE_TYPES, description: 'create 必填：idea 灵感 / journal 日记 / excerpt 摘抄 / record 记录 / doc 文档' },
      domain: str('create 必填、move 可选：所属领域或项目名'),
      status: { type: 'string', enum: NOTE_STATUSES, description: 'inbox 还没归置 / filed 已归置' },
      to: str('move：新的相对路径'),
      links: { type: 'array', items: { type: 'string' }, description: 'create/link：关联的笔记路径或 task:<Task ID>' },
      version: { type: 'integer', description: 'restore：history 里的版本号' },
      dir: str('list：只看这个子目录'), query: str('list：按路径或正文关键词过滤'),
      limit: { type: 'integer', description: 'list：最多返回几条' },
    },
    output,
    async execute(args, execution) {
      try {
        const run = actions[args?.action]
        if (!run) throw new Error('Unknown note action')
        return JSON.parse(JSON.stringify({ ok: true, ...await run(args, origin(execution)) }))
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) }
      }
    },
  }))
}

export const name = 'whale-notes-agent'
export const inject = ['tools', 'notes']

export function apply(ctx) {
  const dispose = registerNoteTool(ctx, ctx.notes)
  if (typeof ctx?.effect === 'function') ctx.effect(() => () => dispose?.(), 'whale-notes-agent: tool')
  return dispose
}
