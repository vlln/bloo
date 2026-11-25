import type { UsageRecord } from '@/lib/gateway'

export type UsageLocale = 'zh' | 'en'

export const usageMessages = {
  zh: {
    intro: '她的用法都在这里：随产品内置的，和她自己从对话里写出来的。她写的新版本马上生效，她会告诉你；不想要就点撤回或停用。',
    loading: '正在读取用法…', empty: '还没有用法',
    otherTriggers: '其他触发器', otherTriggersNote: '下面这些触发器没有绑定用法，在这里只读。',
    builtIn: '内置', self: '她写的',
    active: '运行中', trial: '试用中', disabled: '已停用', draft: '草稿', checking: '等待验收', blocked: '验收未能运行', rejected: '验收未通过',
    awaiting: '触发器待确认', revoked: '触发器已撤销', paused: '已暂停', invalid: '连续失败已停',
    next: '下次运行', lastRun: '上次运行', ok: '成功', skipped: '未执行', runFailed: '失败', version: '版本', pendingVersion: '待验收',
    event: '事件', onDemand: '对话里用到时', notScheduled: '不会运行',
    skips: { 'usage-disabled': '用法已停用', 'usage-not-accepted': '用法还没有生效的版本', 'daily-limit': '已到每日上限', 'min-interval': '离上次太近', paused: '已暂停', invalid: '连续失败已停' } as Record<string, string>,
    today: '今天', tomorrow: '明天',
    every: (n: number, unit: string) => `每 ${n} ${({ s: '秒', m: '分钟', h: '小时', d: '天' } as Record<string, string>)[unit]}`,
    hourly: '每小时', hourlyAt: (minute: string) => `每小时第 ${minute} 分`, daily: '每天', weekly: '每周', once: '一次',
    weekdays: ['每周日', '每周一', '每周二', '每周三', '每周四', '每周五', '每周六'],
    enable: (name: string) => `启用 ${name}`, disable: (name: string) => `停用 ${name}`,
    cannotSwitch: '这一条现在不能在这里启停',
    rollback: '回滚', undoTo: (version: number) => `撤回，回到 v${version}`, otherVersions: '其他版本', rollbackTo: (version: number) => `回滚到 v${version}`, rollbackPrompt: '回到哪个生效过的版本？', cancel: '取消',
    working: '处理中…', failed: '操作没有成功',
  },
  en: {
    intro: 'All of her routines: the ones shipped with the product and the ones she wrote from conversation. A version she writes takes effect at once and she tells you; undo or disable it here if you do not want it.',
    loading: 'Loading routines…', empty: 'No routines yet',
    otherTriggers: 'Other triggers', otherTriggersNote: 'These triggers are not tied to a routine and are read-only here.',
    builtIn: 'Built-in', self: 'Self-written',
    active: 'Running', trial: 'On trial', disabled: 'Disabled', draft: 'Draft', checking: 'Awaiting check', blocked: 'Check could not run', rejected: 'Check failed',
    awaiting: 'Trigger awaiting approval', revoked: 'Trigger revoked', paused: 'Paused', invalid: 'Stopped after failures',
    next: 'Next run', lastRun: 'Last run', ok: 'ok', skipped: 'did not run', runFailed: 'failed', version: 'Version', pendingVersion: 'awaiting check',
    event: 'Event', onDemand: 'When a conversation calls for it', notScheduled: 'Will not run',
    skips: { 'usage-disabled': 'routine disabled', 'usage-not-accepted': 'routine has no version in effect', 'daily-limit': 'daily limit reached', 'min-interval': 'too soon after the last run', paused: 'paused', invalid: 'stopped after failures' } as Record<string, string>,
    today: 'today', tomorrow: 'tomorrow',
    every: (n: number, unit: string) => `Every ${n} ${({ s: 'second', m: 'minute', h: 'hour', d: 'day' } as Record<string, string>)[unit]}${n === 1 ? '' : 's'}`,
    hourly: 'Hourly', hourlyAt: (minute: string) => `Hourly at :${minute}`, daily: 'Daily', weekly: 'Weekly', once: 'Once',
    weekdays: ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'],
    enable: (name: string) => `Enable ${name}`, disable: (name: string) => `Disable ${name}`,
    cannotSwitch: 'This one cannot be switched from here right now',
    rollback: 'Roll back', undoTo: (version: number) => `Undo, back to v${version}`, otherVersions: 'Other versions', rollbackTo: (version: number) => `Roll back to v${version}`, rollbackPrompt: 'Back to which version that was in effect?', cancel: 'Cancel',
    working: 'Working…', failed: 'That did not go through',
  },
}

export function usageLocale(
  language = typeof document !== 'undefined' && document.documentElement.lang
    ? document.documentElement.lang
    : typeof navigator === 'undefined'
      ? 'zh'
      : navigator.language,
): UsageLocale {
  return language.toLowerCase().startsWith('en') ? 'en' : 'zh'
}

export type UsageState = 'active' | 'trial' | 'disabled' | 'draft' | 'checking' | 'blocked' | 'rejected' | 'awaiting' | 'revoked' | 'paused' | 'invalid'

