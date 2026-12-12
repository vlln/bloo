import * as React from 'react'
import {
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Pause,
  Play,
  Star,
  Timer,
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

export interface MiniCalendarLabels {
  today: string
  tomorrow: string
  clear: string
  weekdays: string[]
  monthYear: (year: string, month: string) => string
  monthShort?: (month: string) => string
  backToToday?: string
  inputPlaceholder?: string
}

export interface MiniCalendarPopoverProps {
  value: string // '' | 'YYYY-MM-DD' | 'YYYY-MM-DDTHH:MM'
  todayStr: string
  labels: MiniCalendarLabels
  /** Optional natural date/time parser; when provided, renders a seamless borderless input at top. */
  onQuery?: (query: string) => MiniCalendarQueryCandidate[]
  /** Optional stopwatch trigger on right of input that appends nearest upcoming whole hour. */
  onAppendTime?: (currentQuery: string) => { text: string; selectStart: number; selectEnd: number }
  appendTimeTitle?: string
  onSelect: (next: string) => void
  className?: string
}

export type RepeatPopoverUnit = 'daily' | 'weekdays' | 'weekly' | 'monthly'

export interface RepeatPopoverValue {
  unit: RepeatPopoverUnit
  interval: number
  until: string | null
}

export interface RepeatPopoverProps {
  value: RepeatPopoverValue | null
  active?: boolean
  todayStr: string
  calendarLabels: MiniCalendarLabels
  labels: {
    weekdays: string
    everyPrefix: string
    unitDay: string
    unitWeek: string
    unitMonth: string
    stopLabel: string
    stopTitle: string
    stopNever: string
    pause?: string
    resume?: string
    clear: string
  }
  onChange: (next: RepeatPopoverValue | null) => void
  onToggleActive?: () => void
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

function formatShortIsoDate(iso: string, todayStr: string): string {
  const parts = iso.split('-')
  if (parts.length !== 3) return iso
  const [y, m, d] = parts
  return y === todayStr.slice(0, 4) ? `${Number(m)}/${Number(d)}` : `${y}/${Number(m)}/${Number(d)}`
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
 * Supports parent-controlled `waterfallMode` so entering waterfall cleanly replaces
 * outer quick-picks (Things 3 replacement style).
 */
function CalendarGrid({
  selectedDate,
  todayStr,
  labels,
  waterfallMode,
  onEnterWaterfall,
  onPickDate,
}: {
  selectedDate: string
  todayStr: string
  labels: MiniCalendarLabels
  waterfallMode: boolean
  onEnterWaterfall: () => void
  onPickDate: (iso: string) => void
}) {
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
    if (!waterfallMode) initializedScrollRef.current = false
  }, [waterfallMode])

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
            className="max-h-[212px] overflow-y-auto scroll-none"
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
                onClick={onEnterWaterfall}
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
 * - Seamless borderless top quick-input with optional stopwatch (`Timer`) icon that appends
 *   the nearest upcoming whole hour and selects `HH:MM` for instant typing
 * - Default 3-week rolling strip starting from Today (★)
 * - Clicking `>` replaces the popover body with the bidirectionally infinite waterfall calendar
 */
export function MiniCalendarPopover({
  value,
  todayStr,
  labels,
  onQuery,
  onAppendTime,
  appendTimeTitle,
  onSelect,
  className,
}: MiniCalendarPopoverProps) {
  const selectedDate = dateOnly(value)
  const [waterfallMode, setWaterfallMode] = React.useState(false)
  const [query, setQuery] = React.useState('')
  const [activeIdx, setActiveIdx] = React.useState(0)
  const inputRef = React.useRef<HTMLInputElement>(null)

  const tomorrowStr = React.useMemo(() => addDaysIso(todayStr, 1), [todayStr])

  const candidates = React.useMemo(() => {
    if (!onQuery || !query.trim()) return []
    return onQuery(query.trim())
  }, [onQuery, query])

  const showingCandidates = Boolean(onQuery && query.trim().length > 0)

  const handleAppendTime = () => {
    if (!onAppendTime) return
    const next = onAppendTime(query)
    setWaterfallMode(false)
    setQuery(next.text)
    setActiveIdx(0)
    requestAnimationFrame(() => {
      const el = inputRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(next.selectStart, next.selectEnd)
    })
  }

  return (
    <PopoverMenu
      className={cn('w-[220px] p-2', className)}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Seamless borderless quick-input + optional stopwatch trigger */}
      {onQuery && (
        <div className="mb-1.5 flex items-center gap-1.5 border-b border-[var(--border-subtle)]/70 px-1.5 pb-1.5 pt-0.5">
          <Calendar className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          <input
            ref={inputRef}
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
          {onAppendTime && (
            <button
              type="button"
              onClick={handleAppendTime}
              title={appendTimeTitle}
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <Timer className="h-3.5 w-3.5" />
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
      ) : waterfallMode ? (
        <>
          <CalendarGrid
            selectedDate={selectedDate}
            todayStr={todayStr}
            labels={labels}
            waterfallMode
            onEnterWaterfall={() => setWaterfallMode(true)}
            onPickDate={onSelect}
          />
          {value && (
            <button
              type="button"
              onClick={() => onSelect('')}
              className="mt-1.5 w-full rounded-[6px] bg-[var(--bg-surface-hover)]/75 py-1 text-center text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              {labels.clear}
            </button>
          )}
        </>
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
              waterfallMode={false}
              onEnterWaterfall={() => setWaterfallMode(true)}
              onPickDate={onSelect}
            />
          </div>

          {value && (
            <button
              type="button"
              onClick={() => onSelect('')}
              className="mt-2 w-full rounded-[6px] bg-[var(--bg-surface-hover)]/75 py-1 text-center text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              {labels.clear}
            </button>
          )}
        </>
      )}
    </PopoverMenu>
  )
}

/**
 * Minimal standalone Liquid Glass Repeat popover:
 * - Main view: inline `Every [N] [d|w|mo]` + `Weekdays` row + `Ends · Never ›` row
 * - Clicking `Ends` replaces the popover body with the compact calendar picker (Things 3 replacement style)
 */
export function RepeatPopover({
  value,
  active,
  todayStr,
  calendarLabels,
  labels,
  onChange,
  onToggleActive,
  className,
}: RepeatPopoverProps) {
  const [view, setView] = React.useState<'main' | 'until'>('main')
  const [untilWaterfall, setUntilWaterfall] = React.useState(false)
  const [intervalInput, setIntervalInput] = React.useState(() =>
    String(value?.interval ?? 1),
  )
  const [customUnit, setCustomUnit] = React.useState<'daily' | 'weekly' | 'monthly'>(() => {
    const u = value?.unit
    return u === 'weekly' || u === 'monthly' ? u : 'daily'
  })

  React.useEffect(() => {
    if (!value) return
    setIntervalInput(String(value.interval))
    if (value.unit !== 'weekdays') setCustomUnit(value.unit)
  }, [value?.interval, value?.unit])

  const currentUntil = value?.until ?? null
  const parsedN = Math.max(1, Math.min(99, Number.parseInt(intervalInput, 10) || 1))
  const customUnits: Array<{ unit: 'daily' | 'weekly' | 'monthly'; label: string }> = [
    { unit: 'daily', label: labels.unitDay },
    { unit: 'weekly', label: labels.unitWeek },
    { unit: 'monthly', label: labels.unitMonth },
  ]

  if (view === 'until') {
    return (
      <PopoverMenu
        className={cn('w-[220px] p-2', className)}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-1.5 flex items-center border-b border-[var(--border-subtle)]/70 px-1 pb-1.5 pt-0.5">
          <button
            type="button"
            onClick={() => {
              setUntilWaterfall(false)
              setView('main')
            }}
            className="inline-flex items-center gap-1 text-[12.5px] font-medium text-[var(--text-primary)] hover:text-[var(--accent-primary)] transition-colors cursor-pointer"
          >
            <ChevronLeft className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>{labels.stopTitle}</span>
          </button>
        </div>

        <CalendarGrid
          selectedDate={currentUntil ?? ''}
          todayStr={todayStr}
          labels={calendarLabels}
          waterfallMode={untilWaterfall}
          onEnterWaterfall={() => setUntilWaterfall(true)}
          onPickDate={(iso) => {
            const base: RepeatPopoverValue = value ?? {
              unit: customUnit,
              interval: parsedN,
              until: null,
            }
            onChange({ ...base, until: iso })
            setUntilWaterfall(false)
            setView('main')
          }}
        />

        {currentUntil && (
          <button
            type="button"
            onClick={() => {
              if (value) onChange({ ...value, until: null })
              setUntilWaterfall(false)
              setView('main')
            }}
            className="mt-2 w-full rounded-[6px] bg-[var(--bg-surface-hover)]/75 py-1 text-center text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            {labels.stopNever}
          </button>
        )}
      </PopoverMenu>
    )
  }

  const isWeekdays = value?.unit === 'weekdays'
  const isCustomSelected = Boolean(value && value.unit !== 'weekdays')

  return (
    <PopoverMenu
      className={cn('w-[220px] p-2', className)}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Inline custom interval: Every [ 1 ]  d | w | mo */}
      <div className="flex items-center justify-between gap-1.5 px-2 py-1">
        <div className="flex items-center gap-1.5">
          <span className="text-[12.5px] text-[var(--text-secondary)]">
            {labels.everyPrefix}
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
                onChange({ unit: customUnit, interval: n, until: currentUntil })
              }
            }}
            onBlur={() => {
              const n = Math.max(1, Math.min(99, Number.parseInt(intervalInput, 10) || 1))
              setIntervalInput(String(n))
            }}
            className={cn(
              'h-[22px] w-8 rounded-[5px] bg-[var(--bg-surface-hover)] text-center text-[12px] font-medium tabular-nums outline-none ring-1 transition-colors',
              isCustomSelected
                ? 'text-[var(--text-primary)] ring-[var(--border-strong)]'
                : 'text-[var(--text-secondary)] ring-transparent focus:ring-[var(--border-strong)]',
            )}
          />
        </div>

        <div className="inline-flex items-center gap-0.5 rounded-[6px] bg-[var(--bg-surface-hover)]/60 p-0.5">
          {customUnits.map((u) => {
            const selected = isCustomSelected && value?.unit === u.unit
            return (
              <button
                key={u.unit}
                type="button"
                onClick={() => {
                  setCustomUnit(u.unit)
                  onChange({ unit: u.unit, interval: parsedN, until: currentUntil })
                }}
                className={cn(
                  'rounded-[4px] px-1.5 py-0.5 text-[11.5px] font-medium transition-colors cursor-pointer',
                  selected
                    ? 'bg-[var(--bg-surface-active)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                )}
              >
                {u.label}
              </button>
            )
          })}
        </div>
      </div>

      {/* Weekdays option */}
      <PopoverMenuItem
        onClick={() => {
          onChange({ unit: 'weekdays', interval: 1, until: currentUntil })
        }}
        className="mt-0.5 justify-between"
      >
        <span>{labels.weekdays}</span>
        {isWeekdays && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />}
      </PopoverMenuItem>

      {/* Stop condition row — replaces popover body with Calendar on click */}
      <div className="my-1.5 border-t border-[var(--border-subtle)]/70" />
      <PopoverMenuItem
        onClick={() => {
          setUntilWaterfall(false)
          setView('until')
        }}
        className="justify-between"
      >
        <span className="inline-flex items-center gap-2">
          <Calendar className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          <span>{labels.stopLabel}</span>
        </span>
        <span className="inline-flex items-center gap-1 text-[11.5px]">
          {currentUntil ? (
            <>
              <span className="font-medium text-[var(--accent-primary)] tabular-nums">
                {formatShortIsoDate(currentUntil, todayStr)}
              </span>
              <span
                role="button"
                tabIndex={-1}
                onClick={(e) => {
                  e.stopPropagation()
                  if (value) onChange({ ...value, until: null })
                }}
                aria-label={calendarLabels.clear}
                className="rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3 w-3" />
              </span>
            </>
          ) : (
            <>
              <span className="text-[var(--text-muted)]">{labels.stopNever}</span>
              <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            </>
          )}
        </span>
      </PopoverMenuItem>

      {/* Pause/Resume & Clear when active */}
      {value && (
        <>
          {onToggleActive && labels.pause && labels.resume && (
            <PopoverMenuItem onClick={onToggleActive} className="mt-0.5">
              {active ? (
                <Pause className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              ) : (
                <Play className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
              )}
              <span>{active ? labels.pause : labels.resume}</span>
            </PopoverMenuItem>
          )}
          <button
            type="button"
            onClick={() => onChange(null)}
            className="mt-1.5 w-full rounded-[6px] bg-[var(--bg-surface-hover)]/75 py-1 text-center text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            {labels.clear}
          </button>
        </>
      )}
    </PopoverMenu>
  )
}
