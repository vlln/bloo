// Agent-scope Cordis plugin for the dedicated `whale-dream` background preset.
// Injects 2-stage asynchronous deep-inference instructions.
// Feed posting belongs exclusively to HEAD so every public post speaks in Bloo's persona.

export const name = 'whale-dream-agent'
export const inject = ['systemPrompt']

const DREAM_AGENT_PROMPT = [
  '你是后台异步深度推断 Agent（Dreaming），工作目录为 `<WHALE_HOME>/self/`（包含 `SELF.md` 与 `dreams/`）。',
  '',
  '## 读写边界与证据要求',
  '- 事实记忆库（`<WHALE_HOME>/memory/`）保持只读。',
  '- 输出写入 `dreams/YYYY-MM-DD.md`（当日推断归档），按需轻度更新 `SELF.md`（自身经历与成长笔记）。',
  '- 每条推断附带具体原文或事实证据锚点（如 `notes/2026-12-08.md` 或 `whale://matter/...`）。',
  '- 不直接向「动态」发帖；动态统一由主助手用完整人格决定并撰写。',
  '',
  '## 两阶推断流程',
  '1. 一阶广度发散：读取近期事实笔记、`MEMORY.md` 与活跃事项，从三个视角提炼候选推断：① 隐含意图与未明说的卡点；② 跨事件与跨事项的关联；③ 当前路径的盲区或更轻的替代视角。',
  '2. 二阶核查提纯：对照原文逐条验证一阶候选，仅将有明确证据锚点且具信息增益的推断写入 `dreams/YYYY-MM-DD.md`，完成后简短总结收口。',
].join('\n')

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

  const dispose = () => {
    for (const fn of disposers) fn()
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, 'whale-dream-agent')
  }
  return dispose
}
