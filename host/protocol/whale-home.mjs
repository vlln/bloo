import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/**
 * Single authority for resolving the portable personal content home (`WHALE_HOME`, default `~/.whale`).
 * Holds all engine-independent assets: memory, self, personas, learning, skills, matters, feed, workspace, channels, cards.
 */
export function resolveWhaleHome(config = {}) {
  const raw = config.whaleHome || process.env.WHALE_HOME || join(homedir(), '.whale')
  return resolve(raw)
}

/**
 * Single authority for resolving the ephemeral runtime IPC directory (`WHALE_RUNTIME`).
 * Holds process discovery (`endpoints.json`) and IPC queues/cursors — never pollutes `WHALE_HOME`.
 */
export function resolveWhaleRuntime(config = {}) {
  if (config.runtimeDir) return resolve(config.runtimeDir)
  if (process.env.WHALE_RUNTIME) return resolve(process.env.WHALE_RUNTIME)
  if (process.env.WHALE_DATA) return resolve(join(process.env.WHALE_DATA, 'runtime'))
  if (config.dataDir) return resolve(config.dataDir)
  if (process.platform === 'darwin') {
    return resolve(join(homedir(), 'Library', 'Application Support', 'whale-girl', 'runtime'))
  }
  return resolve(join(homedir(), '.whale-girl', 'runtime'))
}
