// Standalone Cordis plugin: ctx.routines (Background Single-Flow Routines)
// Hosts silent headless background sessions (memory:capture, memory:semantic, future learning/dream/meta)
// with per-key single-flight dedupe, low-priority concurrency cap, timeout guard, and run ledger.

import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { resolveWhaleHome } from '../../protocol/whale-home.mjs'
import { defineDescriptor } from '../../protocol/manifest.mjs'
import { formatInternalEvent } from '../../protocol/context-injection.mjs'
import { runRoutineSession } from '../../lib/routine-session.mjs'

export const name = 'whale-routines'
export const manifestDescriptor = defineDescriptor({
  id: 'routines',
  category: 'runtime',
  order: 35,
  uri: 'whale://agent',
  summary: '后台例行活动调度底座与声明式自定义例行',
  tools: ['routine_save', 'routine_delete'],
  doc: '管理后台例行活动（记忆整理、做梦反思、持续学习、心跳及 `<WHALE_HOME>/routines/*.md` 自定义例行）的持久化每日定时、单飞队列、超时与开关。可通过 `routine_save` / `routine_delete` 增删自定义后台例行，新增或修改后须告知用户，用户可随时在 [后台](whale://agent) 开关或撤回。',
})
const DEFAULT_MAX_CONCURRENCY = 1
const DEFAULT_TIMEOUT_MS = 120_000
const DEFAULT_CUSTOM_TIMEOUT_MS = 5 * 60_000
const DEFAULT_SCHEDULE_POLL_MS = 60_000
const MAX_LEDGER = 100
const CUSTOM_PREFIX = 'custom:'
const CUSTOM_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/

const MIN_INTERVAL_MS = 5 * 60_000

export function parseScheduleSpec(input) {
  if (!input) return null
  if (typeof input === 'object' && input.kind === 'daily') {
    const hour = Number(input.hour)
    const minute = Number(input.minute ?? 0)
    if (Number.isInteger(hour) && hour >= 0 && hour <= 23 && Number.isInteger(minute) && minute >= 0 && minute <= 59) {
      return { kind: 'daily', hour, minute }
    }
    throw new Error(`Invalid daily schedule: ${JSON.stringify(input)}`)
  }
  if (typeof input === 'object' && input.kind === 'interval') {
    const intervalMs = Number(input.intervalMs)
    if (Number.isFinite(intervalMs) && intervalMs >= MIN_INTERVAL_MS) {
      return { kind: 'interval', intervalMs: Math.round(intervalMs) }
    }
    throw new Error(`Invalid interval schedule (min 5m): ${JSON.stringify(input)}`)
  }
  const text = String(input).trim()
  const daily = /^daily\s+(\d{1,2})(?::(\d{2}))?$/i.exec(text)
  if (daily) {
    const hour = Number(daily[1])
    const minute = Number(daily[2] ?? 0)
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
      throw new Error(`Schedule time out of range: "${text}"`)
    }
    return { kind: 'daily', hour, minute }
  }
  const every = /^every\s+(\d+)\s*(m|min|mins|minutes?|h|hr|hrs|hours?)$/i.exec(text)
  if (every) {
    const n = Number(every[1])
    const isHour = every[2].toLowerCase().startsWith('h')
    const intervalMs = n * (isHour ? 60 : 1) * 60_000
    if (n <= 0 || intervalMs < MIN_INTERVAL_MS) {
      throw new Error(`Interval schedule must be at least 5m: "${text}"`)
    }
    return { kind: 'interval', intervalMs }
  }
  throw new Error(`Unsupported schedule "${text}". Expected "daily HH:MM" or "every <N>h" / "every <N>m".`)
}

function formatScheduleSpec(schedule) {
  if (!schedule) return ''
  if (schedule.kind === 'daily') {
    return `daily ${String(schedule.hour).padStart(2, '0')}:${String(schedule.minute ?? 0).padStart(2, '0')}`
  }
  if (schedule.kind === 'interval') {
    const mins = Math.round(schedule.intervalMs / 60_000)
    return mins % 60 === 0 ? `every ${mins / 60}h` : `every ${mins}m`
  }
  return ''
}

