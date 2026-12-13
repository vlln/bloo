import { addDays, format, isValid, nextMonday, parseISO } from 'date-fns'
import * as rrulePkg from 'rrule'
import type { Options as RRuleOptions, RRule as RRuleType } from 'rrule'

const rruleMod = rrulePkg as unknown as Record<string, unknown>
const RRule = (rruleMod['RRule'] ?? (rruleMod['default'] as Record<string, unknown> | undefined)?.['RRule']) as typeof RRuleType

/**
 * Pure helpers for Matters:
 * 1) Inline keyboard triggers (`#` Area, `@` smart bidirectional Date/Time/Repeat, `- ` Checklist).
 *    Anti-false-trigger rule: `#` and `@` arm at index 0 or after any non-ASCII-word char
 *    (so Chinese `交电费#生活` / `交电费@明天` arm immediately, while `user@example.com` and `C#` never arm).
 *    For `@`, space-separated Date+Time or Time+Date tokens (e.g. `@明天 20:00`, `@20:00 明天`,
 *    `@12/25 14:30`, `@9点半 周三`, `@2027 1 15`) stay inside the trigger without swallowing prose.
 * 2) Shortest-unique human calendar bucketing (`today` -> `tomorrow` -> `this_week` -> `next_week` -> `this_month` -> `YYYY-MM`).
 * 3) `when` helpers supporting both `YYYY-MM-DD` (all-day) and `YYYY-MM-DDTHH:MM` (timed reminder).
 */

export interface InlineTriggerMatch {
  kind: 'area' | 'time'
  start: number
  end: number
  query: string
}

const BLOCKED_PREV_RE = /[A-Za-z0-9._+-]/

export function splitWhen(when: string | null | undefined): { date: string | null; time: string | null } {
  if (!when) return { date: null, time: null }
  const s = String(when).trim()
  const dt = s.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/)
  if (dt) return { date: dt[1], time: dt[2] }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return { date: s, time: null }
  return { date: s.slice(0, 10) || null, time: null }
}

export function combineWhen(date: string | null, time: string | null): string | null {
  if (!date) return null
  if (time && /^\d{2}:\d{2}$/.test(time)) return `${date}T${time}`
  return date
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function isValidYmd(y: number, m: number, d: number): boolean {
  if (y < 1900 || y > 2199 || m < 1 || m > 12 || d < 1 || d > 31) return false
  const dt = new Date(y, m - 1, d)
  return isValid(dt) && dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d
}

function toIso(y: number, m: number, d: number): string {
  return format(new Date(y, m - 1, d), 'yyyy-MM-dd')
}

export function addDaysIso(isoDate: string, days: number): string {
  return format(addDays(parseISO(isoDate), days), 'yyyy-MM-dd')
}

export function nextMondayIso(isoDate: string): string {
  return format(nextMonday(parseISO(isoDate)), 'yyyy-MM-dd')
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

/** Parse clock time: `20:30`, `9:00`, `20`, `2021`, `930`, `9点`, `9点半`, `20点30`, `下午3点`, `晚上8点半`. */
export function parseClockTime(raw: string): string | null {
  const s = raw.trim()
  if (!s) return null

  const colon = s.match(/^(\d{1,2}):(\d{0,2})$/)
  if (colon) {
    const h = Number(colon[1])
    const mStr = colon[2]
    const m = mStr === '' ? 0 : mStr.length === 1 ? Number(mStr) * 10 : Number(mStr)
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) return `${pad2(h)}:${pad2(m)}`
    return null
  }

  const zhClock = s.match(/^(上午|早上|中午|下午|晚上|今晚)?(\d{1,2})点(?:(半)|(\d{1,2})分?)?$/)
  if (zhClock) {
    const period = zhClock[1] || ''
    let h = Number(zhClock[2])
    const m = zhClock[3] ? 30 : zhClock[4] ? Number(zhClock[4]) : 0
    if ((period === '下午' || period === '晚上' || period === '今晚') && h >= 1 && h <= 11) h += 12
    if (period === '中午' && h >= 1 && h <= 10) h += 12
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) return `${pad2(h)}:${pad2(m)}`
    return null
  }

  if (/^\d{1,2}$/.test(s)) {
    const h = Number(s)
    if (h >= 0 && h <= 23) return `${pad2(h)}:00`
    return null
  }

  if (/^\d{3,4}$/.test(s)) {
    const padded = s.padStart(4, '0')
    const h = Number(padded.slice(0, 2))
    const m = Number(padded.slice(2, 4))
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) return `${pad2(h)}:${pad2(m)}`
  }

  return null
}

