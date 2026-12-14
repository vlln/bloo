// Standalone Cordis plugin: ctx.routines (Background Single-Flow Routines)
// Hosts silent headless background sessions (memory:capture, memory:semantic, future learning/dream/meta)
// with per-key single-flight dedupe, low-priority concurrency cap, timeout guard, and run ledger.

import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const name = 'whale-routines'
export const manifestMeta = { internal: true }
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
  const statePath = options.statePath || null
  const disabled = new Set(readDisabled(statePath))
  const toggleListeners = new Set()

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
      if (disabled.has(key)) {
        recordLedger({ key, trigger, status: 'disabled', startedAt: iso(), finishedAt: iso(), durationMs: 0 })
        return Promise.resolve({ ok: false, key, status: 'disabled' })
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
        title: s.title || s.key,
        description: s.description || '',
        ...(s.agent?.id ? { agent: { id: String(s.agent.id), ...(s.agent.title ? { title: String(s.agent.title) } : {}) } } : {}),
        deliver: s.deliver,
        enabled: !disabled.has(s.key),
        running: runningKeys.has(s.key),
        queued: pendingByKey.has(s.key),
      }))
    },
    isEnabled(key) {
      return !disabled.has(key)
    },
    /** Persisted user switch; a disabled routine skips every trigger (recorded in the ledger). */
    setEnabled(key, enabled) {
      if (!registry.has(key)) throw new Error(`Unknown routine "${key}". Registered: ${[...registry.keys()].join(', ') || '(none)'}`)
      const was = !disabled.has(key)
      if (enabled) disabled.delete(key)
      else disabled.add(key)
      if (was !== Boolean(enabled)) {
        writeDisabled(statePath, disabled)
        for (const fn of toggleListeners) fn(key, Boolean(enabled))
      }
      return { key, enabled: Boolean(enabled) }
    },
    onToggle(fn) {
      toggleListeners.add(fn)
      return () => toggleListeners.delete(fn)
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

function readDisabled(path) {
  if (!path || !existsSync(path)) return []
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8'))
    return Array.isArray(raw?.disabled) ? raw.disabled.filter((k) => typeof k === 'string') : []
  } catch {
    try {
      const text = readFileSync(path, 'utf8')
      if (text.trim()) {
        const backup = `${path}.corrupt-${Date.now()}-${randomUUID().slice(0, 6)}`
        renameSync(path, backup)
        console.warn(`[whale-routines] quarantined corrupt routines.json -> ${backup}`)
      }
    } catch { /* ignore quarantine error */ }
    return []
  }
}

function writeDisabled(path, disabled) {
  if (!path) return
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  writeFileSync(tmp, `${JSON.stringify({ disabled: [...disabled].sort() }, null, 2)}\n`, 'utf8')
  renameSync(tmp, path)
}

export function apply(ctx, config = {}) {
  const dshHome = config.dshHome || process.env.DSH_HOME || join(homedir(), '.dsh')
  const service = createRoutinesService({ statePath: join(dshHome, 'routines.json'), ...config })
  if (typeof ctx.provide === 'function') ctx.provide('routines', service)
  else ctx.routines = service
  ctx.on?.('dispose', () => service.dispose())
  return service
}