function normalizeCustomId(raw) {
  const clean = String(raw ?? '').trim().replace(/^custom:/, '')
  if (!CUSTOM_ID_RE.test(clean)) {
    throw new Error(`Invalid routine id "${raw}". Use 1-48 lowercase letters, digits, "-" or "_".`)
  }
  return clean
}

export function parseRoutineMarkdown(raw, fallbackId = '') {
  const text = String(raw ?? '')
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text)
  if (!fmMatch) throw new Error('Routine file requires YAML frontmatter delimited by ---')
  const meta = {}
  for (const line of fmMatch[1].split(/\r?\n/)) {
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const k = line.slice(0, idx).trim()
    const v = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '')
    if (k) meta[k] = v
  }
  const prompt = fmMatch[2].trim()
  if (!prompt) throw new Error('Routine prompt body must be non-empty')
  const id = normalizeCustomId(meta.id || fallbackId)
  const title = String(meta.title || id).trim()
  const description = String(meta.description || '').trim()
  const schedule = parseScheduleSpec(meta.schedule)
  const deliver = meta.deliver === 'head' ? 'head' : 'silent'
  const timeoutMs = Number.isFinite(Number(meta.timeoutMs)) && Number(meta.timeoutMs) > 0
    ? Number(meta.timeoutMs)
    : DEFAULT_CUSTOM_TIMEOUT_MS
  return { id, key: `${CUSTOM_PREFIX}${id}`, title, description, schedule, deliver, timeoutMs, prompt }
}

export function formatRoutineMarkdown(spec) {
  const lines = [
    '---',
    `title: ${String(spec.title || spec.id).replace(/\r?\n/g, ' ').trim()}`,
    ...(spec.description ? [`description: ${String(spec.description).replace(/\r?\n/g, ' ').trim()}`] : []),
    `schedule: ${formatScheduleSpec(spec.schedule)}`,
    `deliver: ${spec.deliver === 'head' ? 'head' : 'silent'}`,
    `timeoutMs: ${Number(spec.timeoutMs) || DEFAULT_CUSTOM_TIMEOUT_MS}`,
    '---',
    '',
    String(spec.prompt || '').trim(),
    '',
  ]
  return lines.join('\n')
}