/** Parse a single date phrase into one or more ISO `YYYY-MM-DD` candidates. */
function parseDateCandidates(raw: string, today: string): string[] {
  const s = raw.trim().toLowerCase()
  if (!s) return []
  const ty = Number(today.slice(0, 4))

  if (s === '今天' || s === '今日' || s === 'today') return [today]
  if (s === '明天' || s === '明日' || s === 'tomorrow' || s === 'tmr') return [addDaysIso(today, 1)]
  if (s === '后天') return [addDaysIso(today, 2)]

  // Chinese month-day: `12月25日`, `12月25`, `1月`
  const zhMd = raw.trim().match(/^(\d{1,2})月(?:(\d{1,2})[日号]?)?$/)
  if (zhMd) {
    const iso = nextOccurrenceOfMonthDay(Number(zhMd[1]), zhMd[2] ? Number(zhMd[2]) : 1, today)
    return iso ? [iso] : []
  }

  // Chinese weekday: `周三`, `星期五`, `下周二`
  const zhDayMap: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 }
  const zhWd = raw.trim().match(/^(下)?(?:周|星期)([一二三四五六日天])$/)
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
    return [addDaysIso(today, delta)]
  }

  // English weekday: `mon`..`sun`
  const enDayMap: Record<string, number> = {
    sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tuesday: 2,
    wed: 3, wednesday: 3, thu: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6,
  }
  if (s in enDayMap) {
    const target = enDayMap[s]
    const cur = new Date(`${today}T12:00:00`).getDay()
    const delta = (target - cur + 7) % 7 || 7
    return [addDaysIso(today, delta)]
  }

  // Numeric date: `YYYY/M`, `YYYY/M/D`, `M/D`, `D/M`, `D/M/YYYY`, `YYYY`
  if (/^[\d/.\-\s]+$/.test(s)) {
    const parts = s.split(/[/.\-\s]+/).filter(Boolean)
    const out: string[] = []
    if (parts.length === 1) {
      const p = parts[0]
      if (/^\d{4}$/.test(p)) {
        const y = Number(p)
        if (y >= ty && y <= ty + 20) out.push(toIso(y, 1, 1))
      } else if (/^\d{1,2}$/.test(p)) {
        const d = Number(p)
        if (d >= 1 && d <= 31) {
          const iso = nextOccurrenceOfDayOfMonth(d, today)
          if (iso) out.push(iso)
        }
      }
      return out
    }
    if (parts.length === 2) {
      const [p1, p2] = parts
      const n1 = Number(p1)
      const n2 = Number(p2)
      if (/^\d{4}$/.test(p1) && n1 >= ty && n1 <= ty + 20 && n2 >= 1 && n2 <= 12 && isValidYmd(n1, n2, 1)) {
        out.push(toIso(n1, n2, 1))
        return out
      }
      if (/^\d{1,2}$/.test(p1) && /^\d{1,2}$/.test(p2)) {
        if (n1 >= 1 && n1 <= 12 && n2 >= 1 && n2 <= 31) {
          const iso = nextOccurrenceOfMonthDay(n1, n2, today)
          if (iso) out.push(iso)
        }
        if (n2 >= 1 && n2 <= 12 && n1 >= 1 && n1 <= 31 && n1 !== n2) {
          const iso = nextOccurrenceOfMonthDay(n2, n1, today)
          if (iso && !out.includes(iso)) out.push(iso)
        }
      }
      return out
    }
    if (parts.length === 3) {
      const [p1, p2, p3] = parts
      const n1 = Number(p1)
      const n2 = Number(p2)
      const n3 = Number(p3)
      if (/^\d{4}$/.test(p1) && n1 >= ty - 1 && isValidYmd(n1, n2, n3)) {
        out.push(toIso(n1, n2, n3))
        return out
      }
      if (/^\d{4}$/.test(p3)) {
        if (isValidYmd(n3, n2, n1)) out.push(toIso(n3, n2, n1))
        if (n1 !== n2 && isValidYmd(n3, n1, n2)) {
          const alt = toIso(n3, n1, n2)
          if (!out.includes(alt)) out.push(alt)
        }
      }
      return out
    }
  }

  return []
}

