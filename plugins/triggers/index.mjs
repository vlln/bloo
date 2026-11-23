// Cordis host plugin: provides ctx.triggers. Approved trigger registrations in the extension
// ledger are put on a real timer (schedule) or matched against emitted events (eventType); a run
// wakes the main agent in her own room with the usage she registered for it.
import { join } from 'node:path'
import { isActiveExtension } from '../../protocol/extension.mjs'
import { TriggerScheduler } from '../../protocol/triggers.mjs'
import { SKILL_IN_EFFECT } from '../../protocol/skills.mjs'
import { whaleHome } from '../../protocol/home.mjs'

const WAKE_MARK = '\u200b\u200b[wg] '

/** The wake text the main agent receives; it is a system check, never a user message. */
export function triggerWakeText(trigger, context, usage) {
  const payload = context.payload === undefined ? '' : JSON.stringify(context.payload)
  return [
    `${WAKE_MARK}以下是你登记的触发器到点了，由宿主发出，不是用户发言。`,
    `触发器 ${trigger.id}${trigger.name && trigger.name !== trigger.id ? `（${trigger.name}）` : ''}：${context.kind === 'time'
      ? `定时 ${trigger.schedule}` : `事件 ${context.eventType}`}，本次 ${context.at}。`,
    ...(trigger.skill ? [`按用法「${trigger.skill}」处理。`] : []),
    ...(trigger.prompt ? [`要做的事：${trigger.prompt}`] : []),
    // A usage that only runs on its trigger is not kept in the system prompt; its text travels with the wake.
    ...(usage?.text ? [`<skill id="${usage.id}" status="${usage.status}" version="${usage.version}">\n${usage.text}\n</skill>`] : []),
    ...(payload ? [`事件内容：${payload.length > 4000 ? `${payload.slice(0, 4000)}…` : payload}`] : []),
    '只做这一次触发该做的事。这一轮里他只会收到你最后那一段回复，中途说的话到不了他那里：需要他知道的结果简短写在最后，没有需要说的就回「（无事）」。',
  ].join('\n')
}

/** Why a trigger must not run its usage now, or null when it may. A trigger with no usage record is not held. */
export function usageHold(usage) {
  if (!usage) return null
  if (usage.status === 'disabled') return 'usage-disabled'
  return SKILL_IN_EFFECT.includes(usage.status) ? null : 'usage-not-accepted'
}

export function createTriggerService({ home, extensions, deliver, logger, skills = () => null, ...options }) {
  const usageOf = async (trigger) => (trigger.skill && await skills()?.get(trigger.skill)) || null
  const scheduler = new TriggerScheduler({
    dir: join(home, 'triggers'),
    list: async () => (await extensions.list({ kind: 'trigger' })).filter(isActiveExtension),
    // A trigger runs its usage only while a version of it is in effect: disabling the usage stops the
    // trigger too, and one that is still only a draft does not run however the trigger was
    // approved. Either is skipped, not counted as a failure.
    ready: async (trigger) => usageHold(await usageOf(trigger)),
    fire: async (trigger, context) => {
      const usage = (await usageOf(trigger))?.load === 'trigger' ? await skills().effectiveText(trigger.skill) : null
      return deliver(context.runId, triggerWakeText(trigger, context, usage))
    },
    onInvalid: (trigger, reason) => {
      logger?.warn?.(`[whale-girl] trigger ${trigger.id} switched off: ${reason}`)
      return deliver(`trigger:${trigger.id}:invalid:${Date.now()}`,
        `${WAKE_MARK}宿主通知，不是用户发言：触发器 ${trigger.id} ${reason}，已自动停用。告诉他一声，并问要不要修好后恢复。`).catch(() => {})
    },
    ...options,
  })
  const refresh = () => { void scheduler.refresh().catch((error) => logger?.warn?.(`[whale-girl] trigger refresh failed: ${error?.message ?? error}`)) }
  const unsubscribe = extensions.onChange?.(refresh)
  return {
    scheduler,
    start: () => scheduler.start(),
    stop: () => { unsubscribe?.(); scheduler.stop() },
    emit: (eventType, payload) => scheduler.emit(eventType, payload),
    pause: (id) => scheduler.pause(id),
    resume: (id) => scheduler.resume(id),
    states: () => scheduler.states(),
    grant: (runId) => scheduler.grant(runId),
  }
}

/** `/whale/work/triggers`: runtime state (GET) and pause / resume / emit (POST). */
export async function handleTriggerHttp(req, res, url, { triggers, readBody }) {
  if (url.pathname !== '/whale/work/triggers' || !['GET', 'POST'].includes(req.method)) return false
  const reply = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
    return true
  }
  if (!triggers) return reply(503, { ok: false, error: 'Trigger service unavailable' })
  try {
    if (req.method === 'GET') return reply(200, { ok: true, triggers: await triggers.states() })
    const input = await readBody(req, 64 * 1024)
    if (input?.action === 'emit') {
      if (typeof input.eventType !== 'string' || !input.eventType.trim()) return reply(400, { ok: false, error: 'eventType required' })
      return reply(200, { ok: true, runs: await triggers.emit(input.eventType, input.payload) })
    }
    if (['pause', 'resume'].includes(input?.action) && typeof input.id === 'string') {
      return reply(200, { ok: true, trigger: await triggers[input.action](input.id) })
    }
    return reply(400, { ok: false, error: 'Invalid trigger action' })
  } catch (error) {
    return reply(error.statusCode || 500, { ok: false, error: error.statusCode ? error.message : 'Trigger service unavailable' })
  }
}

export const name = 'whale-triggers'
export const inject = ['extensions']

export function apply(ctx, config = {}) {
  let controller = null
  let agent = null
  let skills = null
  const service = createTriggerService({
    home: whaleHome(config), extensions: ctx.extensions, logger: ctx.logger, skills: () => skills,
    async deliver(requestId, text) {
      if (!controller?.prompt) throw new Error('Session controller unavailable')
      const sessionId = agent?.ensureSession ? await agent.ensureSession() : config?.roomSession || 'whale-room'
      const receipt = await controller.prompt({ sessionId, requestId, mode: 'queue', content: [{ type: 'text', text }] }, AbortSignal.timeout(30_000))
      return receipt?.accepted === true
    },
  })
  // Timers only start once there is a session controller to hand runs to.
  const start = (value) => {
    controller = value
    if (config?.enabled !== false) void service.start().catch((error) => ctx.logger?.warn?.(`[whale-girl] trigger scheduler failed to start: ${error?.message ?? error}`))
  }
  if (typeof ctx?.inject === 'function') {
    ctx.inject(['sessionController'], (scoped) => { start(scoped.sessionController); return () => { controller = null; service.scheduler.stop() } })
    ctx.inject(['persistentAgent'], (scoped) => { agent = scoped.persistentAgent; return () => { agent = null } })
    ctx.inject(['whaleSkills'], (scoped) => { skills = scoped.whaleSkills; return () => { skills = null } })
  } else if (ctx?.sessionController) {
    agent = ctx.persistentAgent ?? null
    skills = ctx.whaleSkills ?? null
    start(ctx.sessionController)
  }
  if (typeof ctx?.provide === 'function') ctx.provide('triggers', service)
  if (typeof ctx?.effect === 'function') ctx.effect(() => () => service.stop(), 'whale-triggers: scheduler')
  return service
}
