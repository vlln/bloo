import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/**
 * Single authority for resolving the portable personal content home (`WHALE_HOME`, default `~/.whale`).
 * Holds all engine-independent assets: memory, self, personas, learning, skills, matters, feed, workspace.
 */
export function resolveWhaleHome(config = {}) {
  const raw = config.whaleHome || process.env.WHALE_HOME || join(homedir(), '.whale')
  return resolve(raw)
}
