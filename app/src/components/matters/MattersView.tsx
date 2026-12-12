import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  Archive,
  Bell,
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  Flag,
  FolderKanban,
  Hash,
  ListTodo,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  Quote,
  RotateCcw,
  RotateCw,
  Target,
  Trash2,
  X,
} from 'lucide-react'
import whaleLogoMarkUrl from '@/assets/whale-logo-mark.png'
import { Button } from '@/components/ui/button'
import {
  MiniCalendarPopover,
  RepeatPopover,
  type RepeatPopoverProps,
  type RepeatPopoverValue,
} from '@/components/ui/mini-calendar'
import { PageShell } from '@/components/ui/page-shell'
import { AnchoredPopover, PopoverMenu, PopoverMenuItem } from '@/components/ui/popover-menu'
import { SectionHeader } from '@/components/ui/section-header'
import { ChromePill, TopSegmentedTabs } from '@/components/ui/view-top-bar'
import {
  createMatter,
  deleteMatter,
  fetchMatters,
  restoreMatter,
  updateMatter,
  type ChecklistItem,
  type Matter,
  type MatterProject,
  type MatterStatus,
  type MatterTab,
} from '@/lib/matters-api'
import { cn } from '@/lib/utils'
import { computeInsertedOrder } from './matter-drag'
import {
  appendTimeToQuery,
  buildRepeatRrule,
  buildTimeTriggerOptions,
  classifyScheduleBucket,
  combineWhen,
  computeNextWholeHour,
  detectInlineTrigger,
  detectNotesChecklistTrigger,
  parseRepeatConfig,
  splitWhen,
  stripTriggerToken,
  syncRruleTimeWithWhen,
  type InlineTriggerMatch,
  type TimeTriggerAction,
} from './matter-triggers'
import { mattersLocale, mattersMessages } from './matters-text'

export interface MattersViewProps {
  connected: boolean
  focusId?: string | null
  refreshTick?: number
  onOpenRef?: (ref: string) => void
  onBringToChat?: (id: string, title: string, customPrompt?: string) => void
  onToast?: (msg: string) => void
}

type RepeatFreq = 'daily' | 'weekly' | 'monthly' | 'hourly'
type ActivePopover = 'when' | 'deadline' | 'repeat-left' | 'repeat-right' | 'area' | null

function isRoutineCompletedToday(m: Matter, today: string): boolean {
  if (!m.schedule) return false
  return m.schedule.last_done_date === today
}

function hashTagIndex(tag: string): number {
  let h = 2166136261
  for (let i = 0; i < tag.length; i += 1) {
    h ^= tag.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0) % 6
}

function tagPillStyle(tag: string): React.CSSProperties {
  const idx = hashTagIndex(tag)
  return {
    color: `var(--tag-${idx}-fg)`,
    backgroundColor: `var(--tag-${idx}-bg)`,
  }
}

function tagOutlineStyle(tag: string): React.CSSProperties {
  const idx = hashTagIndex(tag)
  return {
    color: `var(--tag-${idx}-fg)`,
    borderColor: `var(--tag-${idx}-border)`,
  }
}

function formatRefBasename(refUri: string): string {
  const cleaned = refUri.replace(/^whale:\/\/[^/]+\//, '')
  const parts = cleaned.split('/').filter(Boolean)
  return parts[parts.length - 1] || cleaned
}

function getPendingDelivery(m: Matter): { summary: string; refs: string[] } | null {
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

function autoResizeTextarea(el: HTMLTextAreaElement | null) {
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight}px`
}

function focusAtEnd(el: HTMLInputElement | HTMLTextAreaElement | null) {
  if (!el) return
  el.focus()
  const len = el.value.length
  el.setSelectionRange(len, len)
}

function isCursorOnFirstLine(el: HTMLTextAreaElement): boolean {
  const pos = el.selectionStart ?? 0
  return el.value.lastIndexOf('\n', pos - 1) === -1
}

function isCursorOnLastLine(el: HTMLTextAreaElement): boolean {
  const pos = el.selectionEnd ?? el.value.length
  return el.value.indexOf('\n', pos) === -1
}

function todayIsoDate(): string {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function parseRrule(rrule: string | null | undefined): { freq: RepeatFreq; time: string } {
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
function projectScheduleWhen(schedule: Matter['schedule'], today: string): string | null {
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

function formatRruleLabel(rrule: string | null | undefined, t: typeof mattersMessages.zh): string {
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

function buildRepeatLabels(t: typeof mattersMessages.zh): RepeatPopoverProps['labels'] {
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

function queryMiniCalendar(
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

function buildCalendarLabels(t: typeof mattersMessages.zh) {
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

function formatDateBadge(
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

function formatDeadlineCountdown(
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
function ProjectProgressRing({
  ratio,
  status,
  size = 'sm',
  title,
}: {
  ratio: number
  status: MatterStatus
  size?: 'sm' | 'lg'
  title?: string
}) {
  const dim = size === 'lg' ? 'h-[22px] w-[22px]' : 'h-4 w-4'
  if (status === 'done') {
    return (
      <span
        title={title}
        className={cn(
          'inline-flex shrink-0 items-center justify-center rounded-full border border-[var(--status-success)] bg-[var(--status-success-soft)] text-[var(--status-success)]',
          dim,
        )}
      >
        <Check className={size === 'lg' ? 'h-3.5 w-3.5 stroke-[2.6]' : 'h-2.5 w-2.5 stroke-[2.6]'} />
      </span>
    )
  }
  const clamped = Math.max(0, Math.min(1, ratio))
  const pieR = 4.6
  const angle = clamped * 2 * Math.PI
  const endX = 8 + pieR * Math.sin(angle)
  const endY = 8 - pieR * Math.cos(angle)
  const largeArc = clamped > 0.5 ? 1 : 0
  const toneClass = status === 'someday' ? 'text-[var(--text-muted)]' : 'text-[var(--accent-primary)]'

  return (
    <span title={title} className={cn('inline-flex shrink-0 items-center justify-center', dim)}>
      <svg viewBox="0 0 16 16" className="h-full w-full" aria-hidden="true">
        <circle
          cx="8"
          cy="8"
          r="6.6"
          fill="none"
          stroke="currentColor"
          strokeWidth={size === 'lg' ? '1.4' : '1.5'}
          className={toneClass}
          strokeOpacity="0.85"
        />
        {clamped > 0 && clamped < 1 && (
          <path
            d={`M 8 8 L 8 ${8 - pieR} A ${pieR} ${pieR} 0 ${largeArc} 1 ${endX.toFixed(2)} ${endY.toFixed(2)} Z`}
            fill="currentColor"
            className={toneClass}
          />
        )}
        {clamped >= 1 && (
          <circle cx="8" cy="8" r={pieR} fill="currentColor" className={toneClass} />
        )}
      </svg>
    </span>
  )
}

function SectionHeading({ title }: { title: string }) {
  return (
    <div className="mb-2 border-b border-[var(--border-subtle)] pb-1.5 text-[13px] font-semibold text-[var(--accent-primary)]">
      {title}
    </div>
  )
}

function MatterCheckbox({
  checked,
  variant = 'default',
  onToggle,
  title,
}: {
  checked: boolean
  variant?: 'default' | 'canceled' | 'someday'
  onToggle: () => void
  title: string
}) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation()
        onToggle()
      }}
      title={title}
      aria-label={title}
      className={cn(
        'flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors cursor-pointer',
        variant === 'canceled'
          ? 'border-[var(--accent-primary)]/70 bg-[var(--accent-primary)]/75 text-white'
          : checked
            ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-white'
            : variant === 'someday'
              ? 'border-dashed border-[var(--border-strong)] bg-transparent hover:border-[var(--accent-primary)]'
              : 'border-[var(--border-strong)] bg-transparent hover:border-[var(--accent-primary)]',
      )}
    >
      {variant === 'canceled' ? (
        <X className="h-2.5 w-2.5 stroke-[2.6]" />
      ) : checked ? (
        <Check className="h-2.5 w-2.5 stroke-[2.6]" />
      ) : null}
    </button>
  )
}

/** Compact popover for picking or creating Area tags (opened by toolbar `#` button). */
function AreaPickerPopover({
  selectedAreas,
  availableAreas,
  t,
  onToggleArea,
}: {
  selectedAreas: string[]
  availableAreas: string[]
  t: typeof mattersMessages.zh
  onToggleArea: (area: string) => void
}) {
  const [query, setQuery] = useState('')
  const trimmed = query.trim()
  const filtered = availableAreas.filter((a) => !trimmed || a.toLowerCase().includes(trimmed.toLowerCase()))
  const exactExists = trimmed.length > 0 && availableAreas.some((a) => a.toLowerCase() === trimmed.toLowerCase())

  return (
    <PopoverMenu className="w-[210px] p-2" onClick={(e) => e.stopPropagation()}>
      <div className="mb-1.5 flex items-center gap-1.5 border-b border-[var(--border-subtle)]/70 px-1.5 pb-1.5 pt-0.5">
        <Hash className="h-3.5 w-3.5 shrink-0 text-[var(--status-success)]" />
        <input
          autoFocus
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              if (trimmed) {
                const match = availableAreas.find((a) => a.toLowerCase() === trimmed.toLowerCase())
                onToggleArea(match ?? trimmed)
                setQuery('')
              } else if (filtered.length > 0) {
                onToggleArea(filtered[0])
              }
            }
          }}
          placeholder={t.areaSearchPlaceholder}
          className="w-full bg-transparent text-[12.5px] font-medium text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
        />
      </div>
      <div className="max-h-[168px] space-y-0.5 overflow-y-auto scroll-none">
        {filtered.map((a) => {
          const active = selectedAreas.includes(a)
          return (
            <PopoverMenuItem
              key={a}
              onClick={() => onToggleArea(a)}
              className="justify-between"
            >
              <span className="truncate">{a}</span>
              {active && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--status-success)]" />}
            </PopoverMenuItem>
          )
        })}
        {trimmed && !exactExists && (
          <PopoverMenuItem
            onClick={() => {
              onToggleArea(trimmed)
              setQuery('')
            }}
            className="text-[var(--status-success)] hover:bg-[var(--status-success-soft)]"
          >
            <Plus className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{t.areaCreate(trimmed)}</span>
          </PopoverMenuItem>
        )}
      </div>
    </PopoverMenu>
  )
}

/**
 * Title input with inline `#` (Area) and `@` (Time/Schedule) keyboard triggers.
 * Visual anti-false-trigger feedback: when armed, the matched `#...` or `@...` token
 * visibly highlights inline via a mirror layer + live status header on the candidate menu.
 */
function InlineTriggerTitleInput({
  value,
  placeholder,
  autoFocus,
  allowTimeTrigger = true,
  externalRef,
  today,
  availableAreas,
  selectedAreas,
  t,
  onChange,
  onAddArea,
  onTimeAction,
  onEnterWithoutTrigger,
  onMoveToNotes,
  onCmdEnter,
}: {
  value: string
  placeholder?: string
  autoFocus?: boolean
  allowTimeTrigger?: boolean
  externalRef?: React.RefObject<HTMLInputElement | null>
  today: string
  availableAreas: string[]
  selectedAreas: string[]
  t: typeof mattersMessages.zh
  onChange: (next: string) => void
  onAddArea: (area: string) => void
  onTimeAction?: (action: TimeTriggerAction) => void
  onEnterWithoutTrigger?: () => void
  onMoveToNotes?: () => void
  onCmdEnter?: () => void
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const internalRef = useRef<HTMLInputElement>(null)
  const inputRef = externalRef ?? internalRef
  const [trigger, setTrigger] = useState<InlineTriggerMatch | null>(null)
  const [dismissedStart, setDismissedStart] = useState<number | null>(null)
  const [activeIdx, setActiveIdx] = useState(0)

  useEffect(() => {
    if (!trigger) return
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current?.contains(e.target as Node)) return
      setDismissedStart(trigger.start)
      setTrigger(null)
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [trigger])

  const syncTrigger = useCallback(
    (nextVal: string, cursor: number) => {
      const m = detectInlineTrigger(nextVal, cursor)
      if (!m || (!allowTimeTrigger && m.kind === 'time')) {
        setTrigger(null)
        setDismissedStart(null)
        return
      }
      if (dismissedStart === m.start) return
      setTrigger(m)
      setActiveIdx(0)
    },
    [allowTimeTrigger, dismissedStart],
  )

  const areaCandidates = useMemo(() => {
    if (!trigger || trigger.kind !== 'area') return []
    const q = trigger.query.trim()
    const matches = q
      ? availableAreas.filter((a) => a.toLowerCase().includes(q.toLowerCase()))
      : availableAreas.slice(0, 5)
    const exact = q.length > 0 && availableAreas.some((a) => a.toLowerCase() === q.toLowerCase())
    const list: Array<{ key: string; label: string; value: string; isCreate?: boolean; selected?: boolean }> = matches.map((a) => ({
      key: `a:${a}`,
      label: a,
      value: a,
      selected: selectedAreas.includes(a),
    }))
    if (q && !exact) {
      list.unshift({ key: `create:${q}`, label: t.areaCreate(q), value: q, isCreate: true })
    }
    return list
  }, [availableAreas, selectedAreas, t, trigger])

  const timeCandidates = useMemo(() => {
    if (!trigger || trigger.kind !== 'time') return []
    return buildTimeTriggerOptions(today, trigger.query, {
      today: t.whenToday,
      tomorrow: t.whenTomorrow,
      monthDay: t.monthDay,
      yearMonthDay: t.yearMonthDay,
    })
  }, [t, today, trigger])

  const candidateCount = trigger?.kind === 'area' ? areaCandidates.length : timeCandidates.length

  const confirmArea = useCallback(
    (area: string) => {
      if (!trigger) return
      const { nextText, nextCursor } = stripTriggerToken(value, trigger)
      onChange(nextText)
      onAddArea(area)
      setTrigger(null)
      setDismissedStart(null)
      requestAnimationFrame(() => {
        inputRef.current?.focus()
        inputRef.current?.setSelectionRange(nextCursor, nextCursor)
      })
    },
    [onAddArea, onChange, trigger, value],
  )

  const confirmTime = useCallback(
    (action: TimeTriggerAction) => {
      if (!trigger) return
      const { nextText, nextCursor } = stripTriggerToken(value, trigger)
      onChange(nextText)
      onTimeAction?.(action)
      setTrigger(null)
      setDismissedStart(null)
      requestAnimationFrame(() => {
        inputRef.current?.focus()
        inputRef.current?.setSelectionRange(nextCursor, nextCursor)
      })
    },
    [onChange, onTimeAction, trigger, value],
  )

  const isArmed = Boolean(trigger && (trigger.kind === 'area' || candidateCount > 0))

  return (
    <div ref={wrapRef} className="relative w-full">
      {/* Mirror underlay: visually highlights the armed `#xxx` or `@xxx` token in place */}
      {isArmed && trigger && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 overflow-hidden whitespace-pre text-[14.5px] font-medium text-transparent"
        >
          <span>{value.slice(0, trigger.start)}</span>
          <span
            className={cn(
              'rounded-[4px] px-0.5 -mx-0.5',
              trigger.kind === 'area'
                ? 'bg-[var(--status-success-soft)] ring-1 ring-[var(--status-success)]/35'
                : 'bg-[var(--accent-primary-soft)] ring-1 ring-[var(--accent-primary)]/35',
            )}
          >
            {value.slice(trigger.start, trigger.end)}
          </span>
          <span>{value.slice(trigger.end)}</span>
        </div>
      )}

      <input
        ref={inputRef}
        autoFocus={autoFocus}
        type="text"
        value={value}
        onChange={(e) => {
          const next = e.target.value
          onChange(next)
          syncTrigger(next, e.target.selectionStart ?? next.length)
        }}
        onClick={(e) => {
          const el = e.currentTarget
          syncTrigger(el.value, el.selectionStart ?? el.value.length)
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && onCmdEnter) {
            e.preventDefault()
            onCmdEnter()
            return
          }
          if (isArmed && trigger) {
            if (e.key === 'ArrowDown' && candidateCount > 0) {
              e.preventDefault()
              setActiveIdx((i) => (i + 1) % candidateCount)
              return
            }
            if (e.key === 'ArrowUp' && candidateCount > 0) {
              e.preventDefault()
              setActiveIdx((i) => (i - 1 + candidateCount) % candidateCount)
              return
            }
            if ((e.key === 'Enter' || e.key === 'Tab') && candidateCount > 0) {
              e.preventDefault()
              const safeIdx = Math.min(activeIdx, candidateCount - 1)
              if (trigger.kind === 'area') {
                const pick = areaCandidates[safeIdx]
                if (pick) confirmArea(pick.value)
              } else {
                const pick = timeCandidates[safeIdx]
                if (pick) confirmTime(pick.action)
              }
              return
            }
            if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              setDismissedStart(trigger.start)
              setTrigger(null)
              return
            }
          }
          if (e.key === 'Enter' && e.shiftKey && onMoveToNotes) {
            e.preventDefault()
            onMoveToNotes()
            return
          }
          if ((e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)) && onMoveToNotes) {
            e.preventDefault()
            onMoveToNotes()
            return
          }
          if (e.key === 'Enter' && !e.shiftKey && onEnterWithoutTrigger) {
            e.preventDefault()
            onEnterWithoutTrigger()
          }
        }}
        placeholder={placeholder}
        className="relative z-10 w-full bg-transparent text-[14.5px] font-medium text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
      />

      {isArmed && trigger && (
        <AnchoredPopover align="left" sideOffset={4}>
          <PopoverMenu
            className="w-[224px]"
            onMouseDown={(e) => e.preventDefault()}
          >
            <div className="max-h-[196px] space-y-0.5 overflow-y-auto scroll-none">
              {trigger.kind === 'area' ? (
                areaCandidates.length > 0 ? (
                  areaCandidates.map((item, idx) => (
                    <PopoverMenuItem
                      key={item.key}
                      active={idx === activeIdx}
                      onMouseEnter={() => setActiveIdx(idx)}
                      onClick={() => confirmArea(item.value)}
                      className="justify-between"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        {item.isCreate ? (
                          <Plus className={cn('h-3.5 w-3.5 shrink-0', idx === activeIdx ? 'text-white' : 'text-[var(--status-success)]')} />
                        ) : (
                          <Hash className={cn('h-3.5 w-3.5 shrink-0', idx === activeIdx ? 'text-white' : 'text-[var(--status-success)]')} />
                        )}
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.selected && <Check className={cn('h-3.5 w-3.5 shrink-0', idx === activeIdx ? 'text-white' : 'text-[var(--status-success)]')} />}
                    </PopoverMenuItem>
                  ))
                ) : (
                  <div className="px-2 py-1.5 text-[12px] text-[var(--text-muted)]">{t.areaEmptyHint}</div>
                )
              ) : (
                timeCandidates.map((item, idx) => (
                  <PopoverMenuItem
                    key={item.id}
                    active={idx === activeIdx}
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => confirmTime(item.action)}
                    className="justify-between"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Calendar className={cn('h-3.5 w-3.5 shrink-0', idx === activeIdx ? 'text-white' : 'text-[var(--accent-primary)]')} />
                      <span className="truncate">{item.label}</span>
                    </span>
                    {item.hint && (
                      <span
                        className={cn(
                          'shrink-0 text-[11.5px] tabular-nums',
                          idx === activeIdx ? 'text-white/85' : 'text-[var(--text-muted)]',
                        )}
                      >
                        {item.hint}
                      </span>
                    )}
                  </PopoverMenuItem>
                ))
              )}
            </div>
          </PopoverMenu>
        </AnchoredPopover>
      )}
    </div>
  )
}

