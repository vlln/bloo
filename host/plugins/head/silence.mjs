// Unified zero-argument silence primitive: no_reply()
// Ends the current HyperAgent turn without emitting any text reply to the user.
//
// 机制（2026-12-04 重写）：结束本轮靠的是 dsh runtime 的一等公民 exec.concludeTurn()——
// 工具结果携带 concludesTurn 时 agent loop 直接以 completed 收尾，根本不会再有下一次
// completion，模型没有机会继续说话。这不是自然语言约束，是控制流。
// 旧设计（silenceTracker + isSilentOutput 关键词拦截 + 指令式返回文案）已全部废除：
//   - tracker 拦截的是「同一 completion 里文本块」——用户决策：那是模型意图，不处理
//     （真正想沉默的模型不会产生那些文本块）；
//   - 指令式返回文案没有读者——concludeTurn 之后本轮不会再有 completion，
//     工具结果只作为 transcript 档案存在，所以返回体只留最小事实记录。

export const NO_REPLY_TOOL_NAME = 'no_reply'

const DEFAULT_OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
}

export function noReplyToolSpec() {
  return {
    name: NO_REPLY_TOOL_NAME,
    description:
      'End this turn silently without emitting a text reply. '
      + 'Call when a background/scheduled check finds no material update, when acknowledging a brief closing (e.g. "ok", "goodnight"), '
      + 'or after responding solely via channel_action (e.g. emoji reaction).',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    output: DEFAULT_OUTPUT,
    async execute(_args, exec) {
      // 控制流终止：本轮不会再有后续 completion。可选链兼容没有此 API 的旧 runtime
      // （退化为旧的纯文本提示行为，仅是约束强度下降，不会出错）。
      if (typeof exec?.concludeTurn === 'function') exec.concludeTurn()
      return { ok: true, silent: true }
    },
  }
}
