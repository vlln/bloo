// Standalone Cordis plugin: ctx.head
// Manages the single logical HyperAgent HEAD pointer over ephemeral dsh sessions
// with atomic head.json persistence, turn mutex, lazy idle rotation, and head/rotated events.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { formatInternalEvent } from '../../protocol/context-injection.mjs'
import { buildHandoffTail } from '../history-read/index.mjs'

export const name = 'whale-head'
export const manifestMeta = { internal: true }
export const DEFAULT_IDLE_ROTATE_MS = 6 * 60 * 60 * 1000 // 6 hours
const MAX_CHAIN = 100

function defaultHeadPath(config = {}) {
  if (config.headPath) return config.headPath
  const dshHome = config.dshHome || process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(dshHome, 'head.json')
}

function readHeadFile(filePath) {
  if (!filePath || !existsSync(filePath)) return null
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    if (!parsed || typeof parsed !== 'object') return null
    const currentSessionId = typeof parsed.currentSessionId === 'string' && parsed.currentSessionId ? parsed.currentSessionId : null
    const lastActiveAt = typeof parsed.lastActiveAt === 'string' ? parsed.lastActiveAt : null
    const chain = Array.isArray(parsed.chain)
      ? parsed.chain.filter((item) => item && typeof item.sessionId === 'string').slice(0, MAX_CHAIN)
      : []
    const handoff = parsed.handoff && typeof parsed.handoff === 'object' && typeof parsed.handoff.text === 'string'
      ? parsed.handoff
      : null
    return { currentSessionId, lastActiveAt, chain, handoff }
  } catch {
    try {
      const raw = readFileSync(filePath, 'utf8')
      if (raw.trim()) {
        const backup = `${filePath}.corrupt-${Date.now()}-${randomUUID().slice(0, 6)}`
        renameSync(filePath, backup)
        console.warn(`[whale-head] quarantined corrupt head.json -> ${backup}`)
      }
    } catch { /* ignore quarantine error */ }
    return null
  }
}

