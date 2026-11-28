// Standalone Cordis plugin: ctx.routines (Background Single-Flow Routines)
// Hosts silent headless background sessions (memory:capture, memory:semantic, future learning/dream/meta)
// with per-key single-flight dedupe, low-priority concurrency cap, timeout guard, and run ledger.

export const name = 'whale-routines'
const DEFAULT_MAX_CONCURRENCY = 1
const DEFAULT_TIMEOUT_MS = 120_000
const MAX_LEDGER = 100

export function createRoutinesService(options = {}) {
  const maxConcurrency = Math.max(1, Number(options.maxConcurrency) || DEFAULT_MAX_CONCURRENCY)
  const now = () => Number(options.now?.() ?? Date.now())
  const iso = (ms = now()) => new Date(ms).toISOString()

  const registry = new Map() // key -> spec
  const runningKeys = new Set() // keys currently executing
  const pendingByKey = new Map() // key -> { trigger, payload, resolvers }
  const queue = [] // FIFO of keys waiting for concurrency slot
  const ledger = [] // recent run records
  let activeCount = 0
  let disposed = false

  function recordLedger(entry) {
    ledger.unshift(entry)
    if (ledger.length > MAX_LEDGER) ledger.length = MAX_LEDGER
  }

  function drain() {
    if (disposed) return
    while (activeCount < maxConcurrency && queue.length > 0) {
      const key = queue.shift()
      if (runningKeys.has(key)) continue
      const pending = pendingByKey.get(key)
      if (!pending) continue
      pendingByKey.delete(key)
      void executeKey(key, pending)
    }
  }

  async function executeKey(key, pending) {
    const spec = registry.get(key)
    if (!spec || disposed) {
      for (const r of pending.resolvers) r.resolve({ ok: false, key, status: 'skipped' })
      return
    }
    runningKeys.add(key)
    activeCount += 1
    const startedMs = now()
    const timeoutMs = Number.isFinite(spec.timeoutMs) ? spec.timeoutMs : DEFAULT_TIMEOUT_MS
    let timer = null
    let result
    try {
      const runPromise = Promise.resolve().then(() => spec.run({ trigger: pending.trigger, payload: pending.payload }))
      const raced = timeoutMs > 0
        ? await Promise.race([
            runPromise,
            new Promise((_, reject) => {
              timer = setTimeout(() => reject(new Error(`Routine "${key}" timed out after ${timeoutMs}ms`)), timeoutMs)
              timer.unref?.()
            }),
          ])
        : await runPromise
      const finishedMs = now()
      result = {
        ok: true,
        key,
        trigger: pending.trigger,
        status: 'done',
        startedAt: iso(startedMs),
        finishedAt: iso(finishedMs),
        durationMs: Math.max(0, finishedMs - startedMs),
        output: raced,
      }
    } catch (err) {
      const finishedMs = now()
      result = {
        ok: false,
        key,
        trigger: pending.trigger,
        status: 'failed',
        startedAt: iso(startedMs),
        finishedAt: iso(finishedMs),
        durationMs: Math.max(0, finishedMs - startedMs),
        error: err instanceof Error ? err.message : String(err),
      }
    } finally {
      if (timer) clearTimeout(timer)
      runningKeys.delete(key)
      activeCount -= 1
      recordLedger({
        key: result.key,
        trigger: result.trigger,
        status: result.status,
        startedAt: result.startedAt,
        finishedAt: result.finishedAt,
        durationMs: result.durationMs,
        ...(result.output !== undefined ? { output: result.output } : {}),
        ...(result.error ? { error: result.error } : {}),
      })
      for (const r of pending.resolvers) r.resolve(result)
      // If another trigger arrived while this key was running, enqueue one coalesced rerun.
      if (!disposed && pendingByKey.has(key) && !queue.includes(key)) {
        queue.push(key)
      }
      drain()
    }
  }

  return {
    register(spec) {
      if (!spec || typeof spec.key !== 'string' || !spec.key.trim()) {
        throw new Error('Routine spec requires a non-empty key')
      }
      if (typeof spec.run !== 'function') {
        throw new Error(`Routine "${spec.key}" requires a run() function`)
      }
      const key = spec.key.trim()
      registry.set(key, { ...spec, key, deliver: spec.deliver || 'silent' })
      return () => {
        registry.delete(key)
      }
    },
    /**
     * Trigger a registered routine by key.
     * Single-flight: repeated triggers for the same key while running/queued coalesce into one pending run.
     */
    trigger(key, payload = {}, trigger = 'event') {
      if (disposed || !registry.has(key)) {
        return Promise.resolve({ ok: false, key, status: 'missing' })
      }
      return new Promise((resolve) => {
        const existing = pendingByKey.get(key)
        if (existing) {
          existing.payload = payload
          existing.trigger = trigger
          existing.resolvers.push({ resolve })
        } else {
          pendingByKey.set(key, { trigger, payload, resolvers: [{ resolve }] })
          if (!runningKeys.has(key) && !queue.includes(key)) {
            queue.push(key)
          }
        }
        drain()
      })
    },
    list() {
      return [...registry.values()].map((s) => ({
        key: s.key,
        deliver: s.deliver,
        running: runningKeys.has(s.key),
        queued: pendingByKey.has(s.key),
      }))
    },
    ledger(limit = 20) {
      return ledger.slice(0, Math.max(0, limit))
    },
    dispose() {
      disposed = true
      queue.length = 0
      for (const [key, pending] of pendingByKey.entries()) {
        for (const r of pending.resolvers) r.resolve({ ok: false, key, status: 'cancelled' })
      }
      pendingByKey.clear()
    },
  }
}

export function apply(ctx, config = {}) {
  const service = createRoutinesService(config)
  if (typeof ctx.provide === 'function') ctx.provide('routines', service)
  else ctx.routines = service
  ctx.on?.('dispose', () => service.dispose())
  return service
}
