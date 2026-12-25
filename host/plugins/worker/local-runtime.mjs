// Built-in in-process DSH Worker runtime (zero-config default driver for worker_* tools).
// Runs asynchronous background Workers directly inside the current dsh host, each in a session
// of the Worker type she picked (a `worker-*` preset; see session-projection.mjs), visible in
// DSH's back-office session list and automatically emitting `worker/completed` on finish.
import { randomBytes } from 'node:crypto'
import { emitWorkerCompleted } from './v2-tools.mjs'
import { applyAgentModelSelection } from '../../lib/agent-models.mjs'
import { listSessions, readSessionLog } from '../../lib/session-read.mjs'
import { WORKER_SESSION_PREFIX, resolveWorkerType, workerRecordFromSession, workerStatusFromReason, workerTranscript, workerTypes } from './session-projection.mjs'

function extractText(content) {
  if (!Array.isArray(content)) return ''
  return content
    .filter((p) => p?.type === 'text' && typeof p.text === 'string')
    .map((p) => p.text)
    .join('\n')
    .trim()
}

// `onFact` receives DSH's own verdict on each Worker turn, verbatim: `{ reason }` from a
// `turn/end`, or `{ error }` when DSH refused the prompt. Worker stops we initiated are
// not reported back — the user asked for them.
export function formatWorkerSessionTitle(owner, prompt) {
  const kind = String(owner?.kind || 'chat').trim().toLowerCase()
  const prefix = kind === 'schedule'
    ? '定时'
    : kind === 'heartbeat' || kind === 'routine' || kind === 'proactive'
      ? '主动'
      : kind === 'goal'
        ? '目标'
        : '对话'
  const preview = String(prompt || '').replace(/\s+/g, ' ').trim().slice(0, 28)
  return preview ? `${prefix} · ${preview}` : prefix
}

