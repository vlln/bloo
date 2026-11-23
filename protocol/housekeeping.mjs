// Zero-dependency housekeeping rules: which entries in the bot's own ledgers (Tasks, promises,
// reminders, grant proposals) are stale, and what was left waiting without anyone being told.
// A cleanup run may only close what these rules mark stale; judging is hers, the bounds are the host's.

export const STALE = Object.freeze({ taskDays: 7, reminderDays: 1, proposalHours: 1, waitingDays: 3, overdueDays: 1, stalledDays: 1, listed: 40, filed: 3 })
export const HOUSEKEEPING_PERMISSION = 'housekeeping'
const DAY = 86_400_000
const CLOSED = new Set(['done', 'cancelled', 'accepted', 'rejected'])
const ageDays = (from, now) => Math.max(0, Math.floor((now - Date.parse(from)) / DAY))
const brief = (text, max = 80) => { const chars = [...String(text ?? '').replace(/\s+/g, ' ').trim()]; return chars.length > max ? `${chars.slice(0, max).join('')}…` : chars.join('') }

/** ISO time carrying the host's own UTC offset, so the model never converts time zones. */
export function localIso(time) {
  const date = new Date(time)
  const pad = (n, size = 2) => String(Math.abs(n)).padStart(size, '0')
  const offset = -date.getTimezoneOffset()
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    + `${offset >= 0 ? '+' : '-'}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`
}

/** Next 09:00 in host local time, strictly after `now`: the default time for something filed at night. */
export function nextMorning(now) {
  const date = new Date(now)
  date.setHours(9, 0, 0, 0)
  if (date.getTime() <= now) date.setDate(date.getDate() + 1)
  return date.getTime()
}

/**
 * One pass over the ledgers.
 *  - `stale`: entries a cleanup may close, each with the reason the host found.
 *  - `open`: what stays, for comparing against what was said but never recorded.
 *  - `problems`: things waiting on somebody that nobody was told about, longest first.
 * @param tasks      Task records (all statuses)
 * @param reminders  standalone promises
 * @param works      Worker run entries ({ taskId, running, pending })
 * @param proposals  extension records still `proposed`
 * @param liveProposalIds  ids whose confirmation card can still be answered
 * @param triggers   trigger runtime states ({ id, state, reason })
 */
