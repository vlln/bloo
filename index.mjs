// Whale Girl — host half.
//
// Two jobs: prove the package loaded, and own the waking clock. The clock lives
// here (host scope), not in the preset: it must run once per host, not once per
// agent scope. The preset's self-reference mounts this file a second time in an
// agent scope; that mount registers the model-facing tools instead.

import { defineTool } from '@deepseek-ai/dsh-tools'
import { Config, startLife } from './life.mjs'
import { connectTarget, loadTargets, pairUrl } from './lib/remote.mjs'

export { Config }
export const name = 'whale-girl-bot'
export const inject = ['sessionController', 'llm', 'agentDefaultModel', 'sessionProjections', 'workspaceRegistry']

const OTHER_HOST = {
  name: 'other_host',
  description: [
    '另一个正在运行的本机 DSH 宿主。actions：',
    'pair（用户把那边启动时打印的地址发过来，用它换一次登录状态并记住；url 传地址）、',
    'list（列出那个宿主上的会话，含标题、是否在跑）、',
    'read（读某个会话最近几句，session 传 id）、',
    'say（往某个会话里说一句，text 传内容）、',
    'stop（停掉某个会话正在跑的回合）。',
    'target 省略时用第一个目标。配好之后，宿主重启、换 token 都不用重新配对。',
  ].join(''),
  parameters: {
    action: { type: 'string', required: true, description: 'pair / list / read / say / stop' },
    url: { type: 'string', description: '那个宿主打印出来的地址（pair 需要）' },
    target: { type: 'string', description: '目标的 label 或地址；省略用第一个' },
    session: { type: 'string', description: '会话 id（read/say/stop 需要）' },
    text: { type: 'string', description: '要对那边说的话（say 需要）' },
    limit: { type: 'number', description: 'read 取最近几条，默认 8' },
  },
  output: {
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ok: { type: 'boolean', required: true },
        action: { type: 'string', required: true },
        target: { type: 'string' },
        summary: { type: 'string', required: true },
        error: { type: 'string' },
      },
    },
    render: (_args, value) => [{ type: 'text', text: String(value?.summary ?? '') }],
  },
  async execute(args) {
    const action = String(args?.action ?? '').trim()
    const out = { ok: false, action, summary: '' }

    if (action === 'pair') {
      const url = String(args?.url ?? '').trim()
      if (!url) return { ...out, summary: '把那个宿主打印出来的启动地址给我。' }
      try {
        const { target, sessions } = await pairUrl(url)
        out.target = target.label
        return { ...out, ok: true, summary: `接上了，${target.label} 那边有 ${sessions.length} 个会话。` }
      } catch (err) {
        return { ...out, summary: String(err?.message ?? err) }
      }
    }

    const targets = await loadTargets()
    if (!targets.length) return { ...out, summary: '还没接任何宿主。把那边打印出来的启动地址给我，我来配对。' }
    const wanted = String(args?.target ?? '').trim()
    const target = wanted ? targets.find((item) => item.label === wanted || item.origin === wanted || item.origin === `http://${wanted}`) : targets[0]
    if (!target) return { ...out, summary: `没有这个目标：${wanted}` }
    out.target = target.label

    let remote
    try {
      remote = await connectTarget(target)
    } catch (err) {
      return { ...out, summary: `接不上 ${target.label}：${String(err?.message ?? err)}` }
    }
    if (!remote.connected) {
      if (remote.status.auth === 'expired') return { ...out, summary: `这个目标需要重新配对：登录状态过期了。把它现在打印出来的启动地址给我。` }
      if (remote.status.auth === 'unreachable') return { ...out, summary: `这个目标需要重新配对：${target.origin} 现在没有响应（端口可能变了，或者宿主没在跑）。把它现在打印出来的启动地址给我。` }
      return { ...out, summary: `接不上 ${target.label}：${remote.status.error || '未知原因'}` }
    }

    try {
      if (action === 'list') {
        const sessions = await remote.list()
        if (!sessions.length) return { ...out, ok: true, summary: `${target.label}：没有会话。` }
        const lines = sessions.slice(0, 20).map((item) => {
          const title = item.title || '(无标题)'
          return `- ${title} · ${item.running ? '正在跑' : '空闲'}${item.agentPreset ? ` · ${item.agentPreset}` : ''} · ${item.sessionId}`
        })
        return { ...out, ok: true, summary: `${target.label}：${sessions.length} 个会话\n${lines.join('\n')}` }
      }
      if (action === 'read') {
        const session = String(args?.session ?? '').trim()
        if (!session) return { ...out, summary: 'read 需要 session。' }
        const page = await remote.read(session, { limit: Number(args?.limit) || 8 })
        const lines = page.messages.map((message) => `${message.role === 'user' ? '对方' : '她'}：${message.text.slice(0, 200)}`)
        return {
          ...out,
          ok: true,
          summary: `「${page.title || session}」${page.running ? '（正在跑）' : ''}\n${lines.join('\n') || '（没有可读的消息）'}`,
        }
      }
      if (action === 'say') {
        const session = String(args?.session ?? '').trim()
        const text = String(args?.text ?? '').trim()
        if (!session || !text) return { ...out, summary: 'say 需要 session 和 text。' }
        const result = await remote.say(session, text)
        return {
          ...out,
          ok: true,
          summary: result.reply ? `已经说给她听了。她回：${result.reply.slice(0, 300)}` : '已经送到，她还没回。',
        }
      }
      if (action === 'stop') {
        const session = String(args?.session ?? '').trim()
        if (!session) return { ...out, summary: 'stop 需要 session。' }
        await remote.stop(session)
        return { ...out, ok: true, summary: '已经让她停下那个回合。' }
      }
      return { ...out, summary: `不认识的动作：${action}` }
    } catch (err) {
      return { ...out, summary: `没做成：${String(err?.message ?? err)}` }
    }
  },
}

/**
 * Register the remote-channel tool in the mounting scope. The host row has no
 * `tools` service, so this only runs for the preset's agent scope.
 * @param ctx - mounting scope.
 */
function registerOtherHost(ctx) {
  ctx.inject(['tools'], (scoped) => {
    scoped.tools.register(defineTool(OTHER_HOST))
  })
}

export function apply(ctx, config) {
  startLife(ctx, config)
  registerOtherHost(ctx)
}