function localDateKey(ms) {
  const d = new Date(ms)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function isDailyScheduleDue(schedule, ms) {
  if (!schedule || schedule.kind !== 'daily') return false
  const hour = Number(schedule.hour)
  const minute = Number(schedule.minute ?? 0)
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return false
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) return false
  const d = new Date(ms)
  return d.getHours() > hour || (d.getHours() === hour && d.getMinutes() >= minute)
}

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
  const routinesDir = options.routinesDir || null
  const runCustom = typeof options.runCustom === 'function' ? options.runCustom : null
  const customUnsubs = new Map() // key -> unregister fn
  const persisted = readState(statePath)
  const disabled = new Set(persisted.disabled)
  const lastRunDates = new Map(Object.entries(persisted.lastRunDates))
  const lastRunAtMs = new Map(Object.entries(persisted.lastRunAtMs))
  const attemptedScheduleDates = new Map() // in-process guard so a failed daily run does not spin-loop
  const attemptedIntervalAtMs = new Map() // in-process guard so a failed interval run waits one cadence
  const toggleListeners = new Set()
  const schedulePollMs = options.schedulePollMs === undefined
    ? DEFAULT_SCHEDULE_POLL_MS
    : Math.max(0, Number(options.schedulePollMs) || 0)
  let scheduleTimer = null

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
      if (spec.schedule?.kind === 'daily') {
        const day = localDateKey(finishedMs)
        if (lastRunDates.get(key) !== day) {
          lastRunDates.set(key, day)
          writeState(statePath, disabled, lastRunDates, lastRunAtMs)
        }
      } else if (spec.schedule?.kind === 'interval') {
        lastRunAtMs.set(key, finishedMs)
        writeState(statePath, disabled, lastRunDates, lastRunAtMs)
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

  const api = {
    async tickSchedules() {
      if (disposed) return []
      const currentMs = now()
      const today = localDateKey(currentMs)
      const triggered = []
      for (const [key, spec] of registry.entries()) {
        if (!spec.schedule) continue
        if (disabled.has(key) || runningKeys.has(key) || pendingByKey.has(key)) continue
        if (spec.schedule.kind === 'daily') {
          if (lastRunDates.get(key) === today || attemptedScheduleDates.get(key) === today) continue
          if (!isDailyScheduleDue(spec.schedule, currentMs)) continue
          attemptedScheduleDates.set(key, today)
          triggered.push(this.trigger(key, {}, 'schedule:daily'))
        } else if (spec.schedule.kind === 'interval') {
          const lastDone = lastRunAtMs.get(key) ?? 0
          const lastAttempt = attemptedIntervalAtMs.get(key) ?? 0
          const lastSeen = Math.max(lastDone, lastAttempt)
          if (lastSeen > 0 && currentMs - lastSeen < spec.schedule.intervalMs) continue
          attemptedIntervalAtMs.set(key, currentMs)
          triggered.push(this.trigger(key, {}, 'schedule:interval'))
        }
      }
      return Promise.all(triggered)
    },
    register(spec) {
      if (!spec || typeof spec.key !== 'string' || !spec.key.trim()) {
        throw new Error('Routine spec requires a non-empty key')
      }
      if (typeof spec.run !== 'function') {
        throw new Error(`Routine "${spec.key}" requires a run() function`)
      }
      const key = spec.key.trim()
      registry.set(key, { ...spec, key, deliver: spec.deliver || 'silent' })
      if ((spec.schedule?.kind === 'daily' || spec.schedule?.kind === 'interval') && schedulePollMs > 0 && !scheduleTimer && !disposed) {
        scheduleTimer = setInterval(() => { void this.tickSchedules() }, schedulePollMs)
        scheduleTimer.unref?.()
      }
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
        ...(s.schedule ? { schedule: s.schedule } : {}),
        ...(lastRunDates.has(s.key) ? { lastRunDate: lastRunDates.get(s.key) } : {}),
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
        writeState(statePath, disabled, lastRunDates, lastRunAtMs)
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
      if (scheduleTimer) {
        clearInterval(scheduleTimer)
        scheduleTimer = null
      }
      queue.length = 0
      for (const [key, pending] of pendingByKey.entries()) {
        for (const r of pending.resolvers) r.resolve({ ok: false, key, status: 'cancelled' })
      }
      pendingByKey.clear()
    },
    saveCustomRoutine(input) {
      if (!routinesDir) throw new Error('Custom routines directory is not configured')
      const id = normalizeCustomId(input?.id)
      const title = String(input?.title ?? '').trim()
      if (!title) throw new Error('Routine title is required')
      const prompt = String(input?.prompt ?? '').trim()
      if (!prompt) throw new Error('Routine prompt is required')
      const schedule = parseScheduleSpec(input?.schedule)
      const deliver = input?.deliver === 'head' ? 'head' : 'silent'
      const description = String(input?.description ?? '').trim()
      const timeoutMs = Number.isFinite(Number(input?.timeoutMs)) && Number(input?.timeoutMs) > 0
        ? Number(input?.timeoutMs)
        : DEFAULT_CUSTOM_TIMEOUT_MS
      const spec = { id, key: `${CUSTOM_PREFIX}${id}`, title, description, schedule, deliver, timeoutMs, prompt }
      mkdirSync(routinesDir, { recursive: true })
      const filePath = join(routinesDir, `${id}.md`)
      const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
      writeFileSync(tmp, formatRoutineMarkdown(spec), 'utf8')
      renameSync(tmp, filePath)
      mountCustomSpec(spec)
      return { ...spec, path: filePath }
    },
    deleteCustomRoutine(rawId) {
      if (!routinesDir) throw new Error('Custom routines directory is not configured')
      const raw = String(rawId ?? '').trim()
      if (raw.includes(':') && !raw.startsWith(CUSTOM_PREFIX)) {
        throw new Error(`Cannot delete built-in routine "${raw}". Only custom routines may be deleted.`)
      }
      const id = normalizeCustomId(raw)
      const key = `${CUSTOM_PREFIX}${id}`
      const filePath = join(routinesDir, `${id}.md`)
      const existed = existsSync(filePath) || customUnsubs.has(key)
      if (!existed) return { deleted: false, key }
      const unsub = customUnsubs.get(key)
      if (unsub) {
        unsub()
        customUnsubs.delete(key)
      }
      if (existsSync(filePath)) rmSync(filePath, { force: true })
      return { deleted: true, key, path: filePath }
    },
    loadCustomRoutines() {
      if (!routinesDir || !existsSync(routinesDir)) return []
      const loaded = []
      for (const file of readdirSync(routinesDir).sort()) {
        if (!file.endsWith('.md')) continue
        const fallbackId = file.slice(0, -3)
        try {
          const spec = parseRoutineMarkdown(readFileSync(join(routinesDir, file), 'utf8'), fallbackId)
          mountCustomSpec(spec)
          loaded.push(spec.key)
        } catch (err) {
          console.warn(`[whale-routines] skipped invalid custom routine "${file}": ${err?.message ?? err}`)
        }
      }
      return loaded
    },
  }

  function mountCustomSpec(spec) {
    const prev = customUnsubs.get(spec.key)
    if (prev) prev()
    const unsub = api.register({
      key: spec.key,
      title: spec.title,
      description: spec.description || '自定义后台例行活动',
      agent: { id: spec.key, title: spec.title },
      schedule: spec.schedule,
      deliver: spec.deliver,
      timeoutMs: spec.timeoutMs,
      custom: true,
      async run({ trigger, payload }) {
        if (!runCustom) return { skipped: true, reason: 'no_custom_runner' }
        return runCustom(spec, { trigger, payload })
      },
    })
    customUnsubs.set(spec.key, unsub)
  }

  api.loadCustomRoutines()
  return api
}

