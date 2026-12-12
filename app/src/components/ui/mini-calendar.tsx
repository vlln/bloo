import * as React from 'react'
import {
  Calendar,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Pause,
  Play,
  RotateCw,
  Star,
  X,
} from 'lucide-react'
import { PopoverMenu, PopoverMenuItem } from '@/components/ui/popover-menu'
import { cn } from '@/lib/utils'

export interface MiniCalendarQueryCandidate {
  id: string
  label: string
  hint?: string
  value: string
}

export type MiniCalendarRepeatUnit = 'daily' | 'weekdays' | 'weekly' | 'monthly'

export interface MiniCalendarRepeatValue {
  unit: MiniCalendarRepeatUnit
  interval: number
  until: string | null
}

export interface MiniCalendarRepeatProps {
  value: MiniCalendarRepeatValue | null
  active?: boolean
  /** Open directly into the Repeat sub-view (e.g. when clicking the repeat chip). */
  initialOpen?: boolean
  labels: {
    title: string
    daily: string
    weekdays: string
    weekly: string
    monthly: string
    everyPrefix: string
    unitDay: string
    unitWeek: string
    unitMonth: string
    stopLabel: string
    stopNever: string
    stopOnDate: string
    untilShort: (dateStr: string) => string
    pause?: string
    resume?: string
    clear: string
  }
  onChange: (next: MiniCalendarRepeatValue | null) => void
  onToggleActive?: () => void
}

export interface MiniCalendarPopoverProps {
  value: string // '' | 'YYYY-MM-DD' | 'YYYY-MM-DDTHH:MM'
  todayStr: string
  labels: {
    today: string
    tomorrow: string
    clear: string
    weekdays: string[]
    monthYear: (year: string, month: string) => string
    monthShort?: (month: string) => string
    backToToday?: string
    inputPlaceholder?: string
  }
  /** Optional natural date/time parser; when provided, renders a seamless borderless input at top. */
  onQuery?: (query: string) => MiniCalendarQueryCandidate[]
  /** Optional integrated Repeat sub-view triggered from the right side of the date input. */
  repeat?: MiniCalendarRepeatProps
  onSelect: (next: string) => void
  className?: string
}

const ROW_H = 28

function parseIsoUtc(iso: string): Date {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!m) return new Date()
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
}

function addDaysIso(baseIso: string, delta: number): string {
  const d = parseIsoUtc(baseIso)
  d.setUTCDate(d.getUTCDate() + delta)
  return d.toISOString().slice(0, 10)
}

function dateOnly(value: string): string {
  const m = value.match(/^(\d{4}-\d{2}-\d{2})/)
  return m ? m[1] : ''
}

type RollingCell =
  | { kind: 'empty'; key: string }
  | { kind: 'day'; key: string; iso: string; day: number; isToday: boolean }
  | { kind: 'next'; key: string }

interface WaterfallDay {
  iso: string
  day: number
  month: number
  isToday: boolean
  isPast: boolean
  isFirstOfMonth: boolean
  topBoundary: boolean
  leftBoundary: boolean
}

/**
 * Reusable 3-week rolling strip + bidirectionally infinite waterfall calendar grid.
 * Shared between the primary Date view (`when`) and the on-demand Repeat Stop-Date picker (`until`).
 */
