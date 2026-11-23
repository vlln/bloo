// Cordis plugin (Group D): SwarmEngine for multi-Worker pipelines and parallel fan-out.
import { randomUUID } from 'node:crypto'
import { TASK_STATUS, mergeArtifacts, mergeFacts, normalizeFacts } from '../../protocol/task.mjs'

const swarms = new Map()

function renderPrompt(template, ctx) {
  const base = String(template ?? '').trim()
  const prevText = ctx.previousText ? `\n\n上一步输出：\n${ctx.previousText}` : ''
  const prevSummary = ctx.previousSummary ? `\n上一步交接摘要：${ctx.previousSummary}` : ''
  const prevArtifacts = ctx.artifacts?.length ? `\n已有产物：${ctx.artifacts.join(', ')}` : ''
  return `${base}${prevSummary}${prevText}${prevArtifacts}`.trim()
}

export class SwarmEngine {
  constructor({ workers, memory } = {}) {
    this.workers = workers || null
    this.memory = memory || null
    this.runs = new Map()
  }

  #assertReady() {
    if (!this.workers || typeof this.workers.dispatch !== 'function') {
      throw new Error('SwarmEngine requires ctx.workers service')
    }
  }

  async #waitForWork(workId, { timeoutMs = 30_000, pollMs = 20 } = {}) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const items = await this.workers.store.list()
      const item = items.find((entry) => entry.id === workId)
      if (!item) throw new Error(`Swarm work disappeared: ${workId}`)

      if (item.status === TASK_STATUS.WAITING_INPUT) {
        return { settled: false, reason: 'waiting_input', item }
      }
      if (item.status === TASK_STATUS.INTERRUPTED) {
        return { settled: false, reason: 'interrupted', item }
      }
      if (item.status === TASK_STATUS.DELIVERED || (item.pending?.length ?? 0) > 0) {
        return { settled: true, item }
      }
      if (!item.active && !item.running && (item.status === TASK_STATUS.ACCEPTED || item.status === TASK_STATUS.REJECTED)) {
        return { settled: true, item }
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs))
    }
    throw new Error(`Swarm stage timed out waiting for work ${workId}`)
  }

  /** Execute sequential stages across heterogeneous Workers (e.g. codex -> claude review). */
  async runPipeline({ goal, stages = [], facts = [], cwd, timeoutMs = 30_000, pollMs = 20 } = {}) {
    this.#assertReady()
    if (!goal?.trim()) throw new Error('Swarm pipeline requires goal')
    if (!Array.isArray(stages) || !stages.length) throw new Error('Swarm pipeline requires at least one stage')

    const swarmId = `swarm_${randomUUID()}`
    let sharedFacts = normalizeFacts(facts)
    if (this.memory?.facts?.set && sharedFacts.length) {
      await this.memory.facts.set(swarmId, sharedFacts)
    }

    const record = {
      id: swarmId,
      kind: 'pipeline',
      goal: goal.trim(),
      status: 'running',
      stages: [],
      artifacts: [],
      createdAt: new Date().toISOString(),
    }
    this.runs.set(swarmId, record)

    let previousText = ''
    let previousSummary = ''
    let collectedArtifacts = []

    for (let idx = 0; idx < stages.length; idx += 1) {
      const stage = stages[idx]
      const stageName = String(stage.name || `stage-${idx + 1}`)
      const prompt = renderPrompt(stage.prompt || stage.text || goal, {
        previousText,
        previousSummary,
        artifacts: collectedArtifacts,
      })

      const dispatched = await this.workers.dispatch({
        driver: stage.driver || 'dsh',
        target: stage.target,
        goal: `${goal.trim()} [${stageName}]`,
        text: prompt,
        facts: sharedFacts,
        cwd: stage.cwd || cwd,
      })

      const outcome = await this.#waitForWork(dispatched.work, { timeoutMs, pollMs })
      if (!outcome.settled) {
        record.status = outcome.reason
        record.stages.push({
          name: stageName,
          workId: dispatched.work,
          driver: stage.driver || 'dsh',
          status: outcome.item.status,
          blocked: outcome.item.blocked,
          error: outcome.item.error,
        })
        return { ok: false, swarmId, blockedAtStage: stageName, reason: outcome.reason, record }
      }

      const latest = outcome.item.pending?.at(-1)
      previousText = latest?.text || ''
      previousSummary = outcome.item.handoffSummary || previousText.slice(0, 240)
      collectedArtifacts = mergeArtifacts(collectedArtifacts, outcome.item.artifacts || [])
      record.artifacts = collectedArtifacts

      if (latest?.endSeq !== undefined) {
        await this.workers.update({
          work: dispatched.work,
          handledThrough: latest.endSeq,
          status: TASK_STATUS.ACCEPTED,
          active: false,
          handoffSummary: previousSummary,
        })
      }

      if (stage.exportFact && previousSummary) {
        sharedFacts = mergeFacts(sharedFacts, `${stageName}: ${previousSummary}`)
        if (this.memory?.facts?.set) {
          await this.memory.facts.set(swarmId, sharedFacts)
        }
      }

      record.stages.push({
        name: stageName,
        workId: dispatched.work,
        driver: stage.driver || 'dsh',
        status: TASK_STATUS.ACCEPTED,
        text: previousText,
        handoffSummary: previousSummary,
        artifacts: outcome.item.artifacts || [],
      })
    }

    record.status = 'completed'
    record.completedAt = new Date().toISOString()
    await this.memory?.experiences?.appendDaily?.(`Swarm(${goal.trim()}) 完成 ${record.stages.length} 个阶段。`)

    return {
      ok: true,
      swarmId,
      goal: record.goal,
      stages: record.stages,
      artifacts: record.artifacts,
      summary: previousSummary || previousText,
    }
  }

  /** Dispatch parallel Worker branches and optionally await completion. */
  async fanOut({ goal, branches = [], facts = [], cwd, wait = true, timeoutMs = 30_000, pollMs = 20 } = {}) {
    this.#assertReady()
    if (!goal?.trim()) throw new Error('Swarm fanOut requires goal')
    if (!Array.isArray(branches) || !branches.length) throw new Error('Swarm fanOut requires branches')

    const swarmId = `swarm_${randomUUID()}`
    const sharedFacts = normalizeFacts(facts)
    if (this.memory?.facts?.set && sharedFacts.length) {
      await this.memory.facts.set(swarmId, sharedFacts)
    }

    const dispatchedList = await Promise.all(
      branches.map((branch, idx) =>
        this.workers.dispatch({
          driver: branch.driver || 'dsh',
          target: branch.target,
          goal: `${goal.trim()} [${branch.name || `branch-${idx + 1}`}]`,
          text: branch.prompt || branch.text || goal,
          facts: mergeFacts(sharedFacts, branch.facts || []),
          cwd: branch.cwd || cwd,
        }),
      ),
    )

    const record = {
      id: swarmId,
      kind: 'fanout',
      goal: goal.trim(),
      status: 'running',
      branches: dispatchedList.map((d, idx) => ({
        name: branches[idx].name || `branch-${idx + 1}`,
        workId: d.work,
        driver: d.driver,
        status: TASK_STATUS.DISPATCHED,
      })),
      artifacts: [],
      createdAt: new Date().toISOString(),
    }
    this.runs.set(swarmId, record)

    if (!wait) {
      return { ok: true, swarmId, pending: true, branches: record.branches }
    }

    const settled = await Promise.all(
      record.branches.map(async (b) => {
        const res = await this.#waitForWork(b.workId, { timeoutMs, pollMs })
        const latest = res.item.pending?.at(-1)
        const summary = res.item.handoffSummary || latest?.text?.slice(0, 240) || ''
        if (res.settled && latest?.endSeq !== undefined) {
          await this.workers.update({
            work: b.workId,
            handledThrough: latest.endSeq,
            status: TASK_STATUS.ACCEPTED,
            active: false,
            handoffSummary: summary,
          })
        }
        return {
          ...b,
          settled: res.settled,
          status: res.settled ? TASK_STATUS.ACCEPTED : res.item.status,
          text: latest?.text || '',
          handoffSummary: summary,
          artifacts: res.item.artifacts || [],
        }
      }),
    )

    record.branches = settled
    record.artifacts = settled.reduce((acc, item) => mergeArtifacts(acc, item.artifacts), [])
    record.status = settled.every((b) => b.settled) ? 'completed' : 'partial'
    record.completedAt = new Date().toISOString()

    return {
      ok: record.status === 'completed',
      swarmId,
      status: record.status,
      branches: record.branches,
      artifacts: record.artifacts,
    }
  }

  getSwarm(swarmId) {
    return this.runs.get(swarmId) ?? null
  }

  listSwarms() {
    return [...this.runs.values()]
  }
}

export function swarmEngineFor(key = 'default', deps = {}) {
  const id = String(key || 'default')
  let engine = swarms.get(id)
  if (!engine) {
    engine = new SwarmEngine(deps)
    swarms.set(id, engine)
  } else {
    if (deps.workers) engine.workers = deps.workers
    if (deps.memory) engine.memory = deps.memory
  }
  return engine
}

export const name = 'whale-swarm'
export const inject = ['workers', 'memory']

export function apply(ctx, config = {}) {
  const key = config?.dataDir || 'default'
  const engine = swarmEngineFor(key, { workers: ctx.workers, memory: ctx.memory })
  if (typeof ctx?.provide === 'function') {
    ctx.provide('swarm', engine)
  }
  return engine
}
