// Content-home resolution shared by host plugins that keep their own files there.
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { existsSync, readFileSync, realpathSync } from 'node:fs'

function canonical(path) {
  try { return realpathSync(path) } catch {
    try { return join(realpathSync(dirname(path)), basename(path)) } catch { return path }
  }
}

export function whaleHome(config = {}) {
  if (config?.dataDir) return canonical(config.dataDir)
  if (process.env.WHALE_HOME) return canonical(process.env.WHALE_HOME)
  const legacy = join(process.env.DSH_HOME || join(homedir(), '.whale-girl'), 'whale-girl')
  return canonical(existsSync(legacy) ? legacy : join(homedir(), '.whale-girl'))
}

/**
 * Where notes live. Order: plugin config, WHALE_NOTES_DIR, `<home>/notes.json` ({"root": "..."},
 * the in-product setting, e.g. an Obsidian vault), then `<home>/notes`.
 */
export function notesRoot(home, config = {}) {
  if (config?.notesDir) return canonical(config.notesDir)
  if (process.env.WHALE_NOTES_DIR) return canonical(process.env.WHALE_NOTES_DIR)
  try {
    const root = JSON.parse(readFileSync(join(home, 'notes.json'), 'utf8'))?.root
    if (typeof root === 'string' && root.trim()) return canonical(root.trim())
  } catch { /* no setting */ }
  return join(home, 'notes')
}
