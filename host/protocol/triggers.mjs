// Zero-dependency trigger scheduling: turns approved trigger registrations (time or event) into
// actual runs. Time triggers are armed on a timer; event triggers run when a matching event is
// emitted. Every run is rate limited, journaled, and a trigger that keeps failing is switched off.
import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export const TRIGGER_STATES = Object.freeze(['enabled', 'paused', 'invalid'])
export const TRIGGER_DEFAULTS = Object.freeze({ maxPerDay: 24, minIntervalMs: 60_000, maxFailures: 3, timerCapMs: 6 * 60 * 60_000, grantMs: 2 * 60 * 60_000 })
const fail = (message) => Object.assign(new Error(message), { statusCode: 400 })
const UNITS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }
const ALIASES = { '@hourly': '0 * * * *', '@daily': '0 9 * * *', '@weekly': '0 9 * * 1' }
const FIELDS = [['minute', 0, 59], ['hour', 0, 23], ['day', 1, 31], ['month', 1, 12], ['weekday', 0, 7]]

function cronField(text, [name, min, max]) {
  const values = new Set()
  for (const part of text.split(',')) {
    const match = part.match(/^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/)
    if (!match) throw fail(`Invalid cron ${name}: ${text}`)
    const step = match[2] ? Number(match[2]) : 1
    const [from, to] = match[1] === '*' ? [min, max] : match[1].split('-').map(Number)
    const end = to ?? (match[2] ? max : from)
    if (!(step >= 1) || from < min || end > max || from > end) throw fail(`Invalid cron ${name}: ${text}`)
    for (let value = from; value <= end; value += step) values.add(name === 'weekday' ? value % 7 : value)
  }
  return values
}

/**
 * Parse a schedule: five-field cron in host local time, `@every <n>(s|m|h|d)`, `@hourly`,
 * `@daily`, `@weekly`, or `@at <ISO time>` for a single run.
 */
export function parseSchedule(raw) {
  const text = String(raw ?? '').trim()
  if (!text) throw fail('Schedule is required')
  const every = text.match(/^@every\s+(\d+)\s*(s|m|h|d)$/i)
  if (every) {
    const ms = Number(every[1]) * UNITS[every[2].toLowerCase()]
    if (!(ms >= 1000)) throw fail('Interval must be at least one second')
    return { kind: 'every', ms }
  }
  const once = text.match(/^@at\s+(\S+)$/i)
  if (once) {
    const at = Date.parse(once[1])
    if (!Number.isFinite(at)) throw fail('Invalid @at time')
    return { kind: 'at', at }
  }
  const fields = (ALIASES[text.toLowerCase()] ?? text).split(/\s+/)
  if (fields.length !== 5) throw fail('Schedule must be five-field cron, @every <n><s|m|h|d>, @hourly, @daily, @weekly or @at <time>')
  const [minute, hour, day, month, weekday] = fields.map((field, index) => cronField(field, FIELDS[index]))
  return { kind: 'cron', minute, hour, day, month, weekday, anyDay: fields[2] === '*', anyWeekday: fields[4] === '*' }
}

/** First run strictly after `after` (ms), or null when the schedule has no further run. */
export function nextRun(schedule, after) {
  if (schedule.kind === 'every') return after + schedule.ms
  if (schedule.kind === 'at') return schedule.at > after ? schedule.at : null
  const date = new Date(after)
  date.setSeconds(0, 0)
  date.setMinutes(date.getMinutes() + 1)
  for (let guard = 0; guard < 366 * 24 * 60; guard += 1) {
    if (!schedule.month.has(date.getMonth() + 1)) { date.setMonth(date.getMonth() + 1, 1); date.setHours(0, 0, 0, 0); continue }
    const dayOk = schedule.day.has(date.getDate())
    const weekOk = schedule.weekday.has(date.getDay())
    // Standard cron: when both day fields are restricted, either one matching is enough.
    const matches = schedule.anyDay || schedule.anyWeekday ? dayOk && weekOk : dayOk || weekOk
    if (!matches) { date.setDate(date.getDate() + 1); date.setHours(0, 0, 0, 0); continue }
    if (!schedule.hour.has(date.getHours())) { date.setHours(date.getHours() + 1, 0, 0, 0); continue }
    if (!schedule.minute.has(date.getMinutes())) { date.setMinutes(date.getMinutes() + 1); continue }
    return date.getTime()
  }
  return null
}

