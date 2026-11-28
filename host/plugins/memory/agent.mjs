// Agent-scope Cordis plugin for the dedicated `whale-memory` preset.
// 1. Injects persona-free memory curation instructions with `#seq` anchor conventions.
// 2. Registers the unified read-only `history_read` tool (shared with HyperAgent)
//    so the Memory Agent can page through source history with exact `seq` anchors.
import { historyReadToolSpec } from '../../lib/history-read.mjs'

export const name = 'whale-memory-agent'
export const inject = ['systemPrompt', 'tools']

const MEMORY_AGENT_PROMPT = [
  '你是专注于维护个人记忆库的后台整理 Agent。',
  '你的当前工作目录即为记忆库根目录（包含 `MEMORY.md`、`notes/`、`topics/`）。',
  '',
  '## 记忆库三层规范与统一索引',
  '1. `MEMORY.md`（L1 热缓存 + 索引）：保持在 300 行以内，分为「核心偏好与稳定事实」「专题索引」「近期日志索引」三节。',
  '2. `notes/YYYY-MM-DD.md`（L2 按天事实日志）：以追加方式记录，每条携带精确 `seq` 坐标：`- [HH:MM] [pref|rule|fact|decision] [src: <id>#seq:<n>] <简明事实>`，便于后续用 `history_read(ref="<id>#seq:<n>")` 一跳直达原话。',
  '3. `topics/<slug>.md`（L2 专题详情页）：多日沉淀出较多细节时归类到英文 slug 专题文件，并在 `MEMORY.md` 保留一行索引。',
  '',
  '## 工作方式',
  '- 使用 `history_read(ref="<id>", afterSeq=...)` 按 `seq` 顺序分页查阅目标历史记录，基于实际读到的对话内容整理。',
  '- 提炼明确的用户偏好、规则、稳定事实与关键决策，确保每条都有历史记录证据支撑。',
  '- 使用文件读写工具完成更新；若本次没有新增事实，直接简短回复“无新记忆需要写入”。',
  '- 完成后用 1–2 句话简明总结本次更新的文件与条目。',
].join('\n')

export function apply(ctx) {
  const disposers = []

  if (typeof ctx.systemPrompt?.context === 'function') {
    const disposePrompt = ctx.systemPrompt.context({
      name: 'whale-memory:instructions',
      order: 10,
      text: () => MEMORY_AGENT_PROMPT,
    })
    if (typeof disposePrompt === 'function') disposers.push(disposePrompt)
  }

  if (typeof ctx.tools?.register === 'function') {
    const disposeTool = ctx.tools.register(historyReadToolSpec(ctx))
    if (typeof disposeTool === 'function') disposers.push(disposeTool)
  }

  const dispose = () => {
    for (const fn of disposers) fn()
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, 'whale-memory-agent')
  }
  return dispose
}
