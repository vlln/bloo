// Unified DSH agent/pre-step context injection primitive.
// - Each plugin injects its own durable `user/message` with a distinct `source.kind`
//   instead of crowding `ctx.systemPrompt.context()` (`runtime-context`).
// - All whale-owned injections share a single `<system-reminder>` envelope.
// - Supports `baseline + unified diff` updates for large documents (e.g. MEMORY.md),
//   `snapshot` replacement for compact lists, and `once` for session-start handoffs.
import { createHash } from 'node:crypto'
import { createUserMessage } from '@deepseek-ai/dsh-llm'

const CLOSING_TAG_RE = /<\/system-reminder>/gi

/** Escape any literal closing tag inside injected content so the frame stays sealed. */
export function escapeReminderBody(text) {
  return String(text ?? '').replace(CLOSING_TAG_RE, '&lt;/system-reminder&gt;')
}

/** Format a uniform `<system-reminder>` block with sorted/explicit attributes. */
export function wrapSystemReminder({ kind, mode, attrs = {}, body = '' } = {}) {
  const parts = []
  if (kind) parts.push(`kind="${escapeAttr(kind)}"`)
  if (mode) parts.push(`mode="${escapeAttr(mode)}"`)
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === '') continue
    parts.push(`${k}="${escapeAttr(v)}"`)
  }
  const openTag = parts.length ? `<system-reminder ${parts.join(' ')}>` : '<system-reminder>'
  const safeBody = escapeReminderBody(String(body ?? '').trimEnd())
  return `${openTag}\n${safeBody}\n</system-reminder>`
}

function escapeAttr(value) {
  return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * Host-internal events (heartbeat, wakes, worker_done, card_action, …) reach HEAD through
 * `injectInternalEvent` in life.mjs. The injection contract (hyperagent-runtime.md §3) requires
 * every injected context message to wear the `<system-reminder>` envelope; this is the single
 * formatter for those texts so no call site can ship a bare `[Event:...]` line again.
 */
export function formatInternalEvent(sourceKind, body) {
  return wrapSystemReminder({ kind: `whale:${String(sourceKind || 'system_event')}`, body })
}

export function digestText(text) {
  return createHash('sha1').update(String(text ?? ''), 'utf8').digest('hex')
}

/**
 * Compute a compact unified diff between two multiline strings.
 * Returns `null` when texts are identical, too large for O(N*M) LCS, or when the
 * resulting diff is not meaningfully shorter than a full baseline snapshot.
 */
export function computeUnifiedDiff(prevText, nextText, { maxRatio = 0.7, contextLines = 2, maxLines = 1500 } = {}) {
  const a = String(prevText ?? '')
  const b = String(nextText ?? '')
  if (a === b) return ''
  const aLines = a.split('\n')
  const bLines = b.split('\n')
  if (aLines.length > maxLines || bLines.length > maxLines) return null
  if (aLines.length * bLines.length > 400_000) return null

  // Trim shared prefix and suffix first to keep DP tiny on typical edits.
  let prefix = 0
  const minLen = Math.min(aLines.length, bLines.length)
  while (prefix < minLen && aLines[prefix] === bLines[prefix]) prefix += 1

  let suffix = 0
  while (
    suffix < minLen - prefix
    && aLines[aLines.length - 1 - suffix] === bLines[bLines.length - 1 - suffix]
  ) {
    suffix += 1
  }

  const aMid = aLines.slice(prefix, aLines.length - suffix)
  const bMid = bLines.slice(prefix, bLines.length - suffix)
  const m = aMid.length
  const n = bMid.length

  // Standard LCS table on the changed middle slice.
  const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1))
  for (let i = m - 1; i >= 0; i -= 1) {
    const row = dp[i]
    const nextRow = dp[i + 1]
    for (let j = n - 1; j >= 0; j -= 1) {
      if (aMid[i] === bMid[j]) row[j] = nextRow[j + 1] + 1
      else row[j] = nextRow[j] >= row[j + 1] ? nextRow[j] : row[j + 1]
    }
  }

  const ops = []
  for (let k = 0; k < prefix; k += 1) ops.push({ op: ' ', line: aLines[k], aIdx: k + 1, bIdx: k + 1 })
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (aMid[i] === bMid[j]) {
      ops.push({ op: ' ', line: aMid[i], aIdx: prefix + i + 1, bIdx: prefix + j + 1 })
      i += 1
      j += 1
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ op: '-', line: aMid[i], aIdx: prefix + i + 1, bIdx: prefix + j + 1 })
      i += 1
    } else {
      ops.push({ op: '+', line: bMid[j], aIdx: prefix + i + 1, bIdx: prefix + j + 1 })
      j += 1
    }
  }
  while (i < m) {
    ops.push({ op: '-', line: aMid[i], aIdx: prefix + i + 1, bIdx: prefix + j + 1 })
    i += 1
  }
  while (j < n) {
    ops.push({ op: '+', line: bMid[j], aIdx: prefix + i + 1, bIdx: prefix + j + 1 })
    j += 1
  }
  for (let k = 0; k < suffix; k += 1) {
    const aPos = aLines.length - suffix + k
    const bPos = bLines.length - suffix + k
    ops.push({ op: ' ', line: aLines[aPos], aIdx: aPos + 1, bIdx: bPos + 1 })
  }

  // Group changed ops into unified diff hunks with `contextLines` padding.
  const changedIndices = []
  for (let idx = 0; idx < ops.length; idx += 1) {
    if (ops[idx].op !== ' ') changedIndices.push(idx)
  }
  if (changedIndices.length === 0) return ''

  const ranges = []
  let start = Math.max(0, changedIndices[0] - contextLines)
  let end = Math.min(ops.length - 1, changedIndices[0] + contextLines)
  for (let c = 1; c < changedIndices.length; c += 1) {
    const nextStart = Math.max(0, changedIndices[c] - contextLines)
    const nextEnd = Math.min(ops.length - 1, changedIndices[c] + contextLines)
    if (nextStart <= end + 1) {
      end = Math.max(end, nextEnd)
    } else {
      ranges.push([start, end])
      start = nextStart
      end = nextEnd
    }
  }
  ranges.push([start, end])

  const out = []
  for (const [s, e] of ranges) {
    const slice = ops.slice(s, e + 1)
    let aCount = 0
    let bCount = 0
    let aStart = slice[0]?.aIdx ?? 1
    let bStart = slice[0]?.bIdx ?? 1
    for (const item of slice) {
      if (item.op !== '+') aCount += 1
      if (item.op !== '-') bCount += 1
    }
    if (aCount === 0) aStart = Math.max(0, aStart - 1)
    if (bCount === 0) bStart = Math.max(0, bStart - 1)
    out.push(`@@ -${aStart},${aCount} +${bStart},${bCount} @@`)
    for (const item of slice) {
      out.push(`${item.op}${item.line}`)
    }
  }

  const diffText = out.join('\n')
  if (b.length > 0 && diffText.length >= b.length * maxRatio) return null
  return diffText
}

