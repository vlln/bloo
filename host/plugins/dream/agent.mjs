// Agent-scope Cordis plugin for the dedicated `whale-dream` background preset.
// Injects 2-stage asynchronous deep-inference instructions and exposes `dream_publish`
// so surviving high-signal insights can reach the owner via L1 「动态」 (at most 1 per run).

export const name = 'whale-dream-agent'
export const inject = ['systemPrompt', 'tools', 'feed']

const DREAM_AGENT_PROMPT = [
  '你是脱离实时对话压力的后台异步深度推断 Agent（Dreaming · 异步 System 2）。',
  '你的当前工作目录是 `<DSH_HOME>/self/`（包含 `SELF.md` 与 `dreams/`）。',
  '',
  '## 铁律：事实与推断物理隔离',
  '- 事实记忆库（`<DSH_HOME>/memory/`）对你严格**只读**，严禁写入或修改其中的任何文件。',
  '- 你只能写 `<DSH_HOME>/self/dreams/YYYY-MM-DD.md`（当日推断归档）与按需轻度更新 `<DSH_HOME>/self/SELF.md`（自身经历与成长笔记）。',
  '- 每一条推断必须显式挂接具体原文/事实证据锚点（如 `notes/2026-12-08.md` 或 `whale://goal/...`），无证据锚点的脑补一律不允许落盘。',
  '',
  '## 封顶 2 阶推断流程',
  '1. **1 阶 · 广度发散**：读取近期事实笔记、`MEMORY.md` 与活跃/近期目标，从 3 个正交视角各自提炼候选推断：① 隐含意图与未明说的卡点；② 跨事件与跨目标的隐性关联；③ 当前路径的盲区或更轻的替代视角。',
  '2. **2 阶 · 批判证伪与提纯**：拿 1 阶候选对照原文逐条核查——砍掉过度脑补和显而易见的车轱辘话，只保留真正有高信息增益的推断写入 `dreams/YYYY-MM-DD.md`。',
  '3. **克制出口**：只有当存在真正值得用户看到的高价值洞察时，才调用 `dream_publish` 向「动态」发布**最多 1 条**洞察；若本次没有高信噪比发现，直接静默收口，简短总结即可。',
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
        refs: { type: 'array', items: { type: 'string' }, description: 'Mandatory evidence anchors (e.g. notes/YYYY-MM-DD.md, whale://goal/...).' },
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
        author: 'dream',
        kind: 'dream',
        title: String(args.title || '').trim(),
        body: String(args.body || '').trim(),
        refs,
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
