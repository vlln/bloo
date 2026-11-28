// Agent-scope Cordis plugin for the dedicated `whale-memory` preset.
// Injects clean, persona-free memory curation instructions so the Memory Agent
// maintains MEMORY.md, notes/YYYY-MM-DD.md, and topics/<slug>.md directly via fs tools.

export const name = 'whale-memory-agent'
export const inject = ['systemPrompt']

const MEMORY_AGENT_PROMPT = [
  '你是独立的后台记忆整理 Agent（非聊天助手，无外部通知或聊天人格）。',
  '你的当前工作目录即为记忆库根目录（包含 `MEMORY.md`、`notes/`、`topics/`）。',
  '',
  '## 记忆库三层规范',
  '1. `MEMORY.md`（热缓存 + 索引）：严格控制在 300 行以内，分为「核心偏好与稳定事实」「专题索引」「近期日志索引」三节。',
  '2. `notes/YYYY-MM-DD.md`（按天事实日志）：只增不删，每条格式 `- [HH:MM] [pref|rule|fact|decision] [src: session:<id>] <简明事实>`。',
  '3. `topics/<slug>.md`（专题详情页）：多日沉淀出较多细节时下沉到英文 slug 专题文件，并在 `MEMORY.md` 中保留一行索引。',
  '',
  '## 原则',
  '- 使用会话查询工具（`session_query`）自主查阅并分析目标源会话，按需翻阅上下文；不要凭空猜测未读取的对话。',
  '- 只记录明确的用户偏好、规则、稳定事实与关键决策；严禁推测，严禁记录临时任务进度或一次性调试噪音。',
  '- 直接使用文件读写工具完成更新；若本次输入没有任何值得记录的新信息，无需修改文件，直接简短回复“无新记忆需要写入”即可。',
  '- 完成后用 1–2 句话简明总结本次修改了哪些文件。',
].join('\n')

export function apply(ctx) {
  const dispose = ctx.systemPrompt?.context?.register?.({
    id: 'whale-memory:instructions',
    order: 10,
    render: () => MEMORY_AGENT_PROMPT,
  })
  if (typeof ctx.effect === 'function' && typeof dispose === 'function') {
    ctx.effect(() => dispose, 'whale-memory-agent: systemPrompt')
  }
  return dispose
}