function CalendarGrid({
  selectedDate,
  todayStr,
  labels,
  onPickDate,
  compactHeight,
}: {
  selectedDate: string
  todayStr: string
  labels: MiniCalendarPopoverProps['labels']
  onPickDate: (iso: string) => void
  compactHeight?: boolean
}) {
  const [waterfallMode, setWaterfallMode] = React.useState(false)
  const [weekRange, setWeekRange] = React.useState({ start: -12, end: 52 })
  const [isScrolling, setIsScrolling] = React.useState(false)
  const [hudYm, setHudYm] = React.useState<{ y: number; m: number } | null>(null)
  const [awayDir, setAwayDir] = React.useState<'above' | 'below' | null>(null)
  const scrollRef = React.useRef<HTMLDivElement>(null)
  const pendingPrependRef = React.useRef(0)
  const initializedScrollRef = React.useRef(false)
  const scrollTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)

  const todayMondayIso = React.useMemo(() => {
    const todayDate = parseIsoUtc(todayStr)
    const todayCol = (todayDate.getUTCDay() + 6) % 7
    return addDaysIso(todayStr, -todayCol)
  }, [todayStr])

  const rollingCells = React.useMemo<RollingCell[]>(() => {
    const todayDate = parseIsoUtc(todayStr)
    const todayCol = (todayDate.getUTCDay() + 6) % 7
    const list: RollingCell[] = []
    for (let i = 0; i < todayCol; i += 1) {
      list.push({ kind: 'empty', key: `e-${i}` })
    }
    const daySlots = 21 - todayCol - 1
    for (let offset = 0; offset < daySlots; offset += 1) {
      const iso = addDaysIso(todayStr, offset)
      list.push({
        kind: 'day',
        key: iso,
        iso,
        day: Number(iso.slice(8, 10)),
        isToday: offset === 0,
      })
    }
    list.push({ kind: 'next', key: 'waterfall' })
    return list
  }, [todayStr])

  const waterfallDays = React.useMemo<WaterfallDay[]>(() => {
    if (!waterfallMode) return []
    const totalWeeks = weekRange.end - weekRange.start
    const startIso = addDaysIso(todayMondayIso, weekRange.start * 7)
    const totalDays = totalWeeks * 7
    const out: WaterfallDay[] = []
    for (let i = 0; i < totalDays; i += 1) {
      const iso = addDaysIso(startIso, i)
      const month = Number(iso.slice(5, 7))
      const day = Number(iso.slice(8, 10))
      const col = i % 7
      const prevWeekMonth = i >= 7 ? out[i - 7].month : month
      out.push({
        iso,
        day,
        month,
        isToday: iso === todayStr,
        isPast: iso < todayStr,
        isFirstOfMonth: day === 1,
        topBoundary: i >= 7 && month !== prevWeekMonth,
        leftBoundary: day === 1 && col > 0,
      })
    }
    return out
  }, [todayMondayIso, todayStr, waterfallMode, weekRange.end, weekRange.start])

  React.useLayoutEffect(() => {
    const el = scrollRef.current
    if (!waterfallMode || !el) return
    if (!initializedScrollRef.current) {
      initializedScrollRef.current = true
      el.scrollTop = Math.max(0, (0 - weekRange.start - 1) * ROW_H)
      return
    }
    if (pendingPrependRef.current > 0) {
      el.scrollTop += pendingPrependRef.current * ROW_H
      pendingPrependRef.current = 0
    }
  }, [waterfallMode, weekRange.start])

  React.useEffect(() => {
    return () => {
      if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current)
    }
  }, [])

  const handleWaterfallScroll = React.useCallback(() => {
    const el = scrollRef.current
    if (!el) return

    if (el.scrollTop < ROW_H * 4) {
      pendingPrependRef.current += 26
      setWeekRange((r) => ({ ...r, start: r.start - 26 }))
    } else if (el.scrollHeight - el.scrollTop - el.clientHeight < ROW_H * 6) {
      setWeekRange((r) => ({ ...r, end: r.end + 26 }))
    }

    const midWeek = weekRange.start + Math.floor((el.scrollTop + el.clientHeight / 2) / ROW_H)
    const midIso = addDaysIso(todayMondayIso, midWeek * 7 + 3)
    setHudYm({ y: Number(midIso.slice(0, 4)), m: Number(midIso.slice(5, 7)) })
    setIsScrolling(true)
    if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current)
    scrollTimerRef.current = setTimeout(() => setIsScrolling(false), 360)

    const todayTop = (0 - weekRange.start) * ROW_H
    if (todayTop + ROW_H < el.scrollTop) setAwayDir('above')
    else if (todayTop > el.scrollTop + el.clientHeight) setAwayDir('below')
    else setAwayDir(null)
  }, [todayMondayIso, weekRange.start])

  const scrollBackToToday = React.useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const targetTop = Math.max(0, (0 - weekRange.start - 1) * ROW_H)
    el.scrollTo({ top: targetTop, behavior: 'smooth' })
  }, [weekRange.start])

  if (waterfallMode) {
    return (
      <div>
        <div className="grid grid-cols-7 border-b border-[var(--border-subtle)]/80 pb-1 text-center text-[10px] font-semibold text-[var(--text-muted)]">
          {labels.weekdays.map((wd) => (
            <span key={wd}>{wd}</span>
          ))}
        </div>

        <div className="relative mt-1">
          <div
            ref={scrollRef}
            onScroll={handleWaterfallScroll}
            className={cn(
              'overflow-y-auto scroll-none',
              compactHeight ? 'max-h-[160px]' : 'max-h-[212px]',
            )}
          >
            <div
              className={cn(
                'grid grid-cols-7 text-center text-[12px] font-semibold tabular-nums transition-opacity duration-150',
                isScrolling ? 'opacity-15' : 'opacity-100',
              )}
            >
              {waterfallDays.map((c) => {
                const selected = selectedDate === c.iso
                const monthTag = labels.monthShort ? labels.monthShort(String(c.month)) : String(c.month)
                return (
                  <button
                    key={c.iso}
                    type="button"
                    onClick={() => onPickDate(c.iso)}
                    className={cn(
                      'relative flex h-[28px] w-full flex-col items-center justify-center transition-colors cursor-pointer',
                      c.topBoundary && 'border-t border-[var(--border-subtle)]',
                      c.leftBoundary && 'border-l border-[var(--border-subtle)]',
                      selected
                        ? 'rounded-[5px] bg-[var(--accent-primary)] text-white'
                        : c.isPast
                          ? 'text-[var(--text-muted)]/45 hover:bg-[var(--bg-surface-hover)]'
                          : 'text-[var(--text-primary)] hover:rounded-[5px] hover:bg-[var(--bg-surface-hover)]',
                    )}
                  >
                    {c.isToday ? (
                      <Star
                        className={cn(
                          'h-3 w-3 fill-current',
                          selected ? 'text-white' : 'text-[var(--text-muted)]',
                        )}
                      />
                    ) : c.isFirstOfMonth ? (
                      <>
                        <span
                          className={cn(
                            'text-[8.5px] leading-none',
                            selected ? 'text-white/90' : 'text-[var(--text-secondary)]',
                          )}
                        >
                          {monthTag}
                        </span>
                        <span className="leading-[13px]">{c.day}</span>
                      </>
                    ) : (
                      <span>{c.day}</span>
                    )}
                  </button>
                )
              })}
            </div>
          </div>

          {isScrolling && hudYm && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <span className="text-[17px] font-semibold tracking-tight text-[var(--text-primary)] tabular-nums">
                {labels.monthYear(String(hudYm.y), String(hudYm.m))}
              </span>
            </div>
          )}
        </div>

        {labels.backToToday && (
          <button
            type="button"
            onClick={scrollBackToToday}
            className="mt-1.5 flex w-full items-center justify-center gap-1 border-t border-[var(--border-subtle)]/70 pt-1.5 pb-0.5 text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            {awayDir === 'above' ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : awayDir === 'below' ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <Star className="h-3 w-3 fill-current text-[var(--nav-feed)]" />
            )}
            <span>{labels.backToToday}</span>
          </button>
        )}
      </div>
    )
  }

  return (
    <div>
      <div className="mb-0.5 grid grid-cols-7 text-center text-[10px] font-semibold text-[var(--text-muted)]">
        {labels.weekdays.map((wd) => (
          <span key={wd} className="py-0.5">{wd}</span>
        ))}
      </div>

      <div className="grid grid-cols-7 gap-y-0.5 text-center text-[12px] font-semibold tabular-nums">
        {rollingCells.map((c) => {
          if (c.kind === 'empty') {
            return <span key={c.key} className="h-[22px]" />
          }
          if (c.kind === 'next') {
            return (
              <button
                key={c.key}
                type="button"
                onClick={() => {
                  initializedScrollRef.current = false
                  setWaterfallMode(true)
                }}
                className="mx-auto flex h-[22px] w-[26px] items-center justify-center rounded-[5px] text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            )
          }
          const selected = selectedDate === c.iso
          return (
            <button
              key={c.key}
              type="button"
              onClick={() => onPickDate(c.iso)}
              className={cn(
                'mx-auto flex h-[22px] w-[26px] items-center justify-center rounded-[5px] transition-colors cursor-pointer',
                selected
                  ? 'bg-[var(--accent-primary)] text-white'
                  : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]',
              )}
            >
              {c.isToday ? (
                <Star
                  className={cn(
                    'h-3 w-3 fill-current',
                    selected ? 'text-white' : 'text-[var(--text-muted)]',
                  )}
                />
              ) : (
                c.day
              )}
            </button>
          )
        })}
      </div>
    </div>
  )
}