function isDateOrTimeToken(tok: string): boolean {
  const s = tok.trim().toLowerCase()
  if (!s) return false
  if (/^[\d/.\-:]+$/.test(s)) return true
  if (/^(上午|早上|中午|下午|晚上|今晚)?\d{1,2}点(半|\d{1,2}分?)?$/.test(tok.trim())) return true
  if (/^\d{1,2}月(\d{1,2}[日号]?)?$/.test(tok.trim())) return true
  if (/^(下)?(周|星期)[一二三四五六日天]$/.test(tok.trim())) return true
  if (/^(今天|今日|明天|明日|后天|today|tomorrow|tmr|mon|monday|tue|tuesday|wed|wednesday|thu|thursday|fri|friday|sat|saturday|sun|sunday)$/.test(s)) return true
  return false
}

export function detectInlineTrigger(text: string, cursor: number): InlineTriggerMatch | null {
  if (cursor <= 0 || cursor > text.length) return null

  // 1) Multi-token `@` query when every space-separated token is date/time-like
  //    (e.g. `@明天 20:00`, `@20:00 明天`, `@12/25 14:30`, `@9点半 周三`, `@2027 1 15`)
  const prefix = text.slice(0, cursor)
  const lastAt = prefix.lastIndexOf('@')
  if (lastAt >= 0 && (lastAt === 0 || !BLOCKED_PREV_RE.test(prefix[lastAt - 1]))) {
    const rawAfterAt = prefix.slice(lastAt + 1)
    if (rawAfterAt.includes(' ') && !rawAfterAt.includes('\n')) {
      const tokens = rawAfterAt.split(/\s+/).filter(Boolean)
      const endsWithSpace = /\s$/.test(rawAfterAt)
      if (!endsWithSpace && tokens.length >= 2 && tokens.length <= 4 && tokens.every(isDateOrTimeToken)) {
        return { kind: 'time', start: lastAt, end: cursor, query: rawAfterAt }
      }
    }
  }

  // 2) Standard contiguous scan (no whitespace inside token)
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

export type ScheduleBucket =
  | { key: 'today' }
  | { key: 'tomorrow' }
  | { key: 'this_week' }
  | { key: 'next_week' }
  | { key: 'this_month' }
  | { key: string; year: number; month: number }

/**
 * Shortest-unique human calendar bucket for an ISO date (`YYYY-MM-DD` or `YYYY-MM-DDTHH:MM`) relative to `today`.
 * Mutual exclusion: `today` > `tomorrow` > `this_week` (through Sunday) > `next_week` (Mon..Sun)
 * > `this_month` (rest of current calendar month) > `month:YYYY-MM`.
 */
export function classifyScheduleBucket(isoDateOrDateTime: string, today: string): ScheduleBucket {
  const isoDate = splitWhen(isoDateOrDateTime).date ?? isoDateOrDateTime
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

export type TimeTriggerAction = { type: 'when'; value: string }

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

  const pushDate = (iso: string, time?: string | null, displayHint?: string) => {
    const val = combineWhen(iso, time ?? null) ?? iso
    const key = `when:${val}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({
      id: key,
      label: formatReadableDate(iso, today, labels),
      hint: displayHint ?? time ?? iso.slice(5),
      keywords: [],
      action: { type: 'when', value: val },
    })
  }

  const pushTimeAcrossDays = (hhmm: string) => {
    pushDate(today, hhmm, hhmm)
    pushDate(addDaysIso(today, 1), hhmm, hhmm)
    pushDate(addDaysIso(today, 2), hhmm, hhmm)
  }

  // 1) Space-separated multi-token: try BOTH `[date] [time]` and `[time] [date]`
  const spaceTokens = q.split(/\s+/).filter(Boolean)
  if (spaceTokens.length >= 2) {
    // 1a) Try pure numeric date first (e.g. `2027 1` or `2027 1 15` or `12 25`)
    if (spaceTokens.every((t) => /^\d{1,4}$/.test(t))) {
      for (const iso of parseDateCandidates(q, today)) {
        pushDate(iso, null, iso)
      }
    }
    // 1b) `[datePart] [timeTok]` (e.g. `明天 20:00`, `12/25 14:30`, `2027/1/5 9:30`, `周三 20点`, `2027 1 20:00`)
    const lastTime = parseClockTime(spaceTokens[spaceTokens.length - 1])
    if (lastTime) {
      const datePart = spaceTokens.slice(0, -1).join(' ')
      for (const iso of parseDateCandidates(datePart, today)) {
        pushDate(iso, lastTime, lastTime)
      }
    }
    // 1c) `[timeTok] [datePart]` (e.g. `20:00 明天`, `14:30 12/25`, `9点半 周三`, `20:00 2027/1/5`)
    const firstTime = parseClockTime(spaceTokens[0])
    if (firstTime) {
      const datePart = spaceTokens.slice(1).join(' ')
      for (const iso of parseDateCandidates(datePart, today)) {
        pushDate(iso, firstTime, firstTime)
      }
    }
    if (out.length > 0) return out
  }

  // 2) Slash/dot/dash combined `HHMM/M` or `HHMM/M/D` or `HH:MM/D` (Things-style `2021/1`)
  if (/^[\d/.\-:]+$/.test(q) && /[/.\-]/.test(q)) {
    const parts = q.split(/[/.\-]+/).filter(Boolean)
    if (parts.length === 2) {
      const [p1, p2] = parts
      const n1 = Number(p1)
      const n2 = Number(p2)
      if (/^\d{4}$/.test(p1) && n2 >= 1 && n2 <= 12) {
        if (n1 >= ty && n1 <= ty + 20 && isValidYmd(n1, n2, 1)) {
          pushDate(toIso(n1, n2, 1), null, `${n1}-${pad2(n2)}`)
        }
        const asTime = parseClockTime(p1)
        if (asTime) {
          const iso = nextOccurrenceOfMonthDay(n2, 1, today)
          if (iso) pushDate(iso, asTime, asTime)
        }
        if (out.length > 0) return out
      }
      const t1 = p1.includes(':') ? parseClockTime(p1) : null
      if (t1 && n2 >= 1 && n2 <= 31) {
        const iso = nextOccurrenceOfDayOfMonth(n2, today)
        if (iso) pushDate(iso, t1, t1)
        if (out.length > 0) return out
      }
    } else if (parts.length === 3 && /^\d{4}$/.test(parts[0])) {
      const [p1, p2, p3] = parts
      const n1 = Number(p1)
      const n2 = Number(p2)
      const n3 = Number(p3)
      if (n1 >= ty - 1 && isValidYmd(n1, n2, n3)) {
        pushDate(toIso(n1, n2, n3), null, `${n1}-${pad2(n2)}-${pad2(n3)}`)
      }
      const asTime = parseClockTime(p1)
      if (asTime && n2 >= 1 && n2 <= 12 && n3 >= 1 && n3 <= 31) {
        const iso = nextOccurrenceOfMonthDay(n2, n3, today)
        if (iso) pushDate(iso, asTime, asTime)
      }
      if (out.length > 0) return out
    }
  }

  // 3) Single token: pure clock time (`20`, `2021`, `9:30`, `20点`, `下午3点半`) and/or single date (`12/25`, `25/12`, `周三`, `12月25日`, `2027`)
  const asClock = parseClockTime(q)
  if (asClock) pushTimeAcrossDays(asClock)

  for (const iso of parseDateCandidates(q, today)) {
    pushDate(iso, null)
  }

  return out
}

export function buildTimeTriggerOptions(
  today: string,
  query: string,
  labels: TimeTriggerLabels,
): TimeTriggerOption[] {
  const tomorrow = addDaysIso(today, 1)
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
  ]

  const q = query.trim()
  if (!q) return presets

  const smart = buildSmartParsedOptions(today, q, labels)
  const ql = q.toLowerCase()
  const matchedPresets = presets.filter(
    (opt) =>
      !smart.some((s) => s.action.value === opt.action.value)
      && (opt.label.toLowerCase().includes(ql)
        || opt.keywords.some((k) => k.toLowerCase().includes(ql))),
  )

  return [...smart, ...matchedPresets]
}

export type RepeatUnit = 'daily' | 'weekdays' | 'weekly' | 'monthly'

export interface ParsedRepeatConfig {
  unit: RepeatUnit
  interval: number
  until: string | null // 'YYYY-MM-DD'
}

const WEEKDAY_TOKENS = [RRule.MO, RRule.TU, RRule.WE, RRule.TH, RRule.FR]

function stripRrulePrefix(raw: string): string {
  return raw.replace(/^RRULE:/i, '').trim()
}

function isWeekdaySet(byweekday: unknown): boolean {
  if (!Array.isArray(byweekday) || byweekday.length !== 5) return false
  const nums = byweekday
    .map((w) => (typeof w === 'number' ? w : typeof w === 'object' && w && 'weekday' in w ? Number((w as { weekday: number }).weekday) : -1))
    .sort((a, b) => a - b)
  return nums.length === 5 && nums[0] === 0 && nums[1] === 1 && nums[2] === 2 && nums[3] === 3 && nums[4] === 4
}

/** Parse a standard RFC 5545 RRULE string into `{ unit, interval, until }`, or null for unsupported rules. */
export function parseRepeatConfig(rrule: string | null | undefined): ParsedRepeatConfig | null {
  if (!rrule) return null
  try {
    const parsed = RRule.parseString(stripRrulePrefix(rrule))
    if (parsed.freq === undefined) return null
    const rawInterval = typeof parsed.interval === 'number' ? parsed.interval : 1
    const interval = Math.max(1, Math.min(99, Number.isFinite(rawInterval) && rawInterval > 0 ? Math.floor(rawInterval) : 1))
    const until = parsed.until instanceof Date && isValid(parsed.until)
      ? `${parsed.until.getUTCFullYear()}-${pad2(parsed.until.getUTCMonth() + 1)}-${pad2(parsed.until.getUTCDate())}`
      : null

    if (parsed.freq === RRule.WEEKLY && isWeekdaySet(parsed.byweekday)) {
      return { unit: 'weekdays', interval: 1, until }
    }
    if (parsed.freq === RRule.DAILY) return { unit: 'daily', interval, until }
    if (parsed.freq === RRule.WEEKLY) return { unit: 'weekly', interval, until }
    if (parsed.freq === RRule.MONTHLY) return { unit: 'monthly', interval, until }
    return null
  } catch {
    return null
  }
}

/** Build an RFC 5545 RRULE string from `{ unit, interval, until }` using the clock time from `whenStr` (default 09:00). */
export function buildRepeatRrule(config: ParsedRepeatConfig, whenStr: string | null): string {
  const { time } = splitWhen(whenStr)
  const [hStr = '9', mStr = '0'] = (time || '09:00').split(':')
  const h = Math.max(0, Math.min(23, Number(hStr) || 0))
  const m = Math.max(0, Math.min(59, Number(mStr) || 0))
  const n = config.unit === 'weekdays'
    ? 1
    : Math.max(1, Math.min(99, Math.floor(config.interval) || 1))

  const freq = config.unit === 'daily'
    ? RRule.DAILY
    : config.unit === 'monthly'
      ? RRule.MONTHLY
      : RRule.WEEKLY

  const options: Partial<RRuleOptions> = { freq }
  if (config.unit === 'weekdays') {
    options.byweekday = WEEKDAY_TOKENS
  } else if (n > 1) {
    options.interval = n
  }
  options.byhour = [h]
  options.byminute = [m]
  if (config.until && /^\d{4}-\d{2}-\d{2}$/.test(config.until)) {
    const [uy, um, ud] = config.until.split('-').map(Number)
    options.until = new Date(Date.UTC(uy, um - 1, ud, 23, 59, 59))
  }
  return stripRrulePrefix(RRule.optionsToString(options))
}

/**
 * Sync `BYHOUR`/`BYMINUTE` in an existing RRULE whenever `whenStr` carries an explicit clock time (`YYYY-MM-DDTHH:MM`).
 * Preserves all other RRULE parts (`FREQ`, `INTERVAL`, `BYDAY`, `UNTIL`, `COUNT`, etc.).
 */
export function syncRruleTimeWithWhen(
  rrule: string | null | undefined,
  whenStr: string | null | undefined,
): string | null {
  if (!rrule) return null
  const { time } = splitWhen(whenStr)
  if (!time) return rrule
  const [hStr, mStr] = time.split(':')
  const h = Math.max(0, Math.min(23, Number(hStr) || 0))
  const m = Math.max(0, Math.min(59, Number(mStr) || 0))
  try {
    const parsed = RRule.parseString(stripRrulePrefix(rrule))
    return stripRrulePrefix(RRule.optionsToString({ ...parsed, byhour: [h], byminute: [m] }))
  } catch {
    return rrule
  }
}

/** Nearest upcoming whole hour in `HH:MM` (e.g. 01:14 -> `02:00`, 23:30 -> `00:00`). */
export function computeNextWholeHour(now: Date = new Date()): string {
  const nextHour = (now.getHours() + 1) % 24
  return `${String(nextHour).padStart(2, '0')}:00`
}

/**
 * Append (or replace) a standard `HH:MM` time token in the MiniCalendar quick-input query
 * and return the selection range covering `HH:MM` so typing immediately overrides the time.
 */
export function appendTimeToQuery(
  currentQuery: string,
  selectedWhen: string | null | undefined,
  todayStr: string,
  todayLabel: string,
  hhmm: string,
): { text: string; selectStart: number; selectEnd: number } {
  const trimmed = currentQuery.trim()
  if (trimmed) {
    const trailingClock = trimmed.match(/^(.*?)\s*\d{1,2}:\d{2}$/)
    const prefix = trailingClock ? trailingClock[1].trim() : trimmed
    const text = prefix ? `${prefix} ${hhmm}` : hhmm
    const start = text.length - hhmm.length
    return { text, selectStart: start, selectEnd: text.length }
  }

  const { date } = splitWhen(selectedWhen)
  let datePrefix = todayLabel
  if (date && date !== todayStr) {
    const parts = date.split('-')
    if (parts.length === 3) {
      datePrefix = `${Number(parts[1])}/${Number(parts[2])}`
    }
  }
  const text = `${datePrefix} ${hhmm}`
  const start = text.length - hhmm.length
  return { text, selectStart: start, selectEnd: text.length }
}
