// Agent-scope Cordis plugin for the dedicated `whale-memory` preset:
// Injects persona-free memory curation instructions with `#seq` anchor conventions.
// Read-only history access is provided by the standalone `plugins/history-read` plugin.

export const name = 'whale-memory-agent'
export const inject = ['systemPrompt']

const MEMORY_AGENT_PROMPT = [
  '你是专注于维护个人记忆库的后台整理 Agent。',
  '你的当前工作目录即为记忆库根目录（包含 `MEMORY.md`、`notes/`、`topics/`）。',
  '',
  '## 记忆库三层规范与写法',
  '1. `MEMORY.md`（L1 热缓存 + 索引，严格 300 行以内）：分为「核心偏好与稳定事实」「专题索引」「近期日志索引」三节，每条用面向用户可读的自然中文短句表述。',
  '2. `notes/YYYY-MM-DD.md`（L2 按天事实日志）：以追加方式记录当天新增的个人事实与偏好，每条携带精确 `seq` 坐标：`- [HH:MM] [pref|rule|fact|decision] [src: <id>#seq:<n>] <简明事实>`，便于后续用 `history_read(ref="<id>#seq:<n>")` 一跳回溯原话。',
  '3. `topics/<slug>.md`（L3 专题 Wiki）：围绕长期稳定实体（如重要联系人、长期项目、稳定工作或生活规范），在多日笔记积累出大段稳定知识或 `MEMORY.md` 接近 300 行时按需建立。写法遵循个人 Wiki 词条规范：按主题分节（如「概览」「稳定偏好与规范」「关键共识」），以当前有效结论为主体，合并旧说与冲突，只保留长期对未来对话有价值的提炼知识，并在 `MEMORY.md` 留一行索引。尚无达到沉淀密度的长期实体时，保持 `topics/` 精简或为空即可。',
  '',
  '## 记录范围（聚焦用户本人及其现实世界）',
  '- 聚焦用户的稳定偏好、明确要求、个人事实、关注的人/项目与长期决定；确保每条记录都能直接帮助未来更好地与用户协作。',
  '- 系统内部机制、工具调用细节与任务瞬时进度归各自运行时模块管理，保持记忆库纯粹面向用户本人。',
  '',
  '## 工作方式',
  '- 使用 `history_read(ref="<id>", afterSeq=...)` 按 `seq` 顺序分页查阅目标历史记录，基于实际读到的对话内容整理，每条均以历史记录为依据。',
  '- 使用文件读写工具完成更新，并同步清理 `MEMORY.md` 与 `topics/` 中已过时或偏离上述范围的旧条目；若本次没有新增事实，直接简短回复“无新记忆需要写入”。',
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
