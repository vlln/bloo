/**
 * Pure helpers for Matters:
 * 1) Inline keyboard triggers (`#` Area, `@` Time/Repeat, `- ` Checklist).
 *    Anti-false-trigger rule: `#` and `@` arm at index 0 or after any non-ASCII-word char
 *    (so Chinese `交电费#生活` / `交电费@明天` arm immediately, while `user@example.com` and `C#` never arm).
 * 2) Shortest-unique human calendar bucketing (`today` -> `tomorrow` -> `this_week` -> `next_week` -> `this_month` -> `YYYY-MM`).
 */

export interface InlineTriggerMatch {
  kind: 'area' | 'time'
  start: number
  end: number
  query: string
}

const BLOCKED_PREV_RE = /[A-Za-z0-9._+-]/

export function detectInlineTrigger(text: string, cursor: number): InlineTriggerMatch | null {
  if (cursor <= 0 || cursor > text.length) return null
  let i = cursor - 1
  while (i >= 0 && !/\s/.test(text[i])) {
    const ch = text[i]
    if (ch === '#' || ch === '@') {
      const prev = i > 0 ? text[i - 1] : ''
      if (i === 0 || !BLOCKED_PREV_RE.test(prev)) {
        const query = text.slice(i + 1, cursor)
        return {
          kind: ch === '#' ? 'area' : 'time',
          start: i,
          end: cursor,
          query,
        }
      }
      return null
    }
    i -= 1
  }
  return null
}

export function stripTriggerToken(
  text: string,
  trigger: { start: number; end: number },
): { nextText: string; nextCursor: number } {
  const before = text.slice(0, trigger.start)
  const after = text.slice(trigger.end)
  const trimmedBefore = after.length === 0 ? before.replace(/\s+$/, '') : before
  const cleanAfter = /\s$/.test(trimmedBefore) ? after.replace(/^\s+/, '') : after
  const nextText = `${trimmedBefore}${cleanAfter}`
  return { nextText, nextCursor: trimmedBefore.length }
}

/** Detect `- ` typed at the start of any line in Notes to convert into a Checklist item. */
export function detectNotesChecklistTrigger(text: string, cursor: number): { nextNotes: string } | null {
  if (cursor < 2 || cursor > text.length) return null
  if (text.slice(cursor - 2, cursor) !== '- ') return null
  const lineStart = text.lastIndexOf('\n', cursor - 3) + 1
  if (lineStart !== cursor - 2) return null
  const before = text.slice(0, lineStart)
  const after = text.slice(cursor)
  const nextNotes = `${before}${after}`.replace(/\n+$/, '')
  return { nextNotes }
}

export function addDaysIso(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T12:00:00`)
  d.setDate(d.getDate() + days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function nextMondayIso(isoDate: string): string {
  const d = new Date(`${isoDate}T12:00:00`)
  const day = d.getDay() // 0=Sun..6=Sat
  const delta = day === 0 ? 1 : 8 - day
  return addDaysIso(isoDate, delta)
}

export type ScheduleBucket =
  | { key: 'today' }
  | { key: 'tomorrow' }
  | { key: 'this_week' }
  | { key: 'next_week' }
  | { key: 'this_month' }
  | { key: string; year: number; month: number }

/**
 * Shortest-unique human calendar bucket for an ISO date (`YYYY-MM-DD`) relative to `today`.
 * Mutual exclusion: `today` > `tomorrow` > `this_week` (through Sunday) > `next_week` (Mon..Sun)
 * > `this_month` (rest of current calendar month) > `month:YYYY-MM`.
 */
export function classifyScheduleBucket(isoDate: string, today: string): ScheduleBucket {
  if (isoDate <= today) return { key: 'today' }
  const tomorrow = addDaysIso(today, 1)
  if (isoDate === tomorrow) return { key: 'tomorrow' }

  const todayDate = new Date(`${today}T12:00:00`)
  const dayOfWeek = todayDate.getDay() // 0=Sun..6=Sat
  const daysUntilSunday = dayOfWeek === 0 ? 0 : 7 - dayOfWeek
  const thisSunday = addDaysIso(today, daysUntilSunday)
  if (isoDate <= thisSunday) return { key: 'this_week' }

  const nextSunday = addDaysIso(thisSunday, 7)
  if (isoDate <= nextSunday) return { key: 'next_week' }

  const [ty, tm] = today.split('-').map(Number)
  const [dy, dm] = isoDate.split('-').map(Number)
  if (dy === ty && dm === tm) return { key: 'this_month' }

  return { key: `month:${dy}-${String(dm).padStart(2, '0')}`, year: dy, month: dm }
}

export type TimeTriggerAction =
  | { type: 'when'; value: string }
  | { type: 'someday' }
  | { type: 'repeat'; freq: 'daily' | 'weekly' | 'monthly'; time: string }
  | { type: 'calendar' }

export interface TimeTriggerOption {
  id: string
  label: string
  hint?: string
  keywords: string[]
  action: TimeTriggerAction
}

export function buildTimeTriggerOptions(
  today: string,
  query: string,
  labels: {
    today: string
    tomorrow: string
    nextMonday: string
    someday: string
    dailyAt09: string
    weeklyAt09: string
    monthlyAt09: string
    pickDate: string
  },
): TimeTriggerOption[] {
  const tomorrow = addDaysIso(today, 1)
  const nextMon = nextMondayIso(today)
  const all: TimeTriggerOption[] = [
    {
      id: 'today',
      label: labels.today,
      hint: today.slice(5),
      keywords: ['今天', '今日', 'today', 'td', 'jt'],
      action: { type: 'when', value: today },
    },
    {
      id: 'tomorrow',
      label: labels.tomorrow,
      hint: tomorrow.slice(5),
      keywords: ['明天', '明日', 'tomorrow', 'tmr', 'mt'],
      action: { type: 'when', value: tomorrow },
    },
    {
      id: 'next-monday',
      label: labels.nextMonday,
      hint: nextMon.slice(5),
      keywords: ['下周一', '下周', 'next', 'monday', 'mon', 'xz'],
      action: { type: 'when', value: nextMon },
    },
    {
      id: 'someday',
      label: labels.someday,
      keywords: ['以后', '某天', '以后再说', 'someday', 'later'],
      action: { type: 'someday' },
    },
    {
      id: 'daily',
      label: labels.dailyAt09,
      keywords: ['每天', '每日', 'daily', 'every', 'day', 'mt'],
      action: { type: 'repeat', freq: 'daily', time: '09:00' },
    },
    {
      id: 'weekly',
      label: labels.weeklyAt09,
      keywords: ['每周', '每周一', 'weekly', 'week'],
      action: { type: 'repeat', freq: 'weekly', time: '09:00' },
    },
    {
      id: 'monthly',
      label: labels.monthlyAt09,
      keywords: ['每月', '每月1号', 'monthly', 'month'],
      action: { type: 'repeat', freq: 'monthly', time: '09:00' },
    },
    {
      id: 'calendar',
      label: labels.pickDate,
      keywords: ['日历', '选择日期', 'calendar', 'date'],
      action: { type: 'calendar' },
    },
  ]

  const q = query.trim().toLowerCase()
  if (!q) return all
  return all.filter(
    (opt) =>
      opt.label.toLowerCase().includes(q)
      || opt.keywords.some((k) => k.toLowerCase().includes(q)),
  )
}