/**
 * Compact Things 3-style mini calendar popover:
 * - Seamless borderless top quick-input (reuses natural date/time parser)
 * - Optional right-side `↻` trigger that switches into an integrated `← Repeat` sub-view
 *   with frequency presets, custom interval (`Every N d/w/mo`), and an on-demand Stop-Date calendar
 * - Default 3-week rolling strip starting from Today (★) + infinite waterfall calendar
 */
export function MiniCalendarPopover({
  value,
  todayStr,
  labels,
  onQuery,
  repeat,
  onSelect,
  className,
}: MiniCalendarPopoverProps) {
  const selectedDate = dateOnly(value)
  const [subView, setSubView] = React.useState<'date' | 'repeat'>(
    repeat?.initialOpen ? 'repeat' : 'date',
  )
  const [query, setQuery] = React.useState('')
  const [activeIdx, setActiveIdx] = React.useState(0)

  // Repeat sub-view local draft controls
  const [intervalInput, setIntervalInput] = React.useState(() =>
    String(repeat?.value?.interval ?? 1),
  )
  const [customUnit, setCustomUnit] = React.useState<'daily' | 'weekly' | 'monthly'>(() => {
    const u = repeat?.value?.unit
    return u === 'weekly' || u === 'monthly' ? u : 'daily'
  })
  const [stopCalendarOpen, setStopCalendarOpen] = React.useState(() =>
    Boolean(repeat?.value?.until),
  )

  React.useEffect(() => {
    if (!repeat?.value) return
    setIntervalInput(String(repeat.value.interval))
    if (repeat.value.unit !== 'weekdays') {
      setCustomUnit(repeat.value.unit)
    }
  }, [repeat?.value?.interval, repeat?.value?.unit])

  const tomorrowStr = React.useMemo(() => addDaysIso(todayStr, 1), [todayStr])

  const candidates = React.useMemo(() => {
    if (!onQuery || !query.trim()) return []
    return onQuery(query.trim())
  }, [onQuery, query])

  const showingCandidates = Boolean(onQuery && query.trim().length > 0)

  const commitRepeat = (next: MiniCalendarRepeatValue) => {
    repeat?.onChange(next)
  }

  const currentUntil = repeat?.value?.until ?? null
  const isCustomActive = Boolean(
    repeat?.value && repeat.value.unit !== 'weekdays' && repeat.value.interval > 1,
  )

  if (subView === 'repeat' && repeat) {
    const presets: Array<{ unit: MiniCalendarRepeatUnit; label: string }> = [
      { unit: 'daily', label: repeat.labels.daily },
      { unit: 'weekdays', label: repeat.labels.weekdays },
      { unit: 'weekly', label: repeat.labels.weekly },
      { unit: 'monthly', label: repeat.labels.monthly },
    ]
    const customUnits: Array<{ unit: 'daily' | 'weekly' | 'monthly'; label: string }> = [
      { unit: 'daily', label: repeat.labels.unitDay },
      { unit: 'weekly', label: repeat.labels.unitWeek },
      { unit: 'monthly', label: repeat.labels.unitMonth },
    ]
    const parsedN = Math.max(1, Math.min(99, Number.parseInt(intervalInput, 10) || 1))

    return (
      <PopoverMenu
        className={cn('w-[224px] p-2', className)}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Sub-view header: ← Repeat */}
        <div className="mb-2 flex items-center justify-between border-b border-[var(--border-subtle)]/70 pb-1.5">
          <button
            type="button"
            onClick={() => setSubView('date')}
            className="inline-flex items-center gap-1 rounded-[5px] px-1 py-0.5 text-[12px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors cursor-pointer"
          >
            <ChevronLeft className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>{repeat.labels.title}</span>
          </button>
        </div>

        {/* Upper section: Quick 4 presets */}
        <div className="grid grid-cols-2 gap-1">
          {presets.map((p) => {
            const active =
              repeat.value?.unit === p.unit
              && (p.unit === 'weekdays' || repeat.value.interval === 1)
            return (
              <button
                key={p.unit}
                type="button"
                onClick={() => {
                  setIntervalInput('1')
                  if (p.unit !== 'weekdays') setCustomUnit(p.unit)
                  commitRepeat({ unit: p.unit, interval: 1, until: currentUntil })
                }}
                className={cn(
                  'rounded-[6px] px-2 py-1.5 text-center text-[12px] font-medium transition-colors cursor-pointer',
                  active
                    ? 'bg-[var(--accent-primary)] text-white'
                    : 'bg-[var(--bg-pill)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]',
                )}
              >
                {p.label}
              </button>
            )
          })}
        </div>

        {/* Custom interval row: Every [ N ] [ d | w | mo ] */}
        <div className="mt-2 flex items-center justify-between gap-1.5 px-0.5">
          <div className="flex items-center gap-1.5">
            <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
              {repeat.labels.everyPrefix}
            </span>
            <input
              type="text"
              inputMode="numeric"
              value={intervalInput}
              onChange={(e) => {
                const digits = e.target.value.replace(/[^\d]/g, '').slice(0, 2)
                setIntervalInput(digits)
                const n = Number.parseInt(digits, 10)
                if (Number.isFinite(n) && n >= 1) {
                  commitRepeat({ unit: customUnit, interval: n, until: currentUntil })
                }
              }}
              onBlur={() => {
                const n = Math.max(1, Math.min(99, Number.parseInt(intervalInput, 10) || 1))
                setIntervalInput(String(n))
              }}
              className={cn(
                'h-[24px] w-9 rounded-[5px] bg-[var(--bg-pill)] text-center text-[12px] font-semibold tabular-nums outline-none ring-1 transition-colors',
                isCustomActive
                  ? 'text-[var(--accent-primary)] ring-[var(--accent-primary)]/45'
                  : 'text-[var(--text-primary)] ring-transparent focus:ring-[var(--accent-primary)]/45',
              )}
            />
          </div>

          <div className="inline-flex items-center rounded-[6px] bg-[var(--bg-pill)] p-0.5">
            {customUnits.map((u) => {
              const selected =
                repeat.value?.unit === u.unit
                || (!repeat.value && customUnit === u.unit)
                || (repeat.value?.unit === 'weekdays' && customUnit === u.unit)
              return (
                <button
                  key={u.unit}
                  type="button"
                  onClick={() => {
                    setCustomUnit(u.unit)
                    commitRepeat({ unit: u.unit, interval: parsedN, until: currentUntil })
                  }}
                  className={cn(
                    'rounded-[5px] px-2 py-0.5 text-[11.5px] font-medium transition-colors cursor-pointer',
                    selected && repeat.value?.unit === u.unit
                      ? 'bg-[var(--accent-primary)] text-white'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                  )}
                >
                  {u.label}
                </button>
              )
            })}
          </div>
        </div>

        {/* Lower section: Stop condition (Ends: Never / On date) */}
        <div className="mt-2.5 border-t border-[var(--border-subtle)]/70 pt-2">
          <div className="flex items-center justify-between gap-2 px-0.5">
            <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
              {repeat.labels.stopLabel}
            </span>
            <div className="inline-flex items-center rounded-[6px] bg-[var(--bg-pill)] p-0.5">
              <button
                type="button"
                onClick={() => {
                  setStopCalendarOpen(false)
                  if (repeat.value && repeat.value.until) {
                    commitRepeat({ ...repeat.value, until: null })
                  }
                }}
                className={cn(
                  'rounded-[5px] px-2 py-0.5 text-[11.5px] font-medium transition-colors cursor-pointer',
                  !stopCalendarOpen && !currentUntil
                    ? 'bg-[var(--accent-primary)] text-white'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                )}
              >
                {repeat.labels.stopNever}
              </button>
              <button
                type="button"
                onClick={() => setStopCalendarOpen(true)}
                className={cn(
                  'rounded-[5px] px-2 py-0.5 text-[11.5px] font-medium transition-colors cursor-pointer',
                  stopCalendarOpen || Boolean(currentUntil)
                    ? 'bg-[var(--accent-primary)] text-white'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                )}
              >
                {repeat.labels.stopOnDate}
              </button>
            </div>
          </div>

          {currentUntil && (
            <div className="mt-1.5 flex items-center justify-between rounded-[6px] bg-[var(--bg-pill)] px-2 py-1 text-[11.5px]">
              <span className="font-medium text-[var(--text-primary)] tabular-nums">
                {repeat.labels.untilShort(currentUntil)}
              </span>
              <button
                type="button"
                onClick={() => {
                  setStopCalendarOpen(false)
                  if (repeat.value) commitRepeat({ ...repeat.value, until: null })
                }}
                aria-label={labels.clear}
                className="rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          {stopCalendarOpen && (
            <div className="mt-2">
              <CalendarGrid
                selectedDate={currentUntil ?? ''}
                todayStr={todayStr}
                labels={labels}
                compactHeight
                onPickDate={(iso) => {
                  const base: MiniCalendarRepeatValue = repeat.value ?? {
                    unit: customUnit,
                    interval: parsedN,
                    until: null,
                  }
                  commitRepeat({ ...base, until: iso })
                }}
              />
            </div>
          )}
        </div>

        {/* Bottom actions: Pause/Resume & Remove repeat */}
        {repeat.value && (
          <div className="mt-2 space-y-1 border-t border-[var(--border-subtle)]/70 pt-2">
            {repeat.onToggleActive && repeat.labels.pause && repeat.labels.resume && (
              <PopoverMenuItem onClick={repeat.onToggleActive}>
                {repeat.active ? (
                  <Pause className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                ) : (
                  <Play className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
                )}
                <span>{repeat.active ? repeat.labels.pause : repeat.labels.resume}</span>
              </PopoverMenuItem>
            )}
            <button
              type="button"
              onClick={() => {
                setStopCalendarOpen(false)
                repeat.onChange(null)
              }}
              className="w-full rounded-[6px] bg-[var(--bg-pill)] py-1 text-center text-[12px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors cursor-pointer"
            >
              {repeat.labels.clear}
            </button>
          </div>
        )}
      </PopoverMenu>
    )
  }

  return (
    <PopoverMenu
      className={cn('w-[224px] p-2', className)}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Seamless borderless quick-input + optional right-side Repeat trigger */}
      {onQuery && (
        <div className="mb-1.5 flex items-center gap-1.5 border-b border-[var(--border-subtle)]/70 px-1.5 pb-1.5 pt-0.5">
          <Calendar className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setActiveIdx(0)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (showingCandidates && candidates.length > 0) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  setActiveIdx((i) => (i + 1) % candidates.length)
                  return
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  setActiveIdx((i) => (i - 1 + candidates.length) % candidates.length)
                  return
                }
                if (e.key === 'Enter') {
                  e.preventDefault()
                  const pick = candidates[Math.min(activeIdx, candidates.length - 1)]
                  if (pick) onSelect(pick.value)
                }
              }
            }}
            placeholder={labels.inputPlaceholder ?? labels.today}
            className="min-w-0 flex-1 bg-transparent text-[12.5px] font-medium text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
          />
          {repeat && (
            <button
              type="button"
              onClick={() => setSubView('repeat')}
              title={repeat.labels.title}
              className={cn(
                'flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] transition-colors cursor-pointer',
                repeat.value
                  ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              <RotateCw className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}

      {showingCandidates ? (
        <div className="max-h-[168px] space-y-0.5 overflow-y-auto scroll-none">
          {candidates.map((c, idx) => (
            <PopoverMenuItem
              key={c.id}
              active={idx === activeIdx}
              onMouseEnter={() => setActiveIdx(idx)}
              onClick={() => onSelect(c.value)}
              className="justify-between"
            >
              <span className="truncate">{c.label}</span>
              {c.hint && (
                <span
                  className={cn(
                    'shrink-0 text-[11.5px] tabular-nums',
                    idx === activeIdx ? 'text-white/85' : 'text-[var(--text-muted)]',
                  )}
                >
                  {c.hint}
                </span>
              )}
            </PopoverMenuItem>
          ))}
        </div>
      ) : (
        <>
          {/* Compact quick picks: Today / Tomorrow */}
          <div className="space-y-0.5">
            <PopoverMenuItem
              active={selectedDate === todayStr}
              onClick={() => onSelect(todayStr)}
            >
              <Star
                className={cn(
                  'h-3.5 w-3.5 shrink-0 fill-current',
                  selectedDate === todayStr ? 'text-white' : 'text-[var(--nav-feed)]',
                )}
              />
              <span>{labels.today}</span>
            </PopoverMenuItem>
            <PopoverMenuItem
              active={selectedDate === tomorrowStr}
              onClick={() => onSelect(tomorrowStr)}
            >
              <Calendar
                className={cn(
                  'h-3.5 w-3.5 shrink-0',
                  selectedDate === tomorrowStr ? 'text-white' : 'text-[var(--nav-goals)]',
                )}
              />
              <span>{labels.tomorrow}</span>
            </PopoverMenuItem>
          </div>

          <div className="mt-2">
            <CalendarGrid
              selectedDate={selectedDate}
              todayStr={todayStr}
              labels={labels}
              onPickDate={onSelect}
            />
          </div>

          {value && (
            <button
              type="button"
              onClick={() => onSelect('')}
              className="mt-2 w-full rounded-[6px] bg-[var(--bg-pill)] py-1 text-center text-[12px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors cursor-pointer"
            >
              {labels.clear}
            </button>
          )}
        </>
      )}
    </PopoverMenu>
  )
}