function writeHeadFile(filePath, state) {
  if (!filePath) return
  mkdirSync(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
  renameSync(tmp, filePath)
}

export function createHeadService(options = {}) {
  const headPath = options.headPath ?? defaultHeadPath(options)
  const idleRotateMs = Number.isFinite(options.idleRotateMs) ? options.idleRotateMs : DEFAULT_IDLE_ROTATE_MS
  const now = () => Number(options.now?.() ?? Date.now())
  const iso = (ms = now()) => new Date(ms).toISOString()
  const emitRotated = options.onRotated ?? (async () => {})
  const defaultBuildHandoff = typeof options.buildHandoff === 'function' ? options.buildHandoff : null
  const getSessionController = typeof options.getSessionController === 'function' ? options.getSessionController : () => null
  const getAgents = typeof options.getAgents === 'function' ? options.getAgents : () => null

  let state = readHeadFile(headPath) ?? {
    currentSessionId: null,
    lastActiveAt: null,
    chain: [],
    handoff: null,
  }

  let lockTail = Promise.resolve()

  /** Serialize all turns and rotations against HEAD to prevent in-flight races. */
  function withTurnLock(fn) {
    const run = lockTail.then(() => fn())
    lockTail = run.then(() => undefined, () => undefined)
    return run
  }

  function persist() {
    writeHeadFile(headPath, state)
  }

  function snapshot() {
    return {
      currentSessionId: state.currentSessionId,
      lastActiveAt: state.lastActiveAt,
      chain: state.chain.map((entry) => ({ ...entry })),
      handoff: state.handoff ? { ...state.handoff } : null,
    }
  }

  function isIdleExpired(atMs = now()) {
    if (!state.currentSessionId || !state.lastActiveAt) return false
    const lastMs = Date.parse(state.lastActiveAt)
    if (!Number.isFinite(lastMs)) return false
    return atMs - lastMs > idleRotateMs
  }

  async function doRotate({ createSession, buildHandoff, reason = 'idle' }) {
    if (typeof createSession !== 'function') {
      throw new Error('head.rotate requires a createSession() callback')
    }
    const prevSessionId = state.currentSessionId
    let handoff = null
    const handoffFn = typeof buildHandoff === 'function' ? buildHandoff : defaultBuildHandoff
    if (prevSessionId && handoffFn) {
      try {
        handoff = await handoffFn(prevSessionId)
      } catch {
        handoff = null
      }
    }
    const nextSessionId = await createSession({ prevSessionId, reason })
    if (typeof nextSessionId !== 'string' || !nextSessionId) {
      throw new Error('createSession() must return a non-empty sessionId')
    }
    const at = iso()
    state = {
      currentSessionId: nextSessionId,
      lastActiveAt: at,
      chain: [{ sessionId: nextSessionId, createdAt: at, reason }, ...state.chain].slice(0, MAX_CHAIN),
      handoff: handoff && typeof handoff.text === 'string' && handoff.text ? handoff : null,
    }
    persist()
    if (prevSessionId) {
      await emitRotated({ prevSessionId, nextSessionId, reason, rotatedAt: at, handoff: state.handoff })
    }
    return { prevSessionId, nextSessionId, rotated: Boolean(prevSessionId), reason, handoff: state.handoff }
  }

  // requestId (DSH `source.rpcId`) -> where the message came from (channel, and the
  // message it quotes), so each admitted user message carries its own source marker.
  // Bounded: entries are consumed at admission.
  const inboundChannels = new Map()

  return {
    get currentSessionId() {
      return state.currentSessionId
    },
    snapshot,
    withTurnLock,
    noteInbound(requestId, channel, replyTo) {
      if (!requestId || !channel) return
      inboundChannels.set(String(requestId), { channel: String(channel), ...(replyTo ? { replyTo } : {}) })
      while (inboundChannels.size > 200) inboundChannels.delete(inboundChannels.keys().next().value)
    },
    takeInbound(requestId) {
      const origin = inboundChannels.get(String(requestId))
      if (origin) inboundChannels.delete(String(requestId))
      return origin ?? null
    },
    /**
     * Lazy rotation check before a new turn enters HEAD:
     * - Creates the initial session if none exists.
     * - Rotates only when idle threshold elapsed AND no background jobs are alive on the current session.
     */
    async ensureReady({ createSession, hasActiveJobs, buildHandoff } = {}) {
      return withTurnLock(async () => {
        if (!state.currentSessionId) {
          return doRotate({ createSession, buildHandoff, reason: 'init' })
        }
        if (isIdleExpired()) {
          const busyJobs = typeof hasActiveJobs === 'function' ? await hasActiveJobs(state.currentSessionId) : false
          if (!busyJobs) {
            return doRotate({ createSession, buildHandoff, reason: 'idle' })
          }
        }
        state.lastActiveAt = iso()
        persist()
        return { prevSessionId: null, nextSessionId: state.currentSessionId, rotated: false, reason: 'reuse' }
      })
    },
    async rotate({ createSession, buildHandoff, reason = 'manual' } = {}) {
      return withTurnLock(() => doRotate({ createSession, buildHandoff, reason }))
    },
    touch() {
      if (!state.currentSessionId) return
      state.lastActiveAt = iso()
      persist()
    },
    /**
     * Single authoritative funnel for non-user internal events entering HEAD.
     * Wraps every payload in `<system-reminder>` and injects via `agent.followup`
     * (never forged as a user message), with cold-session `prompt` fallback.
     */
    async injectInternalEvent(eventText, { sourceKind = 'system_event', attrs = {}, sessionId } = {}) {
      const targetSession = sessionId || state.currentSessionId
      if (!targetSession || !eventText) return false
      const reminderText = formatInternalEvent(sourceKind, eventText, attrs)
      const controller = getSessionController()
      const agents = getAgents()
      let agent = agents?.get?.(targetSession)
      if (!agent && typeof controller?.resume === 'function') {
        await controller.resume({ sessionId: targetSession }, AbortSignal.timeout(15_000)).catch(() => {})
        agent = agents?.get?.(targetSession)
      }
      if (agent && typeof agent.followup === 'function') {
        agent.followup(createUserMessage({
          content: [{ type: 'text', text: reminderText }],
          source: { kind: sourceKind },
        }))
        return true
      }
      if (typeof controller?.prompt === 'function') {
        const receipt = await controller.prompt({
          sessionId: targetSession,
          requestId: `${targetSession}-${sourceKind}-${randomUUID().slice(0, 8)}`,
          mode: 'queue',
          content: [{ type: 'text', text: reminderText }],
        }, AbortSignal.timeout(30_000)).catch((err) => {
          console.warn(`[whale-head] injectInternalEvent prompt fallback failed: ${err?.message ?? err}`)
          return null
        })
        if (receipt?.accepted === true) return true
      }
      return false
    },
  }
}

export function apply(ctx, config = {}) {
  let controllerSvc = typeof ctx.get === 'function' ? ctx.get('sessionController') : ctx.sessionController
  let agentsSvc = typeof ctx.get === 'function' ? ctx.get('agents') : ctx.agents
  if (typeof ctx.inject === 'function') {
    ctx.inject(['sessionController'], (scoped) => { controllerSvc = scoped.sessionController; return () => { controllerSvc = null } })
    ctx.inject(['agents'], (scoped) => { agentsSvc = scoped.agents; return () => { agentsSvc = null } })
  }
  const service = createHeadService({
    ...config,
    getSessionController: config.getSessionController ?? (() => controllerSvc),
    getAgents: config.getAgents ?? (() => agentsSvc),
    buildHandoff: config.buildHandoff ?? ((prevSessionId) => buildHandoffTail(ctx, prevSessionId, { maxTurns: 5 })),
    onRotated: async (payload) => {
      if (typeof ctx.parallel === 'function') {
        await ctx.parallel('head/rotated', payload)
      } else if (typeof ctx.emit === 'function') {
        ctx.emit('head/rotated', payload)
      }
    },
  })
  if (typeof ctx.provide === 'function') ctx.provide('head', service)
  else ctx.head = service
  return service
}
