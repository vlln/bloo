// Driver-neutral contract for sessions that exist outside a Worker dispatch (opened by the user, or by an
// earlier host process). A driver that implements both methods can have such sessions adopted and managed.
//
//   listSessions({ targetId, limit, signal })                 -> WorkerSessionInfo[]
//   attachSession({ targetId, sessionId, cwd }, { signal })   -> WorkerHandle (throws when the session is gone)
//
// After attachSession the handle behaves like one returned by spawn(): send/read/abort/subscribe work on it,
// and read(handle, { afterSeq: -1 }) returns the completed turns the driver knows about.
import { createHash } from 'node:crypto'

export { SESSION_METHODS, supportsSessions } from './task.mjs'

/** Stable model-facing id; raw session ids and host addresses never reach the model. */
export const workerSessionRef = (driver, target, sessionId) =>
  `sess-${createHash('sha256').update(`${driver}\0${target}\0${sessionId}`).digest('hex').slice(0, 16)}`

const text = (value, limit) => (typeof value === 'string' ? value.trim().slice(0, limit) : '')

/** WorkerSessionInfo: { sessionId, target, title, cwd, updatedAt, running?, preset? }. Invalid rows are dropped. */
export function normalizeWorkerSession(raw, { target } = {}) {
  const sessionId = text(raw?.sessionId, 300)
  const origin = text(raw?.target, 2_000) || text(target, 2_000)
  if (!sessionId || !origin) return null
  const time = timeOf(raw)
  return {
    sessionId,
    target: origin,
    title: text(raw?.title, 200),
    cwd: text(raw?.cwd, 1_000),
    ...(Number.isFinite(time) ? { updatedAt: new Date(time).toISOString() } : {}),
    ...(typeof raw?.running === 'boolean' ? { running: raw.running } : {}),
    ...(text(raw?.preset, 100) ? { preset: text(raw.preset, 100) } : {}),
  }
}

/** The caller's own conversation sessions are never offered for adoption. */
export const isOwnSession = (info, self) => Boolean(self && info
  && ((self.sessionId && info.sessionId === self.sessionId) || (self.preset && info.preset === self.preset)))

const timeOf = (item) => {
  const time = item?.updatedAt === undefined || item?.updatedAt === null ? NaN : new Date(item.updatedAt).getTime()
  return Number.isFinite(time) ? time : -Infinity
}

/** Most recently updated first; sessions without a time go last. */
export const newestSessions = (items, limit) => [...items].sort((a, b) => timeOf(b) - timeOf(a))
  .slice(0, Number.isSafeInteger(limit) && limit > 0 ? limit : undefined)