function findLatestVisibleInjection(agent, kind) {
  const session = agent?.session
  if (!session || typeof session.snapshotEvents !== 'function') {
    return { published: false, visibleDigest: null }
  }
  const surfaceNodes = new Set(Array.isArray(session.surface?.nodes) ? session.surface.nodes : [])
  const events = session.snapshotEvents()
  let published = false
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i]
    if (ev?.type !== 'user/message') continue
    const src = ev?.data?.source
    if (!src || src.kind !== kind) continue
    published = true
    if (surfaceNodes.size === 0 || surfaceNodes.has(ev.seq)) {
      return {
        published: true,
        visibleDigest: typeof src.digest === 'string' ? src.digest : null,
      }
    }
  }
  return { published, visibleDigest: null }
}

/**
 * Put a `whale:inbound` source marker right before every admitted user message whose
 * request id maps to a channel. The user's own words stay untouched; the marker is a
 * separate context message, so each message carries its own source even when several
 * arrive in one step.
 *
 * @param {Array<object>} messages Admitted user batch of one pre-step decision
 * @param {(requestId: string) => string | null} channelFor Lookup by DSH `source.rpcId`
 */
export function markInboundMessages(messages, channelFor) {
  const out = []
  let marked = false
  for (const message of Array.isArray(messages) ? messages : []) {
    const rpcId = message?.source?.kind === 'user' ? message.source.rpcId : undefined
    const channel = rpcId ? channelFor(String(rpcId)) : null
    if (channel) {
      marked = true
      out.push(createUserMessage({
        content: [{ type: 'text', text: wrapSystemReminder({ kind: 'whale:inbound', attrs: { channel }, body: `The next user message arrived via ${channel}.` }) }],
        source: { kind: 'whale:inbound', form: 'context', channel },
      }))
    }
    out.push(message)
  }
  return marked ? out : messages
}

