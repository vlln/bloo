/**
 * Pure helpers for Matters:
 * 1) Inline keyboard triggers (`#` Area, `@` smart Date/Time/Repeat, `- ` Checklist).
 *    Anti-false-trigger rule: `#` and `@` arm at index 0 or after any non-ASCII-word char
 *    (so Chinese `交电费#生活` / `交电费@明天` arm immediately, while `user@example.com` and `C#` never arm).
 *    For `@`, numeric space-separated date tokens like `@2027 1` or `@12 25` stay inside the trigger.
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

  // 1) Standard contiguous scan (no whitespace inside token)
  let i = cursor - 1
  while (i >= 0 && !/\s/.test(text[i])) {
    const ch = text[i]
    if (ch === '#' || ch === '@') {
      const prev = i > 0 ? text[i - 1] : ''
      if (i === 0 || !BLOCKED_PREV_RE.test(prev)) {
        return {
          kind: ch === '#' ? 'area' : 'time',
          start: i,
          end: cursor,
          query: text.slice(i + 1, cursor),
        }
      }
      return null
    }
    i -= 1
  }

  // 2) Numeric space-separated `@` date query (e.g. `@2027 1`, `@2027 1 15`, `@12 25`)
  const prefix = text.slice(0, cursor)
  const atNumeric = prefix.match(/(?:^|[^A-Za-z0-9._+-])(@(\d{1,4}(?:\s+\d{1,4}){1,2}))$/)
  if (atNumeric) {
    const full = atNumeric[1]
    const query = atNumeric[2]
    const start = cursor - full.length
    return { kind: 'time', start, end: cursor, query }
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

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function isValidYmd(y: number, m: number, d: number): boolean {
  if (y < 1900 || y > 2199 || m < 1 || m > 12 || d < 1 || d > 31) return false
  const dt = new Date(y, m - 1, d)
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d
}

function toIso(y: number, m: number, d: number): string {
  return `${y}-${pad2(m)}-${pad2(d)}`
}

function nextOccurrenceOfMonthDay(month: number, day: number, today: string): string | null {
  const ty = Number(today.slice(0, 4))
  if (isValidYmd(ty, month, day)) {
    const candidate = toIso(ty, month, day)
    if (candidate >= today) return candidate
  }
  if (isValidYmd(ty + 1, month, day)) return toIso(ty + 1, month, day)
  return null
}

function nextOccurrenceOfDayOfMonth(day: number, today: string): string | null {
  const [ty, tm] = today.split('-').map(Number)
  if (isValidYmd(ty, tm, day)) {
    const candidate = toIso(ty, tm, day)
    if (candidate >= today) return candidate
  }
  const ny = tm === 12 ? ty + 1 : ty
  const nm = tm === 12 ? 1 : tm + 1
  if (isValidYmd(ny, nm, day)) return toIso(ny, nm, day)
  return null
}

function parseClockTime(raw: string): string | null {
  const colon = raw.match(/^(\d{1,2}):(\d{2})$/)
  if (colon) {
    const h = Number(colon[1])
    const m = Number(colon[2])
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) return `${pad2(h)}:${pad2(m)}`
    return null
  }
  if (/^\d{1,2}$/.test(raw)) {
    const h = Number(raw)
    if (h >= 0 && h <= 23) return `${pad2(h)}:00`
    return null
  }
  if (/^\d{3,4}$/.test(raw)) {
    const padded = raw.padStart(4, '0')
    const h = Number(padded.slice(0, 2))
    const m = Number(padded.slice(2, 4))
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) return `${pad2(h)}:${pad2(m)}`
  }
  return null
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

  return { key: `month:${dy}-${pad2(dm)}`, year: dy, month: dm }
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

export interface TimeTriggerLabels {
  today: string
  tomorrow: string
  nextMonday: string
  someday: string
  dailyAt09: string
  dailyAt: (hhmm: string) => string
  weeklyAt09: string
  monthlyAt09: string
  pickDate: string
  monthDay: (m: string, d: string) => string
  yearMonthDay: (y: string, m: string, d: string) => string
}

function formatReadableDate(iso: string, today: string, labels: TimeTriggerLabels): string {
  if (iso === today) return labels.today
  if (iso === addDaysIso(today, 1)) return labels.tomorrow
  const [y, m, d] = iso.split('-').map(Number)
  const ty = Number(today.slice(0, 4))
  return y === ty
    ? labels.monthDay(String(m), String(d))
    : labels.yearMonthDay(String(y), String(m), String(d))
}

function buildSmartParsedOptions(
  today: string,
  rawQuery: string,
  labels: TimeTriggerLabels,
): TimeTriggerOption[] {
  const q = rawQuery.trim()
  if (!q) return []
  const ty = Number(today.slice(0, 4))
  const out: TimeTriggerOption[] = []
  const seen = new Set<string>()

  const pushDate = (iso: string, hint?: string) => {
    const key = `when:${iso}:${hint ?? ''}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({
      id: key,
      label: formatReadableDate(iso, today, labels),
      hint: hint ?? iso.slice(5),
      keywords: [],
      action: { type: 'when', value: iso },
    })
  }

  const pushTimeAcrossDays = (hhmm: string) => {
    const d0 = today
    const d1 = addDaysIso(today, 1)
    const d2 = addDaysIso(today, 2)
    pushDate(d0, hhmm)
    pushDate(d1, hhmm)
    pushDate(d2, hhmm)
    const rKey = `repeat:daily:${hhmm}`
    if (!seen.has(rKey)) {
      seen.add(rKey)
      out.push({
        id: rKey,
        label: labels.dailyAt(hhmm),
        keywords: [],
        action: { type: 'repeat', freq: 'daily', time: hhmm },
      })
    }
  }

  // 1) Chinese month-day: `12月25日` / `12月25` / `1月`
  const zhMd = q.match(/^(\d{1,2})月(?:(\d{1,2})[日号]?)?$/)
  if (zhMd) {
    const m = Number(zhMd[1])
    const d = zhMd[2] ? Number(zhMd[2]) : 1
    const iso = nextOccurrenceOfMonthDay(m, d, today)
    if (iso) pushDate(iso)
    return out
  }

  // 2) Chinese weekday: `周三`, `星期五`, `下周二`
  const zhDayMap: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 }
  const zhWd = q.match(/^(下)?(?:周|星期)([一二三四五六日天])$/)
  if (zhWd) {
    const isNext = Boolean(zhWd[1])
    const target = zhDayMap[zhWd[2]]
    const cur = new Date(`${today}T12:00:00`).getDay()
    let delta = (target - cur + 7) % 7
    if (delta === 0) delta = 7
    if (isNext) {
      const daysToMon = cur === 0 ? 1 : 8 - cur
      const offsetFromMon = target === 0 ? 6 : target - 1
      delta = daysToMon + offsetFromMon
    }
    pushDate(addDaysIso(today, delta))
    return out
  }

  // 3) Separator-delimited numeric date/time: `/`, `-`, `.`, or space
  if (/^[\d/.\-\s:]+$/.test(q)) {
    const parts = q.split(/[/.\-\s]+/).filter(Boolean)

    // 3a) Single numeric token (no separator): could be time (`20`, `2021`, `9:30`), day of month (`20`), or year (`2027`)
    if (parts.length === 1) {
      const p = parts[0]
      if (/^\d{4}$/.test(p)) {
        const num = Number(p)
        const asTime = parseClockTime(p)
        if (asTime) pushTimeAcrossDays(asTime)
        if (num >= ty && num <= ty + 20) {
          pushDate(toIso(num, 1, 1), `${num}-01-01`)
        }
        return out
      }
      const asTime = parseClockTime(p)
      if (asTime) pushTimeAcrossDays(asTime)
      if (/^\d{1,2}$/.test(p)) {
        const day = Number(p)
        if (day >= 1 && day <= 31) {
          const iso = nextOccurrenceOfDayOfMonth(day, today)
          if (iso) pushDate(iso)
        }
      }
      return out
    }

    // 3b) Two numeric parts: `YYYY/M`, `HHMM/M` (Things-style `2021/1`), `M/D`, or `D/M`
    if (parts.length === 2) {
      const [p1, p2] = parts
      const n1 = Number(p1)
      const n2 = Number(p2)

      // 4-digit first part: Year/Month (if >= ty) OR HHMM/Month (e.g. `2021/1` -> Jan 1 20:21)
      if (/^\d{4}$/.test(p1) && n2 >= 1 && n2 <= 12) {
        if (n1 >= ty && n1 <= ty + 20 && isValidYmd(n1, n2, 1)) {
          pushDate(toIso(n1, n2, 1), `${n1}-${pad2(n2)}`)
        }
        const asTime = parseClockTime(p1)
        if (asTime) {
          const iso = nextOccurrenceOfMonthDay(n2, 1, today)
          if (iso) pushDate(iso, asTime)
        }
        return out
      }

      // Clock time + day/month (e.g. `20:30/15` or `9:00 15`)
      const t1 = p1.includes(':') ? parseClockTime(p1) : null
      if (t1 && n2 >= 1 && n2 <= 31) {
        const iso = nextOccurrenceOfDayOfMonth(n2, today)
        if (iso) pushDate(iso, t1)
        return out
      }

      // M/D and D/M orderings
      if (/^\d{1,2}$/.test(p1) && /^\d{1,2}$/.test(p2)) {
        if (n1 >= 1 && n1 <= 12 && n2 >= 1 && n2 <= 31) {
          const iso = nextOccurrenceOfMonthDay(n1, n2, today)
          if (iso) pushDate(iso)
        }
        if (n2 >= 1 && n2 <= 12 && n1 >= 1 && n1 <= 31 && n1 !== n2) {
          const iso = nextOccurrenceOfMonthDay(n2, n1, today)
          if (iso) pushDate(iso)
        }
      }
      return out
    }

    // 3c) Three numeric parts: `YYYY/M/D`, `D/M/YYYY`, `M/D/YYYY`, or `HHMM/M/D`
    if (parts.length === 3) {
      const [p1, p2, p3] = parts
      const n1 = Number(p1)
      const n2 = Number(p2)
      const n3 = Number(p3)

      if (/^\d{4}$/.test(p1)) {
        if (n1 >= ty - 1 && isValidYmd(n1, n2, n3)) {
          pushDate(toIso(n1, n2, n3), `${n1}-${pad2(n2)}-${pad2(n3)}`)
        }
        const asTime = parseClockTime(p1)
        if (asTime && n2 >= 1 && n2 <= 12 && n3 >= 1 && n3 <= 31) {
          const iso = nextOccurrenceOfMonthDay(n2, n3, today)
          if (iso) pushDate(iso, asTime)
        }
        return out
      }

      if (/^\d{4}$/.test(p3)) {
        // Support both D/M/YYYY and M/D/YYYY
        if (isValidYmd(n3, n2, n1)) {
          pushDate(toIso(n3, n2, n1), `${n3}-${pad2(n2)}-${pad2(n1)}`)
        }
        if (n1 !== n2 && isValidYmd(n3, n1, n2)) {
          pushDate(toIso(n3, n1, n2), `${n3}-${pad2(n1)}-${pad2(n2)}`)
        }
      }
      return out
    }
  }

  return out
}

export function buildTimeTriggerOptions(
  today: string,
  query: string,
  labels: TimeTriggerLabels,
): TimeTriggerOption[] {
  const tomorrow = addDaysIso(today, 1)
  const nextMon = nextMondayIso(today)
  const presets: TimeTriggerOption[] = [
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

  const q = query.trim()
  if (!q) return presets

  const smart = buildSmartParsedOptions(today, q, labels)
  const ql = q.toLowerCase()
  const matchedPresets = presets.filter(
    (opt) =>
      opt.label.toLowerCase().includes(ql)
      || opt.keywords.some((k) => k.toLowerCase().includes(ql)),
  )

  return [...smart, ...matchedPresets]
}
