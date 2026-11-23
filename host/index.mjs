// Whale Girl — host half. Owns the lifecycle once per host: waking clock, outbox,
// pages, and the Worker pull loop. Model-facing tools live in agent.mjs, which only
// the whale preset mounts, so they never leak into ordinary Worker Sessions.
import { Config, startLife } from './life.mjs'

export { Config }
export const name = 'whale-girl-bot'
export const inject = ['sessionController', 'llm', 'agentDefaultModel', 'sessionProjections', 'workspaceRegistry']

export function apply(ctx, config) {
  startLife(ctx, config)
}
