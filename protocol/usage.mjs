// One usage record for every routine, whoever wrote it: a trigger, a skill file, the bot it wakes,
// a budget and an acceptance check. A usage she grew from conversation and one shipped with the
// product are stored in the same two ledgers (the skill store and the extension ledger) and differ
// only in `source` and in the permissions the trigger carries. Nothing here is a separate feature:
// this module only reads the shipped manifests, installs them through those ledgers, and joins the
// two ledgers into the record shown to the user.
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { parseSchedule, TRIGGER_DEFAULTS } from './triggers.mjs'

export const USAGE_SOURCES = Object.freeze(['self', 'built-in'])
const fail = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode })

/** Validate a shipped usage manifest: the same fields a self-written usage ends up with, in one file. */
export function validateBuiltinUsage(raw = {}) {
  const id = String(raw.id ?? '').trim()
  if (!/^[a-z0-9][a-z0-9-]{1,47}$/.test(id)) throw fail('Built-in usage needs a skill-style id')
  if (raw.source !== 'built-in') throw fail('Built-in usage must declare source "built-in"')
  const { skill, trigger } = raw
  if (!skill?.when || !skill.how || !skill.writes || !Array.isArray(skill.cases)) throw fail('Built-in usage needs skill fields (when, how, writes, cases)')
  if (!trigger?.schedule && !trigger?.eventType) throw fail('Built-in usage needs a trigger schedule or eventType')
  if (trigger.schedule) parseSchedule(trigger.schedule)
  if ((raw.target ?? 'main') !== 'main') throw fail('Unsupported usage target')
  const budget = raw.budget ?? {}
  const permissions = (Array.isArray(raw.permissions) ? raw.permissions : []).map((item) => String(item).trim()).filter(Boolean)
  return {
    id, source: 'built-in', release: Number(raw.release) || 1,
    skill: { id, name: skill.name, domain: skill.domain, when: skill.when, how: skill.how, writes: skill.writes, cases: skill.cases, trigger: id,
      ...(skill.load && { load: skill.load }) },
    trigger: { id, kind: 'trigger', transport: 'http', endpoint: trigger.schedule ? '/gateway/cron' : '/gateway/events',
      name: skill.name ?? id, description: String(raw.description ?? '').trim(), skill: id, target: 'main',
      ...(trigger.schedule && { schedule: String(trigger.schedule).trim() }), ...(trigger.eventType && { eventType: String(trigger.eventType).trim() }),
      ...(trigger.prompt && { prompt: String(trigger.prompt).trim() }),
      ...(budget.maxPerDay && { maxPerDay: budget.maxPerDay }), ...(budget.minIntervalMinutes && { minIntervalMinutes: budget.minIntervalMinutes }),
      ...(budget.maxActions && { maxActions: budget.maxActions }), ...(permissions.length && { permissions }) },
  }
}

/** Shipped manifests: every `*.json` in `dir`. `schedules` ({ id: schedule }) lets a deployment move a run time. */
export async function readBuiltinUsages(dir, { schedules = {} } = {}) {
  const usages = []
  for (const file of (await readdir(dir).catch(() => [])).filter((name) => name.endsWith('.json')).sort()) {
    const usage = validateBuiltinUsage(JSON.parse(await readFile(join(dir, file), 'utf8')))
    if (schedules[usage.id]) { parseSchedule(schedules[usage.id]); usage.trigger.schedule = String(schedules[usage.id]).trim() }
    usages.push(usage)
  }
  return usages
}

const digest = (usage) => createHash('sha256').update(JSON.stringify([usage.skill, usage.trigger])).digest('hex')

/**
 * Put shipped usages into the same ledgers a self-written one lives in. It acts only when the
 * shipped content changed since the last install, so whatever the user did in between stands:
 * a disabled usage stays disabled, a rollback is not undone, a revoked trigger is not re-armed.
 */
