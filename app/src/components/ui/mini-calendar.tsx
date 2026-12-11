import * as React from 'react'
import { ChevronLeft, ChevronRight, Moon, Sparkles, Sun } from 'lucide-react'
import { cn } from '@/lib/utils'

export interface MiniCalendarPopoverProps {
  value: string // '' | 'someday' | 'YYYY-MM-DD'
  todayStr: string
  allowSomeday?: boolean
  labels: {
    today: string
    tomorrow: string
    someday: string
    clear: string
    weekdays: string[]
    monthYear: (year: string, month: string) => string
  }
  onSelect: (next: string) => void
  className?: string
}

function addDaysIso(baseIso: string, delta: number): string {
  const m = baseIso.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) return baseIso
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + delta))
  return d.toISOString().slice(0, 10)
}

function parseYm(value: string, fallbackIso: string): { year: number; month: number } {
  const src = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : fallbackIso
  const m = src.match(/^(\d{4})-(\d{2})/)
  if (m) return { year: Number(m[1]), month: Number(m[2]) - 1 }
  const now = new Date()
  return { year: now.getFullYear(), month: now.getMonth() }
}

/**
 * Single-layer Things 3-style mini calendar popover (liquid-glass-sheet).
 * Replaces ugly native <input type="date"> double-popups with a clean 7-column grid.
 */
export function MiniCalendarPopover({
  value,
  todayStr,
  allowSomeday = false,
  labels,
  onSelect,
  className,
}: MiniCalendarPopoverProps) {
  const initial = parseYm(value, todayStr)
  const [viewYear, setViewYear] = React.useState(initial.year)
  const [viewMonth, setViewMonth] = React.useState(initial.month)

  const tomorrowStr = React.useMemo(() => addDaysIso(todayStr, 1), [todayStr])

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

  return (
    <div
      className={cn(
        'liquid-glass-sheet w-[224px] rounded-[13px] p-2.5 text-[12px] select-none animate-popover-in',
        className,
      )}
    >
      {/* Quick picks: Today / Tomorrow (no heavy divider lines) */}
      <div className="space-y-0.5">
        <button
          type="button"
          onClick={() => onSelect(todayStr)}
          className={cn(
            'w-full flex items-center gap-2 rounded-[7px] px-2 py-1 text-left transition-colors cursor-pointer',
            value === todayStr
              ? 'bg-[var(--bg-pill)] text-[var(--text-primary)] font-semibold'
              : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]',
          )}
        >
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--nav-feed)]" />
          <span>{labels.today}</span>
        </button>
        <button
          type="button"
          onClick={() => onSelect(tomorrowStr)}
          className={cn(
            'w-full flex items-center gap-2 rounded-[7px] px-2 py-1 text-left transition-colors cursor-pointer',
            value === tomorrowStr
              ? 'bg-[var(--bg-pill)] text-[var(--text-primary)] font-semibold'
              : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]',
          )}
        >
          <Sun className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          <span>{labels.tomorrow}</span>
        </button>
      </div>

      {/* Compact month header + 7-column calendar grid */}
      <div className="mt-2.5">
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

        <div className="grid grid-cols-7 text-center text-[10px] font-medium text-[var(--text-muted)] mb-0.5">
          {labels.weekdays.map((wd) => (
            <span key={wd} className="py-0.5">{wd}</span>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-y-0.5 text-center text-[11.5px] font-medium tabular-nums">
          {cells.map((c) => {
            const selected = value === c.iso
            const isToday = c.iso === todayStr
            return (
              <button
                key={c.iso}
                type="button"
                onClick={() => onSelect(c.iso)}
                className={cn(
                  'h-6 w-7 mx-auto flex items-center justify-center rounded-[5px] transition-colors cursor-pointer',
                  selected
                    ? 'bg-[var(--accent-primary)] text-white font-semibold'
                    : isToday
                      ? 'bg-[var(--accent-soft)] text-[var(--accent-primary)] font-semibold hover:bg-[var(--accent-primary)]/20'
                      : c.inMonth
                        ? 'text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
                        : 'text-[var(--text-muted)]/45 hover:bg-[var(--bg-surface-hover)]',
                )}
              >
                {c.day}
              </button>
            )
          })}
        </div>
      </div>

      {/* Footer: Someday + Things-style full-width Clear pill */}
      {(allowSomeday || value) && (
        <div className="mt-2.5 space-y-1.5">
          {allowSomeday && (
            <button
              type="button"
              onClick={() => onSelect('someday')}
              className={cn(
                'w-full flex items-center gap-2 rounded-[7px] px-2 py-1 text-left transition-colors cursor-pointer',
                value === 'someday'
                  ? 'bg-[var(--bg-pill)] text-[var(--text-primary)] font-semibold'
                  : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]',
              )}
            >
              <Moon className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              <span>{labels.someday}</span>
            </button>
          )}
          {value && (
            <button
              type="button"
              onClick={() => onSelect('')}
              className="w-full rounded-[7px] bg-[var(--bg-pill)] py-1.5 text-center text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors cursor-pointer"
            >
              {labels.clear}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
