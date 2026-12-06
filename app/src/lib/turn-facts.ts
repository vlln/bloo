import type { TurnFact } from './gateway'

/**
 * Transient problems keyed by what they are about: the HEAD conversation, one Worker, or
 * one channel. A later settling fact about the same subject (`completed`, `delivered`)
 * clears it; `started` changes nothing. Pure presentation state — nothing is persisted.
 */
export type TurnProblems = Record<string, TurnFact>

export const isHeadFact = (fact: TurnFact) => fact.source === 'turn' || fact.source === 'admission'

export function turnFactKey(fact: TurnFact): string {
  if (fact.source === 'worker') return `worker:${fact.workerId || fact.sessionId || ''}`
  if (fact.source === 'channel') return `channel:${fact.channel || ''}`
  return 'head'
}

export function applyTurnFact(problems: TurnProblems, fact: TurnFact): TurnProblems {
  if (fact.kind === 'started') return problems
  const key = turnFactKey(fact)
  if (fact.kind === 'completed' || fact.kind === 'delivered') {
    return key in problems ? dismissTurnProblem(problems, key) : problems
  }
  return { ...problems, [key]: fact }
}

export function dismissTurnProblem(problems: TurnProblems, key: string): TurnProblems {
  const rest = { ...problems }
  delete rest[key]
  return rest
}

/** A message the host accepted is pending until a HEAD turn fact newer than its mark arrives. */
export interface PendingMark {
  seq: number
  epoch?: string
}

export function settlesPending(fact: TurnFact, mark: PendingMark): boolean {
  if (!isHeadFact(fact) || typeof fact.seq !== 'number') return false
  if (fact.epoch && mark.epoch && fact.epoch !== mark.epoch) return true
  return fact.seq > mark.seq
}
