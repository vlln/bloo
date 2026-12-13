import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CalendarBlank as Calendar, Check, FileText, Flag, Hash, ListChecks as ListTodo, ArrowClockwise as RotateCw, Trash as Trash2, X } from '@phosphor-icons/react'
import whaleLogoMarkUrl from '@/assets/whale-logo-mark.png'
import { MiniCalendarPopover, RepeatPopover, type RepeatPopoverValue } from '@/components/ui/mini-calendar'
import { AnchoredPopover } from '@/components/ui/popover-menu'
import { updateMatter, type ChecklistItem, type Matter } from '@/lib/matters-api'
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
  formatRefBasename,
  formatRruleLabel,
  isCursorOnFirstLine,
  isCursorOnLastLine,
  isRoutineCompletedToday,
  projectScheduleWhen,
  queryMiniCalendar,
  tagPillStyle,
  type ActivePopover,
} from './matter-helpers'
import { AreaPickerPopover, InlineTriggerTitleInput, MatterCheckbox } from './MatterPrimitives'

export function MatterEditorCard({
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

