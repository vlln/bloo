// Bounded write idempotency cache keyed by (actorId, clientMsgId).
// Coalesces concurrent in-flight calls, rejects mismatched payload reuse (409),
// and never caches failed responses so retries execute cleanly.

const DEFAULT_MAX_ENTRIES = 512
const DEFAULT_TTL_MS = 15 * 60_000
const MAX_KEY_LENGTH = 128

function defaultIsFailure(value) {
  if (!value || typeof value !== 'object') return false
  if (value.ok === false) return true
  if (typeof value.status === 'number' && value.status >= 400) return true
  return false
}

export function createIdempotencyCache({
  maxEntries = DEFAULT_MAX_ENTRIES,
  ttlMs = DEFAULT_TTL_MS,
  nowFn = Date.now,
} = {}) {
  const completed = new Map() // scopedKey -> { value, fingerprint, expiresAt }
  const inFlight = new Map() // scopedKey -> { promise, fingerprint }
  const now = () => Number(nowFn())

  function prune(nowMs) {
    for (const [key, entry] of completed) {
      if (entry.expiresAt <= nowMs) completed.delete(key)
    }
    while (completed.size > maxEntries) {
      const oldest = completed.keys().next().value
      if (!oldest) break
      completed.delete(oldest)
    }
  }

  function markDeduplicated(value) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return { ...value, deduplicated: true }
    }
    return value
  }

  function assertFingerprint(existingFingerprint, nextFingerprint) {
    if (existingFingerprint && nextFingerprint && existingFingerprint !== nextFingerprint) {
      throw Object.assign(new Error('clientMsgId reused with different payload'), {
        statusCode: 409,
        code: 'IDEMPOTENCY_CONFLICT',
      })
    }
  }

  return {
    async run(rawKey, fn, opts = {}) {
      if (rawKey === undefined || rawKey === null || rawKey === '') {
        return fn()
      }
      if (typeof rawKey !== 'string') {
        throw Object.assign(new Error('Invalid clientMsgId'), { statusCode: 400, code: 'INVALID_CLIENT_MSG_ID' })
      }
      const key = rawKey.trim()
      if (!key) return fn()
      if (key.length > MAX_KEY_LENGTH) {
        throw Object.assign(new Error('Invalid clientMsgId'), { statusCode: 400, code: 'INVALID_CLIENT_MSG_ID' })
      }

      const actorId = String(opts?.actorId || 'local').trim() || 'local'
      const fingerprint = typeof opts?.fingerprint === 'string' ? opts.fingerprint : ''
      const isFailure = typeof opts?.isFailure === 'function' ? opts.isFailure : defaultIsFailure
      const scopedKey = `${actorId}::${key}`

      const nowMs = now()
      prune(nowMs)

      const cached = completed.get(scopedKey)
      if (cached && cached.expiresAt > nowMs) {
        assertFingerprint(cached.fingerprint, fingerprint)
        completed.delete(scopedKey)
        completed.set(scopedKey, cached)
        return markDeduplicated(cached.value)
      }

      const pending = inFlight.get(scopedKey)
      if (pending) {
        assertFingerprint(pending.fingerprint, fingerprint)
        const value = await pending.promise
        return markDeduplicated(value)
      }

      const promise = Promise.resolve().then(fn)
      inFlight.set(scopedKey, { promise, fingerprint })
      try {
        const value = await promise
        if (!isFailure(value)) {
          completed.set(scopedKey, { value, fingerprint, expiresAt: now() + ttlMs })
          prune(now())
        }
        return value
      } finally {
        inFlight.delete(scopedKey)
      }
    },

    size() {
      return completed.size
    },
  }
}
