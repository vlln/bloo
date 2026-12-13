import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Archive, CalendarBlank as Calendar, Flag, Hash, ListChecks as ListTodo, ArrowClockwise as RotateCw, Trash as Trash2, X } from '@phosphor-icons/react'
import { MiniCalendarPopover, RepeatPopover, type RepeatPopoverValue } from '@/components/ui/mini-calendar'
import { AnchoredPopover } from '@/components/ui/popover-menu'
import type { ChecklistItem } from '@/lib/matters-api'
import { cn } from '@/lib/utils'
import {
  appendTimeToQuery,
  buildRepeatRrule,
  combineWhen,
  computeNextWholeHour,
  detectNotesChecklistTrigger,
  parseRepeatConfig,
  splitWhen,
  syncRruleTimeWithWhen,
  type TimeTriggerAction,
} from './matter-triggers'
import type { mattersMessages } from './matters-text'
import {
  autoResizeTextarea,
  buildCalendarLabels,
  buildRepeatLabels,
  focusAtEnd,
  formatDateBadge,
  formatDeadlineCountdown,
  formatRruleLabel,
  isCursorOnFirstLine,
  isCursorOnLastLine,
  queryMiniCalendar,
  tagPillStyle,
  type ActivePopover,
} from './matter-helpers'
import { AreaPickerPopover, InlineTriggerTitleInput, ProjectProgressRing } from './MatterPrimitives'

export function NewDraftCard({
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

