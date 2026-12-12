import type * as React from 'react'
import type { RepeatPopoverProps } from '@/components/ui/mini-calendar'
import type { Matter } from '@/lib/matters-api'
import { buildTimeTriggerOptions, parseRepeatConfig, splitWhen } from './matter-triggers'
import type { mattersMessages } from './matters-text'

export type RepeatFreq = 'daily' | 'weekly' | 'monthly' | 'hourly'
export type ActivePopover = 'when' | 'deadline' | 'repeat-left' | 'repeat-right' | 'area' | null

export function isRoutineCompletedToday(m: Matter, today: string): boolean {
  if (!m.schedule) return false
  return m.schedule.last_done_date === today
}

export function hashTagIndex(tag: string): number {
  let h = 2166136261
  for (let i = 0; i < tag.length; i += 1) {
    h ^= tag.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0) % 6
}

export function tagPillStyle(tag: string): React.CSSProperties {
  const idx = hashTagIndex(tag)
  return {
    color: `var(--tag-${idx}-fg)`,
    backgroundColor: `var(--tag-${idx}-bg)`,
  }
}

export function tagOutlineStyle(tag: string): React.CSSProperties {
  const idx = hashTagIndex(tag)
  return {
    color: `var(--tag-${idx}-fg)`,
    borderColor: `var(--tag-${idx}-border)`,
  }
}

