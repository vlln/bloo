// Whale Girl — Agent half. Mounted only by the whale preset's own plugin list, so the
// orchestration tools reach her Agent scope and never the shared host tool registry
// that ordinary Worker Sessions read from.
import { apply as applyWork, inject } from './plugins/worker/agent.mjs'
import { memoryToolSpecs } from './plugins/memory/agent.mjs'
import { sendText } from './skills/im/send.mjs'

export const name = 'whale-girl-bot-agent'
export { inject }

export function apply(ctx, config) {
  return applyWork(ctx, config, { memorySpecs: memoryToolSpecs(ctx), send: sendText })
}
