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
  /** Optional natural date/time parser; when provided, renders a focused quick-input bar at top. */
  onQuery?: (query: string) => MiniCalendarQueryCandidate[]
  onSelect: (next: string) => void
  className?: string
}

function addDaysIso(baseIso: string, delta: number): string {
  const m = baseIso.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) return baseIso
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + delta))
  return d.toISOString().slice(0, 10)
}

function dateOnly(value: string): string {
  const m = value.match(/^(\d{4}-\d{2}-\d{2})/)
  return m ? m[1] : ''
}

function parseYm(value: string, fallbackIso: string): { year: number; month: number } {
  const src = dateOnly(value) || fallbackIso
  const m = src.match(/^(\d{4})-(\d{2})/)
  if (m) return { year: Number(m[1]), month: Number(m[2]) - 1 }
  const now = new Date()
  return { year: now.getFullYear(), month: now.getMonth() }
}

/**
 * Compact Things 3-style mini calendar popover with direct date/time quick input.
 * Uses crisp 10px corners, bold tabular dates, and zero redundant Someday clutter.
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
  const initial = parseYm(selectedDate, todayStr)
  const [viewYear, setViewYear] = React.useState(initial.year)
  const [viewMonth, setViewMonth] = React.useState(initial.month)
  const [query, setQuery] = React.useState('')
  const [activeIdx, setActiveIdx] = React.useState(0)

  const tomorrowStr = React.useMemo(() => addDaysIso(todayStr, 1), [todayStr])

  const candidates = React.useMemo(() => {
    if (!onQuery || !query.trim()) return []
    return onQuery(query.trim())
  }, [onQuery, query])

  const cells = React.useMemo(() => {
    const first = new Date(Date.UTC(viewYear, viewMonth, 1))
    // Monday = 0 ... Sunday = 6
    const startOffset = (first.getUTCDay() + 6) % 7
    const daysInMonth = new Date(Date.UTC(viewYear, viewMonth + 1, 0)).getUTCDate()
    const list: Array<{ iso: string; day: number; inMonth: boolean }> = []

    const prevDays = new Date(Date.UTC(viewYear, viewMonth, 0)).getUTCDate()
    for (let i = startOffset - 1; i >= 0; i -= 1) {
      const d = new Date(Date.UTC(viewYear, viewMonth - 1, prevDays - i))
      list.push({ iso: d.toISOString().slice(0, 10), day: prevDays - i, inMonth: false })
    }
    for (let day = 1; day <= daysInMonth; day += 1) {
      const d = new Date(Date.UTC(viewYear, viewMonth, day))
      list.push({ iso: d.toISOString().slice(0, 10), day, inMonth: true })
    }
    while (list.length % 7 !== 0) {
      const idx = list.length - startOffset - daysInMonth + 1
      const d = new Date(Date.UTC(viewYear, viewMonth + 1, idx))
      list.push({ iso: d.toISOString().slice(0, 10), day: idx, inMonth: false })
    }
    return list
  }, [viewYear, viewMonth])

  const stepMonth = (delta: number) => {
    const d = new Date(Date.UTC(viewYear, viewMonth + delta, 1))
    setViewYear(d.getUTCFullYear())
    setViewMonth(d.getUTCMonth())
  }

  const showingCandidates = Boolean(onQuery && query.trim().length > 0)

  return (
    <div
      className={cn(
        'liquid-glass-sheet !rounded-[10px] w-[216px] p-2 text-[12.5px] select-none animate-popover-in',
        className,
      )}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Direct date/time quick input */}
      {onQuery && (
        <div className="mb-1.5 flex items-center gap-1.5 rounded-[6px] bg-[var(--bg-canvas)]/75 px-2 py-1 ring-1 ring-[var(--border-subtle)] focus-within:ring-[var(--accent-primary)]/60">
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

          {/* Tight high-contrast 7-column calendar grid */}
          <div className="mt-2">
            <div className="mb-1 flex items-center justify-between px-1">
              <span className="text-[11.5px] font-semibold text-[var(--text-primary)] tabular-nums">
                {labels.monthYear(String(viewYear), String(viewMonth + 1))}
              </span>
              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => stepMonth(-1)}
                  className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => stepMonth(1)}
                  className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="mb-0.5 grid grid-cols-7 text-center text-[10px] font-semibold text-[var(--text-muted)]">
              {labels.weekdays.map((wd) => (
                <span key={wd} className="py-0.5">{wd}</span>
              ))}
            </div>

            <div className="grid grid-cols-7 gap-y-0.5 text-center text-[12px] font-semibold tabular-nums">
              {cells.map((c) => {
                const selected = selectedDate === c.iso
                const isToday = c.iso === todayStr
                return (
                  <button
                    key={c.iso}
                    type="button"
                    onClick={() => onSelect(c.iso)}
                    className={cn(
                      'mx-auto flex h-[22px] w-[26px] items-center justify-center rounded-[5px] transition-colors cursor-pointer',
                      selected
                        ? 'bg-[var(--accent-primary)] text-white'
                        : isToday
                          ? 'bg-[var(--accent-soft)] text-[var(--accent-primary)] hover:bg-[var(--accent-primary)]/20'
                          : c.inMonth
                            ? 'text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
                            : 'text-[var(--text-muted)]/40 hover:bg-[var(--bg-surface-hover)]',
                    )}
                  >
                    {c.day}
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
