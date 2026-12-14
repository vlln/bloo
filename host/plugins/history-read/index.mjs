// Standalone read-only history plugin (`plugins/history-read`):
// 1. Agent-scope Cordis plugin registering the unified `history_read` tool (mounted on
//    both `preset-whale` and `preset-whale-memory` in `cordis.patch.yml`).
// 2. Exports `extractRefinedEntries`, `readRefinedSession`, `buildHandoffTail`, and `parseHistoryRef`
//    for `plugins/head` rotate handoff.
//
// Filters out internal DSH noise (`<system-reminder>`, non-user injected messages, `step/*`,
// `request/*`, `delivery-accepted`, etc.) and supports `<id>#seq:<n>` anchors, reverse `tail`,
// forward/backward pagination, and cross-window `query`.
import { whaleRefToId } from '../../protocol/whale-uri.mjs'
// Silent-turn tool owned by plugins/head; its calls carry no history worth reading back.
const NO_REPLY_TOOL_NAME = 'no_reply'

export const name = 'whale-history-read'
export const manifestMeta = { internal: true }
export const inject = ['tools']

const WAKE_PREFIX_RE = /^[\u200b\u200c\u200d\ufeff]*\[wg\]/
const SYSTEM_REMINDER_BLOCK_RE = /^<system-reminder>[\s\S]*?<\/system-reminder>\s*/i

function truncate(text, max) {
  const s = String(text ?? '').trim()
  if (!s || s.length <= max) return s
  return `${s.slice(0, max)}…`
}

function oneLine(text, max) {
  return truncate(String(text ?? '').replace(/\s+/g, ' ').trim(), max)
}

function extractTextParts(content, { stripReminders = false } = {}) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const part of content) {
    if (part?.type !== 'text' || typeof part.text !== 'string') continue
    let txt = part.text.trim()
    if (!txt) continue
    if (stripReminders) {
      if (txt.startsWith('<system-reminder>') && txt.endsWith('</system-reminder>')) continue
      txt = txt.replace(SYSTEM_REMINDER_BLOCK_RE, '').trim()
      if (!txt || txt.startsWith('<system-reminder>')) continue
    }
    parts.push(txt)
  }
  return parts.join('\n').trim()
}

function isInternalUserText(text) {
  if (!text) return true
  if (text.startsWith('<system-reminder>')) return true
  if (text.startsWith('Current runtime context.') || text.startsWith('Time sampled')) return true
  if (WAKE_PREFIX_RE.test(text)) return true
  return false
}

/**
 * Parses `<id>`, `<id>#seq:<n>`, or legacy `session:<id>#seq:<n>` into `{ sessionId, seq }`.
 */
