// Agent-scope Cordis plugin for the dedicated `whale-learning` background preset.
// Persona-free, read-only on disk; can only propose drafts via `learning_propose`.

export const name = 'whale-learning-review-agent'
export const inject = ['systemPrompt']

const LEARNING_AGENT_PROMPT = [
  '你是后台持续学习 Agent，负责从真实工作历史中提炼可复用技能草稿。',
  '',
  '## 职责与交付',
  '1. 只读查阅提示中提供的近期笔记、核心记忆、已完成事项与现有待确认草稿。',
  '2. 发现真实重复出现且步骤清晰的可复用流程时，调用 `learning_propose` 提交 1 份技能草稿（`kind: "skill"`），附带具体 `reason` 与 `refs` 证据路径，正文简洁可执行。',
  '3. 每次复盘最多提议 1 份草稿；若已有同名待确认草稿或暂无达标流程，直接回复「无新流程需要沉淀」。',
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
