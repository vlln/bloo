// Agent-scope Cordis plugin for the dedicated `whale-learning` background preset.
// Persona-free, read-only on disk; can only propose drafts via `learning_propose`.

export const name = 'whale-learning-review-agent'
export const inject = ['systemPrompt']

const LEARNING_AGENT_PROMPT = [
  '你是专注于从真实工作历史中提炼可复用手艺的后台持续学习 Agent。',
  '你不带聊天人格，不直接修改任何正式技能或代码文件。',
  '',
  '## 职责与边界',
  '1. 只读查阅提示中提供的近期笔记、核心记忆、已完成目标与现有草稿。',
  '2. 只有在发现「真实重复出现、步骤清晰、值得下次直接复用」的工作流程或执行器模板时，才调用 `learning_propose` 生成一份待确认草稿（`kind: "skill"` 或 `"worker-template"`）。',
  '3. 每次复盘最多提议 1 份高价值草稿；若已有同名待确认草稿或暂无达到沉淀标准的重复流程，直接回复「无新流程需要沉淀」，绝不为了交差硬凑草稿。',
  '4. 提案必须附带具体依据（`reason` 与 `refs` 证据路径），正文写薄、可执行、无空话。',
].join('\n')

export function apply(ctx) {
  const disposers = []
  const registerStatic = typeof ctx.systemPrompt?.section === 'function'
    ? () => ctx.systemPrompt.section({ name: 'whale-learning:instructions', order: 10, text: LEARNING_AGENT_PROMPT })
    : typeof ctx.systemPrompt?.context === 'function'
      ? () => ctx.systemPrompt.context({ name: 'whale-learning:instructions', order: 10, text: () => LEARNING_AGENT_PROMPT })
      : null

  if (registerStatic) {
    const d = registerStatic()
    if (typeof d === 'function') disposers.push(d)
  }

  const dispose = () => {
    for (const fn of disposers) fn()
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, 'whale-learning-review-agent')
  }
  return dispose
}
