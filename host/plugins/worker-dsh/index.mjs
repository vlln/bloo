// Cordis WorkerDriver plugin for official local/remote DSH Sessionful hosts.
import { randomUUID } from 'node:crypto'
import { normalizeFacts } from '../../protocol/task.mjs'
import { activityText } from '../../protocol/activity.mjs'
import { newestSessions } from '../../protocol/worker-sessions.mjs'
import { loadTargets, pairedDshTarget, remoteForTarget, resolveDshTarget } from './remote.mjs'
import { nativeQuestionBridge } from './questions.mjs'

function formatDshInput(text, facts = [], heading = '当前有效事实') {
  const list = normalizeFacts(facts)
  if (!list.length) return text
  return `[${heading}]\n${list.map((fact) => `- ${fact}`).join('\n')}\n\n${text}`
}

/** Create a WorkerDriver adapter targeting paired DSH hosts over RPC. */
export function createDshWorkerDriver({ home, questions } = {}) {
  return {
    kind: 'dsh',
    capabilities: {
      steer: true,
      followup: true,
      askUser: true,
      streamingEvents: true,
      artifacts: false,
    },

    subscribe(handle, onEvent, { afterSeq = -1 } = {}) {
      let stopped = false, close, lastText = ''
      const toolNames = new Map()
      const attempts = new Map()
      const assistantKey = (turn, step, fallback) => Number.isInteger(turn) && Number.isInteger(step)
        ? `assistant:${turn}:${step}` : `assistant:${fallback}`
      const rememberAttempt = (id, turn, step) => {
        if (!attempts.has(id)) attempts.set(id, { turn, step, texts: new Map() })
        if (attempts.size > 200) attempts.delete(attempts.keys().next().value)
        return attempts.get(id)
      }
      const emit = (event) => { if (!stopped) onEvent(event) }
      const chunk = (attemptId, data, index, time) => {
        if (data?.type !== 'text-delta' && data?.type !== 'tool-call-delta') return
        const attempt = rememberAttempt(attemptId)
        if (data.type === 'text-delta') attempt.texts.set(data.index, ((attempt.texts.get(data.index) ?? '') + data.text).slice(0, 2_000))
        emit({ type: 'worker/activity', at: time ?? Date.now(), turn: attempt.turn, step: attempt.step, activity: {
          kind: data.type === 'text-delta' ? 'assistant' : 'tool_call',
          text: data.type === 'text-delta' ? [...attempt.texts].sort(([a], [b]) => a - b).map(([, text]) => text).join('\n') : data.argumentsDelta ?? '',
          name: data.name,
          key: data.type === 'text-delta' ? assistantKey(attempt.turn, attempt.step, attemptId) : `tool:${data.id ?? `${attemptId}:${data.index}`}`,
          append: data.type === 'tool-call-delta', streaming: true, sourceId: `chunk:${attemptId}:${index}`,
        } })
      }
      const event = (raw) => {
        if (!raw) return
        if (raw.type === 'assistant/message') lastText = activityText(raw.data?.message?.content)
        if (raw.seq <= afterSeq) return
        afterSeq = raw.seq
        const data = raw.data ?? {}
        const base = { seq: raw.seq, sourceSeq: raw.seq, at: raw.time, turn: data.turn, step: data.step }
        if (raw.type === 'turn/start') { lastText = ''; emit({ ...base, type: 'worker/started' }) }
        if (raw.type === 'step/start') emit({ ...base, type: 'worker/progress', activity: { kind: 'step', text: `Step ${data.step ?? ''}` } })
        if (raw.type === 'assistant/message') {
          lastText = activityText(data.message?.content)
          if (lastText) emit({ ...base, type: 'worker/activity', activity: {
            kind: 'assistant', text: lastText, key: assistantKey(data.turn, data.step, `event:${raw.seq}`), final: true,
          } })
        }
        if (raw.type === 'tool/call') {
          toolNames.set(data.callId, data.name)
          if (toolNames.size > 200) toolNames.delete(toolNames.keys().next().value)
          emit({ ...base, type: 'worker/activity', activity: { kind: 'tool_call', name: data.name, text: data.arguments ?? '', key: `tool:${data.callId}`, final: true } })
        }
        if (raw.type === 'tool/result') {
          const name = data.message?.name ?? toolNames.get(data.message?.toolCallId)
          emit({ ...base, type: 'worker/activity', activity: { kind: /bash|terminal|job_output|shell/.test(name ?? '') ? 'stdout' : 'tool_result',
            name, text: activityText(data.message?.content) } })
        }
        if (raw.type === 'turn/end' || raw.type === 'turn/error') emit({ ...base, type: 'worker/turn_completed', text: lastText,
          turn: data.turn, final: data.reason?.kind === 'completed', outcome: data.reason?.kind ?? 'error',
          reason: data.reason?.error?.code ?? data.error?.code ?? data.reason?.kind ?? 'error' })
        if (raw.type === 'screen_frame') emit({ ...base, ...data, type: 'screen_frame' })
      }
      void pairedDshTarget(handle.metadata?.targetOrigin, home).then((target) => {
        if (stopped) return
        close = remoteForTarget(target).openSessionEvents(handle.sessionId, (frame) => {
          if (frame?.type === 'snapshot') {
            emit({ type: 'worker/activity_ready' })
            for (const record of frame.records ?? []) event(record.event)
            const attempt = frame.assistantStream?.activeAttempt
            if (attempt) rememberAttempt(attempt.attemptId, attempt.turn, attempt.step)
            for (const [index, record] of (attempt?.stream ?? []).entries()) {
              if (record.type !== 'text-chunks' && record.type !== 'tool-call-chunks') continue
              const text = (record.texts ?? record.args ?? []).join('')
              const state = attempts.get(attempt.attemptId)
              if (record.type === 'text-chunks') state.texts.set(record.index, text.slice(0, 2_000))
              emit({ type: 'worker/activity', at: record.time0, turn: attempt.turn, step: attempt.step, activity: {
                kind: record.type === 'text-chunks' ? 'assistant' : 'tool_call', name: record.name,
                text: record.type === 'text-chunks' ? [...state.texts].sort(([a], [b]) => a - b).map(([, value]) => value).join('\n') : text,
                key: record.type === 'text-chunks' ? assistantKey(attempt.turn, attempt.step, attempt.attemptId) : `tool:${record.id ?? `${attempt.attemptId}:${record.index}`}`,
                streaming: true,
                sourceId: `baseline:${attempt.attemptId}:${attempt.nextIndex}:${index}`,
              } })
            }
          } else if (frame?.type === 'event') event(frame.event)
          else if (frame?.type === 'assistant-stream' && frame.frame?.type === 'start') {
            rememberAttempt(frame.frame.attemptId, frame.frame.turn, frame.frame.step)
          }
          else if (frame?.type === 'assistant-stream' && frame.frame?.type === 'chunk') {
            chunk(frame.frame.attemptId, frame.frame.chunk, frame.frame.index, frame.frame.time)
          }
        }, () => emit({ type: 'worker/activity_error' }))
      }).catch(() => emit({ type: 'worker/activity_error' }))
      return () => { stopped = true; close?.() }
    },

    async listTargets() {
      const targets = await loadTargets(home)
      return targets.map((t) => ({ id: t.origin, label: t.label, origin: t.origin, healthy: true }))
    },

    // Ordinary sessions on a paired host, whoever opened them. Subagent children are only reachable
    // through their parent, and a blank session has nothing to manage yet.
    async listSessions({ targetId, limit, signal } = {}) {
      const { target, remote } = await resolveDshTarget(targetId, home, signal)
      return newestSessions((await remote.list(signal))
        .filter((s) => !s.parentSessionId && s.origin !== 'subagent' && !s.blank), limit)
        .map((s) => ({ sessionId: s.sessionId, target: target.origin, title: s.title, cwd: s.cwd,
          updatedAt: s.updatedAt, running: s.running, preset: s.agentPreset }))
    },

    async attachSession({ targetId, sessionId } = {}, { signal } = {}) {
      const { target, remote } = await resolveDshTarget(targetId, home, signal)
      if (!(await remote.list(signal)).some((s) => s.sessionId === sessionId && !s.parentSessionId && s.origin !== 'subagent')) {
        throw new Error('普通Session不存在')
      }
      return {
        driverKind: 'dsh',
        workerId: `${target.origin}#${sessionId}`,
        sessionId,
        metadata: { targetOrigin: target.origin },
      }
    },

    async resolveDispatchTarget(targetId) {
      const target = await pairedDshTarget(targetId, home)
      return target.origin
    },

    async prepareDispatchSession({ target }, { signal } = {}) {
      const { remote } = await resolveDshTarget(target, home, signal)
      await remote.list(signal)
    },

    async createDispatchSession({ target, sessionId, cwd }, { signal } = {}) {
      const remote = remoteForTarget(await pairedDshTarget(target, home))
      return (await remote.create({ sessionId, ...(cwd ? { cwd } : {}) }, { signal })).sessionId
    },

    async findDispatchSession({ target, sessionId }, { signal } = {}) {
      const { remote } = await resolveDshTarget(target, home, signal)
      return (await remote.list(signal)).some((s) => s.sessionId === sessionId && !s.parentSessionId && s.origin !== 'subagent')
    },

    async sendDispatch({ target, sessionId, text, facts, promptRequestId }, { signal } = {}) {
      const { remote } = await resolveDshTarget(target, home, signal)
      await questions?.watch(remote)
      return remote.send(sessionId, formatDshInput(text, facts), { requestId: promptRequestId, mode: 'queue', signal })
    },

    async syncQuestionHosts(tasks) {
      if (!questions) return
      const origins = new Set(tasks.map(({ dispatch }) => dispatch.target))
      const paired = await loadTargets(home)
      questions.sync(new Map(paired.filter(({ origin }) => origins.has(origin))
        .map((target) => [target.origin, remoteForTarget(target)])), origins)
    },

    async hasDispatchReceipt({ target, sessionId, promptRequestId }, { signal } = {}) {
      const { remote } = await resolveDshTarget(target, home, signal)
      const { events } = await remote.fetchHistory(sessionId, { signal })
      return events.some((event) => {
        const messages = event.type === 'agent/inbox/spliced' ? event.data?.inserted
          : event.type === 'user/message' ? [event.data] : null
        return Array.isArray(messages) && messages.some((message) => {
          const source = message?.source
          return (source?.kind === 'user' || source?.kind === 'retry') && source.rpcId === promptRequestId
        })
      })
    },

    async spawn({ taskId, prompt, facts = [], cwd, targetId } = {}) {
      const { target, remote } = await resolveDshTarget(targetId, home)
      const sessionId = `whale-work-${randomUUID()}`
      const created = await remote.create({ sessionId, ...(cwd ? { cwd } : {}) })
      const handle = {
        driverKind: 'dsh',
        workerId: `${target.origin}#${created.sessionId}`,
        sessionId: created.sessionId,
        metadata: { targetOrigin: target.origin },
      }
      const requestId = `whale-start-${taskId || randomUUID()}`
      const content = formatDshInput(prompt, facts)
      try {
        const receipt = await remote.send(created.sessionId, content, { requestId, mode: 'queue' })
        return { ...handle, receipt }
      } catch (error) {
        throw Object.assign(error instanceof Error ? error : new Error(String(error)), {
          handle,
          requestId,
        })
      }
    },

    async send(handle, input, { requestId, mode = 'steer', factsDelta = [], signal } = {}) {
      const targetOrigin = handle?.metadata?.targetOrigin
      const { remote } = await resolveDshTarget(targetOrigin, home, signal)
      const dshMode = mode === 'followup' ? 'queue' : mode
      const message = formatDshInput(input, factsDelta, '最新补充事实')
      return remote.send(handle.sessionId, message, { requestId, mode: dshMode, signal })
    },

    async read(handle, { afterSeq = 0, offset = 0, signal } = {}) {
      const targetOrigin = handle?.metadata?.targetOrigin
      const { remote } = await resolveDshTarget(targetOrigin, home, signal)
      const result = await remote.readTurns(handle.sessionId, { afterSeq, offset, signal })
      const events = (result.turns ?? []).map((turn) => ({
        type: 'worker/turn_completed',
        seq: turn.endSeq,
        turn: turn.turn,
        final: turn.final === true,
        text: turn.text ?? '',
        outcome: turn.outcome,
        at: turn.at,
      }))
      return { ...result, events, nextSeq: result.throughSeq }
    },

    async replyNativeQuestion(handle, card, { signal } = {}) {
      const { remote } = await resolveDshTarget(handle.metadata?.targetOrigin, home, signal)
      return questions?.reply(remote, handle.sessionId, card, { signal })
    },

    async abort(handle) {
      const targetOrigin = handle?.metadata?.targetOrigin
      const { remote } = await resolveDshTarget(targetOrigin, home)
      return remote.stop(handle.sessionId)
    },
  }
}

export const name = 'whale-worker-dsh'
export const inject = ['workers']

export function apply(ctx, config = {}) {
  const questions = nativeQuestionBridge(ctx.workers)
  ctx.on?.('user-questions/request', questions.ask, { prepend: true })
  const driver = createDshWorkerDriver({ home: config?.home, questions })
  const unregister = ctx.workers.registerDriver(driver)
  const dispose = () => {
    questions.stop()
    unregister()
  }
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => dispose, 'whale-worker-dsh: driver')
  }
  return dispose
}