export async function installBuiltinUsages({ home, usages, skills, extensions, now = () => new Date(), logger }) {
  const path = join(home, 'usages', 'builtin.json')
  let state = { version: 1, installed: {} }
  try { state = { ...state, ...JSON.parse(await readFile(path, 'utf8')) } } catch (error) { if (error.code !== 'ENOENT') throw error }
  const results = []
  for (const usage of usages) {
    const stamp = digest(usage)
    const prior = state.installed[usage.id]
    if (prior?.digest === stamp) { results.push({ id: usage.id, installed: false }); continue }
    try {
      const existing = await skills.get(usage.id)
      const ledger = await extensions.get(usage.trigger.id)
      if (existing && existing.source !== 'built-in') throw fail('a self-written usage already uses this id')
      if (ledger && ledger.source !== 'built-in' && !prior) throw fail('a self-registered trigger already uses this id')
      // Only a changed skill text makes a new version; a moved schedule alone keeps the version she is on.
      const skillStamp = createHash('sha256').update(JSON.stringify(usage.skill)).digest('hex')
      const record = prior?.skillDigest === skillStamp && existing ? existing
        : await skills.write({ ...usage.skill, reason: `内置版本 ${usage.release}` }, { source: 'built-in', origin: 'built-in', gate: 'skip', status: 'active' })
      if (ledger && ledger.source !== 'built-in') logger?.warn?.(`[whale-girl] built-in trigger ${usage.trigger.id} was re-registered by the user; left as is`)
      else if (ledger && ['revoked', 'rejected'].includes(ledger.status)) logger?.info?.(`[whale-girl] built-in trigger ${usage.trigger.id} stays ${ledger.status}`)
      else await extensions.install(usage.trigger)
      state.installed[usage.id] = { digest: stamp, skillDigest: skillStamp, release: usage.release, version: record.version, at: now().toISOString() }
      results.push({ id: usage.id, installed: true, version: record.version })
    } catch (error) {
      logger?.warn?.(`[whale-girl] built-in usage ${usage.id} not installed: ${error?.message ?? error}`)
      results.push({ id: usage.id, installed: false, error: String(error?.message ?? error) })
    }
  }
  if (results.some(({ installed }) => installed)) {
    await mkdir(dirname(path), { recursive: true })
    const temp = `${path}.tmp-${process.pid}-${Date.now()}`
    await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
    await rename(temp, path)
  }
  return results
}

/**
 * The usage record as the user sees it: skill file + trigger + target + budget + acceptance check,
 * joined from the skill store and the extension ledger. Built-in and self-written ones have the same shape.
 */
export async function usageRecords({ skills, extensions, triggers }) {
  const [items, ledger, states] = await Promise.all([skills.list(), extensions.list({ kind: 'trigger' }), triggers?.states?.().catch(() => []) ?? []])
  return items.map((item) => {
    const trigger = ledger.find((entry) => entry.id === item.trigger) ?? ledger.find((entry) => entry.skill === item.id)
    const runtime = trigger && states.find(({ id }) => id === trigger.id)
    return {
      id: item.id, name: item.name, source: item.source, status: item.status, version: item.version ?? null, versions: item.versions,
      rollbackTo: (item.effective ?? []).filter((version) => version !== item.version),
      skill: { file: `skills/${item.id}/SKILL.md`, when: item.when, load: item.load ?? 'always' },
      trigger: trigger ? { id: trigger.id, source: trigger.source ?? 'self', status: trigger.status,
        ...(trigger.schedule && { schedule: trigger.schedule }), ...(trigger.eventType && { eventType: trigger.eventType }),
        ...(runtime && { state: runtime.state, ...(runtime.nextRunAt && { nextRunAt: runtime.nextRunAt }), ...(runtime.lastRun && { lastRun: runtime.lastRun }) }) } : null,
      target: trigger?.target ?? 'main',
      budget: trigger ? { maxPerDay: trigger.maxPerDay ?? TRIGGER_DEFAULTS.maxPerDay,
        ...(trigger.minIntervalMinutes && { minIntervalMinutes: trigger.minIntervalMinutes }), ...(trigger.maxActions && { maxActions: trigger.maxActions }) } : null,
      permissions: trigger?.permissions ?? [],
      acceptance: { cases: item.cases ?? 0, ...(item.lastEval && { lastEval: item.lastEval }), ...(item.gate && { gate: item.gate }) },
    }
  })
}
