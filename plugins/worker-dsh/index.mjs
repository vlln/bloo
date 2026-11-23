// Cordis WorkerDriver plugin for official local/remote DSH Sessionful hosts.
import { randomUUID } from 'node:crypto'
import { normalizeFacts } from '../../protocol/task.mjs'
import { loadTargets, resolveDshTarget } from './remote.mjs'

function formatDshInput(text, facts = [], heading = '当前有效事实') {
  const list = normalizeFacts(facts)
  if (!list.length) return text
  return `[${heading}]\n${list.map((fact) => `- ${fact}`).join('\n')}\n\n${text}`
}

/** Create a WorkerDriver adapter targeting paired DSH hosts over RPC. */
export function createDshWorkerDriver({ home } = {}) {
  return {
    kind: 'dsh',
    capabilities: {
      steer: true,
      followup: true,
      askUser: true,
      streamingEvents: false,
      artifacts: false,
    },

    async listTargets() {
      const targets = await loadTargets(home)
      return targets.map((t) => ({ id: t.origin, label: t.label, origin: t.origin, healthy: true }))
    },

    async listSessions(targetId) {
      const { remote } = await resolveDshTarget(targetId, home)
      return remote.list()
    },

    async verifySession({ targetId, sessionId }) {
      const { remote } = await resolveDshTarget(targetId, home)
      if (!(await remote.list()).some((s) => s.sessionId === sessionId && !s.parentSessionId)) {
        throw new Error('普通Session不存在')
      }
      return true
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

    async send(handle, input, { requestId, mode = 'steer', factsDelta = [] } = {}) {
      const targetOrigin = handle?.metadata?.targetOrigin
      const { remote } = await resolveDshTarget(targetOrigin, home)
      const dshMode = mode === 'followup' ? 'queue' : mode
      const message = formatDshInput(input, factsDelta, '最新补充事实')
      return remote.send(handle.sessionId, message, { requestId, mode: dshMode })
    },

    async read(handle, { afterSeq = 0, offset = 0 } = {}) {
      const targetOrigin = handle?.metadata?.targetOrigin
      const { remote } = await resolveDshTarget(targetOrigin, home)
      const result = await remote.readTurns(handle.sessionId, { afterSeq, offset })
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
  const driver = createDshWorkerDriver({ home: config?.home })
  const dispose = ctx.workers.registerDriver(driver)
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => dispose, 'whale-worker-dsh: driver')
  }
  return dispose
}