function readState(path) {
  if (!path || !existsSync(path)) return { disabled: [], lastRunDates: {}, lastRunAtMs: {} }
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8'))
    const disabled = Array.isArray(raw?.disabled) ? raw.disabled.filter((k) => typeof k === 'string') : []
    const lastRunDates = {}
    if (raw?.lastRunDates && typeof raw.lastRunDates === 'object') {
      for (const [k, v] of Object.entries(raw.lastRunDates)) {
        if (typeof k === 'string' && typeof v === 'string') lastRunDates[k] = v
      }
    }
    const lastRunAtMs = {}
    if (raw?.lastRunAtMs && typeof raw.lastRunAtMs === 'object') {
      for (const [k, v] of Object.entries(raw.lastRunAtMs)) {
        if (typeof k === 'string' && Number.isFinite(Number(v))) lastRunAtMs[k] = Number(v)
      }
    }
    return { disabled, lastRunDates, lastRunAtMs }
  } catch {
    try {
      const text = readFileSync(path, 'utf8')
      if (text.trim()) {
        const backup = `${path}.corrupt-${Date.now()}-${randomUUID().slice(0, 6)}`
        renameSync(path, backup)
        console.warn(`[whale-routines] quarantined corrupt routines.json -> ${backup}`)
      }
    } catch { /* ignore quarantine error */ }
    return { disabled: [], lastRunDates: {}, lastRunAtMs: {} }
  }
}

