// What DSH reports about turns, kept verbatim: every HEAD `turn/start` (`started`) and
// `turn/end` (its `reason`, `completed` included so clients know when a problem is
// over), every Worker `turn/end`, and every prompt DSH refused (`rejected`, with its
// error `code` and `message`). Kept in memory only — the session log is the record;
// clients show these as transient status. The Gateway pulls them by cursor and relays
// each as an SSE `turn_fact`; `epoch` changes when this process restarts, so a reader
// holding an older cursor knows the sequence began again.

function pickFailure(error) {
  return {
    ...(typeof error?.code === 'string' && error.code ? { code: error.code } : {}),
    message: String(error?.message ?? error ?? '').slice(0, 1000),
    ...(Number.isSafeInteger(error?.status) ? { status: error.status } : {}),
  }
}

export function createTurnFactLog({ limit = 100, epoch = `${process.pid}-${Date.now().toString(36)}` } = {}) {
  const facts = []
  let seq = 0
  return {
    epoch,
    get seq() { return seq },
    record({ source, sessionId, at, kind, reason, error, workerId, title }) {
      const fact = { seq: (seq += 1), epoch, source, at: new Date(Number(at) || Date.now()).toISOString() }
      if (sessionId) fact.sessionId = sessionId
      if (workerId) fact.workerId = workerId
      if (title) fact.title = String(title).slice(0, 120)
      if (reason) {
        fact.kind = String(reason.kind || 'completed')
        if (reason.error) Object.assign(fact, pickFailure(reason.error))
        if (reason.reason !== undefined) fact.cause = reason.reason
      } else if (error) {
        fact.kind = 'rejected'
        Object.assign(fact, pickFailure(error))
      } else {
        fact.kind = String(kind || 'completed')
      }
      facts.push(fact)
      if (facts.length > limit) facts.splice(0, facts.length - limit)
      return fact
    },
    page(after = 0) {
      const from = Number.isFinite(after) ? after : 0
      return { seq, epoch, facts: facts.filter((f) => f.seq > from) }
    },
  }
}