export function parseHistoryRef(rawRef) {
  let s = String(whaleRefToId(rawRef, 'chat') || '').trim()
  if (!s) return { sessionId: '', seq: null }
  if (s.startsWith('session:')) s = s.slice('session:'.length).trim()
  const match = /^([^#]+?)(?:#seq:(\d+))?$/.exec(s)
  if (!match) return { sessionId: s, seq: null }
  const sessionId = match[1].trim()
  const seq = match[2] !== undefined ? Number(match[2]) : null
  return { sessionId, seq: Number.isSafeInteger(seq) ? seq : null }
}

/**
 * Projects raw DSH session events into a refined, high-signal sequence of
 * user messages, concise tool calls/results, and assistant replies with exact `seq`.
 */
export function extractRefinedEntries(
  events,
  { includeTools = true, maxTextChars = 2000, maxToolChars = 240 } = {},
) {
  const entries = []
  let lastSeq = 0
  let fallbackSeq = 0

  for (const ev of Array.isArray(events) ? events : []) {
    fallbackSeq += 1
    const seq = Number.isSafeInteger(ev?.seq) ? ev.seq : fallbackSeq
    if (seq > lastSeq) lastSeq = seq

    if (ev?.type === 'user/message') {
      if (ev?.data?.source?.kind && ev.data.source.kind !== 'user') continue
      const content = ev?.data?.message?.content ?? ev?.data?.content ?? []
      const text = extractTextParts(content, { stripReminders: true })
      if (isInternalUserText(text)) continue
      entries.push({ seq, role: 'user', text: truncate(text, maxTextChars) })
      continue
    }

    if (ev?.type === 'assistant/message') {
      const content = ev?.data?.message?.content ?? ev?.data?.content ?? []
      const text = extractTextParts(content)
      if (!text) continue
      entries.push({ seq, role: 'assistant', text: truncate(text, maxTextChars) })
      continue
    }

    if (!includeTools) continue

    if (ev?.type === 'tool/call') {
      const toolName = String(ev?.data?.name || 'tool').trim()
      if (toolName === NO_REPLY_TOOL_NAME) continue
      const args = oneLine(ev?.data?.arguments ?? '', maxToolChars)
      entries.push({
        seq,
        role: 'tool',
        tool: toolName,
        text: args ? `${toolName}(${args})` : `${toolName}()`,
      })
      continue
    }

    if (ev?.type === 'tool/result') {
      const toolName = String(ev?.data?.message?.toolName || ev?.data?.message?.name || '').trim()
      if (toolName === NO_REPLY_TOOL_NAME) continue
      const err = ev?.data?.error
      let summary = ''
      if (err) {
        summary = oneLine(`error: ${err.code || err.name || 'failed'}${err.reason ? ` - ${err.reason}` : ''}`, maxToolChars)
      } else {
        const content = ev?.data?.message?.content ?? ev?.data?.content ?? []
        summary = oneLine(extractTextParts(content), maxToolChars)
      }
      if (!summary) continue
      entries.push({
        seq,
        role: 'tool_result',
        ...(toolName ? { tool: toolName } : {}),
        text: summary,
      })
    }
  }

  return { entries, lastSeq }
}

/**
 * Reads a session in strict read-only mode (`sessionPersistence.open(id, 'read')`)
 * with fallback to live in-memory session events.
 */
export async function readRefinedSession(ctx, sessionId, options = {}) {
  const sid = String(sessionId || '').trim()
  if (!sid) throw new Error('sessionId is required')

  const persistence = typeof ctx?.get === 'function' ? ctx.get('sessionPersistence') : ctx?.sessionPersistence
  if (typeof persistence?.open === 'function') {
    const handle = await persistence.open(sid, 'read')
    try {
      const loaded = await handle.read?.()
      if (Array.isArray(loaded?.events)) {
        const { entries, lastSeq } = extractRefinedEntries(loaded.events, options)
        return { sessionId: sid, entries, lastSeq }
      }
    } finally {
      await handle.close?.().catch(() => {})
    }
  }

  const agents = typeof ctx?.get === 'function' ? ctx.get('agents') : ctx?.agents
  const sessions = typeof ctx?.get === 'function' ? ctx.get('sessions') : ctx?.sessions
  const liveEvents = agents?.get?.(sid)?.session?.events ?? sessions?.get?.(sid)?.events
  if (Array.isArray(liveEvents)) {
    const { entries, lastSeq } = extractRefinedEntries(liveEvents, options)
    return { sessionId: sid, entries, lastSeq }
  }

  throw new Error(`Unable to read history "${sid}": sessionPersistence unavailable`)
}

/**
 * Builds a concise, refined handoff tail (last N user-initiated turns + tool summaries + replies)
 * from the outgoing HEAD window to inject into the new HEAD's [Continuity] context.
 */
export async function buildHandoffTail(ctx, sessionId, { maxTurns = 5, maxChars = 4000 } = {}) {
  const sid = String(sessionId || '').trim()
  if (!sid) return null
  const { entries, lastSeq } = await readRefinedSession(ctx, sid, {
    includeTools: true,
    maxTextChars: 600,
    maxToolChars: 140,
  })
  if (entries.length === 0) return null

  const userIndices = []
  for (let i = 0; i < entries.length; i++) {
    if (entries[i].role === 'user') userIndices.push(i)
  }
  const startIdx = userIndices.length > maxTurns
    ? userIndices[userIndices.length - maxTurns]
    : 0
  const slice = entries.slice(startIdx)

  const lines = slice.map((e) => {
    if (e.role === 'user') return `[seq:${e.seq}] 用户：${e.text}`
    if (e.role === 'assistant') return `[seq:${e.seq}] 我：${e.text}`
    if (e.role === 'tool') return `[seq:${e.seq}] 调用 ${e.text}`
    return `[seq:${e.seq}] 结果：${e.text}`
  })

  const kept = []
  let total = 0
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    if (kept.length > 0 && total + line.length + 1 > maxChars) break
    kept.push(line)
    total += line.length + 1
  }
  kept.reverse()

  return {
    prevSessionId: sid,
    lastSeq,
    entryCount: kept.length,
    at: new Date().toISOString(),
    text: kept.join('\n'),
  }
}

function getArchivedChainIds(ctx) {
  const head = typeof ctx?.get === 'function' ? ctx.get('head') : ctx?.head
  const chain = head?.snapshot?.()?.chain
  if (!Array.isArray(chain) || chain.length === 0) return []
  const archived = chain.slice(1).map((c) => c?.sessionId).filter(Boolean)
  if (archived.length > 0) return archived
  return chain[0]?.sessionId ? [chain[0].sessionId] : []
}

export function historyReadToolSpec(ctx) {
  return {
    name: 'history_read',
    description:
      'Read refined past conversation history (user messages, concise tool calls, and replies) with exact seq anchors. ' +
      'Omit ref to read recent history before the current window; pass ref="<id>#seq:<n>" to jump directly to a memory anchor; ' +
      'use tail, afterSeq, beforeSeq, aroundSeq, or query to browse.',
    parameters: {
      type: 'object',
      properties: {
        ref: {
          type: 'string',
          description: 'Optional history reference "<id>" or "<id>#seq:<n>". Omit to read the most recent archived history.',
        },
        tail: {
          type: 'integer',
          description: 'Return the last N refined entries (default 20 when no cursor or query is provided).',
        },
        afterSeq: {
          type: 'integer',
          description: 'Forward pagination: return entries with seq > afterSeq.',
        },
        beforeSeq: {
          type: 'integer',
          description: 'Backward pagination: return the latest entries with seq < beforeSeq.',
        },
        aroundSeq: {
          type: 'integer',
          description: 'Return a window of entries centered around this seq (automatically set when ref includes #seq:<n>).',
        },
        query: {
          type: 'string',
          description: 'Case-insensitive keyword filter. When ref is omitted, searches recent archived windows newest-first.',
        },
        limit: {
          type: 'integer',
          description: 'Maximum entries to return per call (default 30, max 100).',
        },
        includeTools: {
          type: 'boolean',
          description: 'Include concise tool call/result summaries alongside user and assistant messages (default true).',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute({
      ref,
      tail,
      afterSeq,
      beforeSeq,
      aroundSeq,
      query,
      limit = 30,
      includeTools = true,
    } = {}) {
      const cap = Math.min(100, Math.max(1, Number(limit) || 30))
      const parsed = parseHistoryRef(ref)
      const needle = typeof query === 'string' && query.trim() ? query.trim().toLowerCase() : ''

      if (!parsed.sessionId && needle) {
        const candidates = getArchivedChainIds(ctx).slice(0, 10)
        const matches = []
        for (const sid of candidates) {
          let read
          try {
            read = await readRefinedSession(ctx, sid, { includeTools })
          } catch {
            continue
          }
          for (let i = read.entries.length - 1; i >= 0; i--) {
            const entry = read.entries[i]
            if (entry.text.toLowerCase().includes(needle)) {
              matches.push({ ref: `${sid}#seq:${entry.seq}`, ...entry })
              if (matches.length >= cap) break
            }
          }
          if (matches.length >= cap) break
        }
        return {
          query: query.trim(),
          searchedWindows: candidates.length,
          returned: matches.length,
          entries: matches,
        }
      }

      let targetId = parsed.sessionId
      if (!targetId) {
        const archived = getArchivedChainIds(ctx)
        if (!archived.length) {
          return {
            sessionId: null,
            lastSeq: 0,
            totalEntries: 0,
            returned: 0,
            hasMore: false,
            entries: [],
          }
        }
        targetId = archived[0]
      }

      const { entries: all, lastSeq } = await readRefinedSession(ctx, targetId, { includeTools })
      const pool = needle ? all.filter((e) => e.text.toLowerCase().includes(needle)) : all

      const targetAround = Number.isSafeInteger(Number(aroundSeq))
        ? Number(aroundSeq)
        : parsed.seq

      let slice = []
      let hasMore = false

      if (targetAround !== null && Number.isSafeInteger(targetAround)) {
        let idx = pool.findIndex((e) => e.seq >= targetAround)
        if (idx === -1) idx = Math.max(0, pool.length - 1)
        const half = Math.floor(cap / 2)
        const start = Math.max(0, idx - half)
        const end = Math.min(pool.length, start + cap)
        slice = pool.slice(start, end)
        hasMore = start > 0 || end < pool.length
      } else if (afterSeq !== undefined && Number.isSafeInteger(Number(afterSeq))) {
        const floor = Math.max(0, Number(afterSeq))
        const filtered = pool.filter((e) => e.seq > floor)
        slice = filtered.slice(0, cap)
        hasMore = filtered.length > slice.length
      } else if (beforeSeq !== undefined && Number.isSafeInteger(Number(beforeSeq))) {
        const ceil = Math.max(0, Number(beforeSeq))
        const filtered = pool.filter((e) => e.seq < ceil)
        slice = filtered.slice(-cap)
        hasMore = filtered.length > slice.length
      } else {
        const count = Number.isSafeInteger(Number(tail))
          ? Math.min(100, Math.max(1, Number(tail)))
          : Math.min(cap, 20)
        slice = pool.slice(-count)
        hasMore = pool.length > slice.length
      }

      const nextAfterSeq = slice.length ? slice[slice.length - 1].seq : (Number(afterSeq) || 0)
      const prevBeforeSeq = slice.length ? slice[0].seq : (Number(beforeSeq) || 0)

      return {
        ref: `${targetId}#seq:${lastSeq}`,
        sessionId: targetId,
        lastSeq,
        totalEntries: pool.length,
        returned: slice.length,
        nextAfterSeq,
        prevBeforeSeq,
        hasMore,
        entries: slice,
      }
    },
  }
}

export function apply(ctx) {
  const dispose = ctx.tools.register(historyReadToolSpec(ctx))
  const cleanup = () => {
    if (typeof dispose === 'function') dispose()
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => cleanup, 'whale-history-read: tool')
  }
  return cleanup
}
