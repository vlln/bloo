import * as React from 'react'
import { Calendar, ChevronLeft, ChevronRight, Star } from 'lucide-react'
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
    inputPlaceholder?: string
  }
  /** Optional natural date/time parser; when provided, renders a seamless borderless input at top. */
  onQuery?: (query: string) => MiniCalendarQueryCandidate[]
  onSelect: (next: string) => void
  className?: string
}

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
  | { kind: 'day'; key: string; iso: string; day: number; isToday: boolean; inMonth: boolean }
  | { kind: 'next'; key: string }

/**
 * Compact Things 3-style mini calendar popover:
 * - Seamless borderless top quick-input (reuses natural date/time parser)
 * - Solid elevated surface (`--focus-card-bg`) with crisp 10px corners
 * - Default 3-week rolling strip starting from Today (★), with `>` stepping into future months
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
  const [monthOffset, setMonthOffset] = React.useState(0)
  const [query, setQuery] = React.useState('')
  const [activeIdx, setActiveIdx] = React.useState(0)

  const tomorrowStr = React.useMemo(() => addDaysIso(todayStr, 1), [todayStr])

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
    const daySlots = 21 - todayCol - 1 // reserve final cell for `>`
    for (let offset = 0; offset < daySlots; offset += 1) {
      const iso = addDaysIso(todayStr, offset)
      const day = Number(iso.slice(8, 10))
      list.push({
        kind: 'day',
        key: iso,
        iso,
        day,
        isToday: offset === 0,
        inMonth: true,
      })
    }
    list.push({ kind: 'next', key: 'next-month' })
    return list
  }, [todayStr])

  // Future month grid when monthOffset > 0
  const { viewYear, viewMonth, monthCells } = React.useMemo(() => {
    const base = parseIsoUtc(todayStr)
    const first = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + monthOffset, 1))
    const y = first.getUTCFullYear()
    const m = first.getUTCMonth()
    const startOffset = (first.getUTCDay() + 6) % 7
    const daysInMonth = new Date(Date.UTC(y, m + 1, 0)).getUTCDate()
    const list: RollingCell[] = []
    for (let i = 0; i < startOffset; i += 1) {
      list.push({ kind: 'empty', key: `me-${i}` })
    }
    for (let day = 1; day <= daysInMonth; day += 1) {
      const iso = new Date(Date.UTC(y, m, day)).toISOString().slice(0, 10)
      list.push({ kind: 'day', key: iso, iso, day, isToday: iso === todayStr, inMonth: true })
    }
    return { viewYear: y, viewMonth: m, monthCells: list }
  }, [monthOffset, todayStr])

  const showingCandidates = Boolean(onQuery && query.trim().length > 0)
  const cells = monthOffset === 0 ? rollingCells : monthCells

  return (
    <div
      className={cn(
        'w-[210px] rounded-[10px] border border-[var(--border-subtle)] bg-[var(--focus-card-bg)] p-2 text-[12.5px] shadow-[var(--focus-card-shadow)] select-none animate-popover-in',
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
        <div className="max-h-[168px] space-y-0.5 overflow-y-auto scroll-hover">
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

          {/* Month header only when stepped beyond the default 3-week rolling strip */}
          {monthOffset > 0 && (
            <div className="mt-2 mb-1 flex items-center justify-between px-1">
              <span className="text-[11.5px] font-semibold text-[var(--text-primary)] tabular-nums">
                {labels.monthYear(String(viewYear), String(viewMonth + 1))}
              </span>
              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => setMonthOffset((n) => Math.max(0, n - 1))}
                  className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setMonthOffset((n) => n + 1)}
                  className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* Weekday labels + 3-week rolling grid */}
          <div className={cn(monthOffset === 0 ? 'mt-2' : '')}>
            <div className="mb-0.5 grid grid-cols-7 text-center text-[10px] font-semibold text-[var(--text-muted)]">
              {labels.weekdays.map((wd) => (
                <span key={wd} className="py-0.5">{wd}</span>
              ))}
            </div>

            <div className="grid grid-cols-7 gap-y-0.5 text-center text-[12px] font-semibold tabular-nums">
              {cells.map((c) => {
                if (c.kind === 'empty') {
                  return <span key={c.key} className="h-[22px]" />
                }
                if (c.kind === 'next') {
                  return (
                    <button
                      key={c.key}
                      type="button"
                      onClick={() => setMonthOffset(1)}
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
