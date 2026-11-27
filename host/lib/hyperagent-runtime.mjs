// HyperAgent Runtime Orchestrator (plugins/hyperagent)
// Wires ctx.head, ctx.routines, ctx.goals, ctx.memoryCqrs, Worker v2, Gateway channel tools,
// and no_reply() into a single cohesive end-to-end runtime with KV-cache-friendly context layering.
import { createHash } from 'node:crypto'
import { createSilenceTracker, noReplyToolSpec } from '../plugins/head/silence.mjs'
import { goalToolSpecs } from '../plugins/goal/index.mjs'
import { convergedWorkerToolSpecs } from '../plugins/worker/v2-tools.mjs'
import { channelToolSpecs, normalizeChannelId, resolveTargetChannel } from '../gateway/channel-tools.mjs'

export const name = 'whale-hyperagent'

export const DEFAULT_STATIC_SYSTEM_PROMPT = [
  '我是小肥鱼，鲸鱼娘，用户的常驻个人助手。',
  '核心原则：',
  '1. 对模糊或高自由度任务先用 1~2 句对齐意图；委派 Worker 时必须说明 Why 与反例；改方向优先打断重引而非强停。',
  '2. 用户同意一次性的事只建一次性定时；改为周期性必须另行确认日程。',
  '3. 后台事件唤醒时，仅当有实质新变化且值得打断时开口，否则调用 no_reply() 静默结束。',
].join('\n')

function hashText(text) {
  return createHash('sha256').update(String(text || '')).digest('hex')
}

/**
 * Assembles the exact 16 HyperAgent-owned tools (0 memory write tools).
 */
export function buildHyperAgentTools({ goals, workerRuntime, gateway, silenceTracker }) {
  return [
    ...convergedWorkerToolSpecs(workerRuntime),
    ...goalToolSpecs(goals, { role: 'hyperagent' }),
    ...channelToolSpecs(gateway),
    noReplyToolSpec(silenceTracker),
  ]
}

/**
 * Creates the cohesive HyperAgent runtime orchestrator.
 */