function writeState(path, disabled, lastRunDates, lastRunAtMs) {
  if (!path) return
  mkdirSync(dirname(path), { recursive: true })
  const payload = { disabled: [...disabled].sort() }
  if (lastRunDates && lastRunDates.size > 0) {
    payload.lastRunDates = Object.fromEntries([...lastRunDates.entries()].sort(([a], [b]) => a.localeCompare(b)))
  }
  if (lastRunAtMs && lastRunAtMs.size > 0) {
    payload.lastRunAtMs = Object.fromEntries([...lastRunAtMs.entries()].sort(([a], [b]) => a.localeCompare(b)))
  }
  const tmp = `${path}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  renameSync(tmp, path)
}

export function apply(ctx, config = {}) {
  const dshHome = config.dshHome || process.env.DSH_HOME || join(homedir(), '.dsh')
  const whaleHome = resolveWhaleHome(config)
  let controllerSvc = typeof ctx.get === 'function' ? ctx.get('sessionController') : ctx.sessionController
  let wsRegistrySvc = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : ctx.workspaceRegistry
  let headSvc = typeof ctx.get === 'function' ? ctx.get('head') : ctx.head
  let agentsSvc = typeof ctx.get === 'function' ? ctx.get('agents') : ctx.agents
  if (typeof ctx.inject === 'function') {
    ctx.inject(['sessionController'], (scoped) => { controllerSvc = scoped.sessionController; return () => { controllerSvc = null } })
    ctx.inject(['workspaceRegistry'], (scoped) => { wsRegistrySvc = scoped.workspaceRegistry; return () => { wsRegistrySvc = null } })
    ctx.inject(['head'], (scoped) => { headSvc = scoped.head; return () => { headSvc = null } })
    ctx.inject(['agents'], (scoped) => { agentsSvc = scoped.agents; return () => { agentsSvc = null } })
  }

  const defaultRunCustom = async (spec, { trigger }) => {
    const res = await runRoutineSession({
      ctx,
      getSessionController: () => controllerSvc,
      getWorkspaceRegistry: () => wsRegistrySvc,
      workspaceDir: join(whaleHome, 'workspace'),
      workspaceName: '例行',
      agentPreset: 'worker-general',
      sessionPrefix: `whale-routine-${spec.id}`,
      title: `例行：${spec.title}`,
      timeoutMs: spec.timeoutMs,
      prompt: [
        `执行自定义后台例行「${spec.title}」（key: ${spec.key}，触发源：${trigger}）。`,
        spec.deliver === 'head'
          ? '如有值得转达给主助手的实质结果，请用简洁要点总结；若无异常或无需汇报，请仅回复 NO_REPORT。'
          : '安静完成即可，不打扰主对话。',
        '',
        spec.prompt,
      ].join('\n'),
    })
    const output = String(res?.output ?? '').trim()
    if (spec.deliver === 'head' && output && !/\bNO_REPORT\b/.test(output)) {
      const targetSession = headSvc?.currentSessionId
      const reminderText = formatInternalEvent('routine_report', output, { key: spec.key, title: spec.title })
      if (targetSession) {
        let agent = agentsSvc?.get?.(targetSession)
        if (!agent && typeof controllerSvc?.resume === 'function') {
          await controllerSvc.resume({ sessionId: targetSession }, AbortSignal.timeout(15_000)).catch(() => {})
          agent = agentsSvc?.get?.(targetSession)
        }
        if (agent && typeof agent.followup === 'function') {
          agent.followup(createUserMessage({
            content: [{ type: 'text', text: reminderText }],
            source: { kind: 'routine_report' },
          }))
        } else if (typeof controllerSvc?.prompt === 'function') {
          await controllerSvc.prompt({
            sessionId: targetSession,
            requestId: `${targetSession}-routine-${randomUUID().slice(0, 8)}`,
            mode: 'queue',
            content: [{ type: 'text', text: reminderText }],
          }, AbortSignal.timeout(30_000)).catch((err) => {
            console.warn(`[whale-routines] deliver to HEAD failed: ${err?.message ?? err}`)
          })
        }
      }
    }
    return res
  }

  const service = createRoutinesService({
    statePath: join(dshHome, 'routines.json'),
    routinesDir: join(whaleHome, 'routines'),
    runCustom: config.runCustom ?? defaultRunCustom,
    ...config,
  })
  if (typeof ctx.provide === 'function') ctx.provide('routines', service)
  else ctx.routines = service
  if (typeof ctx.inject === 'function') {
    ctx.inject(['manifest'], (scoped) => scoped.manifest.register({
      ...manifestDescriptor,
      state: () => {
        const items = service.list()
        return {
          total: items.length,
          customCount: items.filter((r) => r.key.startsWith(CUSTOM_PREFIX)).length,
        }
      },
    }))
  }
  ctx.on?.('dispose', () => service.dispose())
  return service
}