export function reviewLedger({ now = Date.now(), tasks = [], reminders = [], works = [], proposals = [], liveProposalIds = [], triggers = [] } = {}) {
  const stale = []
  const open = []
  const problems = []
  for (const task of tasks) {
    const what = brief(task.title || task.goal)
    const promise = task.promises?.at(-1)?.status === 'open' ? task.promises.at(-1) : null
    if (CLOSED.has(task.status)) {
      // A promise that outlived its Task can never be delivered; it only keeps waking her.
      if (promise) stale.push({ ref: `promise:${task.id}:${promise.id}`, kind: 'promise', what: brief(promise.outcome), why: `所属事项「${what}」已经${task.status === 'cancelled' ? '取消' : '结束'}，承诺还开着` })
      continue
    }
    const ref = `task:${task.id}`
    const idleDays = ageDays(task.updatedAt ?? task.createdAt, now)
    const run = works.filter((work) => work.taskId === task.id).at(-1)
    const running = run?.running === true
    const unread = (run?.pending?.length ?? 0) > 0
    const card = task.cards?.find(({ id }) => id === task.currentCardId)
    const waiting = card && !card.decision ? { kind: card.kind, days: ageDays(card.at, now) } : null
    const overdue = promise && Date.parse(promise.dueAt) <= now ? ageDays(promise.dueAt, now) : null
    // Finished work waiting for his verdict is never thrown away, and nothing with a future deadline is.
    const kept = running || unread || waiting?.kind === 'delivery' || task.status === 'in_review' || (promise && overdue === null)
    if (idleDays >= STALE.taskDays && !kept) {
      stale.push({ ref, kind: 'task', what, status: task.status, idleDays,
        why: `${idleDays} 天没有任何进展，没有 Worker 在跑${waiting ? `，提问卡等了 ${waiting.days} 天没人回` : ''}${overdue !== null ? `，承诺已过期 ${overdue} 天` : ''}` })
      continue
    }
    open.push({ ref, kind: 'task', what, status: task.status, idleDays, ...(promise && { promise: { dueAt: promise.dueAt, outcome: brief(promise.outcome) } }) })
    if (waiting?.kind === 'delivery' && waiting.days >= STALE.waitingDays) problems.push({ kind: 'waiting-acceptance', ref, days: waiting.days, text: `「${what}」的交付等他验收 ${waiting.days} 天了，一直没人提` })
    else if (waiting && waiting.days >= STALE.waitingDays) problems.push({ kind: 'waiting-answer', ref, days: waiting.days, text: `「${what}」有个问题等他回答 ${waiting.days} 天了，事情卡着` })
    else if (unread && idleDays >= STALE.stalledDays) problems.push({ kind: 'unread-result', ref, days: idleDays, text: `「${what}」的 Worker 交回结果 ${idleDays} 天了，还没读也没交付` })
    else if (overdue !== null && overdue >= STALE.overdueDays) problems.push({ kind: 'overdue-promise', ref, days: overdue, text: `答应他的「${brief(promise.outcome, 40)}」已经过期 ${overdue} 天，没交付也没改期` })
    else if (task.status === 'in_progress' && run && !running && !waiting && idleDays >= STALE.stalledDays) problems.push({ kind: 'stalled', ref, days: idleDays, text: `「${what}」的 Worker 停了 ${idleDays} 天，没有结果也没人跟进` })
  }
  for (const reminder of reminders) {
    if (reminder.status !== 'open') continue
    const overdue = Date.parse(reminder.dueAt) <= now ? ageDays(reminder.dueAt, now) : null
    const ref = `reminder:${reminder.id}`
    // Woken once already: the promise clock never rings for it again, so it would hang open forever.
    if (reminder.wakeAcceptedAt && overdue !== null && overdue >= STALE.reminderDays) {
      stale.push({ ref, kind: 'reminder', what: brief(reminder.outcome), why: `到期 ${overdue} 天，已经提醒过一次，还挂着没关` })
    } else open.push({ ref, kind: 'reminder', what: brief(reminder.outcome), dueAt: reminder.dueAt })
  }
  const live = new Set(liveProposalIds)
  for (const item of proposals) {
    if (item.status !== 'proposed' || live.has(item.id)) continue
    const hours = Math.floor((now - Date.parse(item.updatedAt ?? item.createdAt)) / 3_600_000)
    if (hours >= STALE.proposalHours) stale.push({ ref: `proposal:${item.id}`, kind: 'proposal', what: brief(`${item.kind} ${item.name || item.id}`), why: `确认卡已经失效 ${hours} 小时，授权申请还挂着，他没法再点` })
  }
  for (const trigger of triggers) {
    if (trigger.state === 'invalid') problems.push({ kind: 'trigger-off', ref: `trigger:${trigger.id}`, days: 0, text: `触发器 ${trigger.id} 连续失败后被自动停用了${trigger.reason ? `（${brief(trigger.reason, 60)}）` : ''}` })
  }
  problems.sort((a, b) => b.days - a.days)
  return { stale, open: open.slice(0, STALE.listed), problems: problems.slice(0, 10) }
}

const normalized = (text) => String(text ?? '').replace(/[\s，。、,.!！?？:：;；「」"'“”]/g, '').toLowerCase()

/** True when an open Task or reminder already records this text (so filing it again would duplicate). */
export function alreadyRecorded(text, { tasks = [], reminders = [] } = {}) {
  const wanted = normalized(text)
  if (!wanted) return false
  const same = (other) => { const value = normalized(other); return Boolean(value) && (value === wanted || (Math.min(value.length, wanted.length) >= 6 && (value.includes(wanted) || wanted.includes(value)))) }
  return tasks.some((task) => !CLOSED.has(task.status) && (same(task.title) || same(task.goal)))
    || reminders.some((reminder) => reminder.status === 'open' && same(reminder.outcome))
}