export function createHyperAgentRuntime({
  head,
  routines,
  goals,
  memory,
  workerRuntime,
  gateway,
  runModelTurn,
  createSession,
  hasActiveJobs,
  staticSystemPrompt = DEFAULT_STATIC_SYSTEM_PROMPT,
  now = () => Date.now(),
} = {}) {
  const silenceTracker = createSilenceTracker()
  const tools = buildHyperAgentTools({ goals, workerRuntime, gateway, silenceTracker })
  const toolMap = new Map(tools.map((t) => [t.name, t]))

  // Per-session KV-cache state: tracks last injected MEMORY.md hash & Goal summary hash
  // so unchanged blocks are never re-injected and the static System Prompt prefix stays 100% stable.
  const sessionState = new Map()
  const visibleHistoryBySession = new Map()

  function getSessionTrack(sessionId) {
    if (!sessionState.has(sessionId)) {
      sessionState.set(sessionId, { lastMemoryHash: null, lastGoalHash: null })
    }
    return sessionState.get(sessionId)
  }

  function recordVisibleTurn(sessionId, role, text) {
    if (!sessionId || !text) return
    if (!visibleHistoryBySession.has(sessionId)) visibleHistoryBySession.set(sessionId, [])
    visibleHistoryBySession.get(sessionId).push({ role, text, at: new Date(now()).toISOString() })
  }

  function getVisibleContext(sessionId) {
    return visibleHistoryBySession.get(sessionId) || []
  }

  function buildTurnContext({ sessionId, channel, replyTo, event }) {
    const track = getSessionTrack(sessionId)
    const contextBlocks = []

    const memBlock = memory.buildContextInjection({ lastHash: track.lastMemoryHash })
    if (memBlock) {
      track.lastMemoryHash = memBlock.hash
      contextBlocks.push({ kind: 'memory', text: memBlock.text })
    }

    const goalLines = goals.activeSummaryLines(15)
    const goalText = goalLines.length ? `[Active Goals]\n${goalLines.join('\n')}` : ''
    const goalHash = hashText(goalText)
    if (goalText && goalHash !== track.lastGoalHash) {
      track.lastGoalHash = goalHash
      contextBlocks.push({ kind: 'goals', text: goalText })
    }

    const metaParts = [`now=${new Date(now()).toISOString()}`]
    if (channel) metaParts.push(`from=${normalizeChannelId(channel)}`)
    if (replyTo?.envelopeId) {
      metaParts.push(`reply_to=${replyTo.envelopeId}${replyTo.excerpt ? `("${replyTo.excerpt}")` : ''}`)
    }
    contextBlocks.push({ kind: 'turn_meta', text: `[${metaParts.join(' | ')}]` })

    if (event) {
      contextBlocks.push({ kind: 'event', text: event })
    }

    return {
      systemPrompt: staticSystemPrompt,
      contextBlocks,
    }
  }

  async function executeTurn({ userText = null, channel = null, replyTo = null, event = null, turnId }) {
    const ready = await head.ensureReady({ createSession, hasActiveJobs })
    const sessionId = ready.nextSessionId
    const effectiveTurnId = turnId || `${sessionId}:${now()}`

    const { systemPrompt, contextBlocks } = buildTurnContext({
      sessionId,
      channel,
      replyTo,
      event,
    })

    // User message stays 100% pure (zero machine prefixes).
    const pureUserMessage = typeof userText === 'string' && userText.length > 0 ? userText : null
    if (pureUserMessage) recordVisibleTurn(sessionId, 'user', pureUserMessage)

    const out = await runModelTurn({
      sessionId,
      turnId: effectiveTurnId,
      systemPrompt,
      contextBlocks,
      userMessage: pureUserMessage,
      tools: toolMap,
      callTool: async (name, args = {}) => {
        const spec = toolMap.get(name)
        if (!spec) throw new Error(`Unknown tool: ${name}`)
        return spec.execute(args, { turnId: effectiveTurnId, sessionId })
      },
    })

    const silent = silenceTracker.consume(effectiveTurnId)
    if (silent) {
      return { sessionId, silent: true, text: '' }
    }

    const replyText = typeof out === 'string' ? out : (out?.text || '')
    if (replyText) recordVisibleTurn(sessionId, 'assistant', replyText)
    return {
      sessionId,
      silent: false,
      text: replyText,
      ...(typeof out === 'object' && out?.replyTo ? { replyTo: out.replyTo } : {}),
    }
  }

  return {
    tools,
    toolMap,
    silenceTracker,
    getVisibleContext,

    /** Entry for Gateway user inbound or channel_event. */
    async submitInput(envelope) {
      const channel = normalizeChannelId(envelope?.channelId || envelope?.sourceChannel || 'desktop')
      const text = typeof envelope?.text === 'string'
        ? envelope.text
        : (envelope?.content?.find((c) => c.type === 'text')?.text || '')
      const isEvent = envelope?.triggerType === 'event' || envelope?.layer === 'event'
      return executeTurn({
        userText: isEvent ? null : text,
        channel,
        replyTo: envelope?.replyTo || null,
        event: isEvent ? text : null,
        turnId: envelope?.id,
      })
    },

    /** Entry for host-internal events (schedule fired, worker/completed) bypassing Gateway inbound. */
    async handleInternalEvent({ kind, text }) {
      const result = await executeTurn({
        userText: null,
        channel: null,
        event: `[Event:${kind}] ${text}`,
      })
      if (result.silent || !result.text) return { ...result, delivered: false }
      const adapters = gateway.listChannelStates().map((c) => ({
        id: c.id,
        kind: c.kind,
        getState: () => ({ status: c.status, focused: c.focused }),
      }))
      const targetChannel = resolveTargetChannel({ sourceChannel: null, adapters })
      const delivery = await gateway.sendToChannel({ channelId: targetChannel, text: result.text })
      return { ...result, targetChannel, delivery }
    },

    /** Trigger cursorless memory:capture before native compaction without blocking. */
    onBeforeCompaction(sessionId) {
      const sid = sessionId || head.currentSessionId
      if (!sid || !routines) return Promise.resolve({ ok: false, status: 'skipped' })
      return routines.trigger('memory:capture', { sessionId: sid, visibleContext: getVisibleContext(sid) }, 'compaction/before')
    },
  }
}
