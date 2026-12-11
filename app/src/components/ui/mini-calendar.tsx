import * as React from 'react'
import { Calendar, ChevronDown, ChevronRight, ChevronUp, Star } from 'lucide-react'
import { cn } from '@/lib/utils'

export interface MiniCalendarQueryCandidate {
  id: string
  label: string
  hint?: string
  value: string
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
 * Compact Things 3-style mini calendar popover:
 * - Seamless borderless top quick-input (reuses natural date/time parser)
 * - Solid elevated surface (`--focus-card-bg`) with crisp 10px corners
 * - Default 3-week rolling strip starting from Today (★)
 * - Clicking `>` expands into a bidirectionally infinite waterfall calendar with
 *   a scroll-time Year/Month overlay and a `Back to Today` jump button
 */
export function MiniCalendarPopover({
  value,
  todayStr,
  labels,
  onQuery,
  onSelect,
  className,
}: MiniCalendarPopoverProps) {
  const selectedDate = dateOnly(value)
  const [waterfallMode, setWaterfallMode] = React.useState(false)
  const [query, setQuery] = React.useState('')
  const [activeIdx, setActiveIdx] = React.useState(0)

  // Infinite waterfall state
  const [weekRange, setWeekRange] = React.useState({ start: -12, end: 52 })
  const [isScrolling, setIsScrolling] = React.useState(false)
  const [hudYm, setHudYm] = React.useState<{ y: number; m: number } | null>(null)
  const [awayDir, setAwayDir] = React.useState<'above' | 'below' | null>(null)
  const scrollRef = React.useRef<HTMLDivElement>(null)
  const pendingPrependRef = React.useRef(0)
  const initializedScrollRef = React.useRef(false)
  const scrollTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)

  const tomorrowStr = React.useMemo(() => addDaysIso(todayStr, 1), [todayStr])
  const todayMondayIso = React.useMemo(() => {
    const todayDate = parseIsoUtc(todayStr)
    const todayCol = (todayDate.getUTCDay() + 6) % 7
    return addDaysIso(todayStr, -todayCol)
  }, [todayStr])

  const candidates = React.useMemo(() => {
    if (!onQuery || !query.trim()) return []
    return onQuery(query.trim())
  }, [onQuery, query])

  // 3-week rolling strip starting at current week's Today (Mon=0..Sun=6), last cell = `>`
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

  // Continuous bidirectional waterfall weeks [weekRange.start .. weekRange.end)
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

  // Position scroll on Today's week when opening waterfall, and keep position steady on prepend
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

    // Infinite prepend / append
    if (el.scrollTop < ROW_H * 4) {
      pendingPrependRef.current += 26
      setWeekRange((r) => ({ ...r, start: r.start - 26 }))
    } else if (el.scrollHeight - el.scrollTop - el.clientHeight < ROW_H * 6) {
      setWeekRange((r) => ({ ...r, end: r.end + 26 }))
    }

    // Center-viewport Year & Month HUD while scrolling
    const midWeek = weekRange.start + Math.floor((el.scrollTop + el.clientHeight / 2) / ROW_H)
    const midIso = addDaysIso(todayMondayIso, midWeek * 7 + 3)
    setHudYm({ y: Number(midIso.slice(0, 4)), m: Number(midIso.slice(5, 7)) })
    setIsScrolling(true)
    if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current)
    scrollTimerRef.current = setTimeout(() => setIsScrolling(false), 360)

    // Back to Today indicator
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

  const showingCandidates = Boolean(onQuery && query.trim().length > 0)

  return (
    <div
      className={cn(
        'w-[214px] rounded-[10px] border border-[var(--border-subtle)] bg-[var(--focus-card-bg)] p-2 text-[12.5px] shadow-[var(--focus-card-shadow)] select-none animate-popover-in',
        className,
      )}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Seamless borderless quick-input */}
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
            className="w-full bg-transparent text-[12.5px] font-medium text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
          />
        </div>
      )}

      {showingCandidates ? (
        <div className="max-h-[168px] space-y-0.5 overflow-y-auto scroll-none">
          {candidates.map((c, idx) => (
            <button
              key={c.id}
              type="button"
              onMouseEnter={() => setActiveIdx(idx)}
              onClick={() => onSelect(c.value)}
              className={cn(
                'flex w-full items-center justify-between gap-2 rounded-[6px] px-2 py-1 text-left text-[12.5px] font-semibold transition-colors cursor-pointer',
                idx === activeIdx
                  ? 'bg-[var(--accent-primary)] text-white'
                  : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]',
              )}
            >
              <span className="truncate">{c.label}</span>
              {c.hint && (
                <span
                  className={cn(
                    'shrink-0 text-[11.5px] font-medium tabular-nums',
                    idx === activeIdx ? 'text-white/85' : 'text-[var(--text-muted)]',
                  )}
                >
                  {c.hint}
                </span>
              )}
            </button>
          ))}
        </div>
      ) : waterfallMode ? (
        <div>
          {/* Sticky weekday header */}
          <div className="grid grid-cols-7 border-b border-[var(--border-subtle)]/80 pb-1 text-center text-[10px] font-semibold text-[var(--text-muted)]">
            {labels.weekdays.map((wd) => (
              <span key={wd}>{wd}</span>
            ))}
          </div>

          {/* Infinite bidirectional waterfall grid + scroll-time Year/Month HUD */}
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
                      onClick={() => onSelect(c.iso)}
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

            {/* Centered Year & Month HUD while scrolling */}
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

          {value && (
            <button
              type="button"
              onClick={() => onSelect('')}
              className="mt-1.5 w-full rounded-[6px] bg-[var(--bg-pill)] py-1 text-center text-[12px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors cursor-pointer"
            >
              {labels.clear}
            </button>
          )}
        </div>
      ) : (
        <>
          {/* Compact quick picks: Today / Tomorrow */}
          <div className="space-y-0.5">
            <button
              type="button"
              onClick={() => onSelect(todayStr)}
              className={cn(
                'flex w-full items-center gap-2 rounded-[6px] px-2 py-1 text-left text-[12.5px] font-semibold transition-colors cursor-pointer',
                selectedDate === todayStr
                  ? 'bg-[var(--accent-primary)] text-white'
                  : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]',
              )}
            >
              <Star
                className={cn(
                  'h-3.5 w-3.5 shrink-0 fill-current',
                  selectedDate === todayStr ? 'text-white' : 'text-[var(--nav-feed)]',
                )}
              />
              <span>{labels.today}</span>
            </button>
            <button
              type="button"
              onClick={() => onSelect(tomorrowStr)}
              className={cn(
                'flex w-full items-center gap-2 rounded-[6px] px-2 py-1 text-left text-[12.5px] font-semibold transition-colors cursor-pointer',
                selectedDate === tomorrowStr
                  ? 'bg-[var(--accent-primary)] text-white'
                  : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]',
              )}
            >
              <Calendar
                className={cn(
                  'h-3.5 w-3.5 shrink-0',
                  selectedDate === tomorrowStr ? 'text-white' : 'text-[var(--nav-goals)]',
                )}
              />
              <span>{labels.tomorrow}</span>
            </button>
          </div>

          {/* Weekday labels + 3-week rolling grid */}
          <div className="mt-2">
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
                    onClick={() => onSelect(c.iso)}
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
    </div>
  )
}