function NewDraftCard({
  kind,
  today,
  area,
  availableAreas,
  t,
  onCancel,
  onCreate,
}: {
  kind: 'matter' | 'project'
  today: string
  area: string | null
  availableAreas: string[]
  t: typeof mattersMessages.zh
  onCancel: () => void
  onCreate: (payload: {
    kind: 'matter' | 'project'
    title: string
    notes?: string
    status?: 'active' | 'someday'
    when?: string | null
    deadline?: string | null
    rrule?: string | null
    active?: boolean
    checklist?: ChecklistItem[]
    areas?: string[]
  }) => Promise<void>
}) {
  const [title, setTitle] = useState('')
  const [notes, setNotes] = useState('')
  const [when, setWhen] = useState<string | null>(null)
  const [deadline, setDeadline] = useState<string | null>(null)
  const [status, setStatus] = useState<'active' | 'someday'>('active')
  const [rrule, setRrule] = useState<string | null>(null)
  const [areas, setAreas] = useState<string[]>(area ? [area] : [])
  const [checklist, setChecklist] = useState<ChecklistItem[]>([])
  const [showChecklist, setShowChecklist] = useState(false)
  const [newStep, setNewStep] = useState('')
  const [popover, setPopover] = useState<ActivePopover>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLInputElement>(null)
  const newStepRef = useRef<HTMLInputElement>(null)
  const notesRef = useRef<HTMLTextAreaElement>(null)
  const draftRef = useRef({ title, notes, when, deadline, status, rrule, areas, checklist })
  draftRef.current = { title, notes, when, deadline, status, rrule, areas, checklist }

  const toggleArea = useCallback((a: string) => {
    setAreas((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]))
  }, [])

  const addArea = useCallback((a: string) => {
    setAreas((prev) => (prev.includes(a) ? prev : [...prev, a]))
  }, [])

  const applyTimeAction = useCallback((action: TimeTriggerAction) => {
    setStatus('active')
    setWhen(action.value)
    setRrule((prev) => syncRruleTimeWithWhen(prev, action.value))
  }, [])

  const handleWhenSelect = useCallback(
    (val: string) => {
      setPopover(null)
      setStatus('active')
      const nextWhen = !val
        ? null
        : val.includes('T')
          ? val
          : combineWhen(val, splitWhen(when).time)
      setWhen(nextWhen)
      if (nextWhen) {
        setRrule((prev) => syncRruleTimeWithWhen(prev, nextWhen))
      }
    },
    [when],
  )

  const handleRepeatChange = useCallback(
    (nextCfg: RepeatPopoverValue | null) => {
      if (!nextCfg) {
        setRrule(null)
        return
      }
      const effectiveWhen = when ?? today
      if (!when) setWhen(today)
      setStatus('active')
      setRrule(buildRepeatRrule(nextCfg, effectiveWhen))
    },
    [today, when],
  )

  const commit = useCallback(async () => {
    const d = draftRef.current
    const trimmed = d.title.trim()
    const pendingStep = newStepRef.current?.value.trim()
    const finalChecklist = pendingStep
      ? [...d.checklist, { id: `chk_${Date.now().toString(36)}`, title: pendingStep, done: false }]
      : d.checklist
    if (trimmed) {
      await onCreate({
        kind,
        title: trimmed,
        notes: d.notes.trim() || undefined,
        ...(kind === 'matter'
          ? {
              status: d.status,
              when: d.when,
              deadline: d.deadline,
              ...(d.rrule ? { rrule: d.rrule, active: true } : {}),
            }
          : {}),
        ...(finalChecklist.length > 0 ? { checklist: finalChecklist } : {}),
        ...(d.areas.length > 0 ? { areas: d.areas } : {}),
      })
    }
    onCancel()
  }, [kind, onCancel, onCreate])

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (!target || cardRef.current?.contains(target)) return
      if (target.closest('[data-card-popover]') || target.closest('[data-popover-menu]')) return
      void commit()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        if (popover) setPopover(null)
        else onCancel()
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [commit, onCancel, popover])

  useLayoutEffect(() => {
    autoResizeTextarea(notesRef.current)
  }, [notes])

  const whenBadge = formatDateBadge(when, today, t)
  const deadlineBadge = formatDeadlineCountdown(deadline, today, t)
  const cadenceLabel = rrule ? formatRruleLabel(rrule, t) : ''

  return (
    <div
      ref={cardRef}
      onMouseDown={(e) => {
        if (popover && !(e.target as HTMLElement | null)?.closest('[data-card-popover]')) {
          setPopover(null)
        }
      }}
      className="relative my-3 rounded-[12px] bg-[var(--focus-card-bg)] px-5 py-4 shadow-[var(--focus-card-shadow)] animate-fade-up"
    >
      <div className="flex items-start gap-3">
        {kind === 'project' ? (
          <div className="mt-0.5"><ProjectProgressRing ratio={0} status="active" /></div>
        ) : (
          <span className="mt-0.5 flex h-4 w-4 shrink-0 rounded-[4px] border border-[var(--border-strong)]" />
        )}
        <div className="min-w-0 flex-1">
          <InlineTriggerTitleInput
            autoFocus
            externalRef={titleRef}
            value={title}
            placeholder={kind === 'project' ? t.newProjectPlaceholder : t.newMatterPlaceholder}
            allowTimeTrigger={kind === 'matter'}
            today={today}
            availableAreas={availableAreas}
            selectedAreas={areas}
            t={t}
            onChange={setTitle}
            onAddArea={addArea}
            onTimeAction={applyTimeAction}
            onEnterWithoutTrigger={() => void commit()}
            onMoveToNotes={() => focusAtEnd(notesRef.current)}
            onCmdEnter={() => void commit()}
          />
          <textarea
            ref={notesRef}
            value={notes}
            onChange={(e) => {
              const val = e.target.value
              const hit = detectNotesChecklistTrigger(val, e.target.selectionStart ?? val.length)
              if (hit) {
                setNotes(hit.nextNotes)
                setShowChecklist(true)
                requestAnimationFrame(() => focusAtEnd(newStepRef.current))
                return
              }
              setNotes(val)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault()
                void commit()
                return
              }
              if (e.key === 'ArrowUp' && isCursorOnFirstLine(e.currentTarget)) {
                e.preventDefault()
                focusAtEnd(titleRef.current)
                return
              }
              if (e.key === 'ArrowDown' && showChecklist && isCursorOnLastLine(e.currentTarget)) {
                e.preventDefault()
                focusAtEnd(newStepRef.current)
              }
            }}
            placeholder={kind === 'project' ? t.projectNotesPlaceholder : t.notesPlaceholder}
            rows={1}
            className="mt-1.5 w-full resize-none overflow-hidden bg-transparent text-[13px] leading-relaxed text-[var(--text-secondary)] placeholder:text-[var(--text-muted)] outline-none"
          />

          {showChecklist && (
            <div className="mt-2.5 border-t border-[var(--border-subtle)]/70 pt-2.5 space-y-1">
              {checklist.map((step) => (
                <div key={step.id} className="group/step flex items-center gap-2.5 py-0.5 text-[13px]">
                  <span
                    className={cn(
                      'flex shrink-0 border',
                      kind === 'project'
                        ? 'h-4 w-4 rounded-[4px] border-[var(--border-strong)]'
                        : 'h-3.5 w-3.5 rounded-full border-[var(--accent-primary)]/70',
                    )}
                  />
                  <span className="min-w-0 flex-1 truncate text-[var(--text-primary)]">{step.title}</span>
                  <button
                    type="button"
                    onClick={() => setChecklist((prev) => prev.filter((c) => c.id !== step.id))}
                    className="opacity-0 text-[var(--text-muted)] transition-opacity hover:text-[var(--status-danger)] group-hover/step:opacity-100 cursor-pointer"
                    aria-label={t.delete}
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))}
              <div className="flex items-center gap-2.5 rounded-[6px] -mx-1.5 px-1.5 py-1 transition-colors focus-within:bg-[var(--bg-surface-hover)]/65 focus-within:ring-1 focus-within:ring-[var(--border-subtle)]">
                <span
                  className={cn(
                    'flex shrink-0 border',
                    kind === 'project'
                      ? 'h-4 w-4 rounded-[4px] border-[var(--border-strong)]/70'
                      : 'h-3.5 w-3.5 rounded-full border-[var(--accent-primary)]/60',
                  )}
                />
                <input
                  ref={newStepRef}
                  type="text"
                  value={newStep}
                  onChange={(e) => setNewStep(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.preventDefault()
                      void commit()
                      return
                    }
                    if (e.key === 'ArrowUp') {
                      e.preventDefault()
                      focusAtEnd(notesRef.current)
                      return
                    }
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      if (newStep.trim()) {
                        setChecklist((prev) => [
                          ...prev,
                          { id: `chk_${Date.now().toString(36)}`, title: newStep.trim(), done: false },
                        ])
                        setNewStep('')
                      } else {
                        if (checklist.length === 0) setShowChecklist(false)
                        focusAtEnd(notesRef.current)
                      }
                      return
                    }
                    if (e.key === 'Backspace' && !newStep) {
                      e.preventDefault()
                      if (checklist.length === 0) {
                        setShowChecklist(false)
                        focusAtEnd(notesRef.current)
                      } else {
                        const last = checklist[checklist.length - 1]
                        setChecklist((prev) => prev.slice(0, -1))
                        setNewStep(last.title)
                      }
                    }
                  }}
                  placeholder={kind === 'project' ? t.projectMattersPlaceholder : t.checklistPlaceholder}
                  className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
                />
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="mt-4 flex items-center justify-between gap-2 pl-7">
        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          {areas.map((a) => (
            <span
              key={a}
              style={tagPillStyle(a)}
              className="inline-flex items-center gap-1 rounded-full pl-2.5 pr-1.5 py-0.5 text-[11.5px] font-medium"
            >
              <span>{a}</span>
              <button
                type="button"
                onClick={() => toggleArea(a)}
                aria-label={t.whenClear}
                className="rounded-full p-0.5 opacity-70 transition-colors hover:bg-black/15 hover:opacity-100 dark:hover:bg-white/15 cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
          {kind === 'matter' && status === 'someday' && (
            <span className="inline-flex items-center gap-1 rounded-[6px] bg-[var(--bg-pill)] pl-2 pr-1 py-0.5 text-[var(--text-secondary)]">
              <Archive className="h-3 w-3" />
              <span>{t.whenSomeday}</span>
              <button
                type="button"
                onClick={() => setStatus('active')}
                aria-label={t.whenClear}
                className="rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          )}
          {kind === 'matter' && cadenceLabel && popover !== 'repeat-right' && (
            <div data-card-popover="true" className="relative">
              <div className="inline-flex items-center gap-1 rounded-[6px] bg-[var(--bg-pill)] pl-2 pr-1 py-0.5 font-medium text-[var(--accent-primary)]">
                <button
                  type="button"
                  onClick={() => setPopover((p) => (p === 'repeat-left' ? null : 'repeat-left'))}
                  className="inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RotateCw className="h-3 w-3" />
                  <span>{cadenceLabel}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRrule(null)
                    if (popover === 'repeat-left') setPopover(null)
                  }}
                  aria-label={t.clearRepeat}
                  className="rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
              {popover === 'repeat-left' && (
                <AnchoredPopover align="left">
                  <RepeatPopover
                    value={parseRepeatConfig(rrule)}
                    todayStr={today}
                    calendarLabels={buildCalendarLabels(t)}
                    labels={buildRepeatLabels(t)}
                    onChange={handleRepeatChange}
                    onClose={() => setPopover(null)}
                  />
                </AnchoredPopover>
              )}
            </div>
          )}
          {kind === 'matter' && whenBadge && (
            <span className="inline-flex items-center gap-1 rounded-[6px] bg-[var(--bg-pill)] pl-2 pr-1 py-0.5 font-medium text-[var(--accent-primary)]">
              <Calendar className="h-3 w-3" />
              <span>{whenBadge.text}</span>
              <button
                type="button"
                onClick={() => setWhen(null)}
                aria-label={t.whenClear}
                className="rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          )}
          {kind === 'matter' && deadlineBadge && (
            <span className="inline-flex items-center gap-1 rounded-[6px] bg-[var(--bg-pill)] pl-2 pr-1 py-0.5 text-[var(--status-warning)]">
              <Flag className="h-3 w-3" />
              <span>{deadlineBadge.text}</span>
              <button
                type="button"
                onClick={() => setDeadline(null)}
                aria-label={t.whenClear}
                className="rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          )}
        </div>

        <div data-card-popover="true" className="flex items-center gap-1">
          <div className="relative">
            <button
              type="button"
              onClick={() => setPopover((p) => (p === 'area' ? null : 'area'))}
              title={t.areaAdd}
              className={cn(
                'flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer',
                popover === 'area' && 'text-[var(--status-success)]',
              )}
            >
              <Hash className="h-4 w-4" />
            </button>
            {popover === 'area' && (
              <AnchoredPopover align="right">
                <AreaPickerPopover
                  selectedAreas={areas}
                  availableAreas={availableAreas}
                  t={t}
                  onToggleArea={toggleArea}
                />
              </AnchoredPopover>
            )}
          </div>

          {kind === 'matter' && (
            <>
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setPopover((p) => (p === 'when' ? null : 'when'))}
                  title={t.whenLabel}
                  className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <Calendar className="h-4 w-4" />
                </button>
                {popover === 'when' && (
                  <AnchoredPopover align="right">
                    <MiniCalendarPopover
                      value={when ?? ''}
                      todayStr={today}
                      labels={buildCalendarLabels(t)}
                      onQuery={(q) => queryMiniCalendar(q, today, t, false)}
                      onAppendTime={(q) => appendTimeToQuery(q, when, today, t.whenToday, computeNextWholeHour())}
                      appendTimeTitle={t.appendTimeLabel}
                      onSelect={handleWhenSelect}
                    />
                  </AnchoredPopover>
                )}
              </div>
              {(!rrule || popover === 'repeat-right') && (
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => {
                      if (popover === 'repeat-right') {
                        setPopover(null)
                        return
                      }
                      if (!rrule) {
                        handleRepeatChange({ unit: 'daily', interval: 1, until: null })
                      }
                      setPopover('repeat-right')
                    }}
                    title={t.repeatTag}
                    className={cn(
                      'flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer',
                      popover === 'repeat-right' && 'text-[var(--accent-primary)]',
                    )}
                  >
                    <RotateCw className="h-4 w-4" />
                  </button>
                  {popover === 'repeat-right' && (
                    <AnchoredPopover align="right">
                      <RepeatPopover
                        value={parseRepeatConfig(rrule)}
                        todayStr={today}
                        calendarLabels={buildCalendarLabels(t)}
                        labels={buildRepeatLabels(t)}
                        onChange={handleRepeatChange}
                        onClose={() => setPopover(null)}
                      />
                    </AnchoredPopover>
                  )}
                </div>
              )}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setPopover((p) => (p === 'deadline' ? null : 'deadline'))}
                  title={t.deadlineLabel}
                  className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <Flag className="h-4 w-4" />
                </button>
                {popover === 'deadline' && (
                  <AnchoredPopover align="right">
                    <MiniCalendarPopover
                      value={deadline ?? ''}
                      todayStr={today}
                      labels={buildCalendarLabels(t)}
                      onQuery={(q) => queryMiniCalendar(q, today, t, true)}
                      onSelect={(val) => {
                        setPopover(null)
                        setDeadline(val ? splitWhen(val).date : null)
                      }}
                    />
                  </AnchoredPopover>
                )}
              </div>
            </>
          )}
          <button
            type="button"
            onClick={() => {
              setPopover(null)
              setShowChecklist((v) => !v)
              requestAnimationFrame(() => newStepRef.current?.focus())
            }}
            title={kind === 'project' ? t.newMatter : t.checklistToggle}
            className={cn(
              'flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer',
              showChecklist && 'text-[var(--accent-primary)]',
            )}
          >
            <ListTodo className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  )
}

function MatterEditorCard({
  matter,
  availableAreas,
  today,
  t,
  onClose,
  onSave,
  onToggleStatus,
  onToggleScheduleActive,
  onOpenRef,
}: {
  matter: Matter
  availableAreas: string[]
  today: string
  t: typeof mattersMessages.zh
  onClose: () => void
  onSave: (patch: Parameters<typeof updateMatter>[0]) => Promise<void>
  onToggleStatus: (m: Matter) => Promise<void>
  onToggleScheduleActive: (m: Matter, next: boolean) => Promise<void>
  onOpenRef?: (ref: string) => void
}) {
  const [title, setTitle] = useState(matter.title)
  const [notes, setNotes] = useState(matter.notes)
  const [when, setWhen] = useState<string | null>(matter.when ?? projectScheduleWhen(matter.schedule, today))
  const [deadline, setDeadline] = useState<string | null>(matter.deadline)
  const [areas, setAreas] = useState<string[]>(matter.areas ?? [])
  const [checklist, setChecklist] = useState<ChecklistItem[]>(matter.checklist ?? [])
  const [showChecklist, setShowChecklist] = useState((matter.checklist?.length ?? 0) > 0)
  const [newStep, setNewStep] = useState('')
  const [draftRrule, setDraftRrule] = useState<string | null>(matter.schedule?.rrule ?? null)
  const [activePopover, setActivePopover] = useState<ActivePopover>(null)

  const isRoutine = Boolean(draftRrule)
  const cardRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLInputElement>(null)
  const newStepRef = useRef<HTMLInputElement>(null)
  const notesRef = useRef<HTMLTextAreaElement>(null)
  const dirtyRef = useRef(false)
  const draftRef = useRef({ title, notes, when, deadline, areas, checklist, draftRrule })
  draftRef.current = { title, notes, when, deadline, areas, checklist, draftRrule }

  const toggleArea = useCallback((a: string) => {
    dirtyRef.current = true
    setAreas((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]))
  }, [])

  const addArea = useCallback((a: string) => {
    dirtyRef.current = true
    setAreas((prev) => (prev.includes(a) ? prev : [...prev, a]))
  }, [])

  const applyTimeAction = useCallback(
    (action: TimeTriggerAction) => {
      dirtyRef.current = true
      setWhen(action.value)
      setDraftRrule((prev) => syncRruleTimeWithWhen(prev, action.value))
    },
    [],
  )

  const handleWhenSelect = useCallback(
    (val: string) => {
      setActivePopover(null)
      dirtyRef.current = true
      const nextWhen = !val
        ? null
        : val.includes('T')
          ? val
          : combineWhen(val, splitWhen(when).time)
      setWhen(nextWhen)
      if (nextWhen) {
        setDraftRrule((prev) => syncRruleTimeWithWhen(prev, nextWhen))
      }
    },
    [when],
  )

  const handleRepeatChange = useCallback(
    (nextCfg: RepeatPopoverValue | null) => {
      dirtyRef.current = true
      if (!nextCfg) {
        setDraftRrule(null)
        return
      }
      const effectiveWhen = when ?? today
      if (!when) setWhen(today)
      setDraftRrule(buildRepeatRrule(nextCfg, effectiveWhen))
    },
    [today, when],
  )

  const flushAndClose = useCallback(() => {
    const d = draftRef.current
    const trimmedTitle = d.title.trim()
    const areasChanged =
      d.areas.length !== (matter.areas?.length ?? 0)
      || d.areas.some((a, idx) => a !== (matter.areas ?? [])[idx])
    const rruleChanged = d.draftRrule !== (matter.schedule?.rrule ?? null)
    const changed = dirtyRef.current
      || trimmedTitle !== matter.title
      || d.notes.trim() !== matter.notes
      || d.when !== (matter.when ?? projectScheduleWhen(matter.schedule, today))
      || d.deadline !== matter.deadline
      || areasChanged
      || rruleChanged

    // Close immediately (0ms) and rely on optimistic handleSave so UI never stalls
    onClose()
    if (changed && trimmedTitle) {
      void onSave({
        id: matter.id,
        title: trimmedTitle,
        notes: d.notes.trim(),
        when: d.when,
        deadline: d.deadline,
        areas: d.areas,
        checklist: d.checklist,
        ...(rruleChanged
          ? d.draftRrule
            ? { rrule: d.draftRrule, active: matter.schedule?.active ?? true }
            : { rrule: null }
          : {}),
      })
    }
  }, [matter, onClose, onSave, today])

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (!target) return
      if (cardRef.current?.contains(target)) return
      if (
        target.closest('[data-card-popover]')
        || target.closest('[data-popover-menu]')
        || target.closest('[data-radix-popper-content-wrapper]')
        || target.closest('[role="listbox"]')
        || target.closest('[data-matter-context-menu]')
      ) {
        return
      }
      void flushAndClose()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        if (activePopover) setActivePopover(null)
        else void flushAndClose()
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [activePopover, flushAndClose])

  useLayoutEffect(() => {
    autoResizeTextarea(notesRef.current)
  }, [notes])

  const whenBadge = formatDateBadge(when, today, t)
  const deadlineBadge = formatDeadlineCountdown(deadline, today, t)
  const cadenceLabel = draftRrule ? formatRruleLabel(draftRrule, t) : ''
  const scheduleActive = matter.schedule ? matter.schedule.active : true

  return (
    <div
      ref={cardRef}
      className="relative my-3 rounded-[12px] bg-[var(--focus-card-bg)] px-5 py-4 shadow-[var(--focus-card-shadow)] animate-fade-up"
      onMouseDown={(e) => {
        if (activePopover && !(e.target as HTMLElement | null)?.closest('[data-card-popover]')) {
          setActivePopover(null)
        }
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-start gap-3">
        <div className="mt-0.5">
          <MatterCheckbox
            checked={isRoutine ? isRoutineCompletedToday(matter, today) : matter.status === 'done'}
            onToggle={() => void onToggleStatus(matter)}
            title={
              isRoutine
                ? isRoutineCompletedToday(matter, today)
                  ? t.routineDoneToday
                  : t.routineMarkToday
                : matter.status === 'done'
                  ? t.markActive
                  : t.markDone
            }
          />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <InlineTriggerTitleInput
              externalRef={titleRef}
              value={title}
              today={today}
              availableAreas={availableAreas}
              selectedAreas={areas}
              t={t}
              onChange={(next) => {
                dirtyRef.current = true
                setTitle(next)
              }}
              onAddArea={addArea}
              onTimeAction={applyTimeAction}
              onEnterWithoutTrigger={() => focusAtEnd(notesRef.current)}
              onMoveToNotes={() => focusAtEnd(notesRef.current)}
              onCmdEnter={() => void flushAndClose()}
            />
          </div>

          <textarea
            ref={notesRef}
            value={notes}
            onChange={(e) => {
              const val = e.target.value
              const hit = detectNotesChecklistTrigger(val, e.target.selectionStart ?? val.length)
              if (hit) {
                dirtyRef.current = true
                setNotes(hit.nextNotes)
                setShowChecklist(true)
                requestAnimationFrame(() => focusAtEnd(newStepRef.current))
                return
              }
              dirtyRef.current = true
              setNotes(val)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault()
                void flushAndClose()
                return
              }
              if (e.key === 'ArrowUp' && isCursorOnFirstLine(e.currentTarget)) {
                e.preventDefault()
                focusAtEnd(titleRef.current)
                return
              }
              if (e.key === 'ArrowDown' && showChecklist && isCursorOnLastLine(e.currentTarget)) {
                e.preventDefault()
                focusAtEnd(newStepRef.current)
              }
            }}
            placeholder={t.notesPlaceholder}
            rows={1}
            className="mt-1.5 w-full resize-none overflow-hidden bg-transparent text-[13px] leading-relaxed text-[var(--text-secondary)] placeholder:text-[var(--text-muted)] outline-none"
          />

          {/* In-card lightweight Checklist (Things 3 hairline + accent circle + focused step pill) */}
          {showChecklist && (
            <div className="mt-2.5 border-t border-[var(--border-subtle)]/70 pt-2.5 space-y-1">
              {checklist.map((step) => (
                <div key={step.id} className="space-y-0.5">
                  <div className="group/step flex items-center gap-2.5 py-0.5 text-[13px]">
                    <button
                      type="button"
                      onClick={() => {
                        dirtyRef.current = true
                        setChecklist((prev) =>
                          prev.map((c) => (c.id === step.id ? { ...c, done: !c.done } : c)),
                        )
                      }}
                      className={cn(
                        'flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border transition-colors cursor-pointer',
                        step.done
                          ? 'border-[var(--status-success)] bg-[var(--status-success-soft)] text-[var(--status-success)]'
                          : 'border-[var(--accent-primary)]/70 hover:border-[var(--accent-primary)]',
                      )}
                    >
                      {step.done && <Check className="h-2.5 w-2.5 stroke-[2.6]" />}
                    </button>
                    <span
                      className={cn(
                        'min-w-0 flex-1 truncate',
                        step.done ? 'text-[var(--text-muted)] line-through' : 'text-[var(--text-primary)]',
                      )}
                    >
                      {step.title}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        dirtyRef.current = true
                        setChecklist((prev) => prev.filter((c) => c.id !== step.id))
                      }}
                      className="opacity-0 text-[var(--text-muted)] transition-opacity hover:text-[var(--status-danger)] group-hover/step:opacity-100 cursor-pointer"
                      aria-label={t.delete}
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                  {!step.done && step.delivery && (
                    <div className="ml-6 flex flex-wrap items-center gap-1.5 py-0.5 text-[12px] text-[var(--text-muted)]">
                      <img src={whaleLogoMarkUrl} alt="" aria-hidden="true" className="h-3.5 w-3.5 shrink-0 rounded-full object-contain opacity-90" />
                      <span>{step.delivery.summary}</span>
                      {(step.delivery.refs || []).map((refUri) => (
                        <button
                          key={refUri}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            onOpenRef?.(refUri)
                          }}
                          className="inline-flex items-center gap-1 rounded bg-[var(--bg-pill)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                        >
                          <FileText className="h-2.5 w-2.5 shrink-0 text-[var(--text-muted)]" />
                          <span className="max-w-[160px] truncate">{formatRefBasename(refUri)}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ))}
              <div className="flex items-center gap-2.5 rounded-[6px] -mx-1.5 px-1.5 py-1 transition-colors focus-within:bg-[var(--bg-surface-hover)]/65 focus-within:ring-1 focus-within:ring-[var(--border-subtle)]">
                <span className="flex h-3.5 w-3.5 shrink-0 rounded-full border border-[var(--accent-primary)]/60" />
                <input
                  ref={newStepRef}
                  type="text"
                  value={newStep}
                  onChange={(e) => setNewStep(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.preventDefault()
                      void flushAndClose()
                      return
                    }
                    if (e.key === 'ArrowUp') {
                      e.preventDefault()
                      focusAtEnd(notesRef.current)
                      return
                    }
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      if (newStep.trim()) {
                        dirtyRef.current = true
                        setChecklist((prev) => [
                          ...prev,
                          { id: `chk_${Date.now().toString(36)}`, title: newStep.trim(), done: false },
                        ])
                        setNewStep('')
                      } else {
                        if (checklist.length === 0) setShowChecklist(false)
                        focusAtEnd(notesRef.current)
                      }
                      return
                    }
                    if (e.key === 'Backspace' && !newStep) {
                      e.preventDefault()
                      if (checklist.length === 0) {
                        setShowChecklist(false)
                        focusAtEnd(notesRef.current)
                      } else {
                        dirtyRef.current = true
                        const last = checklist[checklist.length - 1]
                        setChecklist((prev) => prev.slice(0, -1))
                        setNewStep(last.title)
                      }
                    }
                  }}
                  placeholder={t.checklistPlaceholder}
                  className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
                />
              </div>
            </div>
          )}

          {/* Middle-layer refs (deduplicated against pending Matter/Step delivery refs) */}
          {(() => {
            const deliveryRefSet = new Set<string>()
            if (matter.status !== 'done' && matter.delivery?.refs) {
              for (const r of matter.delivery.refs) deliveryRefSet.add(r)
            }
            for (const st of checklist) {
              if (!st.done && st.delivery?.refs) {
                for (const r of st.delivery.refs) deliveryRefSet.add(r)
              }
            }
            const extraRefs = matter.refs.filter((r) => !deliveryRefSet.has(r))
            if (extraRefs.length === 0) return null
            return (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {extraRefs.map((refUri) => (
                  <button
                    key={refUri}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      onOpenRef?.(refUri)
                    }}
                    className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-pill)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                  >
                    <FileText className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                    <span className="max-w-[220px] truncate">{formatRefBasename(refUri)}</span>
                  </button>
                ))}
              </div>
            )
          })()}

          {/* Agent delivery awaiting user acceptance (flat Things grammar: hairline + whale mark + text + clickable refs) */}
          {matter.status !== 'done' && matter.delivery && (
            <div className="mt-2.5 border-t border-[var(--border-subtle)]/70 pt-2.5">
              <div className="flex items-start gap-2 text-[13px] leading-relaxed text-[var(--text-secondary)]">
                <img src={whaleLogoMarkUrl} alt="" aria-hidden="true" className="mt-1 h-3.5 w-3.5 shrink-0 rounded-full object-contain opacity-95" />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div>{matter.delivery.summary}</div>
                  {(matter.delivery.refs?.length ?? 0) > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {(matter.delivery.refs || []).map((refUri) => (
                        <button
                          key={refUri}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            onOpenRef?.(refUri)
                          }}
                          className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-pill)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                        >
                          <FileText className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                          <span className="max-w-[220px] truncate">{formatRefBasename(refUri)}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Footer: left unified date, repeat & capsule tag chips + right quick action icons */}
      <div className="mt-5 flex items-center justify-between gap-2 pl-7">
        <div data-card-popover="true" className="flex flex-wrap items-center gap-2 text-[12px]">
          {whenBadge && (
            <div className="relative">
              <div className="inline-flex items-center gap-1 rounded-[6px] bg-[var(--bg-pill)] pl-2 pr-1 py-0.5">
                <button
                  type="button"
                  onClick={() => setActivePopover((p) => (p === 'when' ? null : 'when'))}
                  className={cn(
                    'inline-flex items-center gap-1.5 font-medium cursor-pointer',
                    whenBadge.tone === 'overdue'
                      ? 'text-[var(--status-danger)]'
                      : 'text-[var(--text-primary)]',
                  )}
                >
                  <Calendar className={cn('h-3.5 w-3.5', whenBadge.tone === 'today' ? 'text-[var(--nav-feed)]' : 'text-[var(--nav-goals)]')} />
                  <span>{whenBadge.text}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    dirtyRef.current = true
                    setWhen(null)
                    if (activePopover === 'when') setActivePopover(null)
                  }}
                  aria-label={t.whenClear}
                  className="rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
              {activePopover === 'when' && (
                <AnchoredPopover align="left">
                  <MiniCalendarPopover
                    value={when ?? ''}
                    todayStr={today}
                    labels={buildCalendarLabels(t)}
                    onQuery={(q) => queryMiniCalendar(q, today, t, false)}
                    onAppendTime={(q) => appendTimeToQuery(q, when, today, t.whenToday, computeNextWholeHour())}
                    appendTimeTitle={t.appendTimeLabel}
                    onSelect={handleWhenSelect}
                  />
                </AnchoredPopover>
              )}
            </div>
          )}
          {draftRrule && activePopover !== 'repeat-right' && (
            <div className="relative">
              <div className="inline-flex items-center gap-1 rounded-[6px] bg-[var(--bg-pill)] pl-2 pr-1 py-0.5">
                <button
                  type="button"
                  onClick={() => setActivePopover((p) => (p === 'repeat-left' ? null : 'repeat-left'))}
                  className={cn(
                    'inline-flex items-center gap-1.5 font-medium transition-colors cursor-pointer',
                    scheduleActive
                      ? 'text-[var(--accent-primary)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                  )}
                >
                  <RotateCw className="h-3.5 w-3.5" />
                  <span>{cadenceLabel || t.repeatTag}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    dirtyRef.current = true
                    setDraftRrule(null)
                    if (activePopover === 'repeat-left') setActivePopover(null)
                  }}
                  aria-label={t.clearRepeat}
                  className="rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
              {activePopover === 'repeat-left' && (
                <AnchoredPopover align="left">
                  <RepeatPopover
                    value={parseRepeatConfig(draftRrule)}
                    active={scheduleActive}
                    todayStr={today}
                    calendarLabels={buildCalendarLabels(t)}
                    labels={buildRepeatLabels(t)}
                    onChange={handleRepeatChange}
                    onClose={() => setActivePopover(null)}
                    onToggleActive={
                      matter.schedule
                        ? () => {
                            setActivePopover(null)
                            void onToggleScheduleActive(matter, !matter.schedule?.active)
                          }
                        : undefined
                    }
                  />
                </AnchoredPopover>
              )}
            </div>
          )}
          {deadlineBadge && (
            <div className="relative">
              <div className="inline-flex items-center gap-1 rounded-[6px] bg-[var(--bg-pill)] pl-2 pr-1 py-0.5">
                <button
                  type="button"
                  onClick={() => setActivePopover((p) => (p === 'deadline' ? null : 'deadline'))}
                  className={cn(
                    'inline-flex items-center gap-1.5 font-medium cursor-pointer',
                    deadlineBadge.tone === 'overdue'
                      ? 'text-[var(--status-danger)]'
                      : deadlineBadge.tone === 'today'
                        ? 'text-[var(--status-warning)]'
                        : 'text-[var(--text-primary)]',
                  )}
                >
                  <Flag className="h-3 w-3 text-[var(--status-warning)]" />
                  <span>{deadlineBadge.text}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    dirtyRef.current = true
                    setDeadline(null)
                    if (activePopover === 'deadline') setActivePopover(null)
                  }}
                  aria-label={t.whenClear}
                  className="rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
              {activePopover === 'deadline' && (
                <AnchoredPopover align="left">
                  <MiniCalendarPopover
                    value={deadline ?? ''}
                    todayStr={today}
                    labels={buildCalendarLabels(t)}
                    onQuery={(q) => queryMiniCalendar(q, today, t, true)}
                    onSelect={(val) => {
                      setActivePopover(null)
                      dirtyRef.current = true
                      setDeadline(val ? splitWhen(val).date : null)
                    }}
                  />
                </AnchoredPopover>
              )}
            </div>
          )}
          {areas.map((a) => (
            <span
              key={a}
              style={tagPillStyle(a)}
              className="inline-flex items-center gap-1 rounded-full pl-2.5 pr-1.5 py-0.5 text-[11.5px] font-medium"
            >
              <span>{a}</span>
              <button
                type="button"
                onClick={() => toggleArea(a)}
                aria-label={t.whenClear}
                className="rounded-full p-0.5 opacity-70 transition-colors hover:bg-black/15 hover:opacity-100 dark:hover:bg-white/15 cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>

        <div data-card-popover="true" className="relative flex items-center gap-1">
          <div className="relative">
            <button
              type="button"
              onClick={() => setActivePopover((p) => (p === 'area' ? null : 'area'))}
              title={t.areaAdd}
              className={cn(
                'flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer',
                activePopover === 'area' && 'text-[var(--status-success)]',
              )}
            >
              <Hash className="h-4 w-4" />
            </button>
            {activePopover === 'area' && (
              <AnchoredPopover align="right">
                <AreaPickerPopover
                  selectedAreas={areas}
                  availableAreas={availableAreas}
                  t={t}
                  onToggleArea={toggleArea}
                />
              </AnchoredPopover>
            )}
          </div>
          {!whenBadge && (
            <div className="relative">
              <button
                type="button"
                onClick={() => setActivePopover((p) => (p === 'when' ? null : 'when'))}
                title={t.whenLabel}
                className={cn(
                  'flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer',
                  activePopover === 'when' && 'text-[var(--accent-primary)]',
                )}
              >
                <Calendar className="h-4 w-4" />
              </button>
              {activePopover === 'when' && (
                <AnchoredPopover align="right">
                  <MiniCalendarPopover
                    value={when ?? ''}
                    todayStr={today}
                    labels={buildCalendarLabels(t)}
                    onQuery={(q) => queryMiniCalendar(q, today, t, false)}
                    onAppendTime={(q) => appendTimeToQuery(q, when, today, t.whenToday, computeNextWholeHour())}
                    appendTimeTitle={t.appendTimeLabel}
                    onSelect={handleWhenSelect}
                  />
                </AnchoredPopover>
              )}
            </div>
          )}

          {(!draftRrule || activePopover === 'repeat-right') && (
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  if (activePopover === 'repeat-right') {
                    setActivePopover(null)
                    return
                  }
                  if (!draftRrule) {
                    handleRepeatChange({ unit: 'daily', interval: 1, until: null })
                  }
                  setActivePopover('repeat-right')
                }}
                title={t.repeatTag}
                className={cn(
                  'flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer',
                  activePopover === 'repeat-right' && 'text-[var(--accent-primary)]',
                )}
              >
                <RotateCw className="h-4 w-4" />
              </button>
              {activePopover === 'repeat-right' && (
                <AnchoredPopover align="right">
                  <RepeatPopover
                    value={parseRepeatConfig(draftRrule)}
                    todayStr={today}
                    calendarLabels={buildCalendarLabels(t)}
                    labels={buildRepeatLabels(t)}
                    onChange={handleRepeatChange}
                    onClose={() => setActivePopover(null)}
                  />
                </AnchoredPopover>
              )}
            </div>
          )}

          {!deadlineBadge && (
            <div className="relative">
              <button
                type="button"
                onClick={() => setActivePopover((p) => (p === 'deadline' ? null : 'deadline'))}
                title={t.deadlineLabel}
                className={cn(
                  'flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer',
                  activePopover === 'deadline' && 'text-[var(--status-warning)]',
                )}
              >
                <Flag className="h-4 w-4" />
              </button>
              {activePopover === 'deadline' && (
                <AnchoredPopover align="right">
                  <MiniCalendarPopover
                    value={deadline ?? ''}
                    todayStr={today}
                    labels={buildCalendarLabels(t)}
                    onQuery={(q) => queryMiniCalendar(q, today, t, true)}
                    onSelect={(val) => {
                      setActivePopover(null)
                      dirtyRef.current = true
                      setDeadline(val ? splitWhen(val).date : null)
                    }}
                  />
                </AnchoredPopover>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() => {
              setActivePopover(null)
              setShowChecklist((v) => {
                const next = !v
                if (next) requestAnimationFrame(() => focusAtEnd(newStepRef.current))
                return next
              })
            }}
            title={t.checklistToggle}
            className={cn(
              'flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer',
              showChecklist && 'text-[var(--accent-primary)]',
            )}
          >
            <ListTodo className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  )
}

const TRASH_RETENTION_DAYS = 10

function trashDaysRemaining(deletedAt: string, nowMs = Date.now()): number {
  const ts = Date.parse(deletedAt)
  if (Number.isNaN(ts)) return TRASH_RETENTION_DAYS
  const expiresAt = ts + TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000
  return Math.max(1, Math.ceil((expiresAt - nowMs) / (24 * 60 * 60 * 1000)))
}

type ContextTarget =
  | { kind: 'matter'; item: Matter }
  | { kind: 'project'; item: MatterProject }

/** Right-click context menu for single or multi-selected Matter/Project items (portaled to document.body, Liquid Glass). */
function ItemContextMenu({
  targets,
  x,
  y,
  t,
  onClose,
  onSave,
  onBatchStatus,
  onPromote,
  onToggleScheduleActive,
  onRestore,
  onDelete,
  onBringToChat,
}: {
  targets: ContextTarget[]
  x: number
  y: number
  t: typeof mattersMessages.zh
  onClose: () => void
  onSave: (patch: Parameters<typeof updateMatter>[0]) => Promise<void>
  onBatchStatus: (items: ContextTarget[], status: MatterStatus) => Promise<void>
  onPromote: (m: Matter) => Promise<void>
  onToggleScheduleActive: (m: Matter, next: boolean) => Promise<void>
  onRestore: (ids: string[]) => Promise<void>
  onDelete: (ids: string[], opts?: { permanent?: boolean }) => Promise<void>
  onBringToChat?: (id: string, title: string, customPrompt?: string) => void
}) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x, top: y })

  useLayoutEffect(() => {
    const el = menuRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const margin = 8
    const left = Math.max(margin, Math.min(x, window.innerWidth - rect.width - margin))
    const top = Math.max(margin, Math.min(y, window.innerHeight - rect.height - margin))
    setPos({ left, top })
  }, [x, y])

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current?.contains(e.target as Node)) return
      onClose()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    const onScroll = () => onClose()
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [onClose])

  if (typeof document === 'undefined' || targets.length === 0) return null

  const isBatch = targets.length > 1
  const countStr = String(targets.length)
  const allTrash = targets.every((entry) => Boolean(entry.item.deleted_at))

  if (allTrash) {
    const ids = targets.map((entry) => entry.item.id)
    return createPortal(
      <div
        ref={menuRef}
        data-matter-context-menu="true"
        style={{ left: pos.left, top: pos.top }}
        className="fixed z-[90]"
        onContextMenu={(e) => e.preventDefault()}
      >
        <PopoverMenu className="min-w-[180px] space-y-0.5" onClick={(e) => e.stopPropagation()}>
          <PopoverMenuItem
            onClick={() => {
              onClose()
              void onRestore(ids)
            }}
          >
            <RotateCcw className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
            <span>{isBatch ? t.batchRestore(countStr) : t.restoreActive}</span>
          </PopoverMenuItem>
          <div className="my-1 border-t border-[var(--border-subtle)]/70" />
          <PopoverMenuItem
            danger
            onClick={() => {
              onClose()
              void onDelete(ids, { permanent: true })
            }}
          >
            <Trash2 className="h-3.5 w-3.5 shrink-0" />
            <span>{isBatch ? t.batchDeletePermanent(countStr) : t.deletePermanent}</span>
          </PopoverMenuItem>
        </PopoverMenu>
      </div>,
      document.body,
    )
  }

  if (isBatch) {
    const ids = targets.map((entry) => entry.item.id)
    const openTargets = targets.filter((entry) => entry.item.status !== 'done' && entry.item.status !== 'canceled')
    const allSomeday = openTargets.length > 0 && openTargets.every((entry) => entry.item.status === 'someday')
    return createPortal(
      <div
        ref={menuRef}
        data-matter-context-menu="true"
        style={{ left: pos.left, top: pos.top }}
        className="fixed z-[90]"
        onContextMenu={(e) => e.preventDefault()}
      >
        <PopoverMenu className="min-w-[180px] space-y-0.5" onClick={(e) => e.stopPropagation()}>
          {openTargets.length > 0 && (
            <>
              <PopoverMenuItem
                onClick={() => {
                  onClose()
                  void onBatchStatus(openTargets, allSomeday ? 'active' : 'someday')
                }}
              >
                <Archive className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                <span>{allSomeday ? t.batchRestore(String(openTargets.length)) : t.batchSomeday(String(openTargets.length))}</span>
              </PopoverMenuItem>
              <div className="my-1 border-t border-[var(--border-subtle)]/70" />
            </>
          )}
          <PopoverMenuItem
            danger
            onClick={() => {
              onClose()
              void onDelete(ids)
            }}
          >
            <Trash2 className="h-3.5 w-3.5 shrink-0" />
            <span>{t.batchDelete(countStr)}</span>
          </PopoverMenuItem>
        </PopoverMenu>
      </div>,
      document.body,
    )
  }

  const target = targets[0]
  const item = target.item
  const isMatter = target.kind === 'matter'
  const matter = isMatter ? target.item : null
  const isDone = item.status === 'done' || item.status === 'canceled'

  return createPortal(
    <div
      ref={menuRef}
      data-matter-context-menu="true"
      style={{ left: pos.left, top: pos.top }}
      className="fixed z-[90]"
      onContextMenu={(e) => e.preventDefault()}
    >
      <PopoverMenu className="min-w-[180px] space-y-0.5" onClick={(e) => e.stopPropagation()}>
        {onBringToChat && (
          <PopoverMenuItem
            onClick={() => {
              onClose()
              onBringToChat(item.id, item.title)
            }}
          >
            <Quote className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            <span>{t.bringToChat}</span>
          </PopoverMenuItem>
        )}

        {matter && !isDone && (
          <PopoverMenuItem
            onClick={() => {
              onClose()
              void onPromote(matter)
            }}
          >
            <FolderKanban className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
            <span>{t.promoteToProject}</span>
          </PopoverMenuItem>
        )}

        {matter && !matter.schedule && !isDone && onBringToChat && (
          <PopoverMenuItem
            onClick={() => {
              onClose()
              onBringToChat(matter.id, matter.title, t.bringRepeatPrefix(matter.id, matter.title))
            }}
          >
            <RotateCw className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
            <span>{t.setRepeat}</span>
          </PopoverMenuItem>
        )}

        {matter?.schedule && (
          <>
            <PopoverMenuItem
              onClick={() => {
                onClose()
                void onToggleScheduleActive(matter, !matter.schedule?.active)
              }}
            >
              {matter.schedule.active ? (
                <Pause className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              ) : (
                <Play className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
              )}
              <span>{matter.schedule.active ? t.pauseRoutine : t.resumeRoutine}</span>
            </PopoverMenuItem>
            <PopoverMenuItem
              onClick={() => {
                onClose()
                void onSave({ id: matter.id, rrule: null })
              }}
            >
              <X className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              <span>{t.clearRepeat}</span>
            </PopoverMenuItem>
          </>
        )}

        {!isDone && (
          <>
            <div className="my-1 border-t border-[var(--border-subtle)]/70" />
            <PopoverMenuItem
              onClick={() => {
                onClose()
                const nextStatus = item.status === 'someday' ? 'active' : 'someday'
                void onSave({ id: item.id, kind: target.kind, status: nextStatus })
              }}
            >
              <Archive className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              <span>{item.status === 'someday' ? t.restoreActive : t.somedayToggle}</span>
            </PopoverMenuItem>
          </>
        )}

        <div className="my-1 border-t border-[var(--border-subtle)]/70" />

        <PopoverMenuItem
          danger
          onClick={() => {
            onClose()
            void onDelete([item.id])
          }}
        >
          <Trash2 className="h-3.5 w-3.5 shrink-0" />
          <span>{t.delete}</span>
        </PopoverMenuItem>
      </PopoverMenu>
    </div>,
    document.body,
  )
}