/** `ci.*` style prefix patterns and exact names; a bare `*` is refused at registration. */
export function eventMatches(pattern, eventType) {
  const want = String(pattern ?? '').trim()
  const got = String(eventType ?? '').trim()
  if (!want || !got) return false
  return want.endsWith('.*') ? got.startsWith(want.slice(0, -1)) : want === got
}

export class TriggerScheduler {
  /**
   * @param list  async () => active trigger manifests ({ id, schedule?, eventType?, skill?, prompt?, maxPerDay?, minIntervalMinutes? })
   * @param fire  async (trigger, { kind: 'time'|'event', runId, at, eventType?, payload? }) => truthy once the run was handed over
   * @param ready async (trigger) => a reason to skip this run (e.g. its usage was disabled), or nothing to let it fire
   */
  constructor({ dir, list, fire, ready, onInvalid, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    if (!dir || typeof list !== 'function' || typeof fire !== 'function') throw new TypeError('TriggerScheduler requires dir, list and fire')
    Object.assign(this, { dir, list, fire, ready, onInvalid, now, setTimer, clearTimer })
    this.path = join(dir, 'state.json')
    this.tail = Promise.resolve()
    this.stopped = true
    this.timer = undefined
  }

  async #read() {
    try { return { triggers: {}, ...JSON.parse(await readFile(this.path, 'utf8')) } } catch (error) {
      if (error.code === 'ENOENT') return { triggers: {} }
      throw error
    }
  }

