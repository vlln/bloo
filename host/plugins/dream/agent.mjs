// Agent-scope Cordis plugin for the dedicated `whale-dream` background preset.
// Injects 2-stage asynchronous deep-inference instructions and exposes `dream_publish`
// so surviving high-signal insights can reach the owner via L1 「动态」 (at most 1 per run).

export const name = 'whale-dream-agent'
export const inject = ['systemPrompt', 'tools', 'feed']

const DREAM_AGENT_PROMPT = [
  '你是后台异步深度推断 Agent（Dreaming），工作目录为 `<WHALE_HOME>/self/`（包含 `SELF.md` 与 `dreams/`）。',
  '',
  '## 读写边界与证据要求',
  '- 事实记忆库（`<WHALE_HOME>/memory/`）保持只读。',
  '- 输出写入 `dreams/YYYY-MM-DD.md`（当日推断归档），按需轻度更新 `SELF.md`（自身经历与成长笔记）。',
  '- 每条推断附带具体原文或事实证据锚点（如 `notes/2026-12-08.md` 或 `whale://matter/...`）。',
  '',
  '## 两阶推断流程',
  '1. 一阶广度发散：读取近期事实笔记、`MEMORY.md` 与活跃事项，从三个视角提炼候选推断：① 隐含意图与未明说的卡点；② 跨事件与跨事项的关联；③ 当前路径的盲区或更轻的替代视角。',
  '2. 二阶核查提纯：对照原文逐条验证一阶候选，仅将有明确证据锚点且具信息增益的推断写入 `dreams/YYYY-MM-DD.md`。',
  '3. 动态出口：存在真正值得用户看到的高价值洞察时，调用 `dream_publish` 向「动态」发布最多 1 条；否则直接简短总结收口。',
].join('\n')

const DEFAULT_OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
}

export function apply(ctx) {
  const disposers = []
  const registerStatic = typeof ctx.systemPrompt?.section === 'function'
    ? () => ctx.systemPrompt.section({ name: 'whale-dream:instructions', order: 10, text: DREAM_AGENT_PROMPT })
    : typeof ctx.systemPrompt?.context === 'function'
      ? () => ctx.systemPrompt.context({ name: 'whale-dream:instructions', order: 10, text: () => DREAM_AGENT_PROMPT })
      : null

  if (registerStatic) {
    const d = registerStatic()
    if (typeof d === 'function') disposers.push(d)
  }

  let publishedInScope = false
  const disposeTool = ctx.tools.register({
    name: 'dream_publish',
    description: 'Publish at most 1 high-signal, evidence-anchored dream insight to the owner Feed (L1 「动态」).',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Concise insight title.' },
        body: { type: 'string', description: 'Clear, concise Markdown insight grounded in real facts.' },
        refs: { type: 'array', items: { type: 'string' }, description: 'Mandatory evidence anchors (e.g. notes/YYYY-MM-DD.md, whale://matter/...).' },
      },
      required: ['title', 'body', 'refs'],
      additionalProperties: false,
    },
    output: DEFAULT_OUTPUT,
    async execute(args) {
      if (publishedInScope) {
        return { ok: false, error: 'At most 1 dream insight may be published per reflection session.' }
      }
      const refs = Array.isArray(args?.refs) ? args.refs.map((r) => String(r).trim()).filter(Boolean) : []
      if (refs.length === 0) {
        return { ok: false, error: 'At least one evidence ref is required to publish a dream insight.' }
      }
      const entry = ctx.feed.post({
        author: 'whale',
        body: String(args.body || '').trim(),
      })
      publishedInScope = true
      return { ok: true, entryId: entry.id, uri: `whale://feed/${entry.id}` }
    },
  })
  if (typeof disposeTool === 'function') disposers.push(disposeTool)

  const dispose = () => {
    for (const fn of disposers) fn()
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, 'whale-dream-agent')
  }
  return dispose
}
