import type { TaskSummary } from '@/lib/gateway'
import { usageLocale, type UsageLocale } from '@/components/settings/usage-list-text'

export type FinishedLocale = UsageLocale
export const finishedLocale = usageLocale

export const finishedMessages = {
  zh: {
    heading: '做完的事',
    count: (n: number) => `${n} 件`,
    today: '今天',
    yesterday: '昨天',
    nothingToday: '今天还没有做完的事',
    earlier: (n: number) => `更早的 ${n} 件`,
    hideEarlier: '收起更早的',
    open: '看交付详情',
    close: '收起详情',
    rerun: (passed: number, failed: number, skipped: number) => `宿主复跑 ${passed} 通过 · ${failed} 失败 · ${skipped} 跳过`,
    ui: (completed: number, required: number) => `界面验证 ${completed}/${required}`,
    unresolved: (n: number) => `${n} 项未核实`,
  },
  en: {
    heading: 'Finished',
    count: (n: number) => `${n} ${n === 1 ? 'item' : 'items'}`,
    today: 'Today',
    yesterday: 'Yesterday',
    nothingToday: 'Nothing finished yet today',
    earlier: (n: number) => `${n} earlier`,
    hideEarlier: 'Hide earlier',
    open: 'Show the delivery',
    close: 'Hide the delivery',
    rerun: (passed: number, failed: number, skipped: number) => `Host rerun: ${passed} passed · ${failed} failed · ${skipped} skipped`,
    ui: (completed: number, required: number) => `UI check ${completed}/${required}`,
    unresolved: (n: number) => `${n} unverified`,
  },
} as const

export interface FinishedItem {
  id: string
  /** One sentence on what came out; the task's title when it left no words behind. */
  text: string
  /** The task's title, when the sentence is not already it. */
  title?: string
  /** Local time of day, 24h. */
  time: string
  at: number
  task: TaskSummary
}

export interface FinishedDay {
  /** Local calendar day, YYYY-MM-DD. */
  key: string
  label: string
  items: FinishedItem[]
}

export interface FinishedView {
  /** Today and yesterday; today is always there, even empty, so he sees at a glance that nothing is done yet. */
  recent: FinishedDay[]
  earlier: FinishedDay[]
  total: number
}

const pad = (value: number) => String(value).padStart(2, '0')
const dayKey = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`

function dayLabel(date: Date, now: Date, locale: FinishedLocale) {
  const sameYear = date.getFullYear() === now.getFullYear()
  if (locale === 'zh') {
    return `${sameYear ? '' : `${date.getFullYear()}年`}${date.getMonth() + 1}月${date.getDate()}日 周${'日一二三四五六'[date.getDay()]}`
  }
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', weekday: 'short', ...(sameYear ? {} : { year: 'numeric' }) }).format(date)
}

/** Finished tasks by the day he would call it, newest first: his clock, not the host's. */
export function groupFinished(tasks: TaskSummary[], now = new Date(), locale: FinishedLocale = finishedLocale()): FinishedView {
  const text = finishedMessages[locale]
  const today = dayKey(now)
  const yesterday = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
  const days = new Map<string, FinishedDay>([[today, { key: today, label: text.today, items: [] }]])
  const items = tasks.flatMap((task): FinishedItem[] => {
    const at = task.finished ? Date.parse(task.finished.at) : NaN
    if (!task.finished || Number.isNaN(at)) return []
    const date = new Date(at)
    const title = task.finished.title || task.title || task.id
    return [{ id: task.id, at, task, time: `${pad(date.getHours())}:${pad(date.getMinutes())}`,
      ...(task.finished.sentence ? { text: task.finished.sentence, title } : { text: title }) }]
  }).sort((a, b) => b.at - a.at)
  for (const item of items) {
    const date = new Date(item.at)
    const key = dayKey(date)
    if (!days.has(key)) days.set(key, { key, label: key === yesterday ? text.yesterday : dayLabel(date, now, locale), items: [] })
    days.get(key)!.items.push(item)
  }
  const all = [...days.values()].sort((a, b) => (a.key < b.key ? 1 : -1))
  // A day ahead of his clock (the host's clock runs fast) still reads as today rather than vanishing.
  const recent = all.filter(({ key }) => key >= yesterday)
  if (recent.length > 2 || recent.some(({ key }) => key > today)) {
    const todayGroup = days.get(today)!
    todayGroup.items = recent.filter(({ key }) => key >= today).flatMap((day) => day.items)
    const y = days.get(yesterday)
    return { recent: y ? [todayGroup, y] : [todayGroup], earlier: all.filter(({ key }) => key < yesterday), total: items.length }
  }
  return { recent, earlier: all.filter(({ key }) => key < yesterday), total: items.length }
}

/** What the host checked on a delivery, said in a few words; nothing when it had nothing to check. */
export function describeChecks(checks: TaskSummary['checks'], locale: FinishedLocale = finishedLocale()): string {
  const text = finishedMessages[locale]
  return [
    checks?.rerun && text.rerun(checks.rerun.passed, checks.rerun.failed, checks.rerun.skipped),
    checks?.ui && text.ui(checks.ui.completed, checks.ui.required),
    checks?.unresolved && text.unresolved(checks.unresolved),
  ].filter(Boolean).join(' · ')
}