export function createLocalDshWorkerRuntime({ ctx, defaultCwd = process.cwd(), getWorkspaceId = async () => '', listPresets = async () => [], onFact = () => {} } = {}) {
  const byWorkerId = new Map()
  const bySessionId = new Map()

  const reportFact = (record, fact) => {
    try {
      onFact({ source: 'worker', workerId: record.worker_id, sessionId: record.sessionId, title: record.prompt_preview, ...fact })
    } catch (err) {
      console.warn(`[whale-girl] worker fact not recorded: ${err?.message ?? err}`)
    }
  }

  const resolveWorker = (ref) => {
    const raw = String(ref || '').trim()
    const all = [...byWorkerId.values()]
    const listIds = (arr) => arr.slice(0, 6).map((w) => w.worker_id).join(', ') || 'none'
    if (!raw) throw new Error(`Missing required id. Known workers: ${listIds(all)}`)
    if (byWorkerId.has(raw)) return byWorkerId.get(raw)
    const lower = raw.toLowerCase()
    const matches = all.filter((w) => w.worker_id.toLowerCase().startsWith(lower))
    if (matches.length === 1) return matches[0]
    if (matches.length > 1) {
      throw new Error(`Ambiguous worker id="${raw}". Matching workers: ${listIds(matches)}`)
    }
    throw new Error(`Worker not found for id="${raw}". Known workers: ${listIds(all)}`)
  }

  const presetName = async (id) => {
    const preset = (await listPresets()).find((p) => p?.id === id)
    return preset?.name || id
  }

  let knownTypes = []
  let initialRecovery

  const runtime = {
    // Boot and the first HTTP reads share one rebuild. A failed list is retryable.
    ensureHydrated() {
      initialRecovery ??= runtime.hydrate().catch(error => {
        initialRecovery = undefined
        throw error
      })
      return initialRecovery
    },

    /** The Worker types she can choose from: installed presets whose id starts with `worker-`. */
    async types() {
      knownTypes = workerTypes(await listPresets())
      return knownTypes
    },

    /** The types as last read, for the tool text (synchronous; refreshed at boot and on each spawn). */
    knownTypes() {
      return knownTypes
    },

    has(workerId) {
      try {
        return Boolean(resolveWorker(workerId))
      } catch {
        return false
      }
    },

    async spawn({ title = '', prompt, workspace, type, owner = { kind: 'chat', ref: 'desktop' } } = {}) {
      const cleanPrompt = String(prompt || '').trim()
      if (!cleanPrompt) throw new Error('worker_spawn requires a non-empty prompt')
      const cleanTitle = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim().slice(0, 60) : ''
      const workerType = resolveWorkerType(type, await runtime.types())
      if (!ctx?.sessionController?.create || !ctx?.sessionController?.prompt) {
        throw new Error('Local DSH sessionController is unavailable')
      }

      const now = new Date()
      const pad = (n) => String(n).padStart(2, '0')
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
      const suffix = randomBytes(3).toString('hex')
      const workerId = `wrk_${suffix}`
      const sessionId = `whale-worker-${stamp}-${suffix}`
      const workspaceId = workspace ? '' : await getWorkspaceId().catch(() => '')

      await ctx.sessionController.create(
        workspaceId
          ? { sessionId, workspaceId, agentPreset: workerType.id }
          : { sessionId, cwd: workspace || defaultCwd, agentPreset: workerType.id },
      )
      await applyAgentModelSelection(ctx.sessionController, sessionId, workerType.id, { logger: ctx.logger })
      try {
        await ctx.sessionController.rename?.({ sessionId, title: formatWorkerSessionTitle(owner, cleanTitle || cleanPrompt) })
      } catch {
        // Cosmetic title rename is best-effort.
      }

      const record = {
        worker_id: workerId,
        id: workerId,
        sessionId,
        driver: 'local',
        type: workerType.id,
        type_name: workerType.name,
        owner,
        status: 'running',
        running: true,
        seen_status: 'unseen',
        created_at: new Date().toISOString(),
        completed_at: null,
        ...(cleanTitle ? { title: cleanTitle } : {}),
        prompt: cleanPrompt,
        prompt_preview: cleanTitle || cleanPrompt.replace(/\s+/g, ' ').slice(0, 120),
        result_preview: null,
      }
      byWorkerId.set(workerId, record)
      bySessionId.set(sessionId, record)

      // Fire asynchronously so worker_spawn never blocks the HyperAgent turn.
      void ctx.sessionController
        .prompt(
          {
            sessionId,
            requestId: `${sessionId}-start-${Date.now()}`,
            mode: 'queue',
            content: [{ type: 'text', text: cleanPrompt }],
          },
          new AbortController().signal,
        )
        .catch((err) => {
          record.status = 'failed'
          record.running = false
          record.completed_at = new Date().toISOString()
          record.result_preview = String(err?.message ?? err).slice(0, 300)
          reportFact(record, { error: err })
          emitWorkerCompleted(ctx, record)
        })

      return { id: workerId, worker_id: workerId, ...(cleanTitle ? { title: cleanTitle } : {}), type: workerType.id, status: 'running', owner }
    },

    async send({ id, worker_id, message = '', interrupt = false } = {}) {
      const record = resolveWorker(id ?? worker_id)
      const text = String(message || '').trim() || '请从上次中断处继续完成剩余工作。'
      record.status = 'running'
      record.running = true
      record.completed_at = null
      void ctx.sessionController
        .prompt(
          {
            sessionId: record.sessionId,
            requestId: `${record.sessionId}-msg-${Date.now()}`,
            mode: interrupt ? 'steer' : 'queue',
            content: [{ type: 'text', text }],
          },
          new AbortController().signal,
        )
        .catch((err) => {
          record.status = 'failed'
          record.running = false
          record.completed_at = new Date().toISOString()
          record.result_preview = String(err?.message ?? err).slice(0, 300)
          reportFact(record, { error: err })
          emitWorkerCompleted(ctx, record)
        })
      return { accepted: true, worker_id: record.worker_id, status: 'running' }
    },

    async resume({ id, worker_id } = {}) {
      return runtime.send({ id: id ?? worker_id, message: '', interrupt: false })
    },

    async stop({ id, worker_id } = {}) {
      const record = resolveWorker(id ?? worker_id)
      try {
        await ctx.sessionController?.cancel?.({ sessionId: record.sessionId })
      } catch {
        // Best-effort cancellation.
      }
      record.status = 'interrupted'
      record.running = false
      record.completed_at = new Date().toISOString()
      return { worker_id: record.worker_id, status: 'interrupted' }
    },

    /**
     * Rebuild records for Worker sessions this process did not start (a host restart
     * empties the cache; the sessions stay). Most recent first, at most `limit`.
     */
    async hydrate({ limit = 50 } = {}) {
      const rows = (await listSessions(ctx.sessionController))
        .filter((row) => String(row?.sessionId || '').startsWith(WORKER_SESSION_PREFIX) && !bySessionId.has(row.sessionId))
        .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
        .slice(0, Math.max(0, limit))
      let added = 0
      for (const row of rows) {
        let events
        try {
          ;({ events } = await readSessionLog(ctx.sessionController, row.sessionId, row))
        } catch (err) {
          console.warn(`[whale-girl] worker session ${row.sessionId} not readable: ${err?.message ?? err}`)
          continue
        }
        const type = row?.projections?.values?.agentPreset || ''
        const title = row?.projections?.values?.title || row?.title || ''
        const record = workerRecordFromSession(row.sessionId, events, { running: row.running === true, type, typeName: type ? await presetName(type) : '', title })
        if (!record || byWorkerId.has(record.worker_id) || bySessionId.has(row.sessionId)) continue
        byWorkerId.set(record.worker_id, record)
        bySessionId.set(row.sessionId, record)
        added += 1
      }
      return { added }
    },

    /** One Worker's record plus what it did, read from its session. */
    async detail(ref) {
      const record = resolveWorker(ref)
      const { events } = await readSessionLog(ctx.sessionController, record.sessionId)
      return { ...record, transcript: workerTranscript(events) }
    },

    list({ limit = 20 } = {}) {
      return [...byWorkerId.values()]
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
        .slice(0, Math.max(1, Number(limit) || 20))
    },

    onSessionEvent(session, event) {
      const sid = session?.header?.id
      if (!sid) return
      const record = bySessionId.get(sid)
      if (!record) return
      if (event?.type === 'assistant/message') {
        const text = extractText(event?.data?.message?.content)
        if (text) record.result_preview = text.slice(0, 500)
      }
      if (event?.type === 'turn/end' || event?.type === 'turn/error') {
        if (record.status === 'interrupted') return
        record.status = event.type === 'turn/error' ? 'failed' : workerStatusFromReason(event?.data?.reason?.kind)
        const failed = record.status !== 'done'
        record.running = false
        record.completed_at = new Date().toISOString()
        if (!record.result_preview) {
          record.result_preview = failed ? `Worker ended with ${event?.data?.reason?.kind || 'error'}` : 'Worker completed.'
        }
        if (event.type === 'turn/end') reportFact(record, { at: event?.time, reason: event?.data?.reason ?? {} })
        emitWorkerCompleted(ctx, record)
      }
    },
  }

  if (typeof ctx?.inject === 'function') {
    ctx.inject(['debugRegistry'], (scoped) => scoped.debugRegistry.register({
      id: 'workers',
      title: 'Workers',
      order: 45,
      snapshot: () => {
        const list = runtime.list(30)
        return {
          browser: {
            title: `Workers (${list.length})`,
            empty: 'No background worker runs recorded in this host session.',
            items: list.map((w) => ({
              key: w.worker_id,
              label: `[${w.status}] ${w.worker_id} · ${w.type_name || w.type || 'worker'}`,
              meta: `${w.owner?.kind || 'chat'} · ${String(w.created_at || '').slice(0, 16).replace('T', ' ')}`,
              content: [
                `# ${formatWorkerSessionTitle(w.owner, w.prompt || w.prompt_preview)}`,
                `- worker_id: ${w.worker_id}`,
                `- sessionId: ${w.sessionId || '(none)'}`,
                `- preset: ${w.type || 'worker-general'}`,
                `- status: ${w.status}`,
                '',
                '## Task',
                w.prompt || w.prompt_preview || '',
                w.result_preview ? `\n## Result\n${w.result_preview}` : '',
              ].filter(Boolean).join('\n'),
            })),
          },
        }
      },
    }))
  }

  return runtime
}
