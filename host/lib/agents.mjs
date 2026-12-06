// The 「后台」 list: every Agent that works for her, as a projection of what already exists
// (docs/ROADMAP.md M4 §1). Nothing is registered twice: routines name the Agent they run
// as (`agent` on their registration, else they are their own), HEAD and Workers are built in,
// and Worker records come from their DSH sessions.

export const HEAD_AGENT_ID = 'head'
const WORKER_PREFIX = 'worker:'
const RUNS_SHOWN = 10

const routineAgentId = (routine) => String(routine?.agent?.id || routine?.key || '')

function lastRuns(routines, limit = 100) {
  const latest = new Map()
  for (const entry of routines?.ledger ? routines.ledger(limit) : []) {
    if (entry?.key && entry.status !== 'disabled' && !latest.has(entry.key)) latest.set(entry.key, entry)
  }
  return latest
}

function routineWakeup(routine, last) {
  return {
    id: `routine:${routine.key}`, kind: 'routine', key: routine.key,
    title: routine.title || routine.key, description: routine.description || '',
    enabled: routine.enabled !== false, toggle: 'routine',
    status: routine.running ? 'running' : (last?.status || 'idle'),
    lastRunAt: last?.finishedAt || last?.startedAt || null,
    ...(last?.error ? { error: last.error } : {}),
  }
}

async function activeSchedules(goals) {
  if (!goals?.list || !goals?.get) return []
  const items = []
  for (const g of goals.list({ status: 'active' }).goals || []) {
    try {
      const detail = await goals.get({ goal_id: g.goal_id })
      for (const s of detail?.schedules || []) if ((s.active ?? s.enabled ?? true) !== false) items.push(s)
    } catch (err) {
      console.warn(`[whale-girl] goal ${g.goal_id} schedules not read: ${err?.message ?? err}`)
    }
  }
  return items
}

const nextRun = (schedules) => schedules.map((s) => s.nextRunAt || s.next_run_at).filter(Boolean).sort()[0] || null

function workerAgent(w) {
  const id = w.worker_id || w.id
  const running = Boolean(w.running || w.status === 'running')
  return {
    id: `${WORKER_PREFIX}${id}`, kind: 'worker', key: id,
    title: w.prompt_preview || id, type: w.type || '', typeName: w.type_name || w.type || '',
    status: running ? 'running' : (w.status || 'done'),
    createdAt: w.created_at || null,
    lastActiveAt: w.completed_at || w.created_at || null,
    summary: w.result_preview || '',
  }
}

function systemAgents(routines) {
  const latest = lastRuns(routines)
  const groups = new Map()
  for (const r of routines?.list ? routines.list() : []) {
    const id = routineAgentId(r)
    if (!id || id === HEAD_AGENT_ID) continue
    const group = groups.get(id) ?? { id, title: r.agent?.title || r.title || id, routines: [] }
    group.routines.push(r)
    groups.set(id, group)
  }
  return [...groups.values()].map((g) => {
    const runs = g.routines.map((r) => latest.get(r.key)).filter(Boolean)
      .sort((a, b) => String(b.finishedAt || b.startedAt).localeCompare(String(a.finishedAt || a.startedAt)))
    const running = g.routines.some((r) => r.running)
    return {
      agent: {
        id: g.id, kind: 'system', title: g.title,
        status: running ? 'running' : (runs[0]?.status === 'failed' ? 'failed' : 'idle'),
        enabled: g.routines.some((r) => r.enabled !== false),
        lastActiveAt: runs[0]?.finishedAt || runs[0]?.startedAt || null,
      },
      routines: g.routines,
      latest,
    }
  })
}

function headAgent(headState) {
  const state = headState?.() ?? {}
  return { id: HEAD_AGENT_ID, kind: 'head', title: '', status: state.running ? 'running' : 'idle', lastActiveAt: state.lastActiveAt || null }
}

/** `GET /whale/agents`: HEAD, then system Agents, then Workers (most recent first). */
export function collectAgents({ routines, localWorkers, headState, workerLimit = 20 }) {
  return [
    headAgent(headState),
    ...systemAgents(routines).map((g) => g.agent),
    ...(localWorkers?.list ? localWorkers.list({ limit: workerLimit }) : []).map(workerAgent),
  ]
}

/** `GET /whale/agents/detail?id=`; `null` when no such Agent. */
export async function agentDetail(id, { routines, goals, localWorkers, headState }) {
  const ref = String(id || '').trim()
  if (ref === HEAD_AGENT_ID) {
    const latest = lastRuns(routines)
    const own = (routines?.list ? routines.list() : []).filter((r) => routineAgentId(r) === HEAD_AGENT_ID)
    const schedules = await activeSchedules(goals)
    return {
      agent: headAgent(headState),
      wakeups: [
        { id: 'messages', kind: 'messages' },
        ...own.map((r) => routineWakeup(r, latest.get(r.key))),
        { id: 'schedules', kind: 'schedules', count: schedules.length, nextRunAt: nextRun(schedules) },
        { id: 'worker-reports', kind: 'worker-reports' },
      ],
    }
  }
  if (ref.startsWith(WORKER_PREFIX)) {
    const key = ref.slice(WORKER_PREFIX.length)
    if (!localWorkers?.detail || !localWorkers.has?.(key)) return null
    const worker = await localWorkers.detail(key)
    return {
      agent: workerAgent(worker),
      wakeups: [{ id: 'dispatch', kind: 'dispatch' }],
      worker: {
        prompt: worker.prompt || worker.prompt_preview || '',
        result: worker.result_preview || '',
        sessionId: worker.sessionId || null,
        completedAt: worker.completed_at || null,
        transcript: worker.transcript || [],
      },
    }
  }
  const group = systemAgents(routines).find((g) => g.agent.id === ref)
  if (!group) return null
  const keys = new Set(group.routines.map((r) => r.key))
  return {
    agent: group.agent,
    wakeups: group.routines.map((r) => routineWakeup(r, group.latest.get(r.key))),
    runs: (routines.ledger ? routines.ledger(100) : [])
      .filter((e) => keys.has(e.key) && e.status !== 'disabled')
      .slice(0, RUNS_SHOWN)
      .map(({ key, trigger, status, startedAt, finishedAt, durationMs, error }) => ({ key, trigger, status, startedAt, finishedAt, durationMs, ...(error ? { error } : {}) })),
  }
}