/** One state per usage: the skill's own status first, then whatever keeps its trigger from firing. */
export function usageState(usage: UsageRecord): UsageState {
  if (usage.status === 'disabled') return 'disabled'
  if (usage.status === 'draft') {
    const gate = usage.acceptance?.gate?.state
    if (gate) return gate === 'pending' ? 'checking' : gate === 'blocked' ? 'blocked' : 'draft'
    return usage.acceptance?.lastEval?.passed === false ? 'rejected' : 'draft'
  }
  const trigger = usage.trigger
  if (trigger && trigger.status !== 'active') return ['proposed', 'approved'].includes(trigger.status) ? 'awaiting' : 'revoked'
  if (trigger?.state === 'paused') return 'paused'
  if (trigger?.state === 'invalid') return 'invalid'
  return usage.status === 'trial' ? 'trial' : 'active'
}

export const usageRuns = (state: UsageState) => state === 'active' || state === 'trial'

/**
 * What the switch may do. The host's `enable` re-activates a disabled usage, resumes a paused or
 * failed trigger and re-installs a built-in's revoked trigger; it cannot approve a self-written
 * trigger or pass a draft through its check, so those states get no switch.
 */
export function usageSwitch(usage: UsageRecord): 'disable' | 'enable' | null {
  const state = usageState(usage)
  if (usageRuns(state)) return 'disable'
  if (['disabled', 'paused', 'invalid'].includes(state)) return 'enable'
  return state === 'revoked' && usage.source === 'built-in' ? 'enable' : null
}

const pad = (value: string | number) => String(value).padStart(2, '0')

/** A schedule in words where it is one of the plain shapes; anything else is shown as written. */
export function describeSchedule(schedule: string, locale: UsageLocale): string {
  const words = usageMessages[locale]
  const text = schedule.trim()
  const every = text.match(/^@every\s+(\d+)\s*(s|m|h|d)$/i)
  if (every) return words.every(Number(every[1]), every[2].toLowerCase())
  const once = text.match(/^@at\s+(\S+)$/i)
  if (once) return `${words.once} · ${describeTime(once[1], locale)}`
  const alias = ({ '@hourly': words.hourly, '@daily': words.daily, '@weekly': words.weekly } as Record<string, string>)[text.toLowerCase()]
  if (alias) return alias
  const [minute, hour, day, month, weekday, extra] = text.split(/\s+/)
  if (extra !== undefined || weekday === undefined || day !== '*' || month !== '*' || !/^\d{1,2}$/.test(minute)) return text
  if (hour === '*' && weekday === '*') return words.hourlyAt(pad(minute))
  if (!/^\d{1,2}$/.test(hour)) return text
  const clock = `${pad(hour)}:${pad(minute)}`
  if (weekday === '*') return `${words.daily} ${clock}`
  return /^[0-7]$/.test(weekday) ? `${words.weekdays[Number(weekday) % 7]} ${clock}` : text
}

/** A moment in the reader's own time zone: "today 03:30", "tomorrow 03:30", otherwise the date. */
export function describeTime(value: string, locale: UsageLocale, now = new Date()): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  const days = Math.round((new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
    - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86_400_000)
  const words = usageMessages[locale]
  if (days === 0) return `${words.today} ${clock}`
  if (days === 1) return `${words.tomorrow} ${clock}`
  const year = date.getFullYear() === now.getFullYear() ? '' : `${date.getFullYear()}-`
  return `${year}${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`
}

/** The "when" line: the next run when one is coming, and always the trigger it comes from. */
export function describeWhen(usage: UsageRecord, locale: UsageLocale, now = new Date()): { next?: string; trigger: string; fires: boolean } {
  const words = usageMessages[locale]
  const trigger = usage.trigger
  if (!trigger) return { trigger: words.onDemand, fires: false }
  const rule = trigger.schedule ? describeSchedule(trigger.schedule, locale)
    : trigger.eventType ? `${words.event} ${trigger.eventType}` : words.onDemand
  // The host runs a trigger only while a version of its usage is in effect: not when disabled, not before the check passes.
  const fires = ['trial', 'active'].includes(usage.status) && trigger.status === 'active' && (trigger.state ?? 'enabled') === 'enabled'
  const due = trigger.nextRunAt && fires ? trigger.nextRunAt : undefined
  return { ...(due && { next: describeTime(due, locale, now) }), trigger: rule, fires }
}

/** How the last run went, in a few words; a reason the host gives that has no wording here is kept as written. */
export function describeLastRun(run: NonNullable<NonNullable<UsageRecord['trigger']>['lastRun']>, locale: UsageLocale, now = new Date()): string {
  const words = usageMessages[locale]
  const outcome = run.fired ? words.ok : run.error ? words.runFailed : words.skipped
  const reason = run.fired ? '' : run.error || (run.skipped && (words.skips[run.skipped] ?? run.skipped))
  return `${describeTime(run.at, locale, now)} · ${outcome}${reason ? (locale === 'zh' ? `（${reason}）` : ` (${reason})`) : ''}`
}