/**
 * Register an independent `agent/pre-step` context injector on `ctx`.
 *
 * @param {object} ctx Cordis agent-scoped context
 * @param {object} options
 * @param {string} options.kind Durable `source.kind` identifier (e.g. `'whale:memory'`)
 * @param {'diff' | 'snapshot' | 'once'} [options.mode='snapshot'] Update strategy
 * @param {(agent: any) => (string | { body: string, attrs?: Record<string, any> } | null)} options.read
 * @param {boolean} [options.clearWhenEmpty=false] Emit a cleared notice if content becomes empty
 * @param {string} [options.emptyNotice] Text used when `clearWhenEmpty` fires
 */
export function registerContextInjector(ctx, {
  kind,
  mode = 'snapshot',
  read,
  clearWhenEmpty = false,
  emptyNotice = 'No active entries.',
} = {}) {
  if (!ctx || typeof ctx.on !== 'function' || !kind || typeof read !== 'function') {
    return () => {}
  }

  // Per-session cache of the last emitted full text & digest for unified diff computation.
  const lastBySession = new Map()

  return ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const decision = await next()
    if (!decision || decision.kind === 'reject') return decision
    if (signal?.aborted) return decision

    const raw = await read(agent)
    const body = typeof raw === 'string'
      ? raw.trim()
      : (raw && typeof raw === 'object' && typeof raw.body === 'string' ? raw.body.trim() : '')
    const attrs = raw && typeof raw === 'object' && raw.attrs && typeof raw.attrs === 'object' ? raw.attrs : {}

    const sessionId = String(agent?.session?.id ?? agent?.id ?? 'default')
    const history = findLatestVisibleInjection(agent, kind)

    // If compaction evicted our visible baseline from the surface, drop cached diff base.
    if (!history.visibleDigest && lastBySession.has(sessionId)) {
      lastBySession.delete(sessionId)
    }

    // `once`: skip if already visible on the current surface.
    if (mode === 'once' && history.visibleDigest) return decision

    // Empty content handling.
    if (!body) {
      if (!clearWhenEmpty || !history.visibleDigest) return decision
      const emptyDigest = digestText('')
      if (history.visibleDigest === emptyDigest) return decision
      const existing = (decision.messages || []).find((m) => m?.source?.kind === kind)
      const msg = createUserMessage({
        content: [{ type: 'text', text: wrapSystemReminder({ kind, mode: 'cleared', attrs, body: emptyNotice }) }],
        source: { kind, form: 'context', mode: 'cleared', digest: emptyDigest },
      })
      lastBySession.set(sessionId, { digest: emptyDigest, text: '' })
      return {
        ...decision,
        messages: existing
          ? decision.messages.map((m) => (m.id === existing.id ? msg : m))
          : [...(decision.messages || []), msg],
      }
    }

    const nextDigest = digestText(body)
    if (history.visibleDigest === nextDigest) return decision

    const existing = (decision.messages || []).find((m) => m?.source?.kind === kind)
    if (existing && existing.source?.digest === nextDigest) return decision

    let actualMode = mode === 'diff' ? 'baseline' : mode
    let payloadBody = body
    if (mode === 'diff' && history.visibleDigest) {
      const cached = lastBySession.get(sessionId)
      if (cached && cached.digest === history.visibleDigest && cached.text) {
        const diffText = computeUnifiedDiff(cached.text, body)
        if (diffText !== null && diffText !== '') {
          actualMode = 'diff'
          payloadBody = diffText
        }
      }
    }

    const wrapped = wrapSystemReminder({
      kind,
      mode: actualMode,
      attrs,
      body: payloadBody,
    })

    const msg = createUserMessage({
      content: [{ type: 'text', text: wrapped }],
      source: {
        kind,
        form: 'context',
        mode: actualMode,
        digest: nextDigest,
      },
    })

    lastBySession.set(sessionId, { digest: nextDigest, text: body })

    return {
      ...decision,
      messages: existing
        ? decision.messages.map((m) => (m.id === existing.id ? msg : m))
        : [...(decision.messages || []), msg],
    }
  })
}
