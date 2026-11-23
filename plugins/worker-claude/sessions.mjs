// Read-only view of Claude Code's own transcripts (<config>/projects/<project>/<sessionId>.jsonl), so a
// session started outside this bot can be listed and adopted.
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isTypedPrompt, readJsonlEdges, recentFiles, transcriptText } from '../../protocol/cli-sessions.mjs'

const SESSION_FILE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/i
const mainLine = (line) => line?.isSidechain !== true && line?.isMeta !== true

export function claudeSessionStore({ root } = {}) {
  const dir = root || join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects')

  async function describe({ path, name, mtimeMs }) {
    const { head, tail } = await readJsonlEdges(path)
    // `claude --resume` only finds a session from the directory it was started in.
    const cwd = head.find((line) => typeof line.cwd === 'string' && line.cwd)?.cwd
    if (!cwd) return null
    const summary = tail.findLast((line) => line.type === 'summary' && line.summary)?.summary
      ?? head.find((line) => line.type === 'summary' && line.summary)?.summary
    const prompt = head.filter((line) => line.type === 'user' && mainLine(line))
      .map((line) => transcriptText(line.message?.content)).find(isTypedPrompt)
    const reply = tail.findLast((line) => line.type === 'assistant' && mainLine(line) && transcriptText(line.message?.content))
    return {
      sessionId: name.slice(0, -'.jsonl'.length),
      cwd,
      title: String(summary || prompt || '').slice(0, 200),
      updatedAt: new Date(mtimeMs).toISOString(),
      lastText: reply ? transcriptText(reply.message.content).slice(-16_000) : '',
      lastAt: reply?.timestamp,
    }
  }

  return {
    async list({ limit = 50 } = {}) {
      const files = await recentFiles(dir, { depth: 1, match: (name) => SESSION_FILE.test(name), limit })
      const sessions = await Promise.all(files.map((file) => describe(file).catch(() => null)))
      return sessions.filter(Boolean).map(({ lastText, lastAt, ...info }) => info)
    },

    async find(sessionId) {
      const name = `${sessionId}.jsonl`
      if (!SESSION_FILE.test(name)) return null
      const [file] = await recentFiles(dir, { depth: 1, match: (candidate) => candidate === name, limit: 1 })
      return file ? describe(file).catch(() => null) : null
    },
  }
}
