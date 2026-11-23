// Zero-dependency shared lifecycle driver helper for CLI JSONL Workers (e.g. Claude Code, Codex).
import { spawn as spawnChild } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mergeArtifacts, mergeFacts, normalizeFacts, normalizeWorkerCapabilities } from './task.mjs'

/** Format prompt with active facts or fact deltas when present. */
export function formatWorkerPrompt(input, facts = [], label = '当前有效事实') {
  const normalized = normalizeFacts(facts)
  if (!normalized.length) return String(input ?? '')
  const lines = normalized.map((fact) => `- ${fact}`).join('\n')
  return `[${label}]\n${lines}\n\n${String(input ?? '')}`
}

/** Default Node child_process JSONL runner for CLI agents. */
export function createProcessRunner() {
  return ({ command, args, cwd }, { onLine, onExit, onError }) => {
    let settled = false
    const finish = (payload) => {
      if (settled) return
      settled = true
      onExit(payload)
    }

    const child = spawnChild(command, args, {
      cwd: cwd || process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let stdoutBuf = ''
    let stderrBuf = ''
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')

    child.stdout?.on('data', (chunk) => {
      stdoutBuf += chunk
      let idx
      while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
        const line = stdoutBuf.slice(0, idx).trim()
        stdoutBuf = stdoutBuf.slice(idx + 1)
        if (line) onLine(line)
      }
    })

    child.stderr?.on('data', (chunk) => {
      stderrBuf = (stderrBuf + chunk).slice(-4000)
    })

    child.on('error', (err) => {
      onError?.(err)
      finish({ code: null, signal: null, stderr: err?.message || stderrBuf, error: err })
    })

    child.on('close', (code, signal) => {
      const rest = stdoutBuf.trim()
      if (rest) onLine(rest)
      finish({ code, signal, stderr: stderrBuf })
    })

    return {
      kill(sig = 'SIGTERM') {
        try {
          child.kill(sig)
        } catch {
          // Process may have already exited.
        }
      },
    }
  }
}

/** Safely parse a JSONL line into an object, or return null if plain text. */
export function parseJsonLine(raw) {
  if (raw && typeof raw === 'object') return raw
  const text = String(raw ?? '').trim()
  if (!text.startsWith('{')) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/**
 * Create a standardized WorkerDriver backed by a CLI JSONL stream parser.
 * Each plugin supplies its own command builder and line-to-event translator.
 */
export function createCliWorkerDriver({
  kind,
  command,
  capabilities,
  runner,
  defaultCwd,
  buildInvocation,
  parseEvent,
}) {
  const exec = runner ?? createProcessRunner()
  const sessions = new Map()
  const caps = normalizeWorkerCapabilities({
    steer: true,
    followup: true,
    askUser: true,
    streamingEvents: true,
    artifacts: true,
    ...capabilities,
  })

  function emit(session, partialEvent) {
    session.seq += 1
    const event = {
      ...partialEvent,
      taskId: session.taskId,
      seq: session.seq,
      at: partialEvent.at || new Date().toISOString(),
    }
    session.events.push(event)
    for (const listener of session.subscribers) {
      try {
        listener(event)
      } catch {
        // Subscriber failure must never break the driver stream.
      }
    }
    return event
  }

  function startRun(session, { prompt, mode }) {
    session.turn += 1
    const runTurn = session.turn
    const startSeq = session.seq + 1
    const runState = {
      turn: runTurn,
      startSeq,
      text: '',
      artifacts: [],
      handoffSummary: '',
      aborted: false,
      superseded: false,
      completed: false,
      blocked: false,
      kill: () => {},
    }

    session.running = true
    session.activeRun = runState
    emit(session, { type: 'worker/started', turn: runTurn })

    const invocation = buildInvocation({
      command,
      cwd: session.cwd,
      prompt,
      mode,
      sessionId: session.sessionId,
      taskId: session.taskId,
      handle: session.handle,
      capabilities: session.grantedCapabilities || [],
    })

    const handleControl = exec(invocation, {
      onLine(rawLine) {
        if (runState.superseded || runState.aborted) return
        const parsed = parseJsonLine(rawLine)
        const actions = parseEvent(parsed, rawLine, { session, runState })
        for (const action of Array.isArray(actions) ? actions : actions ? [actions] : []) {
          if (action.sessionId && typeof action.sessionId === 'string') {
            session.sessionId = action.sessionId
            session.handle.sessionId = action.sessionId
          }
          if (typeof action.text === 'string') runState.text = action.text
          if (action.appendText) runState.text = `${runState.text}${action.appendText}`
          if (action.artifacts?.length) runState.artifacts = mergeArtifacts(runState.artifacts, action.artifacts)
          if (typeof action.handoffSummary === 'string') runState.handoffSummary = action.handoffSummary

          if (action.event) {
            const ev = action.event
            if (ev.type === 'worker/turn_completed') {
              runState.completed = true
              const emitted = emit(session, {
                ...ev,
                turn: runTurn,
                text: ev.text ?? runState.text,
                artifacts: mergeArtifacts(runState.artifacts, ev.artifacts ?? []),
                handoffSummary: ev.handoffSummary ?? runState.handoffSummary,
              })
              session.turns.push({
                turn: runTurn,
                startSeq,
                endSeq: emitted.seq,
                text: emitted.text,
                final: emitted.final !== false,
                outcome: emitted.final === false ? 'error' : 'completed',
                artifacts: emitted.artifacts,
                ...(emitted.handoffSummary ? { handoffSummary: emitted.handoffSummary } : {}),
                at: emitted.at,
              })
            } else if (ev.type === 'worker/blocked') {
              runState.blocked = true
              emit(session, { ...ev, turn: runTurn })
            } else if (ev.type === 'worker/interrupted') {
              runState.completed = true
              emit(session, { ...ev, turn: runTurn })
            } else {
              emit(session, { ...ev, turn: runTurn })
            }
          }
        }
      },

      onError(err) {
        if (runState.superseded || runState.aborted || runState.completed) return
        runState.completed = true
        session.running = false
        emit(session, {
          type: 'worker/interrupted',
          turn: runTurn,
          reason: err?.message || `${kind} execution error`,
          recoverable: Boolean(session.sessionId),
        })
      },

      onExit({ code, signal, stderr } = {}) {
        if (session.activeRun === runState) {
          session.running = false
          session.activeRun = null
        }
        if (runState.superseded) return
        if (runState.aborted) {
          if (!runState.completed) {
            runState.completed = true
            const endSeq = session.seq + 1
            const at = new Date().toISOString()
            const ev = emit(session, {
              type: 'worker/turn_completed',
              turn: runTurn,
              final: false,
              text: runState.text,
              at,
            })
            session.turns.push({
              turn: runTurn,
              startSeq,
              endSeq: ev.seq ?? endSeq,
              text: runState.text,
              final: false,
              outcome: 'aborted',
              artifacts: runState.artifacts,
              at,
            })
          }
          return
        }
        if (!runState.completed && !runState.blocked) {
          if (code === 0 && runState.text) {
            runState.completed = true
            const emitted = emit(session, {
              type: 'worker/turn_completed',
              turn: runTurn,
              final: true,
              text: runState.text,
              artifacts: runState.artifacts,
              ...(runState.handoffSummary ? { handoffSummary: runState.handoffSummary } : {}),
            })
            session.turns.push({
              turn: runTurn,
              startSeq,
              endSeq: emitted.seq,
              text: emitted.text,
              final: true,
              outcome: 'completed',
              artifacts: emitted.artifacts,
              ...(emitted.handoffSummary ? { handoffSummary: emitted.handoffSummary } : {}),
              at: emitted.at,
            })
          } else {
            runState.completed = true
            const reason = stderr?.trim() || (signal ? `killed by ${signal}` : `exit code ${code ?? 'unknown'}`)
            emit(session, {
              type: 'worker/interrupted',
              turn: runTurn,
              reason,
              recoverable: Boolean(session.sessionId),
            })
          }
        }
      },
    })

    if (handleControl && typeof handleControl.kill === 'function') {
      runState.kill = handleControl.kill
    }
  }

  return {
    kind,
    capabilities: caps,

    async listTargets() {
      return [{ id: 'local', label: `${kind} (local CLI)`, healthy: true }]
    },

    async spawn(spec) {
      const taskId = spec?.taskId || randomUUID()
      const workerId = `${kind}-${randomUUID()}`
      const cwd = spec?.cwd || defaultCwd || process.cwd()
      const facts = normalizeFacts(spec?.facts)
      const handle = {
        driverKind: kind,
        workerId,
        sessionId: spec?.sessionId || undefined,
        metadata: { targetOrigin: 'local', cwd },
      }
      const session = {
        taskId,
        workerId,
        sessionId: handle.sessionId,
        cwd,
        facts,
        grantedCapabilities: Array.isArray(spec?.capabilities) ? spec.capabilities : [],
        handle,
        seq: 0,
        turn: 0,
        running: false,
        activeRun: null,
        events: [],
        turns: [],
        subscribers: new Set(),
      }
      sessions.set(workerId, session)

      const promptText = formatWorkerPrompt(spec?.prompt ?? spec?.goal ?? '', facts)
      startRun(session, { prompt: promptText, mode: 'spawn' })
      return handle
    },

    async send(handle, input, { mode = 'steer', factsDelta = [] } = {}) {
      const session = sessions.get(handle?.workerId)
      if (!session) throw new Error(`Unknown ${kind} worker handle: ${handle?.workerId}`)
      if (typeof input !== 'string' || !input.trim()) throw new Error('消息内容不能为空')

      const delta = normalizeFacts(factsDelta)
      session.facts = mergeFacts(session.facts, delta)

      if (mode === 'steer' && session.activeRun) {
        session.activeRun.superseded = true
        session.activeRun.kill('SIGTERM')
        session.running = false
        session.activeRun = null
      }

      const promptText = delta.length ? formatWorkerPrompt(input, delta, '最新补充事实') : input
      startRun(session, { prompt: promptText, mode })
      return { accepted: true, sent: true, sessionId: session.sessionId || session.workerId, mode, seq: session.seq }
    },

    async read(handle, { afterSeq = 0, offset = 0 } = {}) {
      const session = sessions.get(handle?.workerId)
      if (!session) throw new Error(`Unknown ${kind} worker handle: ${handle?.workerId}`)
      const events = session.events.filter((ev) => ev.seq > afterSeq)
      const ended = session.turns.filter((t) => t.endSeq > afterSeq)
      const selected = ended.slice(offset)
      return {
        sessionId: session.sessionId || session.workerId,
        running: session.running,
        throughSeq: session.seq,
        nextSeq: session.seq,
        events,
        turns: selected,
        open: session.activeRun
          ? { turn: session.activeRun.turn, startSeq: session.activeRun.startSeq, lastSeq: session.seq, text: session.activeRun.text }
          : null,
        hasMore: false,
        nextOffset: null,
        total: ended.length,
      }
    },

    async abort(handle) {
      const session = sessions.get(handle?.workerId)
      if (!session) throw new Error(`Unknown ${kind} worker handle: ${handle?.workerId}`)
      if (session.activeRun) {
        session.activeRun.aborted = true
        session.activeRun.kill('SIGTERM')
      }
      return { stopped: true }
    },

    subscribe(handle, onEvent, { afterSeq = 0 } = {}) {
      const session = sessions.get(handle?.workerId)
      if (!session || typeof onEvent !== 'function') return () => {}
      for (const existing of session.events) {
        if (existing.seq > afterSeq) onEvent(existing)
      }
      session.subscribers.add(onEvent)
      return () => session.subscribers.delete(onEvent)
    },
  }
}