/** Pure-shadow drop slot shown in the folded zone while dragging an active item (moves to Someday). */
function DragArchiveSplitZone({
  activeAction,
  t,
}: {
  activeAction: 'someday' | 'canceled' | null
  t: typeof mattersMessages.zh
}) {
  return (
    <div className="pt-1 animate-fade-up select-none">
      <div
        data-drag-action="someday"
        className={cn(
          'flex h-11 items-center justify-center gap-2 rounded-[10px] text-[12.5px] font-medium transition-transform duration-150',
          activeAction === 'someday'
            ? 'bg-[var(--accent-primary)]/16 text-[var(--accent-primary)] shadow-[inset_0_2px_10px_rgba(0,0,0,0.18)] scale-[1.01]'
            : 'bg-[var(--bg-surface-hover)]/65 text-[var(--text-secondary)] shadow-[inset_0_2px_8px_rgba(0,0,0,0.16)]',
        )}
      >
        <Archive className="h-3.5 w-3.5 shrink-0" />
        <span>{t.somedayToggle}</span>
      </div>
    </div>
  )
}

/** In-place Project drill-in canvas (replaces modal sheet; reuses renderMatterRow directly). */
function ProjectDetailCanvas({
  project,
  matters,
  t,
  hasExpandedMatter,
  creating,
  today,
  availableAreas,
  draggingActiveMatter,
  draggingFoldedMatter,
  activeDropAction,
  onCancelCreate,
  onCreateMatter,
  onBack,
  onSave,
  onOpenProjectContextMenu,
  renderActiveList,
  renderFoldedList,
}: {
  project: MatterProject
  matters: Matter[]
  t: typeof mattersMessages.zh
  hasExpandedMatter: boolean
  creating: boolean
  today: string
  availableAreas: string[]
  draggingActiveMatter: boolean
  draggingFoldedMatter: boolean
  activeDropAction: 'someday' | 'canceled' | null
  onCancelCreate: () => void
  onCreateMatter: (payload: {
    kind: 'matter' | 'project'
    title: string
    notes?: string
    status?: 'active' | 'someday'
    when?: string | null
    deadline?: string | null
    rrule?: string | null
    active?: boolean
    checklist?: ChecklistItem[]
    areas?: string[]
  }) => Promise<void>
  onBack: () => void
  onSave: (patch: Parameters<typeof updateMatter>[0]) => Promise<void>
  onOpenProjectContextMenu: (p: MatterProject, x: number, y: number) => void
  renderActiveList: (items: Matter[]) => ReactNode
  renderFoldedList: (items: Matter[]) => ReactNode
}) {
  const [title, setTitle] = useState(project.title)
  const [notes, setNotes] = useState(project.notes)
  const [showFolded, setShowFolded] = useState(false)

  useEffect(() => {
    setTitle(project.title)
    setNotes(project.notes)
  }, [project.id, project.notes, project.title])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !hasExpandedMatter && !creating) {
        const tag = (e.target as HTMLElement | null)?.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA') {
          ;(e.target as HTMLElement).blur()
          return
        }
        onBack()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [creating, hasExpandedMatter, onBack])

  const activeMatters = matters.filter((m) => m.status === 'active')
  const foldedMatters = matters.filter((m) => m.status !== 'active')

  const flushProjectMeta = () => {
    const tTrim = title.trim()
    const nTrim = notes.trim()
    if (tTrim && (tTrim !== project.title || nTrim !== project.notes)) {
      void onSave({ id: project.id, kind: 'project', title: tTrim, notes: nTrim })
    }
  }

  return (
    <div className="space-y-6">
      {/* Editable Project Header (right-clickable for Project context menu) */}
      <div
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          onOpenProjectContextMenu(project, e.clientX, e.clientY)
        }}
        className="space-y-2.5"
      >
        <div className="flex items-center gap-3">
          <ProjectProgressRing
            ratio={project.progress.ratio}
            status={project.status}
            size="lg"
            title={`${project.progress.done}/${project.progress.total}`}
          />
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={flushProjectMeta}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.currentTarget.blur()
              }
            }}
            className="min-w-0 flex-1 bg-transparent text-[24px] font-bold tracking-tight text-[var(--text-primary)] outline-none"
          />
        </div>

        {(project.areas || []).length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {(project.areas || []).map((a) => (
              <span
                key={a}
                className="rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[11px] leading-none text-[var(--text-muted)]"
              >
                {a}
              </span>
            ))}
          </div>
        )}

        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          onBlur={flushProjectMeta}
          placeholder={t.projectNotesPlaceholder}
          rows={notes.length > 80 ? 3 : 2}
          className="w-full resize-none bg-transparent text-[13.5px] leading-relaxed text-[var(--text-secondary)] placeholder:text-[var(--text-muted)] outline-none"
        />
      </div>

      {creating && (
        <NewDraftCard
          kind="matter"
          today={today}
          area={null}
          availableAreas={availableAreas}
          t={t}
          onCancel={onCancelCreate}
          onCreate={onCreateMatter}
        />
      )}

      {/* Active Project Matters (also accepts folded items dragged up to restore) */}
      {(activeMatters.length > 0 || draggingFoldedMatter) && (
        <div
          data-drag-container={project.id}
          data-drag-project-id={project.id}
          className="min-h-[36px] space-y-0.5"
        >
          {renderActiveList(activeMatters)}
        </div>
      )}

      {/* Dual archive/someday shadow slots appear while dragging an active item */}
      {draggingActiveMatter && (
        <DragArchiveSplitZone activeAction={activeDropAction} t={t} />
      )}

      {/* Unified folded section: Someday + Done + Canceled (also draggable) */}
      {foldedMatters.length > 0 && (
        <div className="space-y-1">
          <button
            type="button"
            onClick={() => setShowFolded((v) => !v)}
            className="-ml-2 inline-flex items-center gap-1 rounded-[6px] border border-transparent px-2 py-1 text-[12px] font-medium text-[var(--text-muted)] transition-colors hover:border-[var(--border-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            {showFolded ? t.hideFoldedItems : t.showFoldedItems(String(foldedMatters.length))}
          </button>
          {showFolded && (
            <div
              data-drag-container={`folded:${project.id}`}
              data-drag-folded="true"
              className="space-y-0.5 pt-1"
            >
              {renderFoldedList(foldedMatters)}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/** In-place Unfiled (Inbox) drill-in canvas: mirrors ProjectDetailCanvas for standalone matters. */
function UnfiledDetailCanvas({
  activeMatters,
  somedayMatters,
  somedayProjects,
  loggedMatters,
  t,
  hasExpandedMatter,
  creating,
  today,
  availableAreas,
  draggingActiveMatter,
  draggingFoldedMatter,
  activeDropAction,
  onCancelCreate,
  onCreateMatter,
  onBack,
  renderActiveList,
  renderFoldedList,
  renderProjectRow,
}: {
  activeMatters: Matter[]
  somedayMatters: Matter[]
  somedayProjects: MatterProject[]
  loggedMatters: Matter[]
  t: typeof mattersMessages.zh
  hasExpandedMatter: boolean
  creating: boolean
  today: string
  availableAreas: string[]
  draggingActiveMatter: boolean
  draggingFoldedMatter: boolean
  activeDropAction: 'someday' | 'canceled' | null
  onCancelCreate: () => void
  onCreateMatter: (payload: {
    kind: 'matter' | 'project'
    title: string
    notes?: string
    status?: 'active' | 'someday'
    when?: string | null
    deadline?: string | null
    rrule?: string | null
    active?: boolean
    checklist?: ChecklistItem[]
    areas?: string[]
  }) => Promise<void>
  onBack: () => void
  renderActiveList: (items: Matter[]) => ReactNode
  renderFoldedList: (items: Matter[]) => ReactNode
  renderProjectRow: (p: MatterProject) => ReactNode
}) {
  const [showFolded, setShowFolded] = useState(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !hasExpandedMatter && !creating) {
        onBack()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [creating, hasExpandedMatter, onBack])

  const foldedCount = somedayProjects.length + somedayMatters.length + loggedMatters.length

  return (
    <div className="space-y-6">
      <h1 className="text-[24px] font-bold tracking-tight text-[var(--text-primary)]">{t.sectionUnfiled}</h1>

      {creating && (
        <NewDraftCard
          kind="matter"
          today={today}
          area={null}
          availableAreas={availableAreas}
          t={t}
          onCancel={onCancelCreate}
          onCreate={onCreateMatter}
        />
      )}

      {(activeMatters.length > 0 || draggingFoldedMatter) && (
        <div
          data-drag-container="unfiled"
          data-drag-project-id=""
          className="min-h-[36px] space-y-0.5"
        >
          {renderActiveList(activeMatters)}
        </div>
      )}

      {draggingActiveMatter && (
        <DragArchiveSplitZone activeAction={activeDropAction} t={t} />
      )}

      {foldedCount > 0 && (
        <div className="space-y-1">
          <button
            type="button"
            onClick={() => setShowFolded((v) => !v)}
            className="-ml-2 inline-flex items-center gap-1 rounded-[6px] border border-transparent px-2 py-1 text-[12px] font-medium text-[var(--text-muted)] transition-colors hover:border-[var(--border-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            {showFolded ? t.hideFoldedItems : t.showFoldedItems(String(foldedCount))}
          </button>
          {showFolded && (
            <div
              data-drag-container="folded:unfiled"
              data-drag-folded="true"
              className="space-y-0.5 pt-1"
            >
              {somedayProjects.map(renderProjectRow)}
              {renderFoldedList([...somedayMatters, ...loggedMatters])}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

interface DragSession {
  matter: Matter
  initialX: number
  initialY: number
  offsetX: number
  offsetY: number
  width: number
  height: number
  targetContainerId: string
  /** undefined = reorder only (keep project_id); null = unfiled; string = target project id */
  targetProjectId: string | null | undefined
  targetFolded: boolean
  targetIndex: number
  targetAction: 'someday' | 'canceled' | null
}

export function MattersView({
  connected,
  focusId,
  refreshTick,
  onOpenRef,
  onBringToChat,
  onToast,
}: MattersViewProps) {
  const locale = mattersLocale()
  const t = mattersMessages[locale]
  const today = useMemo(() => todayIsoDate(), [])

  const [tab, setTab] = useState<MatterTab>('today')
  const [selectedArea, setSelectedArea] = useState<string | null>(null)
  const [areaOverflowOpen, setAreaOverflowOpen] = useState(false)
  const [projects, setProjects] = useState<MatterProject[]>([])
  const [matters, setMatters] = useState<Matter[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [openProjectId, setOpenProjectId] = useState<string | null>(null)
  const [openUnfiled, setOpenUnfiled] = useState(false)
  const [addMenuOpen, setAddMenuOpen] = useState(false)
  const [creatingKind, setCreatingKind] = useState<'matter' | 'project' | null>(null)
  const [creatingProjectId, setCreatingProjectId] = useState<string | null>(null)
  const [archivedOpen, setArchivedOpen] = useState(false)
  const [trashOpen, setTrashOpen] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const selectionAnchorRef = useRef<string | null>(null)
  const [contextMenu, setContextMenu] = useState<{ targets: ContextTarget[]; x: number; y: number } | null>(null)
  const [dragSession, setDragSession] = useState<DragSession | null>(null)
  const dragSessionRef = useRef<DragSession | null>(null)
  dragSessionRef.current = dragSession
  const ghostRef = useRef<HTMLDivElement>(null)
  const flipPrevTopsRef = useRef<Map<string, number>>(new Map())
  const flipPrevPlaceholderRef = useRef<{ left: number; top: number } | null>(null)
  const suppressClickRef = useRef(false)
  const dragContainersRef = useRef<Map<string, Matter[]>>(new Map())

  // Smooth Apple-style FLIP glide for BOTH displaced sibling rows AND the magnetic placeholder shadow itself
  useLayoutEffect(() => {
    const prevTops = flipPrevTopsRef.current
    const prevPlaceholder = flipPrevPlaceholderRef.current
    if (prevTops.size === 0 && !prevPlaceholder) return
    const animated: HTMLElement[] = []

    if (prevTops.size > 0) {
      const items = document.querySelectorAll<HTMLElement>('[data-drag-item]')
      for (const el of items) {
        const id = el.dataset.dragItem
        if (!id) continue
        const prevTop = prevTops.get(id)
        if (prevTop === undefined) continue
        const nextTop = el.getBoundingClientRect().top
        const dy = prevTop - nextTop
        if (Math.abs(dy) >= 1) {
          el.style.transition = 'none'
          el.style.transform = `translate3d(0, ${dy}px, 0)`
          animated.push(el)
        }
      }
      prevTops.clear()
    }

    if (prevPlaceholder) {
      const phEl = document.querySelector<HTMLElement>('[data-drag-placeholder]')
      if (phEl) {
        const nextRect = phEl.getBoundingClientRect()
        const dx = prevPlaceholder.left - nextRect.left
        const dy = prevPlaceholder.top - nextRect.top
        if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) {
          phEl.style.transition = 'none'
          phEl.style.transform = `translate3d(${dx}px, ${dy}px, 0)`
          animated.push(phEl)
        }
      }
      flipPrevPlaceholderRef.current = null
    }

    if (animated.length > 0) {
      // Force single layout flush before gliding smoothly back to natural slot
      void animated[0].offsetHeight
      for (const el of animated) {
        el.style.transition = 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)'
        el.style.transform = 'translate3d(0, 0, 0)'
      }
    }
  }, [dragSession?.targetContainerId, dragSession?.targetIndex, dragSession?.targetAction])

  const clearSelection = useCallback(() => {
    setSelectedIds((prev) => (prev.size === 0 ? prev : new Set()))
    selectionAnchorRef.current = null
  }, [])

  // Clear selection when switching tabs or drilling into/out of a project
  useEffect(() => {
    clearSelection()
  }, [clearSelection, openProjectId, openUnfiled, tab])

  // Clear selection on Escape or clicking outside selectable rows / context menu
  useEffect(() => {
    if (selectedIds.size === 0) return
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (!target) return
      if (target.closest('[data-matter-selectable-id]') || target.closest('[data-matter-context-menu]')) return
      clearSelection()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !editingId && !creatingKind && !contextMenu) {
        clearSelection()
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [clearSelection, contextMenu, creatingKind, editingId, selectedIds.size])

  const handleSelectRow = useCallback((id: string, e: ReactMouseEvent) => {
    const targetEl = e.target as HTMLElement | null
    if (targetEl?.closest('button, input, textarea, a')) return
    e.stopPropagation()

    if (e.shiftKey && selectionAnchorRef.current) {
      const visibleIds = Array.from(document.querySelectorAll<HTMLElement>('[data-matter-selectable-id]'))
        .map((el) => el.dataset.matterSelectableId)
        .filter((v): v is string => Boolean(v))
      const a = visibleIds.indexOf(selectionAnchorRef.current)
      const b = visibleIds.indexOf(id)
      if (a !== -1 && b !== -1) {
        const [start, end] = a < b ? [a, b] : [b, a]
        const range = visibleIds.slice(start, end + 1)
        setSelectedIds((prev) => {
          const next = new Set(e.metaKey || e.ctrlKey ? prev : [])
          for (const itemId of range) next.add(itemId)
          return next
        })
        return
      }
    }

    if (e.metaKey || e.ctrlKey) {
      setSelectedIds((prev) => {
        const next = new Set(prev)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      })
      selectionAnchorRef.current = id
      return
    }

    setSelectedIds(new Set([id]))
    selectionAnchorRef.current = id
  }, [])

  const openContextForTarget = useCallback((target: ContextTarget, x: number, y: number) => {
    if (selectedIds.has(target.item.id) && selectedIds.size > 1) {
      const byProject = new Map(projects.map((p) => [p.id, p]))
      const byMatter = new Map(matters.map((m) => [m.id, m]))
      const batch: ContextTarget[] = []
      for (const id of selectedIds) {
        const m = byMatter.get(id)
        if (m) {
          batch.push({ kind: 'matter', item: m })
          continue
        }
        const p = byProject.get(id)
        if (p) batch.push({ kind: 'project', item: p })
      }
      if (batch.length > 0) {
        setContextMenu({ targets: batch, x, y })
        return
      }
    }
    setSelectedIds(new Set([target.item.id]))
    selectionAnchorRef.current = target.item.id
    setContextMenu({ targets: [target], x, y })
  }, [matters, projects, selectedIds])

  const handleOpenMatterContextMenu = useCallback((matter: Matter, x: number, y: number) => {
    openContextForTarget({ kind: 'matter', item: matter }, x, y)
  }, [openContextForTarget])

  const handleOpenProjectContextMenu = useCallback((project: MatterProject, x: number, y: number) => {
    openContextForTarget({ kind: 'project', item: project }, x, y)
  }, [openContextForTarget])

  const reload = useCallback(async () => {
    try {
      setError(null)
      const snap = await fetchMatters()
      setProjects(Array.isArray(snap.projects) ? snap.projects : [])
      setMatters(Array.isArray(snap.matters) ? snap.matters : [])
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!connected) return
    void reload()
  }, [connected, refreshTick, reload])

  useEffect(() => {
    if (!addMenuOpen) return
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (target?.closest('[data-matter-add-menu], [data-matter-add-trigger]')) return
      setAddMenuOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [addMenuOpen])

  useEffect(() => {
    if (!areaOverflowOpen) return
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (target?.closest('[data-area-overflow]')) return
      setAreaOverflowOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [areaOverflowOpen])

  useEffect(() => {
    if (!focusId || (matters.length === 0 && projects.length === 0)) return
    const p = projects.find((x) => x.id === focusId)
    if (p) {
      setTab(p.status === 'done' || p.status === 'canceled' ? 'completed' : 'projects')
      setOpenProjectId(p.id)
      return
    }
    const m = matters.find((x) => x.id === focusId)
    if (m) {
      if (m.status === 'done' || m.status === 'canceled') {
        setTab('completed')
      } else {
        setTab('projects')
        if (m.status === 'someday') {
          if (m.project_id) setOpenProjectId(m.project_id)
          else setOpenUnfiled(true)
        }
      }
      setEditingId(m.id)
    }
  }, [focusId, matters, projects])

  const projectById = useMemo(
    () => new Map(projects.map((p) => [p.id, p])),
    [projects],
  )

  const availableAreas = useMemo(() => {
    const latest = new Map<string, string>()
    const touch = (area: string, ts: string) => {
      const prev = latest.get(area)
      if (!prev || ts > prev) latest.set(area, ts)
    }
    for (const p of projects) {
      if (!p.deleted_at && p.status === 'active') (p.areas || []).forEach((a) => touch(a, p.updated_at || p.created_at || ''))
    }
    for (const m of matters) {
      if (!m.deleted_at && m.status === 'active') (m.areas || []).forEach((a) => touch(a, m.updated_at || m.created_at || ''))
    }
    return [...latest.entries()]
      .sort((a, b) => b[1].localeCompare(a[1]))
      .map(([name]) => name)
  }, [matters, projects])

  const matchesArea = useCallback(
    (areas: string[] | undefined) => !selectedArea || (areas || []).includes(selectedArea),
    [selectedArea],
  )

  const matchesMatterArea = useCallback(
    (m: Matter) => {
      if (!selectedArea) return true
      if ((m.areas || []).includes(selectedArea)) return true
      const owner = m.project_id ? projectById.get(m.project_id) : null
      return Boolean(owner && (owner.areas || []).includes(selectedArea))
    },
    [projectById, selectedArea],
  )

  // Time dimension: shortest-unique natural calendar buckets
  // Today -> Tomorrow -> This Week -> Next Week -> This Month -> Month (YYYY-MM)
  const { todayMatters, upcomingGroups } = useMemo(() => {
    const activeAll = matters.filter((m) => !m.deleted_at && m.status === 'active' && matchesMatterArea(m))
    const todayList: Matter[] = []
    const tomorrowList: Matter[] = []
    const thisWeekList: Matter[] = []
    const nextWeekList: Matter[] = []
    const thisMonthList: Matter[] = []
    const monthBuckets = new Map<string, { year: number; month: number; items: Matter[] }>()
    const routineFallbackList: Matter[] = []
    const todayYear = Number(today.slice(0, 4))

    for (const m of activeAll) {
      const isDailyOrHourly = Boolean(
        m.schedule?.active
        && (m.schedule.rrule.toUpperCase().includes('FREQ=DAILY') || m.schedule.rrule.toUpperCase().includes('FREQ=HOURLY')),
      )
      const whenDate = splitWhen(m.when).date
      const nextRunDate = splitWhen(projectScheduleWhen(m.schedule, today)).date
      const dueDate = whenDate || m.deadline || nextRunDate

      if ((whenDate && whenDate <= today) || (m.deadline && m.deadline <= today) || isDailyOrHourly || (nextRunDate && nextRunDate <= today)) {
        todayList.push(m)
        continue
      }

      if (dueDate) {
        const bucket = classifyScheduleBucket(dueDate, today)
        if (bucket.key === 'today') todayList.push(m)
        else if (bucket.key === 'tomorrow') tomorrowList.push(m)
        else if (bucket.key === 'this_week') thisWeekList.push(m)
        else if (bucket.key === 'next_week') nextWeekList.push(m)
        else if (bucket.key === 'this_month') thisMonthList.push(m)
        else if ('year' in bucket) {
          const existing = monthBuckets.get(bucket.key)
          if (existing) existing.items.push(m)
          else monthBuckets.set(bucket.key, { year: bucket.year, month: bucket.month, items: [m] })
        }
      } else if (m.schedule?.active) {
        routineFallbackList.push(m)
      }
    }

    const groups: Array<{ key: string; label: string; items: Matter[] }> = []
    if (tomorrowList.length > 0) groups.push({ key: 'tomorrow', label: t.upcomingTomorrow, items: tomorrowList })
    if (thisWeekList.length > 0) groups.push({ key: 'this_week', label: t.upcomingThisWeek, items: thisWeekList })
    if (nextWeekList.length > 0) groups.push({ key: 'next_week', label: t.upcomingNextWeek, items: nextWeekList })
    if (thisMonthList.length > 0) groups.push({ key: 'this_month', label: t.upcomingThisMonth, items: thisMonthList })

    const sortedMonths = [...monthBuckets.entries()].sort(([a], [b]) => a.localeCompare(b))
    for (const [key, entry] of sortedMonths) {
      const label = entry.year === todayYear
        ? t.upcomingMonthOnly(String(entry.month))
        : t.monthYear(String(entry.year), String(entry.month))
      groups.push({ key, label, items: entry.items })
    }

    if (routineFallbackList.length > 0) {
      groups.push({ key: 'routines', label: t.upcomingRoutines, items: routineFallbackList })
    }

    return { todayMatters: todayList, upcomingGroups: groups }
  }, [
    matchesMatterArea,
    matters,
    t,
    today,
  ])

  // Space dimension: Projects (each as a heading) + Unfiled + Someday
  const activeProjects = useMemo(
    () => projects.filter((p) => !p.deleted_at && p.status === 'active' && matchesArea(p.areas)),
    [matchesArea, projects],
  )

  const unfiledMatters = useMemo(
    () => matters.filter((m) => !m.deleted_at && m.status === 'active' && !m.project_id && matchesArea(m.areas)),
    [matchesArea, matters],
  )

  const somedayProjects = useMemo(
    () => projects.filter((p) => !p.deleted_at && p.status === 'someday'),
    [projects],
  )
  const somedayMatters = useMemo(
    () => matters.filter((m) => !m.deleted_at && m.status === 'someday' && !m.project_id),
    [matters],
  )

  const completedProjects = useMemo(
    () => projects.filter((p) => !p.deleted_at && (p.status === 'done' || p.status === 'canceled')),
    [projects],
  )
  const completedMatters = useMemo(
    () => matters
      .filter((m) => !m.deleted_at && (m.status === 'done' || m.status === 'canceled') && !m.project_id)
      .sort((a, b) => (b.completed_at || b.updated_at).localeCompare(a.completed_at || a.updated_at)),
    [matters],
  )

  const trashProjects = useMemo(
    () => projects
      .filter((p) => Boolean(p.deleted_at))
      .sort((a, b) => (b.deleted_at || b.updated_at).localeCompare(a.deleted_at || a.updated_at)),
    [projects],
  )
  const trashMatters = useMemo(() => {
    const deletedProjectIds = new Set(trashProjects.map((p) => p.id))
    return matters
      .filter((m) => Boolean(m.deleted_at) && (!m.project_id || !deletedProjectIds.has(m.project_id)))
      .sort((a, b) => (b.deleted_at || b.updated_at).localeCompare(a.deleted_at || a.updated_at))
  }, [matters, trashProjects])

  const handleSave = useCallback(async (patch: Parameters<typeof updateMatter>[0]) => {
    // 0ms optimistic local state update before network roundtrip
    if (patch.kind === 'project') {
      setProjects((prev) =>
        prev.map((p) =>
          p.id !== patch.id
            ? p
            : {
                ...p,
                ...(patch.title !== undefined ? { title: patch.title } : {}),
                ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
                ...(patch.status !== undefined ? { status: patch.status } : {}),
                ...(patch.areas !== undefined ? { areas: patch.areas } : {}),
              },
        ),
      )
    } else {
      setMatters((prev) =>
        prev.map((m) => {
          if (m.id !== patch.id) return m
          const nextSchedule = patch.rrule === null
            ? null
            : typeof patch.rrule === 'string'
              ? {
                  rrule: patch.rrule,
                  active: patch.active ?? m.schedule?.active ?? true,
                  schedule_id: m.schedule?.schedule_id ?? null,
                  next_run_at: m.schedule?.next_run_at ?? null,
                }
              : (patch.active !== undefined || patch.last_done_date !== undefined) && m.schedule
                ? {
                    ...m.schedule,
                    ...(patch.active !== undefined ? { active: patch.active } : {}),
                    ...(patch.last_done_date !== undefined ? { last_done_date: patch.last_done_date } : {}),
                  }
                : m.schedule
          return {
            ...m,
            ...(patch.title !== undefined ? { title: patch.title } : {}),
            ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
            ...(patch.status !== undefined ? { status: patch.status } : {}),
            ...(patch.when !== undefined ? { when: patch.when } : {}),
            ...(patch.deadline !== undefined ? { deadline: patch.deadline } : {}),
            ...(patch.project_id !== undefined ? { project_id: patch.project_id } : {}),
            ...(patch.areas !== undefined ? { areas: patch.areas } : {}),
            ...(patch.checklist !== undefined ? { checklist: patch.checklist } : {}),
            ...(patch.order !== undefined ? { order: patch.order } : {}),
            schedule: nextSchedule,
          }
        }),
      )
    }

    try {
      await updateMatter(patch)
      void reload()
    } catch {
      onToast?.(t.toastFailed)
      void reload()
    }
  }, [onToast, reload, t.toastFailed])

  const handleToggleStatus = useCallback(async (m: Matter) => {
    if (m.schedule) {
      if (isRoutineCompletedToday(m, today)) return
      await handleSave({ id: m.id, last_done_date: today })
      onToast?.(t.toastRoutineDoneToday)
      return
    }
    await handleSave({ id: m.id, status: m.status === 'done' ? 'active' : 'done' })
  }, [handleSave, onToast, t.toastRoutineDoneToday, today])

  const handleToggleScheduleActive = useCallback(async (m: Matter, next: boolean) => {
    await handleSave({ id: m.id, active: next })
  }, [handleSave])

  const handlePromoteToProject = useCallback(async (m: Matter) => {
    try {
      await updateMatter({ id: m.id, promote: true })
      if (editingId === m.id) setEditingId(null)
      await reload()
      onToast?.(t.toastPromoted)
    } catch {
      onToast?.(t.toastFailed)
    }
  }, [editingId, onToast, reload, t.toastFailed, t.toastPromoted])

  const commitDragDrop = useCallback(async (session: DragSession) => {
    // 1. Dropped onto dual archive/someday split action slot
    if (session.targetAction) {
      const nextStatus: MatterStatus = session.targetAction
      if (session.matter.status === nextStatus) return
      setMatters((prev) => prev.map((m) => (m.id === session.matter.id ? { ...m, status: nextStatus } : m)))
      await handleSave({ id: session.matter.id, status: nextStatus })
      return
    }

    const rawItems = dragContainersRef.current.get(session.targetContainerId) ?? []
    const siblings = rawItems.filter((x) => x.id !== session.matter.id)
    const nextOrder = computeInsertedOrder(siblings, session.targetIndex)
    const nextProjectId = session.targetProjectId === undefined ? session.matter.project_id : session.targetProjectId
    const restoreToActive = session.matter.status !== 'active' && !session.targetFolded
    const nextStatus: MatterStatus = restoreToActive ? 'active' : session.matter.status

    const projectChanged = nextProjectId !== session.matter.project_id
    const statusChanged = nextStatus !== session.matter.status
    const currentIndex = rawItems.findIndex((x) => x.id === session.matter.id)
    const sameSpot = !projectChanged && !statusChanged && currentIndex !== -1 && currentIndex === session.targetIndex
    if (sameSpot) return

    // Optimistic local update so drop has zero snap-back flicker
    setMatters((prev) =>
      prev
        .map((m) =>
          m.id === session.matter.id
            ? { ...m, project_id: nextProjectId, status: nextStatus, order: nextOrder }
            : m,
        )
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    )

    const patch: Parameters<typeof updateMatter>[0] = { id: session.matter.id, order: nextOrder }
    if (projectChanged) patch.project_id = nextProjectId
    if (statusChanged) patch.status = nextStatus
    await handleSave(patch)
  }, [handleSave])

  const captureFlipPositions = () => {
    const map = new Map<string, number>()
    for (const el of document.querySelectorAll<HTMLElement>('[data-drag-item]')) {
      const id = el.dataset.dragItem
      if (id) map.set(id, el.getBoundingClientRect().top)
    }
    flipPrevTopsRef.current = map
    const phEl = document.querySelector<HTMLElement>('[data-drag-placeholder]')
    if (phEl) {
      const r = phEl.getBoundingClientRect()
      flipPrevPlaceholderRef.current = { left: r.left, top: r.top }
    } else {
      flipPrevPlaceholderRef.current = null
    }
  }

  const startMatterPointerDrag = useCallback(
    (
      e: ReactPointerEvent<HTMLDivElement>,
      matter: Matter,
      initialContainerId: string,
      initialProjectId: string | null | undefined,
    ) => {
      if (e.button !== 0) return
      const targetEl = e.target as HTMLElement | null
      if (targetEl?.closest('button, input, textarea, a')) return

      const rowEl = e.currentTarget
      const rect = rowEl.getBoundingClientRect()
      const startX = e.clientX
      const startY = e.clientY
      const offsetX = startX - rect.left
      const offsetY = startY - rect.top
      const width = rect.width
      const height = rect.height
      let armed = false

      const computeTarget = (clientX: number, clientY: number): {
        containerId: string
        projectId: string | null | undefined
        folded: boolean
        index: number
        action: 'someday' | 'canceled' | null
      } => {
        // Check dual action slots first (Someday / Cancel)
        const actionNodes = Array.from(document.querySelectorAll<HTMLElement>('[data-drag-action]'))
        for (const node of actionNodes) {
          const r = node.getBoundingClientRect()
          if (clientX >= r.left - 4 && clientX <= r.right + 4 && clientY >= r.top - 6 && clientY <= r.bottom + 6) {
            const act = node.dataset.dragAction === 'canceled' ? 'canceled' : 'someday'
            return { containerId: '__action__', projectId: undefined, folded: true, index: 0, action: act }
          }
        }

        const nodes = Array.from(document.querySelectorAll<HTMLElement>('[data-drag-container]'))
        let chosen: HTMLElement | null = null
        let bestDist = Infinity
        for (const node of nodes) {
          const r = node.getBoundingClientRect()
          if (clientY >= r.top - 14 && clientY <= r.bottom + 14) {
            chosen = node
            break
          }
          const dist = clientY < r.top ? r.top - clientY : clientY - r.bottom
          if (dist < bestDist) {
            bestDist = dist
            chosen = node
          }
        }
        if (!chosen) {
          return { containerId: initialContainerId, projectId: initialProjectId, folded: matter.status !== 'active', index: 0, action: null }
        }
        const containerId = chosen.dataset.dragContainer || initialContainerId
        const hasProjectAttr = 'dragProjectId' in chosen.dataset
        const projectId = hasProjectAttr ? (chosen.dataset.dragProjectId || null) : undefined
        const folded = chosen.dataset.dragFolded === 'true'
        const itemNodes = Array.from(chosen.querySelectorAll<HTMLElement>('[data-drag-item]')).filter(
          (n) => n.dataset.dragItem !== matter.id,
        )
        let index = itemNodes.length
        for (let i = 0; i < itemNodes.length; i += 1) {
          const ir = itemNodes[i].getBoundingClientRect()
          if (clientY < ir.top + ir.height / 2) {
            index = i
            break
          }
        }
        return { containerId, projectId, folded, index, action: null }
      }

      const onMove = (ev: PointerEvent) => {
        if (!armed) {
          if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return
          armed = true
          suppressClickRef.current = true
          window.getSelection()?.removeAllRanges()
          document.body.style.userSelect = 'none'
          document.body.style.setProperty('-webkit-user-select', 'none')
          document.documentElement.style.cursor = 'grabbing'
          setEditingId(null)
        }
        ev.preventDefault()

        // 120fps direct GPU transform on the floating ghost card (zero React lag)
        const gx = ev.clientX - offsetX
        const gy = ev.clientY - offsetY
        if (ghostRef.current) {
          ghostRef.current.style.transform = `translate3d(${gx}px, ${gy}px, 0) scale(1.02)`
        }

        const hit = computeTarget(ev.clientX, ev.clientY)
        const prev = dragSessionRef.current
        if (
          prev
          && prev.targetContainerId === hit.containerId
          && prev.targetIndex === hit.index
          && prev.targetAction === hit.action
        ) {
          return
        }

        captureFlipPositions()
        const nextSession: DragSession = {
          matter,
          initialX: gx,
          initialY: gy,
          offsetX,
          offsetY,
          width,
          height,
          targetContainerId: hit.containerId,
          targetProjectId: hit.projectId,
          targetFolded: hit.folded,
          targetIndex: hit.index,
          targetAction: hit.action,
        }
        dragSessionRef.current = nextSession
        setDragSession(nextSession)
      }

      const cleanup = () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onCancel)
        document.body.style.userSelect = ''
        document.body.style.removeProperty('-webkit-user-select')
        document.documentElement.style.cursor = ''
      }

      const onUp = () => {
        cleanup()
        const finalSession = dragSessionRef.current
        dragSessionRef.current = null
        setDragSession(null)
        if (armed && finalSession) {
          void commitDragDrop(finalSession)
          window.setTimeout(() => {
            suppressClickRef.current = false
          }, 80)
        }
      }

      const onCancel = () => {
        cleanup()
        dragSessionRef.current = null
        setDragSession(null)
        suppressClickRef.current = false
      }

      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onCancel)
    },
    [commitDragDrop],
  )

  const handleDelete = useCallback(async (ids: string[], opts?: { permanent?: boolean }) => {
    if (ids.length === 0) return
    try {
      await Promise.all(ids.map((id) => deleteMatter({ id, ...(opts?.permanent ? { permanent: true } : {}) })))
      if (editingId && ids.includes(editingId)) setEditingId(null)
      if (openProjectId && ids.includes(openProjectId)) setOpenProjectId(null)
      clearSelection()
      await reload()
      onToast?.(t.toastDeleted)
    } catch {
      onToast?.(t.toastFailed)
    }
  }, [clearSelection, editingId, onToast, openProjectId, reload, t.toastDeleted, t.toastFailed])

  const handleRestore = useCallback(async (ids: string[]) => {
    if (ids.length === 0) return
    try {
      await Promise.all(ids.map((id) => restoreMatter({ id })))
      clearSelection()
      await reload()
      onToast?.(t.toastRestored)
    } catch {
      onToast?.(t.toastFailed)
    }
  }, [clearSelection, onToast, reload, t.toastFailed, t.toastRestored])

  const handleBatchStatus = useCallback(async (items: ContextTarget[], status: MatterStatus) => {
    if (items.length === 0) return
    try {
      await Promise.all(items.map((entry) => updateMatter({ id: entry.item.id, kind: entry.kind, status })))
      clearSelection()
      await reload()
    } catch {
      onToast?.(t.toastFailed)
    }
  }, [clearSelection, onToast, reload, t.toastFailed])

  const handleCreateDraft = useCallback(async (payload: {
    kind: 'matter' | 'project'
    title: string
    notes?: string
    status?: 'active' | 'someday'
    when?: string | null
    deadline?: string | null
    rrule?: string | null
    active?: boolean
    checklist?: ChecklistItem[]
    areas?: string[]
  }) => {
    try {
      const targetProjectId = payload.kind === 'matter' ? (creatingProjectId ?? openProjectId ?? null) : null
      if (payload.kind === 'project') {
        const { checklist: initialMatters, ...projPayload } = payload
        const res = await createMatter(projPayload)
        const newProjId = res.item?.id
        if (newProjId && initialMatters && initialMatters.length > 0) {
          for (const item of initialMatters) {
            if (item.title.trim()) {
              await createMatter({ kind: 'matter', title: item.title.trim(), project_id: newProjId })
            }
          }
        }
        await reload()
        if (newProjId) {
          setTab('projects')
          setOpenUnfiled(false)
          setOpenProjectId(newProjId)
        }
        return
      }

      const basePayload = targetProjectId ? { ...payload, project_id: targetProjectId } : payload
      const finalPayload = !targetProjectId
        && !openUnfiled
        && (tab === 'today' || tab === 'schedule')
        && !basePayload.when
        && !basePayload.rrule
        && basePayload.status !== 'someday'
        ? { ...basePayload, when: today }
        : basePayload
      await createMatter(finalPayload)
      setCreatingProjectId(null)
      await reload()
    } catch {
      onToast?.(t.toastFailed)
    }
  }, [creatingProjectId, onToast, openProjectId, openUnfiled, reload, t.toastFailed, tab, today])

  const renderMatterRow = (
    m: Matter,
    opts?: {
      showProjectBadge?: boolean
      dragContainerId?: string
      dragProjectId?: string | null
    },
  ) => {
    if (editingId === m.id) {
      return (
        <MatterEditorCard
          key={m.id}
          matter={m}
          availableAreas={availableAreas}
          today={today}
          t={t}
          onClose={() => setEditingId(null)}
          onSave={handleSave}
          onToggleStatus={handleToggleStatus}
          onToggleScheduleActive={handleToggleScheduleActive}
          onOpenRef={onOpenRef}
        />
      )
    }

    const isRoutine = Boolean(m.schedule)
    const isTrashed = Boolean(m.deleted_at)
    const isSelected = selectedIds.has(m.id)
    const isDone = m.status === 'done' || m.status === 'canceled'
    const doneToday = isRoutine && isRoutineCompletedToday(m, today)
    const scheduledWhen = isRoutine ? projectScheduleWhen(m.schedule, today) : null
    const effectiveWhen = m.when
      ? (splitWhen(m.when).time ? m.when : combineWhen(splitWhen(m.when).date, splitWhen(scheduledWhen).time) ?? m.when)
      : scheduledWhen
    const whenBadge = formatDateBadge(effectiveWhen, today, t)
    const deadlineBadge = formatDeadlineCountdown(m.deadline, today, t)
    const hasNotes = Boolean(m.notes)
    const pendingDelivery = isTrashed ? null : getPendingDelivery(m)
    const hasChecklist = (m.checklist?.length ?? 0) > 0
    const ownerProject = opts?.showProjectBadge && m.project_id ? projectById.get(m.project_id) : null
    const canDrag = !isTrashed && Boolean(opts?.dragContainerId)

    return (
      <div
        key={m.id}
        data-matter-selectable-id={m.id}
        data-drag-item={canDrag ? m.id : undefined}
        onPointerDown={
          canDrag && opts?.dragContainerId
            ? (e) => startMatterPointerDrag(e, m, opts.dragContainerId!, opts.dragProjectId)
            : undefined
        }
        onClick={(e) => {
          if (suppressClickRef.current) return
          handleSelectRow(m.id, e)
        }}
        onDoubleClick={() => {
          if (suppressClickRef.current || isTrashed) return
          clearSelection()
          setCreatingKind(null)
          setCreatingProjectId(null)
          setEditingId(m.id)
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          handleOpenMatterContextMenu(m, e.clientX, e.clientY)
        }}
        className={cn(
          'w-[calc(100%+24px)] -mx-3 flex cursor-pointer flex-col rounded-[10px] px-3 py-2 transition-colors select-none',
          isSelected ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-surface-hover)]',
        )}
      >
        <div className="flex min-h-[20px] items-center gap-3">
          {isTrashed ? (
            <span className="flex h-4 w-4 shrink-0 items-center justify-center text-[var(--text-muted)] opacity-70">
              <Trash2 className="h-3.5 w-3.5" />
            </span>
          ) : (
            <MatterCheckbox
              checked={isRoutine ? doneToday : m.status === 'done'}
              variant={m.status === 'canceled' ? 'canceled' : m.status === 'someday' ? 'someday' : 'default'}
              onToggle={() => void handleToggleStatus(m)}
              title={
                isRoutine
                  ? doneToday
                    ? t.routineDoneToday
                    : t.routineMarkToday
                  : isDone
                    ? t.markActive
                    : t.markDone
              }
            />
          )}

          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <span
              className={cn(
                'truncate text-[14px] leading-snug',
                isTrashed || m.status === 'canceled'
                  ? 'text-[var(--text-muted)] line-through'
                  : m.status === 'done' || m.status === 'someday' || (isRoutine && !m.schedule?.active)
                    ? 'text-[var(--text-muted)]'
                    : 'text-[var(--text-primary)]',
              )}
            >
              {m.title}
            </span>
            {hasNotes && <FileText aria-hidden="true" className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />}
            {hasChecklist && <ListTodo aria-hidden="true" className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />}
            {pendingDelivery && (
              pendingDelivery.refs.length > 0 ? (
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation()
                    onOpenRef?.(pendingDelivery.refs[0])
                  }}
                  title={pendingDelivery.summary}
                  className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full bg-[var(--accent-primary-soft)] px-2 text-[11px] font-medium leading-none text-[var(--accent-primary)] hover:bg-[var(--accent-primary)]/20 transition-colors cursor-pointer"
                >
                  <img src={whaleLogoMarkUrl} alt="" aria-hidden="true" className="h-3 w-3 shrink-0 rounded-full object-contain" />
                  <span className="max-w-[120px] truncate">{formatRefBasename(pendingDelivery.refs[0])}</span>
                  {pendingDelivery.refs.length > 1 && (
                    <span className="opacity-75">+{pendingDelivery.refs.length - 1}</span>
                  )}
                </button>
              ) : (
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation()
                    setCreatingKind(null)
                    setCreatingProjectId(null)
                    setEditingId(m.id)
                  }}
                  title={pendingDelivery.summary}
                  className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full bg-[var(--accent-primary-soft)] px-2 text-[11px] font-medium leading-none text-[var(--accent-primary)] hover:bg-[var(--accent-primary)]/20 transition-colors cursor-pointer"
                >
                  <img src={whaleLogoMarkUrl} alt="" aria-hidden="true" className="h-3 w-3 shrink-0 rounded-full object-contain" />
                  <span>{t.deliveredTag}</span>
                </button>
              )
            )}
            {isRoutine && (
              <span
                className={cn(
                  'inline-flex shrink-0 items-center',
                  m.schedule?.active ? 'text-[var(--accent-primary)]' : 'text-[var(--text-muted)] opacity-55',
                )}
              >
                <RotateCw aria-hidden="true" className="h-3 w-3" />
              </span>
            )}
            {!isRoutine && whenBadge?.time && <Bell aria-hidden="true" className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />}
            {!selectedArea && (m.areas || []).map((a) => (
              <span
                key={a}
                style={tagOutlineStyle(a)}
                className="inline-flex h-4 shrink-0 items-center rounded-full border px-2 text-[10.5px] leading-none"
              >
                {a}
              </span>
            ))}
          </div>

          <div className="flex shrink-0 items-center gap-2.5 text-[12px] leading-none">
            {isTrashed && m.deleted_at ? (
              <span className="tabular-nums text-[var(--text-muted)]">
                {t.trashDaysLeft(String(trashDaysRemaining(m.deleted_at)))}
              </span>
            ) : (
              <>
                {!isRoutine && deadlineBadge && !isDone && (
                  <span
                    className={cn(
                      'inline-flex items-center gap-1 tabular-nums',
                      deadlineBadge.tone === 'overdue'
                        ? 'font-medium text-[var(--status-danger)]'
                        : deadlineBadge.tone === 'today'
                          ? 'font-medium text-[var(--status-warning)]'
                          : 'text-[var(--text-muted)]',
                    )}
                  >
                    <Flag className="h-3 w-3" />
                    <span>{deadlineBadge.text}</span>
                  </span>
                )}
                {(isRoutine || !deadlineBadge) && whenBadge && !isDone && (tab !== 'today' && tab !== 'schedule' || whenBadge.time) && (
                  <span
                    className={cn(
                      'tabular-nums',
                      whenBadge.tone === 'overdue'
                        ? 'font-medium text-[var(--status-danger)]'
                        : whenBadge.tone === 'today'
                          ? 'font-medium text-[var(--accent-primary)]'
                          : 'text-[var(--text-muted)]',
                    )}
                  >
                    {(tab === 'today' || tab === 'schedule') && whenBadge.time ? whenBadge.time : whenBadge.text}
                  </span>
                )}
              </>
            )}
          </div>
        </div>

        {ownerProject && (
          <div className="mt-0.5 pl-7 truncate text-[12px] leading-tight text-[var(--text-muted)]">
            {ownerProject.title}
          </div>
        )}
      </div>
    )
  }

  const renderProjectRow = (p: MatterProject) => {
    const isTrashed = Boolean(p.deleted_at)
    const isSelected = selectedIds.has(p.id)
    const isCanceled = p.status === 'canceled'
    const isMuted = p.status === 'done' || p.status === 'canceled' || p.status === 'someday'
    return (
      <div
        key={p.id}
        data-matter-selectable-id={p.id}
        onClick={(e) => {
          if (isTrashed || e.metaKey || e.ctrlKey || e.shiftKey) {
            handleSelectRow(p.id, e)
            return
          }
          clearSelection()
          setCreatingKind(null)
          setEditingId(null)
          setOpenProjectId(p.id)
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          handleOpenProjectContextMenu(p, e.clientX, e.clientY)
        }}
        className={cn(
          'group/sec w-[calc(100%+24px)] -mx-3 flex cursor-pointer items-center gap-3 rounded-[10px] px-3 py-2 transition-colors select-none',
          isSelected ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-surface-hover)]',
        )}
      >
        {isTrashed ? (
          <span className="flex h-4 w-4 shrink-0 items-center justify-center text-[var(--text-muted)] opacity-70">
            <Trash2 className="h-3.5 w-3.5" />
          </span>
        ) : (
          <ProjectProgressRing
            ratio={p.progress.ratio}
            status={p.status}
            title={`${p.progress.done}/${p.progress.total}`}
          />
        )}
        <div className="flex min-w-0 flex-1 items-center gap-0.5">
          <span
            className={cn(
              'truncate text-[14px] font-medium leading-snug',
              isTrashed || isCanceled
                ? 'text-[var(--text-muted)] line-through'
                : isMuted
                  ? 'text-[var(--text-muted)]'
                  : 'text-[var(--text-primary)]',
            )}
          >
            {p.title}
          </span>
          {!isTrashed && (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] opacity-0 transition-opacity group-hover/sec:opacity-100" />
          )}
        </div>
        {isTrashed && p.deleted_at && (
          <span className="shrink-0 text-[12px] tabular-nums text-[var(--text-muted)]">
            {t.trashDaysLeft(String(trashDaysRemaining(p.deleted_at)))}
          </span>
        )}
      </div>
    )
  }

  const renderDraggableItems = (
    containerId: string,
    items: Matter[],
    opts?: { showProjectBadge?: boolean; dragProjectId?: string | null },
  ) => {
    dragContainersRef.current.set(containerId, items)
    const isTarget = dragSession?.targetContainerId === containerId && !dragSession.targetAction
    const visible = dragSession ? items.filter((x) => x.id !== dragSession.matter.id) : items
    const nodes: ReactNode[] = []
    const insertAt = isTarget ? Math.max(0, Math.min(dragSession.targetIndex, visible.length)) : -1

    for (let i = 0; i <= visible.length; i += 1) {
      if (i === insertAt && dragSession) {
        nodes.push(
          <div
            key="__drag-placeholder"
            data-drag-placeholder="true"
            style={{ height: dragSession.height }}
            className="w-[calc(100%+24px)] -mx-3 rounded-[10px] bg-[var(--bg-surface-hover)]/75 shadow-[inset_0_2px_10px_rgba(0,0,0,0.20)] will-change-transform"
          />,
        )
      }
      if (i < visible.length) {
        nodes.push(
          renderMatterRow(visible[i], {
            showProjectBadge: opts?.showProjectBadge,
            dragContainerId: containerId,
            dragProjectId: opts?.dragProjectId,
          }),
        )
      }
    }
    return nodes
  }

  const activeOpenProject = openProjectId ? projects.find((p) => p.id === openProjectId) ?? null : null
  const inDetailView = Boolean(activeOpenProject || openUnfiled)
  const somedayCount = somedayProjects.length + somedayMatters.length

  return (
    <>
      <PageShell
        title={inDetailView ? null : t.title}
        icon={inDetailView ? undefined : <Target className="h-[22px] w-[22px]" />}
        iconColor="var(--nav-goals)"
        size="reading"
        contentKey={activeOpenProject ? `project:${activeOpenProject.id}` : openUnfiled ? 'unfiled' : `tab:${tab}`}
        leading={
          inDetailView ? (
            <ChromePill
              onClick={() => {
                setEditingId(null)
                setCreatingKind(null)
                setOpenProjectId(null)
                setOpenUnfiled(false)
              }}
              className="gap-1 pl-2.5 pr-3.5 text-[13px] font-medium"
            >
              <ChevronLeft className="h-4 w-4" />
              <span>{t.tabProjects}</span>
            </ChromePill>
          ) : undefined
        }
        center={
          <TopSegmentedTabs
            value={tab}
            onChange={(next) => {
              setOpenProjectId(null)
              setOpenUnfiled(false)
              setEditingId(null)
              setCreatingKind(null)
              setTab(next)
            }}
            ariaLabel={t.title}
            options={[
              { value: 'today', label: t.tabToday },
              { value: 'schedule', label: t.tabSchedule },
              { value: 'projects', label: t.tabProjects },
              { value: 'completed', label: t.tabCompleted },
            ]}
          />
        }
        trailing={
          inDetailView ? (
            <Button
              variant="chrome"
              size="icon"
              title={t.newMatter}
              aria-label={t.newMatter}
              onClick={() => {
                setEditingId(null)
                setCreatingKind('matter')
              }}
            >
              <Plus className="h-4 w-4" />
            </Button>
          ) : tab !== 'completed' ? (
            <div className="relative flex items-center">
              <Button
                variant="chrome"
                size="icon"
                data-matter-add-trigger
                title={t.newMatter}
                aria-label={t.newMatter}
                onClick={() => setAddMenuOpen((v) => !v)}
              >
                <Plus className="h-4 w-4" />
              </Button>
              {addMenuOpen && (
                <PopoverMenu
                  data-matter-add-menu
                  className="absolute right-0 top-[44px] z-40 min-w-[148px] space-y-0.5"
                >
                  <PopoverMenuItem
                    onClick={() => {
                      setAddMenuOpen(false)
                      setEditingId(null)
                      setCreatingKind('matter')
                    }}
                  >
                    <Plus className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
                    <span>{t.newMatter}</span>
                  </PopoverMenuItem>
                  <PopoverMenuItem
                    onClick={() => {
                      setAddMenuOpen(false)
                      setEditingId(null)
                      setTab('projects')
                      setCreatingKind('project')
                    }}
                  >
                    <FolderKanban className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
                    <span>{t.newProject}</span>
                  </PopoverMenuItem>
                </PopoverMenu>
              )}
            </div>
          ) : undefined
        }
      >
        {loading ? (
          <div role="status" className="py-12 text-center text-[13px] text-[var(--text-secondary)]">
            {t.loading}
          </div>
        ) : error ? (
          <div className="flex flex-col items-center gap-3 py-12 text-center">
            <div className="text-[13px] text-[var(--status-danger)]">{error}</div>
            <Button variant="chrome" size="sm" onClick={() => void reload()}>
              {t.retry}
            </Button>
          </div>
        ) : activeOpenProject ? (
          <ProjectDetailCanvas
            project={activeOpenProject}
            matters={matters.filter((m) => !m.deleted_at && m.project_id === activeOpenProject.id)}
            t={t}
            hasExpandedMatter={Boolean(editingId)}
            creating={creatingKind === 'matter'}
            today={today}
            availableAreas={availableAreas}
            draggingActiveMatter={Boolean(dragSession && dragSession.matter.status === 'active')}
            draggingFoldedMatter={Boolean(dragSession && dragSession.matter.status !== 'active')}
            activeDropAction={dragSession?.targetAction ?? null}
            onCancelCreate={() => setCreatingKind(null)}
            onCreateMatter={handleCreateDraft}
            onBack={() => {
              setEditingId(null)
              setCreatingKind(null)
              setOpenProjectId(null)
            }}
            onSave={handleSave}
            onOpenProjectContextMenu={handleOpenProjectContextMenu}
            renderActiveList={(items) =>
              renderDraggableItems(activeOpenProject.id, items, { dragProjectId: activeOpenProject.id })
            }
            renderFoldedList={(items) =>
              renderDraggableItems(`folded:${activeOpenProject.id}`, items, { dragProjectId: activeOpenProject.id })
            }
          />
        ) : openUnfiled ? (
          <UnfiledDetailCanvas
            activeMatters={unfiledMatters}
            somedayMatters={somedayMatters}
            somedayProjects={somedayProjects}
            loggedMatters={completedMatters}
            t={t}
            hasExpandedMatter={Boolean(editingId)}
            creating={creatingKind === 'matter'}
            today={today}
            availableAreas={availableAreas}
            draggingActiveMatter={Boolean(dragSession && dragSession.matter.status === 'active')}
            draggingFoldedMatter={Boolean(dragSession && dragSession.matter.status !== 'active')}
            activeDropAction={dragSession?.targetAction ?? null}
            onCancelCreate={() => setCreatingKind(null)}
            onCreateMatter={handleCreateDraft}
            onBack={() => {
              setEditingId(null)
              setCreatingKind(null)
              setOpenUnfiled(false)
            }}
            renderActiveList={(items) =>
              renderDraggableItems('unfiled', items, { dragProjectId: null })
            }
            renderFoldedList={(items) =>
              renderDraggableItems('folded:unfiled', items, { dragProjectId: null })
            }
            renderProjectRow={renderProjectRow}
          />
        ) : (
          <>
            {/* Shared Things-style Area filter bar directly under page title */}
            {tab !== 'completed' && availableAreas.length >= 1 && (() => {
              const primaryAreas = availableAreas.slice(0, 5)
              const overflowAreas = availableAreas.slice(5)
              const overflowSelected = Boolean(selectedArea && overflowAreas.includes(selectedArea))
              return (
                <div className="-mt-3 mb-6 flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSelectedArea(null)}
                    className={cn(
                      'rounded-full px-2.5 py-0.5 text-[12px] transition-colors cursor-pointer',
                      selectedArea === null
                        ? 'bg-[var(--bg-pill)] font-medium text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    {t.areaAll}
                  </button>
                  {primaryAreas.map((area) => {
                    const active = selectedArea === area
                    const idx = hashTagIndex(area)
                    return (
                      <button
                        key={area}
                        type="button"
                        onClick={() => setSelectedArea((cur) => (cur === area ? null : area))}
                        style={active ? tagPillStyle(area) : undefined}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12px] transition-colors cursor-pointer',
                          active
                            ? 'font-medium'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                        )}
                      >
                        <span
                          aria-hidden="true"
                          style={{ backgroundColor: `var(--tag-${idx}-fg)` }}
                          className="h-1.5 w-1.5 shrink-0 rounded-full opacity-80"
                        />
                        <span>{area}</span>
                      </button>
                    )
                  })}
                  {overflowAreas.length > 0 && (
                    <div className="relative" data-area-overflow>
                      <button
                        type="button"
                        onClick={() => setAreaOverflowOpen((v) => !v)}
                        title={t.areaMore}
                        aria-label={t.areaMore}
                        className={cn(
                          'flex h-6 items-center gap-1 rounded-full px-2 text-[12px] transition-colors cursor-pointer',
                          overflowSelected
                            ? 'bg-[var(--bg-pill)] font-medium text-[var(--text-primary)]'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                        )}
                      >
                        {overflowSelected ? <span>{selectedArea}</span> : <MoreHorizontal className="h-3.5 w-3.5" />}
                      </button>
                      {areaOverflowOpen && (
                        <PopoverMenu className="absolute left-0 top-7 z-40 min-w-[144px] space-y-0.5">
                          {overflowAreas.map((area) => (
                            <PopoverMenuItem
                              key={area}
                              onClick={() => {
                                setSelectedArea((cur) => (cur === area ? null : area))
                                setAreaOverflowOpen(false)
                              }}
                              className="justify-between"
                            >
                              <span className="truncate">{area}</span>
                              {selectedArea === area && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />}
                            </PopoverMenuItem>
                          ))}
                        </PopoverMenu>
                      )}
                    </div>
                  )}
                </div>
              )
            })()}

            {tab === 'today' ? (() => {
              const todayOneShot = todayMatters.filter((m) => !m.schedule)
              const todayRoutines = todayMatters.filter((m) => Boolean(m.schedule))
              return (
                <div>
                  {creatingKind === 'matter' && (
                    <NewDraftCard
                      kind="matter"
                      today={today}
                      area={selectedArea}
                      availableAreas={availableAreas}
                      t={t}
                      onCancel={() => setCreatingKind(null)}
                      onCreate={handleCreateDraft}
                    />
                  )}
                  {todayMatters.length > 0 ? (
                    <div className="space-y-8">
                      {todayOneShot.length > 0 && (
                        <section>
                          <SectionHeading title={t.todayTodoLabel} />
                          <div data-drag-container="today" className="space-y-0.5">
                            {renderDraggableItems('today', todayOneShot, { showProjectBadge: true })}
                          </div>
                        </section>
                      )}
                      {todayRoutines.length > 0 && (
                        <section>
                          <SectionHeading title={t.todayRoutinesLabel} />
                          <div data-drag-container="today-routines" className="space-y-0.5">
                            {renderDraggableItems('today-routines', todayRoutines, { showProjectBadge: true })}
                          </div>
                        </section>
                      )}
                    </div>
                  ) : !creatingKind && (
                    <p className="py-12 text-center text-[13.5px] text-[var(--text-muted)]">{t.emptyToday}</p>
                  )}
                </div>
              )
            })() : tab === 'schedule' ? (
              <div className="space-y-8">
                {/* Time Dimension Block 1: Today */}
                {(todayMatters.length > 0 || creatingKind === 'matter') && (
                  <section>
                    <SectionHeading title={t.sectionToday} />
                    {creatingKind === 'matter' && (
                      <NewDraftCard
                        kind="matter"
                        today={today}
                        area={selectedArea}
                        availableAreas={availableAreas}
                        t={t}
                        onCancel={() => setCreatingKind(null)}
                        onCreate={handleCreateDraft}
                      />
                    )}
                    <div className="space-y-0.5">
                      {todayMatters.map((m) => renderMatterRow(m, { showProjectBadge: true }))}
                    </div>
                  </section>
                )}

                {/* Time Dimension Block 2: Upcoming */}
                {upcomingGroups.length > 0 && (
                  <section className="space-y-6">
                    {upcomingGroups.map((g) => (
                      <div key={g.key}>
                        <SectionHeading title={g.label} />
                        <div className="space-y-0.5">
                          {g.items.map((m) => renderMatterRow(m, { showProjectBadge: true }))}
                        </div>
                      </div>
                    ))}
                  </section>
                )}

                {todayMatters.length === 0 && upcomingGroups.length === 0 && !creatingKind && (
                  <p className="py-12 text-center text-[13.5px] text-[var(--text-muted)]">{t.emptySchedule}</p>
                )}
              </div>
            ) : tab === 'projects' ? (
              <div className="space-y-8">
                {creatingKind && !creatingProjectId && (
                  <NewDraftCard
                    kind={creatingKind}
                    today={today}
                    area={selectedArea}
                    availableAreas={availableAreas}
                    t={t}
                    onCancel={() => setCreatingKind(null)}
                    onCreate={handleCreateDraft}
                  />
                )}

            {/* Space Dimension: each Project uses shared SectionHeader (only title+arrow clickable, right + adds matter) */}
            {activeProjects.map((p) => {
              const activeItems = matters.filter((m) => m.project_id === p.id && m.status === 'active')
              const isDropOver = dragSession?.targetContainerId === p.id

              return (
                <section
                  key={p.id}
                  data-drag-container={p.id}
                  data-drag-project-id={p.id}
                  className={cn(
                    'rounded-[12px] transition-colors',
                    isDropOver && '-mx-3 bg-[var(--accent-primary)]/5 px-3 py-2',
                  )}
                >
                  <SectionHeader
                    title={p.title}
                    icon={
                      <ProjectProgressRing
                        ratio={p.progress.ratio}
                        status={p.status}
                        title={`${p.progress.done}/${p.progress.total}`}
                      />
                    }
                    onClick={() => {
                      setCreatingKind(null)
                      setCreatingProjectId(null)
                      setEditingId(null)
                      setOpenProjectId(p.id)
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      handleOpenProjectContextMenu(p, e.clientX, e.clientY)
                    }}
                    tags={
                      !selectedArea && (p.areas || []).length > 0 ? (
                        <>
                          {(p.areas || []).map((a) => (
                            <span
                              key={a}
                              className="shrink-0 rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[10.5px] leading-none text-[var(--text-muted)]"
                            >
                              {a}
                            </span>
                          ))}
                        </>
                      ) : undefined
                    }
                    trailing={
                      <button
                        type="button"
                        title={t.newMatter}
                        aria-label={t.newMatter}
                        onClick={() => {
                          setEditingId(null)
                          setCreatingProjectId(p.id)
                          setCreatingKind('matter')
                        }}
                        className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] opacity-0 transition-opacity hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] group-hover/row:opacity-100 cursor-pointer"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    }
                  />

                  {creatingKind === 'matter' && creatingProjectId === p.id && (
                    <NewDraftCard
                      kind="matter"
                      today={today}
                      area={selectedArea}
                      availableAreas={availableAreas}
                      t={t}
                      onCancel={() => {
                        setCreatingKind(null)
                        setCreatingProjectId(null)
                      }}
                      onCreate={handleCreateDraft}
                    />
                  )}

                  {(activeItems.length > 0 || isDropOver) && (
                    <div className="space-y-0.5">
                      {renderDraggableItems(p.id, activeItems, { dragProjectId: p.id })}
                    </div>
                  )}
                </section>
              )
            })}

            {/* Unfiled standalone matters (uses shared SectionHeader; also magnetic drop zone) */}
            {(unfiledMatters.length > 0 || somedayCount > 0 || Boolean(dragSession?.matter.project_id)) && (
              <section
                data-drag-container="unfiled"
                data-drag-project-id=""
                className={cn(
                  'rounded-[12px] transition-colors',
                  dragSession?.targetContainerId === 'unfiled' && '-mx-3 bg-[var(--accent-primary)]/5 px-3 py-2',
                )}
              >
                <SectionHeader
                  title={t.sectionUnfiled}
                  onClick={() => {
                    setCreatingKind(null)
                    setCreatingProjectId(null)
                    setEditingId(null)
                    setOpenUnfiled(true)
                  }}
                />
                {(unfiledMatters.length > 0 || dragSession?.targetContainerId === 'unfiled') ? (
                  <div className="space-y-0.5">
                    {renderDraggableItems('unfiled', unfiledMatters, { dragProjectId: null })}
                  </div>
                ) : dragSession?.matter.project_id ? (
                  <div className="rounded-[10px] border border-dashed border-[var(--border-subtle)] px-3 py-3 text-center text-[12px] text-[var(--text-muted)]">
                    {t.dropToUnfile}
                  </div>
                ) : null}
              </section>
            )}

            {activeProjects.length === 0 && unfiledMatters.length === 0 && somedayCount === 0 && !creatingKind && (
              <p className="py-12 text-center text-[13.5px] text-[var(--text-muted)]">{t.emptyProjects}</p>
            )}
          </div>
        ) : (() => {
          const archiveCutoffMs = Date.now() - 7 * 86400000
          const isArchivedItem = (item: { status: MatterStatus; completed_at?: string; updated_at: string }) => {
            if (item.status === 'canceled') return true
            const ts = Date.parse(item.completed_at || item.updated_at)
            return !Number.isNaN(ts) && ts < archiveCutoffMs
          }
          const recentProjects = completedProjects.filter((p) => !isArchivedItem(p))
          const recentMatters = completedMatters.filter((m) => !isArchivedItem(m))
          const archivedProjects = completedProjects.filter((p) => isArchivedItem(p))
          const archivedMatters = completedMatters.filter((m) => isArchivedItem(m))
          const archivedCount = archivedProjects.length + archivedMatters.length
          const trashCount = trashProjects.length + trashMatters.length
          const totalCount = completedProjects.length + completedMatters.length + trashCount

          return (
            <div className="space-y-6">
              {totalCount === 0 ? (
                <p className="py-12 text-center text-[13.5px] text-[var(--text-muted)]">{t.emptyCompleted}</p>
              ) : (
                <>
                  {(recentProjects.length > 0 || recentMatters.length > 0) && (
                    <section className="space-y-1">
                      <SectionHeader title={t.completedSectionLabel} />
                      <div className="space-y-0.5">
                        {recentProjects.map(renderProjectRow)}
                        {recentMatters.map((m) => renderMatterRow(m, { showProjectBadge: true }))}
                      </div>
                    </section>
                  )}
                  {archivedCount > 0 && (
                    <section className="space-y-1">
                      <button
                        type="button"
                        onClick={() => setArchivedOpen((v) => !v)}
                        className="-ml-2 inline-flex items-center gap-1 rounded-[6px] border border-transparent px-2 py-1 text-[12px] font-medium text-[var(--text-muted)] transition-colors hover:border-[var(--border-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        {archivedOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                        <span>{t.archivedSection(String(archivedCount))}</span>
                      </button>
                      {archivedOpen && (
                        <div className="space-y-0.5 pt-1">
                          {archivedProjects.map(renderProjectRow)}
                          {archivedMatters.map((m) => renderMatterRow(m, { showProjectBadge: true }))}
                        </div>
                      )}
                    </section>
                  )}
                  {trashCount > 0 && (
                    <section className="space-y-1">
                      <button
                        type="button"
                        onClick={() => setTrashOpen((v) => !v)}
                        className="-ml-2 inline-flex items-center gap-1 rounded-[6px] border border-transparent px-2 py-1 text-[12px] font-medium text-[var(--text-muted)] transition-colors hover:border-[var(--border-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        {trashOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                        <span>{t.trashSection(String(trashCount))}</span>
                      </button>
                      {trashOpen && (
                        <div className="space-y-0.5 pt-1">
                          {trashProjects.map(renderProjectRow)}
                          {trashMatters.map((m) => renderMatterRow(m, { showProjectBadge: true }))}
                        </div>
                      )}
                    </section>
                  )}
                </>
              )}
            </div>
          )
        })()}
          </>
        )}
      </PageShell>

      {dragSession && typeof document !== 'undefined' && createPortal(
        <div
          ref={ghostRef}
          style={{
            left: 0,
            top: 0,
            width: dragSession.width,
            transform: `translate3d(${dragSession.initialX}px, ${dragSession.initialY}px, 0) scale(1.02)`,
          }}
          className="fixed z-[95] pointer-events-none flex items-center gap-3 rounded-[10px] bg-[var(--focus-card-bg)] px-3 py-2 shadow-[0_20px_44px_rgba(0,0,0,0.36),0_6px_16px_rgba(0,0,0,0.22)] select-none will-change-transform"
        >
          <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border border-[var(--border-strong)]" />
          <span className="min-w-0 flex-1 truncate text-[14px] leading-snug text-[var(--text-primary)]">
            {dragSession.matter.title}
          </span>
        </div>,
        document.body,
      )}

      {contextMenu && (
        <ItemContextMenu
          targets={contextMenu.targets}
          x={contextMenu.x}
          y={contextMenu.y}
          t={t}
          onClose={() => setContextMenu(null)}
          onSave={handleSave}
          onBatchStatus={handleBatchStatus}
          onPromote={handlePromoteToProject}
          onToggleScheduleActive={handleToggleScheduleActive}
          onRestore={handleRestore}
          onDelete={handleDelete}
          onBringToChat={onBringToChat}
        />
      )}
    </>
  )
}
