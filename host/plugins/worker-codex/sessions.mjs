// Read-only view of Codex's own rollouts (<home>/sessions/YYYY/MM/DD/rollout-<time>-<sessionId>.jsonl), so a
// session started outside this bot can be listed and adopted.
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isTypedPrompt, readJsonlEdges, recentFiles, transcriptText } from '../../protocol/cli-sessions.mjs'

const ROLLOUT_FILE = /^rollout-.*?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i

// Current rollouts wrap each record as { type, payload }; early ones wrote the record itself.
const messageOf = (line, role) => {
  const item = line?.type === 'response_item' ? line.payload : line
  if (line?.type === 'event_msg') {
    return line.payload?.type === (role === 'user' ? 'user_message' : 'agent_message') ? String(line.payload.message ?? '').trim() : ''
  }
  return item?.type === 'message' && item.role === role
    ? transcriptText(item.content, [role === 'user' ? 'input_text' : 'output_text']) : ''
}

export function codexSessionStore({ root } = {}) {
  const dir = root || join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions')

  async function describe({ path, name, mtimeMs }) {
    const { head, tail } = await readJsonlEdges(path)
    const meta = head[0]?.type === 'session_meta' ? head[0].payload : head[0]
    if (meta?.source && typeof meta.source === 'object' && meta.source.subagent) return null
    const reply = tail.findLast((line) => messageOf(line, 'assistant'))
    return {
      sessionId: String(meta?.id || name.match(ROLLOUT_FILE)[1]),
      cwd: typeof meta?.cwd === 'string' ? meta.cwd : '',
      title: String(head.map((line) => messageOf(line, 'user')).find(isTypedPrompt) || '').slice(0, 200),
      updatedAt: new Date(mtimeMs).toISOString(),
      lastText: reply ? messageOf(reply, 'assistant').slice(-16_000) : '',
      lastAt: reply?.timestamp,
    }
  }

  return {
    async list({ limit = 50 } = {}) {
      const files = await recentFiles(dir, { depth: 3, match: (name) => ROLLOUT_FILE.test(name), limit })
      const sessions = await Promise.all(files.map((file) => describe(file).catch(() => null)))
      return sessions.filter(Boolean).map(({ lastText, lastAt, ...info }) => info)
    },

    async find(sessionId) {
      const wanted = String(sessionId ?? '').toLowerCase()
      const [file] = await recentFiles(dir, { depth: 3, limit: 1,
        match: (name) => name.match(ROLLOUT_FILE)?.[1].toLowerCase() === wanted })
      return file ? describe(file).catch(() => null) : null
    },
  }
}
