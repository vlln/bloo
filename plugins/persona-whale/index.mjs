// Cordis plugin: Whale Girl persona configuration, quiet-hours policy, and desktop motion slots.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isQuietHours } from '../../protocol/envelope.mjs'
import { TASK_STATUS } from '../../protocol/task.mjs'

export const HER_NAME = '鲸鱼娘'
export const ROOM_PRESET = 'whale'

function localDayKey(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** Check whether `now` falls within configured quiet hours (default 23:30-08:00). */
export function isQuiet(now = new Date(), quietFrom = '23:30', quietTo = '08:00') {
  return isQuietHours(now, quietFrom, quietTo)
}

/** Check whether mute is active for `dayStr` in `mute.json` or `STATE.md`. */
export async function mutedToday(baseDir, dayStr = localDayKey()) {
  if (!baseDir) return false
  try {
    const saved = JSON.parse(await readFile(join(baseDir, 'mute.json'), 'utf8'))
    if (saved?.day === dayStr) return true
  } catch {
    // Fallback to STATE.md check.
  }
  for (const candidate of [join(baseDir, 'STATE.md'), join(baseDir, 'workspace', 'STATE.md')]) {
    try {
      const raw = await readFile(candidate, 'utf8')
      const match = /(?:^|\n)\s*mute\s*:\s*(\d{4}-\d{2}-\d{2})\b/i.exec(raw)
      if (match && match[1] === dayStr) return true
    } catch {
      // Ignore missing state file.
    }
  }
  return false
}

/** Derive desktop presence metadata and motionSlot from live agent + worker state. */
export function derivePresenceState({
  running = false,
  tasks = [],
  mood = 'calm',
  quiet = false,
  personaName = HER_NAME,
  preset = ROOM_PRESET,
} = {}) {
  let activeTasks = 0
  let waitingInputTasks = 0
  let deliveredTasks = 0

  for (const item of Array.isArray(tasks) ? tasks : []) {
    if (!item || typeof item !== 'object') continue
    const status =
      item.status ??
      (item.running
        ? TASK_STATUS.RUNNING
        : item.blocked
          ? TASK_STATUS.WAITING_INPUT
          : item.active
            ? TASK_STATUS.DISPATCHED
            : TASK_STATUS.PENDING)

    if (status === TASK_STATUS.WAITING_INPUT) {
      waitingInputTasks += 1
      activeTasks += 1
    } else if (status === TASK_STATUS.DISPATCHED || status === TASK_STATUS.RUNNING) {
      activeTasks += 1
    } else if (status === TASK_STATUS.DELIVERED || (item.pending?.length ?? 0) > 0) {
      deliveredTasks += 1
    }
  }

  let motionSlot = 'idle'
  if (running) motionSlot = 'thinking'
  else if (waitingInputTasks > 0 || deliveredTasks > 0) motionSlot = 'attention'
  else if (activeTasks > 0) motionSlot = 'working'
  else if (quiet) motionSlot = 'sleeping'

  return {
    personaName,
    preset,
    busy: Boolean(running || activeTasks > 0),
    running: Boolean(running),
    activeTasks,
    waitingInputTasks,
    deliveredTasks,
    mood,
    quiet: Boolean(quiet),
    motionSlot,
  }
}

export function createPersonaService(config = {}) {
  const personaName = config?.name || HER_NAME
  const preset = config?.preset || ROOM_PRESET
  const quietFrom = config?.quietFrom ?? '23:30'
  const quietTo = config?.quietTo ?? '08:00'
  const defaultDir = config?.dataDir || config?.workspace || ''

  return {
    name: personaName,
    preset,
    quietFrom,
    quietTo,
    isQuiet: (now = new Date()) => isQuiet(now, quietFrom, quietTo),
    mutedToday: (dir = defaultDir, dayStr = localDayKey()) => mutedToday(dir, dayStr),
    derivePresenceState: (input = {}) =>
      derivePresenceState({
        ...input,
        personaName,
        preset,
        quiet: input.quiet ?? isQuiet(input.now ?? new Date(), quietFrom, quietTo),
      }),
    motionSlotFor: (input = {}) =>
      derivePresenceState({
        ...input,
        personaName,
        preset,
        quiet: input.quiet ?? isQuiet(input.now ?? new Date(), quietFrom, quietTo),
      }).motionSlot,
  }
}

export const name = 'whale-persona-whale'

export function apply(ctx, config = {}) {
  const existing = typeof ctx?.get === 'function' ? ctx.get('persona') : null
  if (existing) {
    return existing
  }
  const service = createPersonaService(config)
  if (typeof ctx?.provide === 'function') {
    ctx.provide('persona', service)
  }
  if (typeof ctx?.inject === 'function') {
    ctx.inject(['persistentAgent'], (scoped) => {
      scoped.persistentAgent?.registerPersona?.(service)
    })
  } else if (typeof ctx?.persistentAgent?.registerPersona === 'function') {
    ctx.persistentAgent.registerPersona(service)
  }
  return service
}
