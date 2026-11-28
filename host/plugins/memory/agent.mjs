// Agent-scope Cordis plugin for the dedicated `whale-memory` preset.
// 1. Injects persona-free memory curation instructions with `#seq` anchor conventions.
// 2. Registers a single minimal cross-workspace read-only tool `session_read_turns`
//    (backed by `sessionPersistence.open(id, 'read')`) so the Memory Agent can page through
//    source sessions sequentially with exact `seq` numbers for L2 -> L3 `session_event_read` links.

export const name = 'whale-memory-agent'
export const inject = ['systemPrompt', 'tools']

const MEMORY_AGENT_PROMPT = [
  '你是专注于维护个人记忆库的后台整理 Agent。',
  '你的当前工作目录即为记忆库根目录（包含 `MEMORY.md`、`notes/`、`topics/`）。',
  '',
  '## 记忆库三层规范与统一索引',
  '1. `MEMORY.md`（L1 热缓存 + 索引）：保持在 300 行以内，分为「核心偏好与稳定事实」「专题索引」「近期日志索引」三节。',
  '2. `notes/YYYY-MM-DD.md`（L2 按天事实日志）：以追加方式记录，每条携带精确 `seq` 坐标：`- [HH:MM] [pref|rule|fact|decision] [src: session:<id>#seq:<n>] <简明事实>`，便于主助手后续用 `session_event_read` 一跳直达原话。',
  '3. `topics/<slug>.md`（L2 专题详情页）：多日沉淀出较多细节时归类到英文 slug 专题文件，并在 `MEMORY.md` 保留一行索引。',
  '',
  '## 工作方式',
  '- 使用 `session_read_turns` 按 `seq` 顺序分页查阅目标源会话，基于实际读到的对话内容整理。',
  '- 提炼明确的用户偏好、规则、稳定事实与关键决策，确保每条都有源会话证据支撑。',
  '- 使用文件读写工具完成更新；若本次没有新增事实，直接简短回复“无新记忆需要写入”。',
  '- 完成后用 1–2 句话简明总结本次更新的文件与条目。',
].join('\n')

function extractTurnMessages(events) {
  const out = []
  for (const ev of Array.isArray(events) ? events : []) {
    if (ev?.type !== 'user/message' && ev?.type !== 'assistant/message') continue
    if (ev.type === 'user/message' && ev?.data?.source?.kind && ev.data.source.kind !== 'user') continue
    const content = ev?.data?.message?.content ?? ev?.data?.content ?? []
    const text = Array.isArray(content)
      ? content.filter((p) => p?.type === 'text' && typeof p.text === 'string').map((p) => p.text).join('\n').trim()
      : ''
    if (!text) continue
    out.push({
      seq: Number.isSafeInteger(ev.seq) ? ev.seq : out.length + 1,
      role: ev.type === 'user/message' ? 'user' : 'assistant',
      text: text.length > 2000 ? `${text.slice(0, 2000)}…` : text,
    })
  }
  return out
}

async function readSessionMessagesReadOnly(ctx, sessionId) {
  const persistence = typeof ctx.get === 'function' ? ctx.get('sessionPersistence') : ctx.sessionPersistence
  if (typeof persistence?.open === 'function') {
    const handle = await persistence.open(sessionId, 'read')
    try {
      const loaded = await handle.read?.()
      if (Array.isArray(loaded?.events)) return extractTurnMessages(loaded.events)
    } finally {
      await handle.close?.().catch(() => {})
    }
  }
  const agents = typeof ctx.get === 'function' ? ctx.get('agents') : ctx.agents
  const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : ctx.sessions
  const liveEvents = agents?.get?.(sessionId)?.session?.events ?? sessions?.get?.(sessionId)?.events
  if (Array.isArray(liveEvents)) return extractTurnMessages(liveEvents)
  throw new Error(`Unable to read session "${sessionId}": sessionPersistence unavailable`)
}

export function apply(ctx) {
  const disposers = []

  if (typeof ctx.systemPrompt?.context === 'function') {
    const disposePrompt = ctx.systemPrompt.context({
      name: 'whale-memory:instructions',
      order: 10,
      text: () => MEMORY_AGENT_PROMPT,
    })
    if (typeof disposePrompt === 'function') disposers.push(disposePrompt)
  }

  if (typeof ctx.tools?.register === 'function') {
    const disposeTool = ctx.tools.register({
      name: 'session_read_turns',
      description: 'Read user/assistant messages from any DSH session sequentially in read-only mode, returning exact `seq` numbers for `#seq` memory anchors.',
      parameters: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Target DSH session ID (e.g. whale-head-xxxx).' },
          afterSeq: { type: 'integer', description: 'Only return messages with seq > afterSeq (default 0). Use nextAfterSeq from previous call to paginate.' },
          limit: { type: 'integer', description: 'Maximum messages to return per page (default 30, max 100).' },
        },
        required: ['sessionId'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute({ sessionId, afterSeq = 0, limit = 30 }) {
        const sid = String(sessionId || '').trim()
        if (!sid) throw new Error('sessionId is required')
        const floor = Number.isSafeInteger(Number(afterSeq)) ? Math.max(0, Number(afterSeq)) : 0
        const cap = Math.min(100, Math.max(1, Number(limit) || 30))
        const all = await readSessionMessagesReadOnly(ctx, sid)
        const filtered = all.filter((m) => m.seq > floor)
        const slice = filtered.slice(0, cap)
        const nextAfterSeq = slice.length ? slice[slice.length - 1].seq : floor
        return {
          sessionId: sid,
          totalMessages: all.length,
          returned: slice.length,
          nextAfterSeq,
          hasMore: filtered.length > slice.length,
          messages: slice,
        }
      },
    })
    if (typeof disposeTool === 'function') disposers.push(disposeTool)
  }

  const dispose = () => {
    for (const fn of disposers) fn()
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, 'whale-memory-agent')
  }
  return dispose
}
