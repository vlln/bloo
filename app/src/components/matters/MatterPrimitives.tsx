import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CalendarBlank as Calendar, Check, Hash, Plus, X } from '@phosphor-icons/react'
import { AnchoredPopover, PopoverMenu, PopoverMenuItem } from '@/components/ui/popover-menu'
import type { MatterStatus } from '@/lib/matters-api'
import { cn } from '@/lib/utils'
import {
  buildTimeTriggerOptions,
  detectInlineTrigger,
  stripTriggerToken,
  type InlineTriggerMatch,
  type TimeTriggerAction,
} from './matter-triggers'
import type { mattersMessages } from './matters-text'

export function ProjectProgressRing({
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

export function SectionHeading({ title }: { title: string }) {
  return (
    <div className="mb-2 border-b border-[var(--border-subtle)] pb-1.5 text-[13px] font-semibold text-[var(--accent-primary)]">
      {title}
    </div>
  )
}

export function MatterCheckbox({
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
export function AreaPickerPopover({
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
    <PopoverMenu className="w-[210px]" onClick={(e) => e.stopPropagation()}>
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
export function InlineTriggerTitleInput({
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