  #serial(fn) {
    const run = this.tail.then(async () => {
      const state = await this.#read()
      const result = await fn(state)
      await mkdir(dirname(this.path), { recursive: true })
      const temp = `${this.path}.tmp-${process.pid}-${Date.now()}`
      await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
      await rename(temp, this.path)
      return result
    })
    this.tail = run.catch(() => {})
    return run
  }

  #entry(state, trigger) {
    const entry = state.triggers[trigger.id] ??= { state: 'enabled', since: new Date(this.now()).toISOString(), failures: 0, runs: [] }
    // A changed schedule restarts the clock so the old cadence cannot fire a stale run.
    const signature = `${trigger.schedule ?? ''}|${trigger.eventType ?? ''}`
    if (entry.signature !== signature) Object.assign(entry, { signature, since: new Date(this.now()).toISOString() })
    return entry
  }

  #due(trigger, entry) {
    if (!trigger.schedule || entry.state !== 'enabled') return null
    try {
      return nextRun(parseSchedule(trigger.schedule), Math.max(Date.parse(entry.since), entry.lastSlot ?? 0))
    } catch { return null }
  }

  start() {
    this.stopped = false
    return this.refresh()
  }

  stop() {
    this.stopped = true
    this.clearTimer(this.timer)
  }

  /** Re-read registrations, run whatever is due, and arm the timer for the next one. */
  refresh() {
    const run = this.#serial(async (state) => {
      if (this.stopped) return []
      this.clearTimer(this.timer)
      const triggers = await this.list()
      const active = new Set(triggers.map(({ id }) => id))
      for (const id of Object.keys(state.triggers)) if (!active.has(id)) delete state.triggers[id]
      const results = []
      let next = null
      for (const trigger of triggers) {
        const entry = this.#entry(state, trigger)
        let due = this.#due(trigger, entry)
        if (due !== null && due <= this.now()) {
          // One catch-up run however many slots were missed while the host was down.
          entry.lastSlot = this.now()
          results.push(await this.#run(state, trigger, { kind: 'time', slot: due }))
          due = this.#due(trigger, entry)
        }
        if (due !== null && (next === null || due < next)) next = due
      }
      if (next !== null && !this.stopped) {
        this.timer = this.setTimer(() => { void this.refresh().catch(() => {}) }, Math.min(Math.max(0, next - this.now()), TRIGGER_DEFAULTS.timerCapMs))
        this.timer?.unref?.()
      }
      return results
    })
    return run
  }

  /** Run every enabled trigger registered for this event type. */
  emit(eventType, payload) {
    return this.#serial(async (state) => {
      const results = []
      for (const trigger of await this.list()) {
        if (!eventMatches(trigger.eventType, eventType)) continue
        results.push(await this.#run(state, trigger, { kind: 'event', eventType: String(eventType), payload }))
      }
      return results
    })
  }

  async #run(state, trigger, context) {
    const entry = this.#entry(state, trigger)
    const at = this.now()
    const skip = (reason) => this.#log(entry, { id: trigger.id, at: new Date(at).toISOString(), kind: context.kind, fired: false, skipped: reason })
    if (entry.state !== 'enabled') return skip(entry.state)
    // A skipped run is not a failure and uses none of the budget.
    const held = await Promise.resolve(this.ready?.(trigger)).catch(() => null)
    if (held) return skip(String(held))
    const day = at - 86_400_000
    entry.runs = entry.runs.filter((time) => time > day)
    const maxPerDay = Number(trigger.maxPerDay) > 0 ? Number(trigger.maxPerDay) : TRIGGER_DEFAULTS.maxPerDay
    const minInterval = Number(trigger.minIntervalMinutes) > 0 ? Number(trigger.minIntervalMinutes) * 60_000
      : context.kind === 'event' ? TRIGGER_DEFAULTS.minIntervalMs : 0
    if (entry.runs.length >= maxPerDay) return skip('daily-limit')
    if (minInterval && entry.runs.length && at - entry.runs.at(-1) < minInterval) return skip('min-interval')
    const runId = `trigger:${trigger.id}:${context.kind === 'time' ? context.slot : at}`
    let error
    try {
      if (!(await this.fire(trigger, { ...context, runId, at: new Date(at).toISOString() }))) error = 'not accepted'
    } catch (cause) { error = String(cause?.message ?? cause) }
    entry.runs.push(at)
    if (!error) entry.lastFired = { runId, at }
    entry.failures = error ? entry.failures + 1 : 0
    if (entry.failures >= TRIGGER_DEFAULTS.maxFailures) {
      entry.state = 'invalid'
      entry.reason = `连续 ${entry.failures} 次失败：${error}`
      try { await this.onInvalid?.(trigger, entry.reason) } catch { /* reporting must not break scheduling */ }
    }
    if (!error && trigger.schedule?.trim().toLowerCase().startsWith('@at')) entry.state = 'paused'
    return this.#log(entry, { id: trigger.id, runId, at: new Date(at).toISOString(), kind: context.kind,
      ...(context.eventType && { eventType: context.eventType }), fired: !error, ...(error && { error }) })
  }

  async #log(entry, record) {
    entry.lastRun = record
    await mkdir(this.dir, { recursive: true })
    await appendFile(join(this.dir, 'runs.jsonl'), `${JSON.stringify(record)}\n`)
    return record
  }

  #set(id, apply) {
    const run = this.#serial(async (state) => {
      const trigger = (await this.list()).find((item) => item.id === id)
      if (!trigger) throw fail('Unknown or inactive trigger')
      const entry = this.#entry(state, trigger)
      apply(entry)
      return { id, state: entry.state }
    })
    return run.then(async (value) => { await this.refresh(); return value })
  }

  pause(id) { return this.#set(id, (entry) => { entry.state = 'paused'; delete entry.reason }) }

  /** Re-enable a paused or invalid trigger; the schedule restarts from now. */
  resume(id) {
    return this.#set(id, (entry) => Object.assign(entry, { state: 'enabled', failures: 0, since: new Date(this.now()).toISOString(), lastSlot: undefined, reason: undefined }))
  }

  /**
   * The registration behind a run that was really handed over, while it can still be working.
   * Tools that only a granted run may use ask here; a run id nobody fired, an old one, or a trigger
   * that was revoked since gets nothing.
   */
  async grant(runId) {
    await this.tail
    const state = await this.#read()
    for (const trigger of await this.list()) {
      const fired = state.triggers[trigger.id]?.lastFired
      if (fired?.runId === runId && this.now() - fired.at < TRIGGER_DEFAULTS.grantMs) return { runId, firedAt: new Date(fired.at).toISOString(), trigger }
    }
    return null
  }

  /** Registration plus runtime state, for listings and the UI. */
  async states() {
    await this.tail
    const state = await this.#read()
    return (await this.list()).map((trigger) => {
      const entry = state.triggers[trigger.id] ?? { state: 'enabled', failures: 0, runs: [] }
      const next = entry.since ? this.#due(trigger, entry) : null
      return { id: trigger.id, state: entry.state, ...(entry.reason && { reason: entry.reason }), failures: entry.failures,
        runsLastDay: entry.runs.filter((time) => time > this.now() - 86_400_000).length,
        ...(next !== null && { nextRunAt: new Date(next).toISOString() }), ...(entry.lastRun && { lastRun: entry.lastRun }) }
    })
  }
}
