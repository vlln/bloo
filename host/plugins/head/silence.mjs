// Unified zero-argument silence primitive: no_reply()
// Ends the current HyperAgent turn without emitting any text reply to the user.

export const NO_REPLY_TOOL_NAME = 'no_reply'

const DEFAULT_OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
}

export function createSilenceTracker() {
  const silentTurns = new Set()
  return {
    markSilent(turnId = 'default') {
      silentTurns.add(String(turnId))
    },
    isSilent(turnId = 'default') {
      return silentTurns.has(String(turnId))
    },
    consume(turnId = 'default') {
      const key = String(turnId)
      const hit = silentTurns.has(key)
      silentTurns.delete(key)
      return hit
    },
    clear() {
      silentTurns.clear()
    },
  }
}

export function noReplyToolSpec(tracker) {
  return {
    name: NO_REPLY_TOOL_NAME,
    description:
      'End this turn silently without sending any text reply to the user. '
      + 'Use when a scheduled/background event needs no user interruption, when the user sent a brief courtesy closing (e.g. "ok", "goodnight"), '
      + 'or after responding solely via channel_action (e.g. emoji reaction). Never call when the user asked a question or requested work.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    output: DEFAULT_OUTPUT,
    async execute(_args, exec) {
      const turnId = exec?.turnId || exec?.agent?.session?.header?.id || exec?.agent?.id || 'default'
      tracker?.markSilent(turnId)
      if (exec?.agent?.session?.header?.id && exec.agent.session.header.id !== turnId) {
        tracker?.markSilent(exec.agent.session.header.id)
      }
      return { ok: true, ended: true }
    },
  }
}
