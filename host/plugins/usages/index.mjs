// Cordis host plugin: usages shipped with the product. On start it installs the manifests under
// ./builtin into the same skill store and extension ledger a self-written usage uses (marked
// `source: 'built-in'`), provides the joined usage records with enable / disable / rollback for the
// user (ctx.usages), and the `housekeeping` service a run holding that permission may call.
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { installBuiltinUsages, readBuiltinUsages, usageRecords } from '../../protocol/usage.mjs'
import { whaleHome } from '../../protocol/home.mjs'
import { createHousekeeping } from './housekeeping.mjs'

const builtinDir = join(dirname(fileURLToPath(import.meta.url)), 'builtin')
const fail = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode })

function scheduleOverrides(config) {
  // Deployment setting (also used by isolated verification): { "<usage id>": "<schedule>" }.
  let fromEnv = {}
  try { fromEnv = JSON.parse(process.env.WHALE_USAGE_SCHEDULES || '{}') } catch { /* ignored: a bad override must not block the host */ }
  return { ...fromEnv, ...(config?.schedules ?? {}) }
}

export function createUsageService({ home, skills, extensions, triggers = () => null, config = {}, logger, dir = builtinDir }) {
  const install = async () => installBuiltinUsages({ home, skills, extensions, logger,
    usages: await readBuiltinUsages(dir, { schedules: scheduleOverrides(config) }) })
  const list = () => usageRecords({ skills, extensions, triggers: triggers() })
  const one = async (id) => (await list()).find((usage) => usage.id === id) ?? null
  const source = 'user'
  return {
    install, list,
    /** Same switches for every usage, whoever wrote it. */
    async disable(id, reason) { await skills.disable(id, { source, reason }); return one(id) },
    async rollback(id, version, reason) { await skills.rollback(id, { version, source, reason }); return one(id) },
    async enable(id) {
      const usage = await one(id)
      if (!usage) throw fail('Unknown usage', 404)
      if (usage.status === 'disabled' || usage.acceptance.gate) await skills.activate(id, { source })
      // A built-in trigger the user had switched off comes back from the shipped manifest; a self-registered one needs its card again.
      if (usage.source === 'built-in' && usage.trigger?.status !== 'active') {
        const shipped = (await readBuiltinUsages(dir, { schedules: scheduleOverrides(config) })).find((item) => item.id === id)
        if (shipped) await extensions.install(shipped.trigger)
      }
      if (usage.trigger?.state && usage.trigger.state !== 'enabled') await triggers()?.resume?.(usage.trigger.id).catch(() => {})
      return one(id)
    },
  }
}

/** `/whale/work/usages`: every usage record (GET) and disable / enable / rollback (POST). */
export async function handleUsageHttp(req, res, url, { usages, readBody }) {
  if (url.pathname !== '/whale/work/usages' || !['GET', 'POST'].includes(req.method)) return false
  const reply = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
    return true
  }
  if (!usages) return reply(503, { ok: false, error: 'Usage service unavailable' })
  try {
    if (req.method === 'GET') return reply(200, { ok: true, usages: await usages.list() })
    const input = await readBody(req, 64 * 1024)
    if (typeof input?.id !== 'string' || !['disable', 'enable', 'rollback'].includes(input.action)) return reply(400, { ok: false, error: 'Invalid usage action' })
    const usage = input.action === 'rollback' ? await usages.rollback(input.id, input.version, input.reason)
      : input.action === 'disable' ? await usages.disable(input.id, input.reason) : await usages.enable(input.id)
    return reply(200, { ok: true, usage })
  } catch (error) {
    return reply(error.statusCode || 500, { ok: false, error: error.statusCode ? error.message : 'Usage service unavailable' })
  }
}

export const name = 'whale-usages'
export const inject = ['extensions', 'whaleSkills', 'tasks']

export function apply(ctx, config = {}) {
  const home = whaleHome(config)
  let triggers = null
  let workers = null
  let memory = null
  const service = createUsageService({ home, skills: ctx.whaleSkills, extensions: ctx.extensions, triggers: () => triggers, config, logger: ctx.logger })
  const housekeeping = createHousekeeping({ home, tasks: ctx.tasks, extensions: ctx.extensions,
    triggers: () => triggers, workers: () => workers, memory: () => memory })
  if (typeof ctx?.inject === 'function') {
    ctx.inject(['triggers'], (scoped) => { triggers = scoped.triggers; return () => { triggers = null } })
    ctx.inject(['workers'], (scoped) => { workers = scoped.workers; return () => { workers = null } })
    ctx.inject(['memory'], (scoped) => { memory = scoped.memory; return () => { memory = null } })
  } else {
    triggers = ctx.triggers ?? null
    workers = ctx.workers ?? null
    memory = ctx.memory ?? null
  }
  if (config?.builtin !== false) void service.install().catch((error) => ctx.logger?.warn?.(`[whale-girl] built-in usages not installed: ${error?.message ?? error}`))
  if (typeof ctx?.provide === 'function') {
    ctx.provide('usages', service)
    ctx.provide('housekeeping', housekeeping)
  }
  return service
}
