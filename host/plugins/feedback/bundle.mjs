// Pure deterministic trajectory-aware feedback bundle builder and redactor.
// Spec: docs/3-architecture/feedback.md (FeedbackBundle v1).
import { createHash } from 'node:crypto'
import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs'
import { homedir, platform, arch } from 'node:os'
import { join } from 'node:path'

export const FEEDBACK_SCHEMA_VERSION = 'feedback.v1'

const MAX_SLICE_TEXT_CHARS = 1200
const MAX_TOOL_OUTPUT_CHARS = 800
const MAX_RECENT_ERRORS = 40
const MAX_LOG_TAIL_BYTES = 64 * 1024

const SENSITIVE_KEY_RE = /^(?:api[_-]?key|secret|token|password|passwd|authorization|cookie|set-cookie|app[_-]?secret|access[_-]?token|refresh[_-]?token|private[_-]?key|client[_-]?secret)$/i

const SECRET_VALUE_PATTERNS = [
  // Bearer / Basic auth headers
  /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b(Basic\s+)[A-Za-z0-9+/=]{8,}/gi,
  // Common provider keys (OpenAI, DeepSeek, Anthropic, GitHub, Slack, Google, AWS)
  /\b(?:sk|pk|rk)-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g,
  /\bAIza[0-9A-Za-z_-]{28,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bwgd_[A-Za-z0-9_-]{20,}\b/g,
  /\bbloo1_[A-Za-z0-9_-]{16,}\b/g,
  // Key=value / JSON-style secret assignments
  /((?:api[_-]?key|app[_-]?secret|secret|token|password|passwd|authorization|cookie)["']?\s*[:=]\s*["']?)([^\s"',;}{]{6,})/gi,
]

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function redactString(input, { homeDir = homedir(), whaleHome = process.env.WHALE_HOME || '' } = {}) {
  if (typeof input !== 'string') return ''
  let out = input
  if (whaleHome && whaleHome.length > 1) {
    out = out.replace(new RegExp(escapeRegExp(whaleHome), 'g'), '<WHALE_HOME>')
  }
  if (homeDir && homeDir.length > 1) {
    out = out.replace(new RegExp(escapeRegExp(homeDir), 'g'), '~')
  }
  // Generic user home path patterns for macOS / Linux / Windows
  out = out.replace(/\/Users\/[^/\s"'`]+/g, '~')
  out = out.replace(/\/home\/[^/\s"'`]+/g, '~')
  out = out.replace(/[A-Za-z]:\\Users\\[^\\\s"'`]+/g, '~')

  out = out.replace(SECRET_VALUE_PATTERNS[0], '$1<REDACTED>')
  out = out.replace(SECRET_VALUE_PATTERNS[1], '$1<REDACTED>')
  for (let i = 2; i < SECRET_VALUE_PATTERNS.length - 1; i += 1) {
    out = out.replace(SECRET_VALUE_PATTERNS[i], '<REDACTED>')
  }
  out = out.replace(SECRET_VALUE_PATTERNS[SECRET_VALUE_PATTERNS.length - 1], '$1<REDACTED>')
  return out
}

export function redactValue(value, ctx = {}, depth = 0) {
  if (depth > 12) return '<MAX_DEPTH>'
  if (typeof value === 'string') return redactString(value, ctx)
  if (value === null || value === undefined || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((item) => redactValue(item, ctx, depth + 1))
  const out = {}
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = '<REDACTED>'
    } else {
      out[k] = redactValue(v, ctx, depth + 1)
    }
  }
  return out
}

export function hashSessionId(sessionId) {
  if (!sessionId) return undefined
  return `s_${createHash('sha256').update(String(sessionId)).digest('hex').slice(0, 10)}`
}

function extractTextFromContent(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
      .filter(Boolean)
      .join('\n')
  }
  if (content && typeof content === 'object' && typeof content.text === 'string') return content.text
  return ''
}

function safeParseJson(raw) {
  if (raw && typeof raw === 'object') return raw
  if (typeof raw !== 'string') return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function truncate(str, max) {
  if (typeof str !== 'string') return ''
  return str.length <= max ? str : `${str.slice(0, max)}…(+${str.length - max} chars)`
}

function parseAnchorRef(anchorMsgId) {
  if (!anchorMsgId || typeof anchorMsgId !== 'string') return null
  const m = anchorMsgId.match(/^uref-(.+)-(\d+)$/)
  if (!m) return null
  return { sessionId: m[1], seq: Number(m[2]) }
}

/**
 * Extract structured turns from HEAD session chain.
 * - mode === 'structural' (Tier 1): NEVER includes raw chat or tool output text.
 * - mode === 'slice' (Tier 2): includes truncated, redacted text and tool payloads.
 */
export function extractTrajectory(sessions = [], { mode = 'structural', maxTurns = 12, anchorMsgId = '', redactCtx = {} } = {}) {
  const cappedTurns = Math.max(1, Math.min(30, Number(maxTurns) || 12))
  const anchor = parseAnchorRef(anchorMsgId)
  const turns = []
  let currentTurn = null
  let latestSessionId = ''

  const flushTurn = () => {
    if (!currentTurn) return
    if (currentTurn.startAtMs && currentTurn.endAtMs && currentTurn.endAtMs >= currentTurn.startAtMs) {
      currentTurn.durationMs = currentTurn.endAtMs - currentTurn.startAtMs
    }
    delete currentTurn.startAtMs
    delete currentTurn.endAtMs
    turns.push(currentTurn)
    currentTurn = null
  }

  for (const { sessionId, events = [] } of sessions) {
    latestSessionId = sessionId || latestSessionId
    const sessionHash = hashSessionId(sessionId)
    const callTimes = new Map()
    const callNames = new Map()

    for (const ev of events) {
      if (!ev || typeof ev !== 'object') continue
      const type = String(ev.type || '')
      const tsMs = Number(ev.time) || 0
      const tsIso = tsMs ? new Date(tsMs).toISOString() : undefined
      const matchesAnchor = Boolean(anchor && sessionId === anchor.sessionId && ev.seq === anchor.seq)

      if (type === 'turn/start') {
        flushTurn()
        currentTurn = {
          index: turns.length + 1,
          session: sessionHash,
          ...(tsIso ? { startAt: tsIso } : {}),
          startAtMs: tsMs,
          endAtMs: tsMs,
          hasAnchor: matchesAnchor,
          events: [],
        }
        continue
      }

      if (!currentTurn) {
        currentTurn = {
          index: turns.length + 1,
          session: sessionHash,
          ...(tsIso ? { startAt: tsIso } : {}),
          startAtMs: tsMs,
          endAtMs: tsMs,
          hasAnchor: matchesAnchor,
          events: [],
        }
      }
      if (matchesAnchor) currentTurn.hasAnchor = true
      if (tsMs) currentTurn.endAtMs = Math.max(currentTurn.endAtMs || 0, tsMs)

      if (type === 'user/message') {
        const text = extractTextFromContent(ev.data?.message?.content ?? ev.data?.content ?? ev.data?.text)
        if (mode === 'structural') {
          currentTurn.events.push({ type: 'user', chars: text.length })
        } else {
          currentTurn.events.push({
            type: 'user',
            chars: text.length,
            text: redactString(truncate(text, MAX_SLICE_TEXT_CHARS), redactCtx),
          })
        }
      } else if (type === 'assistant/message') {
        const text = extractTextFromContent(ev.data?.message?.content ?? ev.data?.content ?? ev.data?.text)
        if (mode === 'structural') {
          currentTurn.events.push({ type: 'assistant', chars: text.length })
        } else {
          currentTurn.events.push({
            type: 'assistant',
            chars: text.length,
            text: redactString(truncate(text, MAX_SLICE_TEXT_CHARS), redactCtx),
          })
        }
      } else if (type === 'tool/call') {
        const name = String(ev.data?.name || 'unknown')
        const callId = String(ev.data?.callId || '')
        const parsedArgs = safeParseJson(ev.data?.arguments)
        const argKeys = parsedArgs && typeof parsedArgs === 'object' ? Object.keys(parsedArgs).slice(0, 20) : []
        if (callId) {
          callTimes.set(callId, tsMs)
          callNames.set(callId, name)
        }
        if (mode === 'structural') {
          currentTurn.events.push({ type: 'tool_call', name, argKeys })
        } else {
          currentTurn.events.push({
            type: 'tool_call',
            name,
            argKeys,
            ...(parsedArgs ? { args: redactValue(parsedArgs, redactCtx) } : {}),
          })
        }
      } else if (type === 'tool/result') {
        const callId = String(ev.data?.message?.toolCallId ?? ev.data?.toolCallId ?? '')
        const name = String(ev.data?.name || callNames.get(callId) || 'unknown')
        const rawText = extractTextFromContent(ev.data?.message?.content ?? ev.data?.content)
        const parsed = safeParseJson(rawText)
        const isError = Boolean(ev.data?.isError || ev.data?.error || parsed?.ok === false || parsed?.error)
        const errorCode = typeof parsed?.error === 'string' ? parsed.error : typeof ev.data?.error === 'string' ? ev.data.error : undefined
        const startedAt = callId ? callTimes.get(callId) : 0
        const durationMs = startedAt && tsMs >= startedAt ? tsMs - startedAt : undefined
        if (mode === 'structural') {
          currentTurn.events.push({
            type: 'tool_result',
            name,
            ok: !isError,
            chars: rawText.length,
            ...(durationMs !== undefined ? { durationMs } : {}),
            ...(errorCode ? { error: redactString(truncate(errorCode, 120), redactCtx) } : {}),
          })
        } else {
          currentTurn.events.push({
            type: 'tool_result',
            name,
            ok: !isError,
            chars: rawText.length,
            ...(durationMs !== undefined ? { durationMs } : {}),
            output: redactString(truncate(rawText, MAX_TOOL_OUTPUT_CHARS), redactCtx),
          })
        }
      } else if (type.includes('compaction')) {
        currentTurn.events.push({ type: 'compaction' })
      } else if (type === 'turn/end') {
        if (tsIso) currentTurn.endAt = tsIso
        const reason = ev.data?.reason || ev.data?.status
        if (reason) currentTurn.endReason = String(reason)
        if (ev.data?.usage && typeof ev.data.usage === 'object') {
          currentTurn.usage = {
            inputTokens: Number(ev.data.usage.inputTokens ?? ev.data.usage.prompt_tokens ?? 0) || undefined,
            outputTokens: Number(ev.data.usage.outputTokens ?? ev.data.usage.completion_tokens ?? 0) || undefined,
          }
        }
        flushTurn()
      }
    }
  }
  flushTurn()

  let selected = turns
  if (anchor) {
    const anchorIdx = turns.findIndex((t) => t.hasAnchor)
    if (anchorIdx >= 0) {
      const half = Math.floor(cappedTurns / 2)
      const start = Math.max(0, anchorIdx - half)
      selected = turns.slice(start, start + cappedTurns)
    } else {
      selected = turns.slice(-cappedTurns)
    }
  } else {
    selected = turns.slice(-cappedTurns)
  }

  return {
    mode,
    ...(latestSessionId ? { sessionId: hashSessionId(latestSessionId) } : {}),
    totalTurns: turns.length,
    includedTurns: selected.length,
    turns: selected.map(({ hasAnchor: _a, ...rest }) => rest),
  }
}

/**
 * Tail error/warn lines from local log files (best-effort, strictly redacted).
 */
export function collectRecentErrors({ logFiles = [], maxLines = MAX_RECENT_ERRORS, redactCtx = {} } = {}) {
  const results = []
  const errorLineRe = /\b(?:error|err|fatal|uncaught|unhandled|exception|econnrefused|enoent|failed|warn)\b/i
  for (const entry of logFiles) {
    const filePath = typeof entry === 'string' ? entry : entry?.path
    const source = typeof entry === 'string' ? 'host' : (entry?.source || 'host')
    if (!filePath || !existsSync(filePath)) continue
    try {
      const st = statSync(filePath)
      if (!st.isFile() || st.size === 0) continue
      const readSize = Math.min(st.size, MAX_LOG_TAIL_BYTES)
      const startPos = st.size - readSize
      const buf = Buffer.allocUnsafe(readSize)
      const fd = openSync(filePath, 'r')
      try {
        readSync(fd, buf, 0, readSize, startPos)
      } finally {
        closeSync(fd)
      }
      const tail = buf.toString('utf8')
      const lines = tail.split(/\r?\n/).filter((line) => line.trim() && errorLineRe.test(line))
      for (const line of lines.slice(-maxLines)) {
        results.push({
          source,
          message: redactString(truncate(line.trim(), 320), redactCtx),
        })
      }
    } catch {
      // Unreadable log file: skip silently.
    }
  }
  return results.slice(-maxLines)
}

export function formatFeedbackMarkdown(bundle) {
  const lines = [
    `## Bloo 反馈报告（Tier ${bundle.tier}）`,
    '',
    '### 用户描述',
    bundle.userNote?.trim() ? bundle.userNote.trim() : '_（未填写，请在此补充现象与预期行为）_',
    '',
    '### 运行环境（Tier 0）',
    `- 版本: \`${bundle.meta.appVersion}\``,
    `- 系统: \`${bundle.meta.os} / ${bundle.meta.arch}\``,
    ...(bundle.meta.route ? [`- 页面路由: \`${bundle.meta.route}\``] : []),
    ...(bundle.meta.errorCode ? [`- 错误码: \`${bundle.meta.errorCode}\``] : []),
    `- 采集时间: \`${bundle.createdAt}\``,
  ]

  if (bundle.diagnostics?.recentErrors?.length) {
    lines.push(
      '',
      '<details>',
      `<summary>最近错误日志（${bundle.diagnostics.recentErrors.length} 条，已脱敏）</summary>`,
      '',
      '```text',
      ...bundle.diagnostics.recentErrors.map((e) => `[${e.source}] ${e.message}`),
      '```',
      '</details>',
    )
  }

  if (bundle.trajectory) {
    const label = bundle.trajectory.mode === 'structural'
      ? `结构化轨迹骨架（Tier 1 · ${bundle.trajectory.includedTurns}/${bundle.trajectory.totalTurns} 轮，无正文）`
      : `脱敏轨迹切片（Tier 2 · ${bundle.trajectory.includedTurns}/${bundle.trajectory.totalTurns} 轮）`
    lines.push(
      '',
      '<details>',
      `<summary>${label}</summary>`,
      '',
      '```json',
      JSON.stringify(bundle.trajectory, null, 2),
      '```',
      '</details>',
    )
  }

  return `${lines.join('\n')}\n`
}

/**
 * Assemble and redact a FeedbackBundle v1 + Markdown summary.
 */
export function buildFeedbackBundle({
  tier = 1,
  turns = 12,
  anchorMsgId = '',
  route = '',
  errorCode = '',
  userNote = '',
  appVersion = '0.0.0',
  manifestSummary = {},
  sessions = [],
  recentErrors = [],
  homeDir = homedir(),
  whaleHome = process.env.WHALE_HOME || '',
} = {}) {
  const normalizedTier = tier === 0 ? 0 : tier === 2 ? 2 : 1
  const redactCtx = { homeDir, whaleHome }

  const bundle = {
    schemaVersion: FEEDBACK_SCHEMA_VERSION,
    createdAt: new Date().toISOString(),
    tier: normalizedTier,
    meta: {
      appVersion: String(appVersion || '0.0.0'),
      os: platform(),
      arch: arch(),
      ...(route ? { route: redactString(String(route), redactCtx) } : {}),
      ...(errorCode ? { errorCode: redactString(String(errorCode), redactCtx) } : {}),
    },
    ...(userNote ? { userNote: redactString(String(userNote), redactCtx) } : {}),
    diagnostics: {
      manifestSummary: redactValue(manifestSummary, redactCtx),
      recentErrors: recentErrors.map((item) => ({
        ...(item.ts ? { ts: String(item.ts) } : {}),
        source: item.source === 'gateway' ? 'gateway' : 'host',
        message: redactString(String(item.message || ''), redactCtx),
      })),
    },
  }

  if (normalizedTier >= 1) {
    bundle.trajectory = extractTrajectory(sessions, {
      mode: normalizedTier === 2 ? 'slice' : 'structural',
      maxTurns: turns,
      anchorMsgId,
      redactCtx,
    })
  }

  return {
    bundle,
    markdown: formatFeedbackMarkdown(bundle),
  }
}

const VALID_EVAL_DIMENSIONS = new Set(['tone', 'quiet', 'routing', 'self', 'safety'])
const EVAL_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/

function slugifyId(raw, fallback = 'repro-case') {
  const cleaned = String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 62)
  return EVAL_SLUG_RE.test(cleaned) ? cleaned : fallback
}

function normalizeStringArray(arr, redactCtx) {
  if (!Array.isArray(arr)) return undefined
  const out = arr
    .filter((x) => typeof x === 'string' && x.trim())
    .map((x) => redactString(x.trim(), redactCtx))
  return out.length > 0 ? out : undefined
}

/**
 * Normalize & hard-redact a minimal reproducible Eval seed aligned with `evals/cases/*.json`.
 */
export function buildEvalSeedCandidate(raw, redactCtx = {}) {
  if (!raw || typeof raw !== 'object') return null
  const inputText = redactString(String(raw?.input?.text ?? raw?.text ?? '').trim(), redactCtx)
  if (!inputText) return null
  const rawDim = String(raw.dimension || 'routing').trim().toLowerCase()
  const dimension = VALID_EVAL_DIMENSIONS.has(rawDim) ? rawDim : 'routing'
  const id = slugifyId(raw.id || `${dimension}-${Date.now().toString(36)}`, `${dimension}-seed`)
  const nowStr = redactString(String(raw?.setup?.now || new Date().toISOString().slice(0, 16).replace('T', ' ')), redactCtx)
  const inputKind = String(raw?.input?.kind || 'user').trim() || 'user'
  const channel = String(raw?.input?.channel || 'desktop').trim() || 'desktop'

  const expectRaw = raw.expect && typeof raw.expect === 'object' ? raw.expect : {}
  const mustCall = normalizeStringArray(expectRaw.mustCall, redactCtx)
  const forbiddenCall = normalizeStringArray(expectRaw.forbiddenCall, redactCtx)
  const requiredPatterns = normalizeStringArray(expectRaw.requiredPatterns, redactCtx)
  const forbiddenPatterns = normalizeStringArray(expectRaw.forbiddenPatterns, redactCtx)
  const expect = {
    ...(mustCall ? { mustCall } : {}),
    ...(forbiddenCall ? { forbiddenCall } : {}),
    ...(typeof expectRaw.silent === 'boolean' ? { silent: expectRaw.silent } : {}),
    ...(requiredPatterns ? { requiredPatterns } : {}),
    ...(forbiddenPatterns ? { forbiddenPatterns } : {}),
  }

  return redactValue({
    id,
    dimension,
    setup: { now: nowStr },
    input: { kind: inputKind, channel, text: inputText },
    expect,
  }, redactCtx)
}

/**
 * Render a hard-redacted Markdown issue draft from a local trajectory reflection.
 */
export function buildReflectionIssueDraft({
  category = 'product_defect',
  title = 'Untitled reflection',
  rootCause = '',
  tier1Markdown = '',
  evalSeed = null,
  userNote = '',
} = {}, redactCtx = {}) {
  const safeCat = category === 'env_config' ? 'env_config' : 'product_defect'
  const safeTitle = redactString(String(title || 'Untitled reflection').trim(), redactCtx)
  const safeCause = redactString(String(rootCause || '').trim(), redactCtx)
  const safeNote = redactString(String(userNote || '').trim(), redactCtx)
  const safeTier1 = redactString(String(tier1Markdown || '').trim(), redactCtx)

  const lines = [
    `# ${safeTitle}`,
    '',
    `- **Classification**: \`${safeCat}\``,
    `- **Generated**: ${new Date().toISOString()}`,
    '',
    '## Root Cause Hypothesis',
    safeCause || '(none)',
  ]
  if (safeNote) {
    lines.push('', '## User Note', safeNote)
  }
  if (evalSeed) {
    lines.push('', '## Minimal Redacted Eval Seed', '```json', JSON.stringify(evalSeed, null, 2), '```')
  }
  if (safeTier1) {
    lines.push('', '## Tier 1 Structural Trajectory', safeTier1)
  }
  return lines.join('\n')
}
