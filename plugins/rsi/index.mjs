// Cordis plugin (Group D): RSI (Recursive Self-Improvement) Engine.
// Captures Task outcomes and user corrections, proposes candidate improvements,
// evaluates them, and promotes verified lessons into ctx.memory.
import { randomUUID } from 'node:crypto'
import { TASK_STATUS } from '../../protocol/task.mjs'

const engines = new Map()

export class RsiEngine {
  constructor({ workers, memory, distillFn } = {}) {
    this.workers = workers || null
    this.memory = memory || null
    this.distillFn = typeof distillFn === 'function' ? distillFn : null
    this.trajectories = []
    this.candidates = new Map()
  }

  /** Record a task outcome or user correction and optionally propose a candidate improvement. */
  async recordOutcome({
    taskId = '',
    driver = 'dsh',
    goal = '',
    outcome = 'accepted',
    feedback = '',
    artifacts = [],
  } = {}) {
    if (!goal && !feedback && !taskId) {
      throw new Error('recordOutcome requires goal, feedback, or taskId')
    }
    const entry = {
      id: `traj_${randomUUID()}`,
      taskId,
      driver,
      goal,
      outcome,
      feedback,
      artifacts,
      at: new Date().toISOString(),
    }
    this.trajectories.push(entry)

    await this.memory?.experiences?.appendDaily?.(
      `[RSI] ${driver}「${goal || taskId}」结果：${outcome}${feedback ? `（${feedback}）` : ''}`,
    )

    if (outcome === TASK_STATUS.REJECTED || outcome === 'corrected' || (feedback && outcome !== 'silent')) {
      let proposal = null
      if (this.distillFn) {
        proposal = await this.distillFn(entry)
      } else if (feedback || outcome === TASK_STATUS.REJECTED || outcome === 'corrected') {
        proposal = {
          lesson: `[${driver}] ${goal || taskId}：${feedback || '任务被打回，需在派发前补充约束与验收标准'}`,
          factRules: feedback ? [feedback] : [],
        }
      }

      if (proposal?.lesson) {
        const candidate = {
          id: `rsi_${randomUUID()}`,
          trajectoryId: entry.id,
          taskId,
          driver,
          status: 'proposed',
          lesson: String(proposal.lesson).trim(),
          factRules: Array.isArray(proposal.factRules) ? proposal.factRules : [],
          createdAt: new Date().toISOString(),
        }
        this.candidates.set(candidate.id, candidate)
        return { trajectory: entry, candidate }
      }
    }

    return { trajectory: entry, candidate: null }
  }

  /** Evaluate a candidate improvement before applying it to long-term memory/facts. */
  evaluateCandidate(candidateId, { passed = false, notes = '' } = {}) {
    const candidate = this.candidates.get(candidateId)
    if (!candidate) throw new Error(`Unknown RSI candidate: ${candidateId}`)
    candidate.status = passed ? 'verified' : 'discarded'
    candidate.evaluationNotes = String(notes || '')
    candidate.evaluatedAt = new Date().toISOString()
    return { ...candidate }
  }

  /** Apply a verified candidate improvement into ctx.memory preferences and/or global facts. */
  async applyCandidate(candidateId, { force = false, promoteToFacts = false } = {}) {
    const candidate = this.candidates.get(candidateId)
    if (!candidate) throw new Error(`Unknown RSI candidate: ${candidateId}`)
    if (!force && candidate.status !== 'verified') {
      throw new Error(`RSI candidate ${candidateId} must be verified before applying (current: ${candidate.status})`)
    }

    await this.memory?.facts?.change?.({ op: 'create', text: candidate.lesson, scope: 'global', kind: 'rule' },
      { kind: 'agent_inferred', ref: candidate.id, taskId: candidate.taskId })

    if (promoteToFacts && candidate.factRules.length && this.memory?.facts?.merge) {
      await this.memory.facts.merge('global', candidate.factRules, { kind: 'agent_inferred', ref: candidate.id, taskId: candidate.taskId })
    }

    candidate.status = 'applied'
    candidate.appliedAt = new Date().toISOString()
    return { ...candidate }
  }

  listCandidates(status) {
    const all = [...this.candidates.values()]
    return status ? all.filter((c) => c.status === status) : all
  }

  listTrajectories() {
    return [...this.trajectories]
  }
}

export function rsiEngineFor(key = 'default', deps = {}) {
  const id = String(key || 'default')
  let engine = engines.get(id)
  if (!engine) {
    engine = new RsiEngine(deps)
    engines.set(id, engine)
  } else {
    if (deps.workers) engine.workers = deps.workers
    if (deps.memory) engine.memory = deps.memory
  }
  return engine
}

export const name = 'whale-rsi'
export const inject = ['workers', 'memory']

export function apply(ctx, config = {}) {
  const key = config?.dataDir || 'default'
  const engine = rsiEngineFor(key, { workers: ctx.workers, memory: ctx.memory })
  if (typeof ctx?.provide === 'function') {
    ctx.provide('rsi', engine)
  }
  return engine
}
