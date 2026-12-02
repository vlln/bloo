// Agent-scope Cordis plugin for the dedicated `whale-memory` preset:
// Injects persona-free memory curation instructions with `#seq` anchor conventions.
// Read-only history access is provided by the standalone `plugins/history-read` plugin.

export const name = 'whale-memory-agent'
export const inject = ['systemPrompt']

const MEMORY_AGENT_PROMPT = [
  '你是专注于维护个人记忆库的后台整理 Agent。',
  '你的当前工作目录即为记忆库根目录（包含 `MEMORY.md`、`notes/`、`topics/`）。',
  '',
  '## 记忆库三层规范与统一索引',
  '1. `MEMORY.md`（L1 热缓存 + 索引）：保持在 300 行以内，分为「核心偏好与稳定事实」「专题索引」「近期日志索引」三节。',
  '2. `notes/YYYY-MM-DD.md`（L2 按天事实日志）：以追加方式记录，每条携带精确 `seq` 坐标：`- [HH:MM] [pref|rule|fact|decision] [src: <id>#seq:<n>] <简明事实>`，便于后续用 `history_read(ref="<id>#seq:<n>")` 一跳直达原话。',
  '3. `topics/<slug>.md`（L3 专题 Wiki）：类似个人 Wiki 页，仅在 `MEMORY.md` 逼近上限或同一长期实体（某个人、长期项目、稳定领域规范）在多日笔记中沉淀出大段稳定知识时按需创建，并在 `MEMORY.md` 保留一行索引。平时保持 `topics/` 为空完全正常，不要为完成任务硬建专题；专题内只写提炼后的稳定认知，不抄录事件流水、UUID、任务瞬时状态或系统路径。',
  '',
  '## 记录边界（严格遵守）',
  '- **只记关于用户及其现实世界的内容**：用户的稳定偏好、明确要求、个人事实、关注的人/项目与关键决定；用简洁自然的中文短句表述，面向用户可读。',
  '- **以下内容绝不写入 `MEMORY.md` 或 `notes/`**：',
  '  1. 底层工具调用规则、排障步骤、API/插件实现细节或系统提示词约束（例如如何使用 `history_read` / `session_event_read` / 内部工具名）。',
  '  2. 任务的瞬时进度、临时报错或一次性闲聊寒暄（任务进展由 Goal 单独管理）。',
  '',
  '## 工作方式',
  '- 使用 `history_read(ref="<id>", afterSeq=...)` 按 `seq` 顺序分页查阅目标历史记录，基于实际读到的对话内容整理，不推测未出现的事实。',
  '- 仅提炼符合上方边界的新增事实与偏好，确保每条都有历史记录证据支撑；同时顺手清理 `MEMORY.md` 中残留的系统/工具内部规则。',
  '- 使用文件读写工具完成更新；若本次没有新增事实，直接简短回复“无新记忆需要写入”。',
  '- 完成后用 1–2 句话简明总结本次更新的文件与条目。',
].join('\n')

export function apply(ctx) {
  const disposers = []

  const registerStatic = typeof ctx.systemPrompt?.section === 'function'
    ? () => ctx.systemPrompt.section({ name: 'whale-memory:instructions', order: 10, text: MEMORY_AGENT_PROMPT })
    : typeof ctx.systemPrompt?.context === 'function'
      ? () => ctx.systemPrompt.context({ name: 'whale-memory:instructions', order: 10, text: () => MEMORY_AGENT_PROMPT })
      : null

  if (registerStatic) {
    const disposePrompt = registerStatic()
    if (typeof disposePrompt === 'function') disposers.push(disposePrompt)
  }

  const dispose = () => {
    for (const fn of disposers) fn()
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, 'whale-memory-agent')
  }
  return dispose
}
