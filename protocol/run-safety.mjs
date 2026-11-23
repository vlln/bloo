export function retryDelay(failures) {
  return Math.min(60_000, 5_000 * 2 ** Math.min(4, Math.max(0, failures - 1)))
}

export function workerFailure(error) {
  if (error?.name === 'TimeoutError' || error?.kind === 'timeout') return 'timeout'
  if (['unreachable', 'unauthorized', 'not-found', 'incomplete-history'].includes(error?.kind)) return error.kind
  return 'unconfirmed'
}

export function durationBetween(start, finish) {
  const duration = (typeof finish === 'number' ? finish : Date.parse(finish))
    - (typeof start === 'number' ? start : Date.parse(start))
  return Number.isFinite(duration) && duration >= 0 ? duration : null
}

const tokenFields = ['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens']

export function tokenSample(usage) {
  if (!usage || ![usage.inputTokens, usage.outputTokens].every((value) => Number.isSafeInteger(value) && value >= 0)) return null
  return Object.fromEntries(tokenFields.flatMap((key) =>
    Number.isSafeInteger(usage[key]) && usage[key] >= 0 ? [[key, usage[key]]] : []))
}

export function mergeUsage(previous, next) {
  if (!next?.steps) return previous
  const steps = (previous?.steps ?? 0) + next.steps
  const meteredSteps = (previous?.meteredSteps ?? 0) + next.meteredSteps
  const tokens = {}
  for (const key of tokenFields) {
    const values = [previous, next].filter((entry) => entry?.meteredSteps > 0)
    if (!values.length || values.some((entry) => entry.tokens[key] === undefined)) continue
    const total = values.reduce((sum, entry) => sum + entry.tokens[key], 0)
    if (Number.isSafeInteger(total)) tokens[key] = total
  }
  return { steps, meteredSteps, tokens }
}

export function workerOutcome(outcome) {
  if (outcome === 'completed') return 'success'
  if (['aborted', 'cancelled'].includes(outcome)) return 'cancelled'
  if (['timed-out', 'timeout'].includes(outcome)) return 'timeout'
  if (['interrupted', 'interrupted-unclosed', 'forked'].includes(outcome)) return 'interrupted'
  if (['error', 'max-tokens', 'blocked'].includes(outcome)) return outcome
  return 'unknown'
}

export function recordTurn(baseline = {}, turn) {
  const outcome = workerOutcome(turn.outcome ?? (turn.final === true ? 'completed' : 'unknown'))
  const counts = { ...baseline.counts, [outcome]: (baseline.counts?.[outcome] ?? 0) + 1 }
  const duration = Number.isSafeInteger(turn.durationMs) && turn.durationMs >= 0 ? turn.durationMs : null
  return {
    counts,
    lastTurn: { outcome, seq: turn.endSeq, at: turn.at, durationMs: duration },
    durationSamples: (baseline.durationSamples ?? 0) + (duration === null ? 0 : 1),
    durationTotalMs: (baseline.durationTotalMs ?? 0) + (duration ?? 0),
    usage: mergeUsage(baseline.usage, turn.usage),
  }
}

export async function withWorkerTimeout(ms, operation) {
  const controller = new AbortController()
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new DOMException('Worker operation timed out', 'TimeoutError')
      reject(error)
      controller.abort(error)
    }, ms)
  })
  try {
    return await Promise.race([Promise.resolve().then(() => operation(controller.signal)), timeout])
  } finally {
    clearTimeout(timer)
  }
}