export function formatRefBasename(refUri: string): string {
  const cleaned = refUri.replace(/^whale:\/\/[^/]+\//, '')
  const parts = cleaned.split('/').filter(Boolean)
  return parts[parts.length - 1] || cleaned
}

export function getPendingDelivery(m: Matter): { summary: string; refs: string[] } | null {
  if (m.status !== 'active') return null
  if (m.delivery?.summary) {
    return { summary: m.delivery.summary, refs: m.delivery.refs ?? [] }
  }
  const stepHit = (m.checklist || []).find((c) => !c.done && c.delivery?.summary)
  if (stepHit?.delivery) {
    return { summary: stepHit.delivery.summary, refs: stepHit.delivery.refs ?? [] }
  }
  return null
}

export function autoResizeTextarea(el: HTMLTextAreaElement | null) {
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight}px`
}

export function focusAtEnd(el: HTMLInputElement | HTMLTextAreaElement | null) {
  if (!el) return
  el.focus()
  const len = el.value.length
  el.setSelectionRange(len, len)
}

export function isCursorOnFirstLine(el: HTMLTextAreaElement): boolean {
  const pos = el.selectionStart ?? 0
  return el.value.lastIndexOf('\n', pos - 1) === -1
}

export function isCursorOnLastLine(el: HTMLTextAreaElement): boolean {
  const pos = el.selectionEnd ?? el.value.length
  return el.value.indexOf('\n', pos) === -1
}

export function todayIsoDate(): string {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function parseRrule(rrule: string | null | undefined): { freq: RepeatFreq; time: string } {
  if (!rrule) return { freq: 'daily', time: '09:00' }
  const upper = rrule.toUpperCase()
  let freq: RepeatFreq = 'daily'
  if (upper.includes('FREQ=WEEKLY')) freq = 'weekly'
  else if (upper.includes('FREQ=MONTHLY')) freq = 'monthly'
  else if (upper.includes('FREQ=HOURLY')) freq = 'hourly'

  const byHour = upper.match(/BYHOUR=(\d{1,2})/)
  const byMin = upper.match(/BYMINUTE=(\d{1,2})/)
  const dtStart = upper.match(/DTSTART[^:]*:\d{8}T(\d{2})(\d{2})/)
  let time = ''
  if (byHour) {
    time = `${byHour[1].padStart(2, '0')}:${(byMin?.[1] || '0').padStart(2, '0')}`
  } else if (dtStart) {
    time = `${dtStart[1]}:${dtStart[2]}`
  }
  return { freq, time: time || '09:00' }
}

/**
 * Project an active recurring schedule into its next concrete local occurrence (`YYYY-MM-DD` or `YYYY-MM-DDTHH:MM`).
 * Returns null when the schedule is missing or paused.
 */
export function projectScheduleWhen(schedule: Matter['schedule'], today: string): string | null {
  if (!schedule || !schedule.active) return null
  if (schedule.next_run_at) {
    const dt = new Date(schedule.next_run_at)
    if (!Number.isNaN(dt.getTime())) {
      const y = dt.getFullYear()
      const mo = String(dt.getMonth() + 1).padStart(2, '0')
      const d = String(dt.getDate()).padStart(2, '0')
      const hh = String(dt.getHours()).padStart(2, '0')
      const mm = String(dt.getMinutes()).padStart(2, '0')
      return `${y}-${mo}-${d}T${hh}:${mm}`
    }
  }
  const { freq, time } = parseRrule(schedule.rrule)
  if (freq === 'daily' && time) return `${today}T${time}`
  if (freq === 'hourly') return today
  return null
}

export function formatRruleLabel(rrule: string | null | undefined, t: typeof mattersMessages.zh): string {
  if (!rrule) return ''
  const cfg = parseRepeatConfig(rrule)
  if (cfg) {
    let base = t.daily
    if (cfg.unit === 'weekdays') base = t.weekdaysRepeat
    else if (cfg.unit === 'daily') base = cfg.interval > 1 ? t.repeatEveryDays(String(cfg.interval)) : t.daily
    else if (cfg.unit === 'weekly') base = cfg.interval > 1 ? t.repeatEveryWeeks(String(cfg.interval)) : t.weekly
    else if (cfg.unit === 'monthly') base = cfg.interval > 1 ? t.repeatEveryMonths(String(cfg.interval)) : t.monthly
    if (cfg.until) {
      const parts = cfg.until.split('-')
      const shortUntil = parts.length === 3 ? `${Number(parts[1])}/${Number(parts[2])}` : cfg.until
      return `${base} · ${t.repeatUntilShort(shortUntil)}`
    }
    return base
  }
  const { freq } = parseRrule(rrule)
  if (freq === 'hourly') return t.hourly
  return t.repeatTag
}

export function buildRepeatLabels(t: typeof mattersMessages.zh): RepeatPopoverProps['labels'] {
  return {
    backTitle: t.repeatTag,
    weekdays: t.weekdaysRepeat,
    everyPrefix: t.repeatEveryPrefix,
    unitDay: t.repeatUnitDay,
    unitWeek: t.repeatUnitWeek,
    unitMonth: t.repeatUnitMonth,
    stopLabel: t.repeatStopLabel,
    stopNever: t.repeatStopNever,
    pause: t.pauseRoutine,
    resume: t.resumeRoutine,
    clear: t.clearRepeat,
  }
}

export function queryMiniCalendar(
  query: string,
  today: string,
  t: typeof mattersMessages.zh,
  dateOnlyMode: boolean,
): Array<{ id: string; label: string; hint?: string; value: string }> {
  const opts = buildTimeTriggerOptions(today, query, {
    today: t.whenToday,
    tomorrow: t.whenTomorrow,
    monthDay: t.monthDay,
    yearMonthDay: t.yearMonthDay,
  })
  const out: Array<{ id: string; label: string; hint?: string; value: string }> = []
  const seen = new Set<string>()
  for (const o of opts) {
    const val = dateOnlyMode ? (splitWhen(o.action.value).date ?? '') : o.action.value
    if (!val || seen.has(val)) continue
    seen.add(val)
    out.push({
      id: `${o.id}:${val}`,
      label: o.label,
      hint: dateOnlyMode ? val.slice(5) : o.hint,
      value: val,
    })
  }
  return out
}

export function buildCalendarLabels(t: typeof mattersMessages.zh) {
  return {
    today: t.whenToday,
    tomorrow: t.whenTomorrow,
    clear: t.whenClear,
    weekdays: t.weekdays.split(','),
    monthYear: (y: string, m: string) => t.monthYear(y, m),
    monthShort: t.upcomingMonthOnly,
    backToToday: t.backToToday,
    inputPlaceholder: t.whenInputPlaceholder,
  }
}

export function formatDateBadge(
  iso: string | null,
  today: string,
  t: typeof mattersMessages.zh,
): { text: string; tone: 'overdue' | 'today' | 'normal'; time: string | null } | null {
  const { date, time } = splitWhen(iso)
  if (!date) return null
  const suffix = time ? ` ${time}` : ''
  if (date === today) return { text: time || t.whenToday, tone: 'today', time }
  const d = new Date(`${date}T00:00:00`)
  const t0 = new Date(`${today}T00:00:00`)
  if (Number.isNaN(d.getTime())) return { text: `${date}${suffix}`, tone: 'normal', time }
  const diffDays = Math.round((d.getTime() - t0.getTime()) / 86400000)
  if (diffDays < 0) return { text: t.deadlineOverdue(String(Math.abs(diffDays))), tone: 'overdue', time }
  if (diffDays === 1) return { text: `${t.whenTomorrow}${suffix}`, tone: 'normal', time }
  return { text: `${t.monthDay(String(d.getMonth() + 1), String(d.getDate()))}${suffix}`, tone: 'normal', time }
}

export function formatDeadlineCountdown(
  iso: string | null,
  today: string,
  t: typeof mattersMessages.zh,
): { text: string; tone: 'overdue' | 'today' | 'normal' } | null {
  if (!iso) return null
  const d = new Date(`${iso}T00:00:00`)
  const t0 = new Date(`${today}T00:00:00`)
  if (Number.isNaN(d.getTime())) return null
  const diffDays = Math.round((d.getTime() - t0.getTime()) / 86400000)
  if (diffDays < 0) return { text: t.deadlineOverdue(String(Math.abs(diffDays))), tone: 'overdue' }
  if (diffDays === 0) return { text: t.deadlineToday, tone: 'today' }
  if (diffDays <= 30) return { text: t.deadlineDaysLeft(String(diffDays)), tone: 'normal' }
  return { text: t.monthDay(String(d.getMonth() + 1), String(d.getDate())), tone: 'normal' }
}

/** Things 3 style pie-ring progress indicator for Projects. */

export const TRASH_RETENTION_DAYS = 10

export function trashDaysRemaining(deletedAt: string, nowMs = Date.now()): number {
  const ts = Date.parse(deletedAt)
  if (Number.isNaN(ts)) return TRASH_RETENTION_DAYS
  const expiresAt = ts + TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000
  return Math.max(1, Math.ceil((expiresAt - nowMs) / (24 * 60 * 60 * 1000)))
}
