import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Archive,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  Flag,
  FolderKanban,
  ListTodo,
  MoreHorizontal,
  Plus,
  Repeat,
  RotateCcw,
  Share,
  Target,
  Trash2,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { MiniCalendarPopover } from '@/components/ui/mini-calendar'
import { PageShell } from '@/components/ui/page-shell'
import { Select } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { TopSegmentedTabs } from '@/components/ui/view-top-bar'
import {
  createMatter,
  deleteMatter,
  fetchMatters,
  updateMatter,
  type ChecklistItem,
  type Matter,
  type MatterProject,
  type MatterStatus,
  type MatterTab,
} from '@/lib/matters-api'
import { cn } from '@/lib/utils'
import { mattersLocale, mattersMessages } from './matters-text'

export interface MattersViewProps {
  connected: boolean
  focusId?: string | null
  refreshTick?: number
  onBringToChat?: (id: string, title: string) => void
  onToast?: (msg: string) => void
}

type RepeatFreq = 'daily' | 'weekly' | 'monthly' | 'hourly'
type ActivePopover = 'when' | 'deadline' | 'repeat' | 'more' | null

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

function buildRrule(freq: RepeatFreq, time: string, original: string | null): string {
  if (original) {
    const prev = parseRrule(original)
    if (prev.freq === freq && (freq === 'hourly' || prev.time === time)) return original
  }
  if (freq === 'hourly') return 'FREQ=HOURLY'
  const [hStr = '9', mStr = '0'] = (time || '09:00').split(':')
  const h = Math.max(0, Math.min(23, Number(hStr) || 0))
  const m = Math.max(0, Math.min(59, Number(mStr) || 0))
  return `FREQ=${freq.toUpperCase()};BYHOUR=${h};BYMINUTE=${m}`
}

function formatRruleShort(rrule: string | null | undefined, t: typeof mattersMessages.zh): string {
  if (!rrule) return ''
  const { freq, time } = parseRrule(rrule)
  if (freq === 'daily') return time ? t.dailyAt(time) : t.daily
  if (freq === 'hourly') return t.hourly
  if (freq === 'weekly') return time ? `${t.weekly} ${time}` : t.weekly
  if (freq === 'monthly') return time ? `${t.monthly} ${time}` : t.monthly
  return ''
}

function formatDateBadge(
  iso: string | null,
  today: string,
  t: typeof mattersMessages.zh,
): { text: string; tone: 'overdue' | 'today' | 'normal' } | null {
  if (!iso) return null
  if (iso === today) return { text: t.whenToday, tone: 'today' }
  const d = new Date(`${iso}T00:00:00`)
  const t0 = new Date(`${today}T00:00:00`)
  if (Number.isNaN(d.getTime())) return { text: iso, tone: 'normal' }
  const diffDays = Math.round((d.getTime() - t0.getTime()) / 86400000)
  if (diffDays < 0) return { text: t.deadlineOverdue(String(Math.abs(diffDays))), tone: 'overdue' }
  if (diffDays === 1) return { text: t.whenTomorrow, tone: 'normal' }
  return { text: t.monthDay(String(d.getMonth() + 1), String(d.getDate())), tone: 'normal' }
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

function formatShortTime(iso: string, t: typeof mattersMessages.zh): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${t.monthDay(String(d.getMonth() + 1), String(d.getDate()))} ${hh}:${mm}`
}

/** Things 3 style pie-ring progress indicator for Projects. */
function ProjectProgressRing({ ratio, status }: { ratio: number; status: MatterStatus }) {
  if (status === 'done') {
    return (
      <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-[var(--status-success)] bg-[var(--status-success-soft)] text-[var(--status-success)]">
        <Check className="h-2.5 w-2.5 stroke-[2.6]" />
      </span>
    )
  }
  const clamped = Math.max(0, Math.min(1, ratio))
  const r = 6.5
  const circ = 2 * Math.PI * r
  return (
    <svg viewBox="0 0 16 16" className="h-4 w-4 shrink-0" aria-hidden="true">
      <circle
        cx="8"
        cy="8"
        r={r}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        className={status === 'someday' ? 'text-[var(--text-muted)]' : 'text-[var(--accent-primary)]'}
        strokeOpacity="0.35"
      />
      {clamped > 0 && (
        <circle
          cx="8"
          cy="8"
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeDasharray={`${clamped * circ} ${circ}`}
          transform="rotate(-90 8 8)"
          className="text-[var(--accent-primary)]"
        />
      )}
    </svg>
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
  onToggle,
  title,
}: {
  checked: boolean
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
        checked
          ? 'border-[var(--status-success)] bg-[var(--status-success-soft)] text-[var(--status-success)]'
          : 'border-[var(--border-strong)] bg-transparent hover:border-[var(--accent-primary)]',
      )}
    >
      {checked && <Check className="h-2.5 w-2.5 stroke-[2.6]" />}
    </button>
  )
}

function NewDraftCard({
  kind,
  today,
  area,
  t,
  onCancel,
  onCreate,
}: {
  kind: 'matter' | 'project'
  today: string
  area: string | null
  t: typeof mattersMessages.zh
  onCancel: () => void
  onCreate: (payload: {
    kind: 'matter' | 'project'
    title: string
    notes?: string
    when?: string | null
    deadline?: string | null
    areas?: string[]
  }) => Promise<void>
}) {
  const [title, setTitle] = useState('')
  const [notes, setNotes] = useState('')
  const [when, setWhen] = useState<string | null>(null)
  const [deadline, setDeadline] = useState<string | null>(null)
  const [popover, setPopover] = useState<'when' | 'deadline' | null>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const draftRef = useRef({ title, notes, when, deadline })
  draftRef.current = { title, notes, when, deadline }

  const commit = useCallback(async () => {
    const d = draftRef.current
    const trimmed = d.title.trim()
    if (trimmed) {
      await onCreate({
        kind,
        title: trimmed,
        notes: d.notes.trim() || undefined,
        ...(kind === 'matter' ? { when: d.when, deadline: d.deadline } : {}),
        ...(area ? { areas: [area] } : {}),
      })
    }
    onCancel()
  }, [area, kind, onCancel, onCreate])

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (!target || cardRef.current?.contains(target)) return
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

  const whenBadge = formatDateBadge(when, today, t)
  const deadlineBadge = formatDeadlineCountdown(deadline, today, t)

  return (
    <div
      ref={cardRef}
      className="relative my-3 rounded-[12px] bg-[var(--focus-card-bg)] px-5 py-4 shadow-[var(--focus-card-shadow)] animate-fade-up"
    >
      <div className="flex items-start gap-3">
        {kind === 'project' ? (
          <div className="mt-0.5"><ProjectProgressRing ratio={0} status="active" /></div>
        ) : (
          <span className="mt-0.5 flex h-4 w-4 shrink-0 rounded-[4px] border border-[var(--border-strong)]" />
        )}
        <div className="min-w-0 flex-1">
          <input
            autoFocus
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void commit()
              }
            }}
            placeholder={kind === 'project' ? t.newProjectPlaceholder : t.newMatterPlaceholder}
            className="w-full bg-transparent text-[14.5px] font-medium text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
          />
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={kind === 'project' ? t.projectNotesPlaceholder : t.notesPlaceholder}
            rows={2}
            className="mt-1.5 w-full resize-none bg-transparent text-[13px] leading-relaxed text-[var(--text-secondary)] placeholder:text-[var(--text-muted)] outline-none"
          />
        </div>
      </div>

      {kind === 'matter' && (
        <div className="mt-4 flex items-center justify-between gap-2 pl-7">
          <div className="flex flex-wrap items-center gap-2 text-[12px]">
            {whenBadge && (
              <span className="inline-flex items-center gap-1 font-medium text-[var(--accent-primary)]">
                <Calendar className="h-3 w-3" />
                <span>{whenBadge.text}</span>
              </span>
            )}
            {deadlineBadge && (
              <span className="inline-flex items-center gap-1 text-[var(--status-warning)]">
                <Flag className="h-3 w-3" />
                <span>{deadlineBadge.text}</span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-1">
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
                <div className="absolute right-0 top-9 z-40">
                  <MiniCalendarPopover
                    value={when ?? ''}
                    todayStr={today}
                    labels={{
                      today: t.whenToday,
                      tomorrow: t.whenTomorrow,
                      someday: t.whenSomeday,
                      clear: t.whenClear,
                      weekdays: t.weekdays.split(','),
                      monthYear: (y, m) => t.monthYear(String(y), String(m)),
                    }}
                    onSelect={(val) => {
                      setPopover(null)
                      setWhen(val && val !== 'someday' ? val : null)
                    }}
                  />
                </div>
              )}
            </div>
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
                <div className="absolute right-0 top-9 z-40">
                  <MiniCalendarPopover
                    value={deadline ?? ''}
                    todayStr={today}
                    labels={{
                      today: t.whenToday,
                      tomorrow: t.whenTomorrow,
                      someday: t.whenSomeday,
                      clear: t.whenClear,
                      weekdays: t.weekdays.split(','),
                      monthYear: (y, m) => t.monthYear(String(y), String(m)),
                    }}
                    onSelect={(val) => {
                      setPopover(null)
                      setDeadline(val && val !== 'someday' ? val : null)
                    }}
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function MatterEditorCard({
  matter,
  projects,
  today,
  t,
  onClose,
  onSave,
  onDelete,
  onToggleStatus,
  onToggleScheduleActive,
  onBringToChat,
}: {
  matter: Matter
  projects: MatterProject[]
  today: string
  t: typeof mattersMessages.zh
  onClose: () => void
  onSave: (patch: Parameters<typeof updateMatter>[0]) => Promise<void>
  onDelete: () => Promise<void>
  onToggleStatus: (m: Matter) => Promise<void>
  onToggleScheduleActive: (m: Matter, next: boolean) => Promise<void>
  onBringToChat?: (id: string, title: string) => void
}) {
  const [title, setTitle] = useState(matter.title)
  const [notes, setNotes] = useState(matter.notes)
  const [when, setWhen] = useState<string | null>(matter.when)
  const [deadline, setDeadline] = useState<string | null>(matter.deadline)
  const [projectId, setProjectId] = useState<string | null>(matter.project_id)
  const [checklist, setChecklist] = useState<ChecklistItem[]>(matter.checklist ?? [])
  const [showChecklist, setShowChecklist] = useState((matter.checklist?.length ?? 0) > 0)
  const [newStep, setNewStep] = useState('')
  const parsed = useMemo(() => parseRrule(matter.schedule?.rrule), [matter.schedule?.rrule])
  const [hasRepeat, setHasRepeat] = useState(Boolean(matter.schedule))
  const [repeatFreq, setRepeatFreq] = useState<RepeatFreq>(parsed.freq)
  const [repeatTime, setRepeatTime] = useState(parsed.time)
  const [repeatPrompt, setRepeatPrompt] = useState(matter.schedule?.prompt ?? '')
  const [activePopover, setActivePopover] = useState<ActivePopover>(null)

  const cardRef = useRef<HTMLDivElement>(null)
  const dirtyRef = useRef(false)
  const draftRef = useRef({ title, notes, when, deadline, projectId, checklist, hasRepeat, repeatFreq, repeatTime, repeatPrompt })
  draftRef.current = { title, notes, when, deadline, projectId, checklist, hasRepeat, repeatFreq, repeatTime, repeatPrompt }

  const flushAndClose = useCallback(async () => {
    const d = draftRef.current
    const trimmedTitle = d.title.trim()
    const nextRrule = d.hasRepeat ? buildRrule(d.repeatFreq, d.repeatTime, matter.schedule?.rrule ?? null) : null
    const nextPrompt = d.hasRepeat ? (d.repeatPrompt.trim() || null) : null
    const changed = dirtyRef.current
      || trimmedTitle !== matter.title
      || d.notes.trim() !== matter.notes
      || d.when !== matter.when
      || d.deadline !== matter.deadline
      || d.projectId !== matter.project_id
      || d.hasRepeat !== Boolean(matter.schedule)
      || (d.hasRepeat && (nextRrule !== (matter.schedule?.rrule ?? null) || nextPrompt !== (matter.schedule?.prompt ?? null)))

    if (changed && trimmedTitle) {
      await onSave({
        id: matter.id,
        title: trimmedTitle,
        notes: d.notes.trim(),
        when: d.when,
        deadline: d.deadline,
        project_id: d.projectId,
        checklist: d.checklist,
        ...(d.hasRepeat
          ? { rrule: nextRrule, prompt: nextPrompt, active: matter.schedule?.active ?? true }
          : { rrule: null }),
      })
    }
    onClose()
  }, [matter, onClose, onSave])

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (!target) return
      if (cardRef.current?.contains(target)) return
      if (target.closest('[data-radix-popper-content-wrapper]') || target.closest('[role="listbox"]')) return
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

  const whenBadge = formatDateBadge(when, today, t)
  const deadlineBadge = formatDeadlineCountdown(deadline, today, t)
  const cadenceText = hasRepeat ? formatRruleShort(buildRrule(repeatFreq, repeatTime, matter.schedule?.rrule ?? null), t) : ''
  const visibleEntries = (matter.entries || []).filter((e) => !/^Goal created:/i.test(e.text || '')).slice(0, 5)
  const activeProjects = projects.filter((p) => p.status === 'active')

  const repeatPopoverContent = (
    <div
      className="liquid-glass-sheet w-[248px] rounded-[13px] p-3 animate-popover-in"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="space-y-2.5 text-[12px]">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[var(--text-muted)]">{t.repeatLabel}</span>
          <Select
            value={repeatFreq}
            onValueChange={(v) => {
              dirtyRef.current = true
              setHasRepeat(true)
              setRepeatFreq(v as RepeatFreq)
            }}
            options={[
              { value: 'daily', label: t.repeatDaily },
              { value: 'weekly', label: t.repeatWeekly },
              { value: 'monthly', label: t.repeatMonthly },
              { value: 'hourly', label: t.repeatHourly },
            ]}
            className="h-7 w-[132px] text-[12px]"
          />
        </div>
        {repeatFreq !== 'hourly' && (
          <div className="flex items-center justify-between gap-2">
            <span className="text-[var(--text-muted)]">{t.repeatTimeLabel}</span>
            <input
              type="time"
              value={repeatTime}
              onChange={(e) => {
                dirtyRef.current = true
                setHasRepeat(true)
                setRepeatTime(e.target.value)
              }}
              className="h-7 w-[132px] rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-2 text-[12px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-primary)]"
            />
          </div>
        )}
        <div className="space-y-1">
          <span className="text-[11px] text-[var(--text-muted)]">{t.repeatPromptLabel}</span>
          <input
            type="text"
            value={repeatPrompt}
            onChange={(e) => {
              dirtyRef.current = true
              setHasRepeat(true)
              setRepeatPrompt(e.target.value)
            }}
            placeholder={t.repeatPromptPlaceholder}
            className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-2 py-1 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-primary)]"
          />
        </div>
      </div>
    </div>
  )

  return (
    <div
      ref={cardRef}
      className="relative my-3 rounded-[12px] bg-[var(--focus-card-bg)] px-5 py-4 shadow-[var(--focus-card-shadow)] animate-fade-up"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-start gap-3">
        {hasRepeat ? (
          <Repeat className="mt-1 h-4 w-4 shrink-0 text-[var(--accent-primary)]" strokeWidth={2.2} />
        ) : (
          <div className="mt-0.5">
            <MatterCheckbox
              checked={matter.status === 'done'}
              onToggle={() => void onToggleStatus(matter)}
              title={matter.status === 'done' ? t.markActive : t.markDone}
            />
          </div>
        )}

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={title}
              onChange={(e) => {
                dirtyRef.current = true
                setTitle(e.target.value)
              }}
              className="w-full bg-transparent text-[14.5px] font-medium text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
            />
            {matter.schedule && hasRepeat && (
              <div className="flex shrink-0 items-center gap-2">
                <Switch
                  checked={Boolean(matter.schedule.active)}
                  onCheckedChange={(checked) => void onToggleScheduleActive(matter, checked)}
                  aria-label={matter.schedule.active ? t.pauseRoutine : t.resumeRoutine}
                />
              </div>
            )}
          </div>

          <textarea
            value={notes}
            onChange={(e) => {
              dirtyRef.current = true
              setNotes(e.target.value)
            }}
            placeholder={hasRepeat ? t.routineNotesPlaceholder : t.notesPlaceholder}
            rows={notes.length > 80 ? 3 : 2}
            className="mt-1.5 w-full resize-none bg-transparent text-[13px] leading-relaxed text-[var(--text-secondary)] placeholder:text-[var(--text-muted)] outline-none"
          />

          {/* In-card lightweight Checklist (zero inner dividers, pure spacing) */}
          {!hasRepeat && showChecklist && (
            <div className="mt-3.5 space-y-1.5">
              {checklist.map((step) => (
                <div key={step.id} className="group/step flex items-center gap-2.5 py-0.5 text-[13px]">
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
                        : 'border-[var(--border-strong)] hover:border-[var(--accent-primary)]',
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
              ))}
              <div className="flex items-center gap-2.5 pt-0.5">
                <Plus className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                <input
                  type="text"
                  value={newStep}
                  onChange={(e) => setNewStep(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && newStep.trim() && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      dirtyRef.current = true
                      setChecklist((prev) => [
                        ...prev,
                        { id: `chk_${Date.now().toString(36)}`, title: newStep.trim(), done: false },
                      ])
                      setNewStep('')
                    }
                  }}
                  placeholder={t.checklistPlaceholder}
                  className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
                />
              </div>
            </div>
          )}

          {/* Middle-layer refs */}
          {matter.refs.length > 0 && (
            <div className="mt-4 flex flex-wrap gap-1.5">
              {matter.refs.map((refUri) => (
                <span
                  key={refUri}
                  className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-pill)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]"
                >
                  <FileText className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                  <span className="max-w-[220px] truncate">{refUri.replace(/^whale:\/\/[^/]+\//, '')}</span>
                </span>
              ))}
            </div>
          )}

          {/* Recent deliveries / entries */}
          {visibleEntries.length > 0 && (
            <div className="mt-4 space-y-1.5">
              <div className="text-[11px] font-medium text-[var(--text-muted)]">{t.recentDeliveries}</div>
              {visibleEntries.map((entry) => (
                <div key={entry.id} className="flex items-baseline gap-2 text-[12px] leading-relaxed">
                  <span className="shrink-0 tabular-nums text-[11px] text-[var(--text-muted)]">
                    {formatShortTime(entry.at, t)}
                  </span>
                  <span className="min-w-0 flex-1 text-[var(--text-secondary)]">{entry.text}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Footer: left interactive Things-style date & repeat chips + right icons & "..." overflow */}
      <div className="mt-5 flex items-center justify-between gap-2 pl-7">
        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          {hasRepeat && (
            <div className="relative">
              <div className="inline-flex items-center gap-1 rounded-[6px] bg-[var(--bg-pill)] pl-2 pr-1 py-0.5">
                <button
                  type="button"
                  onClick={() => setActivePopover((p) => (p === 'repeat' ? null : 'repeat'))}
                  className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)] tabular-nums cursor-pointer"
                >
                  <Clock className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                  <span>{cadenceText}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    dirtyRef.current = true
                    setHasRepeat(false)
                    if (activePopover === 'repeat') setActivePopover(null)
                  }}
                  aria-label={t.whenClear}
                  className="rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
              {activePopover === 'repeat' && (
                <div className="absolute left-0 top-8 z-40">{repeatPopoverContent}</div>
              )}
            </div>
          )}
          {!hasRepeat && whenBadge && (
            <div className="relative">
              <div className="inline-flex items-center gap-1 rounded-[6px] bg-[var(--bg-pill)] pl-2 pr-1 py-0.5">
                <button
                  type="button"
                  onClick={() => setActivePopover((p) => (p === 'when' ? null : 'when'))}
                  className={cn(
                    'inline-flex items-center gap-1.5 font-medium cursor-pointer',
                    whenBadge.tone === 'overdue'
                      ? 'text-[var(--status-danger)]'
                      : whenBadge.tone === 'today'
                        ? 'text-[var(--text-primary)]'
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
                <div className="absolute left-0 top-8 z-40">
                  <MiniCalendarPopover
                    value={when ?? ''}
                    todayStr={today}
                    allowSomeday
                    labels={{
                      today: t.whenToday,
                      tomorrow: t.whenTomorrow,
                      someday: t.whenSomeday,
                      clear: t.whenClear,
                      weekdays: t.weekdays.split(','),
                      monthYear: (y, m) => t.monthYear(String(y), String(m)),
                    }}
                    onSelect={(val) => {
                      setActivePopover(null)
                      if (val === 'someday') {
                        void onSave({ id: matter.id, status: 'someday', when: null }).then(onClose)
                      } else {
                        dirtyRef.current = true
                        setWhen(val || null)
                      }
                    }}
                  />
                </div>
              )}
            </div>
          )}
          {!hasRepeat && deadlineBadge && (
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
                <div className="absolute left-0 top-8 z-40">
                  <MiniCalendarPopover
                    value={deadline ?? ''}
                    todayStr={today}
                    labels={{
                      today: t.whenToday,
                      tomorrow: t.whenTomorrow,
                      someday: t.whenSomeday,
                      clear: t.whenClear,
                      weekdays: t.weekdays.split(','),
                      monthYear: (y, m) => t.monthYear(String(y), String(m)),
                    }}
                    onSelect={(val) => {
                      setActivePopover(null)
                      dirtyRef.current = true
                      setDeadline(val && val !== 'someday' ? val : null)
                    }}
                  />
                </div>
              )}
            </div>
          )}
          {(matter.areas || []).map((a) => (
            <span
              key={a}
              className="rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]"
            >
              {a}
            </span>
          ))}
        </div>

        <div className="relative flex items-center gap-1">
          {!hasRepeat && (
            <>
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
                    <div className="absolute right-0 top-9 z-40">
                      <MiniCalendarPopover
                        value={when ?? ''}
                        todayStr={today}
                        allowSomeday
                        labels={{
                          today: t.whenToday,
                          tomorrow: t.whenTomorrow,
                          someday: t.whenSomeday,
                          clear: t.whenClear,
                          weekdays: t.weekdays.split(','),
                          monthYear: (y, m) => t.monthYear(String(y), String(m)),
                        }}
                        onSelect={(val) => {
                          setActivePopover(null)
                          if (val === 'someday') {
                            void onSave({ id: matter.id, status: 'someday', when: null }).then(onClose)
                          } else {
                            dirtyRef.current = true
                            setWhen(val || null)
                          }
                        }}
                      />
                    </div>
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
                    <div className="absolute right-0 top-9 z-40">
                      <MiniCalendarPopover
                        value={deadline ?? ''}
                        todayStr={today}
                        labels={{
                          today: t.whenToday,
                          tomorrow: t.whenTomorrow,
                          someday: t.whenSomeday,
                          clear: t.whenClear,
                          weekdays: t.weekdays.split(','),
                          monthYear: (y, m) => t.monthYear(String(y), String(m)),
                        }}
                        onSelect={(val) => {
                          setActivePopover(null)
                          dirtyRef.current = true
                          setDeadline(val && val !== 'someday' ? val : null)
                        }}
                      />
                    </div>
                  )}
                </div>
              )}

              <button
                type="button"
                onClick={() => setShowChecklist((v) => !v)}
                title={t.checklistToggle}
                className={cn(
                  'flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer',
                  showChecklist && 'text-[var(--accent-primary)]',
                )}
              >
                <ListTodo className="h-4 w-4" />
              </button>
            </>
          )}

          {onBringToChat && (
            <button
              type="button"
              onClick={() => onBringToChat(matter.id, title.trim() || matter.title)}
              title={hasRepeat ? t.adjustWithAgent : t.bringToChat}
              className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <Share className="h-4 w-4" />
            </button>
          )}

          <div className="relative">
            <button
              type="button"
              onClick={() => setActivePopover((p) => (p === 'more' ? null : 'more'))}
              title={t.moreActions}
              className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>
            {activePopover === 'more' && (
              <div
                className="liquid-glass-sheet absolute right-0 top-9 z-40 min-w-[180px] rounded-[12px] p-1.5 text-[12.5px] animate-popover-in"
                onClick={(e) => e.stopPropagation()}
              >
                {!hasRepeat && (
                  <button
                    type="button"
                    onClick={() => {
                      dirtyRef.current = true
                      setHasRepeat(true)
                      setActivePopover('repeat')
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
                  >
                    <Repeat className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                    <span>{t.setRepeat}</span>
                  </button>
                )}
                {projectId && (
                  <button
                    type="button"
                    onClick={() => {
                      setActivePopover(null)
                      dirtyRef.current = true
                      setProjectId(null)
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
                  >
                    <FolderKanban className="h-3.5 w-3.5" />
                    <span>{t.moveOutOfProject}</span>
                  </button>
                )}
                {!projectId && activeProjects.length > 0 && activeProjects.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setActivePopover(null)
                      dirtyRef.current = true
                      setProjectId(p.id)
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
                  >
                    <FolderKanban className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                    <span className="truncate">{p.title}</span>
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    setActivePopover(null)
                    const nextStatus = matter.status === 'someday' ? 'active' : 'someday'
                    void onSave({ id: matter.id, status: nextStatus }).then(onClose)
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
                >
                  {matter.status === 'someday' ? <RotateCcw className="h-3.5 w-3.5" /> : <Archive className="h-3.5 w-3.5" />}
                  <span>{matter.status === 'someday' ? t.restoreActive : t.somedayToggle}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActivePopover(null)
                    void onDelete()
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--status-danger)] hover:bg-[var(--status-danger-soft)] cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>{t.delete}</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

/** Centered OS 26 Project Detail Sheet (portaled to document.body). */
function ProjectDetailSheet({
  project,
  allProjects,
  matters,
  today,
  t,
  onClose,
  onSave,
  onCreateInProject,
  onToggleStatus,
  onToggleScheduleActive,
  onDelete,
  onBringToChat,
}: {
  project: MatterProject
  allProjects: MatterProject[]
  matters: Matter[]
  today: string
  t: typeof mattersMessages.zh
  onClose: () => void
  onSave: (patch: Parameters<typeof updateMatter>[0]) => Promise<void>
  onCreateInProject: (projectId: string, title: string) => Promise<void>
  onToggleStatus: (m: Matter) => Promise<void>
  onToggleScheduleActive: (m: Matter, next: boolean) => Promise<void>
  onDelete: (id: string) => Promise<void>
  onBringToChat?: (id: string, title: string) => void
}) {
  const [title, setTitle] = useState(project.title)
  const [notes, setNotes] = useState(project.notes)
  const [editingMatterId, setEditingMatterId] = useState<string | null>(null)
  const [newMatterTitle, setNewMatterTitle] = useState('')
  const [showLogged, setShowLogged] = useState(false)
  const backdropDownRef = useRef(false)

  useEffect(() => {
    setTitle(project.title)
    setNotes(project.notes)
  }, [project.id, project.notes, project.title])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !editingMatterId) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [editingMatterId, onClose])

  const openMatters = matters.filter((m) => m.status === 'active' || m.status === 'someday')
  const loggedMatters = matters.filter((m) => m.status === 'done' || m.status === 'canceled')
  const visibleEntries = (project.entries || []).filter((e) => !/^Goal created:/i.test(e.text || '')).slice(0, 8)

  const flushProjectMeta = () => {
    const tTrim = title.trim()
    const nTrim = notes.trim()
    if (tTrim && (tTrim !== project.title || nTrim !== project.notes)) {
      void onSave({ id: project.id, kind: 'project', title: tTrim, notes: nTrim })
    }
  }

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={project.title}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--sheet-backdrop)] backdrop-blur-[3px] p-6 animate-backdrop-in"
      onMouseDown={(e) => { backdropDownRef.current = e.target === e.currentTarget }}
      onMouseUp={(e) => {
        if (backdropDownRef.current && e.target === e.currentTarget) {
          flushProjectMeta()
          onClose()
        }
        backdropDownRef.current = false
      }}
    >
      <div className="liquid-glass-sheet w-full max-w-[660px] max-h-[82vh] flex flex-col overflow-hidden animate-sheet-in">
        {/* Header */}
        <div className="px-6 pt-5 pb-3 flex items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <ProjectProgressRing ratio={project.progress.ratio} status={project.status} />
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onBlur={flushProjectMeta}
              className="w-full bg-transparent text-[18px] font-semibold text-[var(--text-primary)] outline-none"
            />
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <Select
              value={project.status}
              onValueChange={(v) => void onSave({ id: project.id, kind: 'project', status: v as MatterStatus })}
              options={[
                { value: 'active', label: t.statusActive },
                { value: 'someday', label: t.statusSomeday },
                { value: 'done', label: t.statusDone },
                { value: 'canceled', label: t.statusCanceled },
              ]}
              className="h-7 w-[104px] text-[12px]"
            />
            {onBringToChat && (
              <button
                type="button"
                onClick={() => {
                  onClose()
                  onBringToChat(project.id, project.title)
                }}
                title={t.bringToChat}
                className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <Share className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                void onDelete(project.id).then(onClose)
              }}
              title={t.delete}
              className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] cursor-pointer"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto scroll-hover px-6 pb-6 space-y-5">
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            onBlur={flushProjectMeta}
            placeholder={t.projectNotesPlaceholder}
            rows={notes.length > 80 ? 3 : 2}
            className="w-full resize-none bg-transparent text-[13.5px] leading-relaxed text-[var(--text-secondary)] placeholder:text-[var(--text-muted)] outline-none"
          />

          {/* Active matters inside project */}
          <div className="space-y-0.5">
            {openMatters.map((m) =>
              editingMatterId === m.id ? (
                <MatterEditorCard
                  key={m.id}
                  matter={m}
                  projects={allProjects}
                  today={today}
                  t={t}
                  onClose={() => setEditingMatterId(null)}
                  onSave={onSave}
                  onDelete={async () => {
                    await onDelete(m.id)
                    setEditingMatterId(null)
                  }}
                  onToggleStatus={onToggleStatus}
                  onToggleScheduleActive={onToggleScheduleActive}
                  onBringToChat={onBringToChat}
                />
              ) : (
                <div
                  key={m.id}
                  onClick={() => setEditingMatterId(m.id)}
                  className="flex cursor-pointer items-center gap-3 rounded-[8px] px-2 py-2 transition-colors hover:bg-[var(--bg-surface-hover)]"
                >
                  {m.schedule ? (
                    <Repeat className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
                  ) : (
                    <MatterCheckbox
                      checked={false}
                      onToggle={() => void onToggleStatus(m)}
                      title={t.markDone}
                    />
                  )}
                  <span className="min-w-0 flex-1 truncate text-[14px] text-[var(--text-primary)]">{m.title}</span>
                  {m.checklist.length > 0 && <ListTodo className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />}
                  {m.schedule && (
                    <div onClick={(e) => e.stopPropagation()}>
                      <Switch
                        checked={Boolean(m.schedule.active)}
                        onCheckedChange={(checked) => void onToggleScheduleActive(m, checked)}
                        aria-label={m.schedule.active ? t.pauseRoutine : t.resumeRoutine}
                      />
                    </div>
                  )}
                </div>
              ),
            )}

            {/* Inline add matter inside project */}
            <div className="flex items-center gap-3 px-2 py-2">
              <Plus className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
              <input
                type="text"
                value={newMatterTitle}
                onChange={(e) => setNewMatterTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && newMatterTitle.trim() && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    const val = newMatterTitle.trim()
                    setNewMatterTitle('')
                    void onCreateInProject(project.id, val)
                  }
                }}
                placeholder={t.addInProjectPlaceholder}
                className="w-full bg-transparent text-[13.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
              />
            </div>
          </div>

          {/* Folded logged items (Things 3 style) */}
          {loggedMatters.length > 0 && (
            <div>
              <button
                type="button"
                onClick={() => setShowLogged((v) => !v)}
                className="text-[12.5px] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)] cursor-pointer"
              >
                {showLogged ? t.hideDoneInProject : t.showDoneInProject(String(loggedMatters.length))}
              </button>
              {showLogged && (
                <div className="mt-2 space-y-1">
                  {loggedMatters.map((m) => (
                    <div
                      key={m.id}
                      className="flex items-center gap-3 rounded-[8px] px-2 py-1.5 text-[13.5px] text-[var(--text-muted)]"
                    >
                      <MatterCheckbox
                        checked={m.status === 'done'}
                        onToggle={() => void onToggleStatus(m)}
                        title={t.markActive}
                      />
                      <span className="min-w-0 flex-1 truncate line-through">{m.title}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Project timeline entries */}
          {visibleEntries.length > 0 && (
            <div className="space-y-1.5 pt-2">
              <div className="text-[11.5px] font-medium text-[var(--text-muted)]">{t.recentDeliveries}</div>
              {visibleEntries.map((entry) => (
                <div key={entry.id} className="flex items-baseline gap-2 text-[12.5px] leading-relaxed">
                  <span className="shrink-0 tabular-nums text-[11px] text-[var(--text-muted)]">
                    {formatShortTime(entry.at, t)}
                  </span>
                  <span className="min-w-0 flex-1 text-[var(--text-secondary)]">{entry.text}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}

export function MattersView({
  connected,
  focusId,
  refreshTick,
  onBringToChat,
  onToast,
}: MattersViewProps) {
  const locale = mattersLocale()
  const t = mattersMessages[locale]
  const today = useMemo(() => todayIsoDate(), [])

  const [tab, setTab] = useState<MatterTab>('schedule')
  const [selectedArea, setSelectedArea] = useState<string | null>(null)
  const [projects, setProjects] = useState<MatterProject[]>([])
  const [matters, setMatters] = useState<Matter[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [openProjectId, setOpenProjectId] = useState<string | null>(null)
  const [addMenuOpen, setAddMenuOpen] = useState(false)
  const [creatingKind, setCreatingKind] = useState<'matter' | 'project' | null>(null)
  const [somedayOpen, setSomedayOpen] = useState(false)
  const [expandedProjectDone, setExpandedProjectDone] = useState<Record<string, boolean>>({})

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
    if (!focusId || (matters.length === 0 && projects.length === 0)) return
    const p = projects.find((x) => x.id === focusId)
    if (p) {
      setTab(p.status === 'done' || p.status === 'canceled' ? 'completed' : 'projects')
      setOpenProjectId(p.id)
      return
    }
    const m = matters.find((x) => x.id === focusId)
    if (m) {
      if (m.status === 'done' || m.status === 'canceled') setTab('completed')
      else setTab('projects')
      if (m.status === 'someday') setSomedayOpen(true)
      setEditingId(m.id)
    }
  }, [focusId, matters, projects])

  const projectById = useMemo(
    () => new Map(projects.map((p) => [p.id, p])),
    [projects],
  )

  const availableAreas = useMemo(() => {
    const set = new Set<string>()
    for (const p of projects) {
      if (p.status === 'active') (p.areas || []).forEach((a) => set.add(a))
    }
    for (const m of matters) {
      if (m.status === 'active') (m.areas || []).forEach((a) => set.add(a))
    }
    return [...set]
  }, [matters, projects])

  const matchesArea = useCallback(
    (areas: string[] | undefined) => !selectedArea || (areas || []).includes(selectedArea),
    [selectedArea],
  )

  // Time dimension: Today + Upcoming
  const { todayMatters, upcomingGroups } = useMemo(() => {
    const activeAll = matters.filter((m) => m.status === 'active')
    const todayList: Matter[] = []
    const tomorrowList: Matter[] = []
    const weekList: Matter[] = []
    const laterList: Matter[] = []
    const routineList: Matter[] = []

    const todayMs = new Date(`${today}T00:00:00`).getTime()

    for (const m of activeAll) {
      const dueDate = m.when || m.deadline
      const isDailyOrHourly = Boolean(
        m.schedule?.active
        && (m.schedule.rrule.toUpperCase().includes('FREQ=DAILY') || m.schedule.rrule.toUpperCase().includes('FREQ=HOURLY')),
      )
      const nextRunIsToday = Boolean(m.schedule?.active && m.schedule.next_run_at && m.schedule.next_run_at.slice(0, 10) <= today)

      if ((m.when && m.when <= today) || (m.deadline && m.deadline <= today) || isDailyOrHourly || nextRunIsToday) {
        todayList.push(m)
        continue
      }

      if (dueDate) {
        const dMs = new Date(`${dueDate}T00:00:00`).getTime()
        const diffDays = Number.isFinite(dMs) ? Math.round((dMs - todayMs) / 86400000) : 99
        if (diffDays === 1) tomorrowList.push(m)
        else if (diffDays <= 7) weekList.push(m)
        else laterList.push(m)
      } else if (m.schedule?.active) {
        routineList.push(m)
      }
    }

    const groups: Array<{ key: string; label: string; items: Matter[] }> = []
    if (tomorrowList.length > 0) groups.push({ key: 'tomorrow', label: t.upcomingTomorrow, items: tomorrowList })
    if (weekList.length > 0) groups.push({ key: 'week', label: t.upcomingThisWeek, items: weekList })
    if (laterList.length > 0) groups.push({ key: 'later', label: t.upcomingLater, items: laterList })
    if (routineList.length > 0) groups.push({ key: 'routines', label: t.upcomingRoutines, items: routineList })

    return { todayMatters: todayList, upcomingGroups: groups }
  }, [matters, t.upcomingLater, t.upcomingRoutines, t.upcomingThisWeek, t.upcomingTomorrow, today])

  // Space dimension: Projects (each as a heading) + Unfiled + Someday
  const activeProjects = useMemo(
    () => projects.filter((p) => p.status === 'active' && matchesArea(p.areas)),
    [matchesArea, projects],
  )

  const unfiledMatters = useMemo(
    () => matters.filter((m) => m.status === 'active' && !m.project_id && matchesArea(m.areas)),
    [matchesArea, matters],
  )

  const somedayProjects = useMemo(
    () => projects.filter((p) => p.status === 'someday'),
    [projects],
  )
  const somedayMatters = useMemo(
    () => matters.filter((m) => m.status === 'someday' && !m.project_id),
    [matters],
  )

  const completedProjects = useMemo(
    () => projects.filter((p) => p.status === 'done' || p.status === 'canceled'),
    [projects],
  )
  const completedMatters = useMemo(
    () => matters
      .filter((m) => (m.status === 'done' || m.status === 'canceled') && !m.project_id)
      .sort((a, b) => (b.completed_at || b.updated_at).localeCompare(a.completed_at || a.updated_at)),
    [matters],
  )

  const handleSave = useCallback(async (patch: Parameters<typeof updateMatter>[0]) => {
    try {
      await updateMatter(patch)
      await reload()
    } catch {
      onToast?.(t.toastFailed)
    }
  }, [onToast, reload, t.toastFailed])

  const handleToggleStatus = useCallback(async (m: Matter) => {
    await handleSave({ id: m.id, status: m.status === 'done' ? 'active' : 'done' })
  }, [handleSave])

  const handleToggleScheduleActive = useCallback(async (m: Matter, next: boolean) => {
    await handleSave({ id: m.id, active: next })
  }, [handleSave])

  const handleDelete = useCallback(async (id: string) => {
    try {
      await deleteMatter({ id })
      if (editingId === id) setEditingId(null)
      if (openProjectId === id) setOpenProjectId(null)
      await reload()
      onToast?.(t.toastDeleted)
    } catch {
      onToast?.(t.toastFailed)
    }
  }, [editingId, onToast, openProjectId, reload, t.toastDeleted, t.toastFailed])

  const handleCreateDraft = useCallback(async (payload: {
    kind: 'matter' | 'project'
    title: string
    notes?: string
    when?: string | null
    deadline?: string | null
    areas?: string[]
  }) => {
    try {
      const finalPayload = payload.kind === 'matter' && tab === 'schedule' && !payload.when
        ? { ...payload, when: today }
        : payload
      const res = await createMatter(finalPayload)
      await reload()
      if (payload.kind === 'project' && res.item?.id) {
        setTab('projects')
        setOpenProjectId(res.item.id)
      }
    } catch {
      onToast?.(t.toastFailed)
    }
  }, [onToast, reload, t.toastFailed, tab, today])

  const handleCreateInProject = useCallback(async (projectId: string, title: string) => {
    try {
      await createMatter({ title, project_id: projectId })
      await reload()
    } catch {
      onToast?.(t.toastFailed)
    }
  }, [onToast, reload, t.toastFailed])

  const renderMatterRow = (m: Matter, opts?: { showProjectBadge?: boolean }) => {
    if (editingId === m.id) {
      return (
        <MatterEditorCard
          key={m.id}
          matter={m}
          projects={projects}
          today={today}
          t={t}
          onClose={() => setEditingId(null)}
          onSave={handleSave}
          onDelete={() => handleDelete(m.id)}
          onToggleStatus={handleToggleStatus}
          onToggleScheduleActive={handleToggleScheduleActive}
          onBringToChat={onBringToChat}
        />
      )
    }

    const isRoutine = Boolean(m.schedule)
    const isDone = m.status === 'done' || m.status === 'canceled'
    const whenBadge = formatDateBadge(m.when, today, t)
    const deadlineBadge = formatDeadlineCountdown(m.deadline, today, t)
    const cadence = isRoutine ? formatRruleShort(m.schedule?.rrule, t) : ''
    const hasNotesOrLog = Boolean(m.notes || (m.entries && m.entries.some((e) => !/^Goal created:/i.test(e.text || ''))))
    const hasChecklist = (m.checklist?.length ?? 0) > 0
    const ownerProject = opts?.showProjectBadge && m.project_id ? projectById.get(m.project_id) : null

    return (
      <div
        key={m.id}
        onClick={() => {
          setCreatingKind(null)
          setEditingId(m.id)
        }}
        className="w-[calc(100%+24px)] -mx-3 flex cursor-pointer items-center gap-3 rounded-[10px] px-3 py-2 transition-colors hover:bg-[var(--bg-surface-hover)]"
      >
        {isRoutine ? (
          <Repeat
            className={cn(
              'h-4 w-4 shrink-0',
              m.schedule?.active ? 'text-[var(--accent-primary)]' : 'text-[var(--text-muted)]',
            )}
            strokeWidth={2.1}
          />
        ) : (
          <MatterCheckbox
            checked={isDone}
            onToggle={() => void handleToggleStatus(m)}
            title={isDone ? t.markActive : t.markDone}
          />
        )}

        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span
            className={cn(
              'truncate text-[14px] leading-snug',
              isDone
                ? 'text-[var(--text-muted)] line-through'
                : isRoutine && !m.schedule?.active
                  ? 'text-[var(--text-muted)]'
                  : 'text-[var(--text-primary)]',
            )}
          >
            {m.title}
          </span>
          {hasNotesOrLog && <FileText aria-hidden="true" className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />}
          {hasChecklist && <ListTodo aria-hidden="true" className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />}
          {ownerProject && (
            <span className="shrink-0 truncate max-w-[140px] text-[11.5px] text-[var(--text-muted)]">
              {ownerProject.title}
            </span>
          )}
          {!ownerProject && !selectedArea && (m.areas || []).map((a) => (
            <span
              key={a}
              className="shrink-0 rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[10.5px] leading-none text-[var(--text-muted)]"
            >
              {a}
            </span>
          ))}
        </div>

        <div className="flex shrink-0 items-center gap-2.5 text-[12px]">
          {isRoutine && !isDone ? (
            <>
              {cadence && <span className="tabular-nums text-[var(--text-muted)]">{cadence}</span>}
              <div onClick={(e) => e.stopPropagation()}>
                <Switch
                  checked={Boolean(m.schedule?.active)}
                  onCheckedChange={(checked) => void handleToggleScheduleActive(m, checked)}
                  aria-label={m.schedule?.active ? t.pauseRoutine : t.resumeRoutine}
                />
              </div>
            </>
          ) : (
            <>
              {deadlineBadge && !isDone && (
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
              {!deadlineBadge && whenBadge && !isDone && tab !== 'schedule' && (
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
                  {whenBadge.text}
                </span>
              )}
            </>
          )}
        </div>
      </div>
    )
  }

  const renderProjectRow = (p: MatterProject) => {
    const isDone = p.status === 'done' || p.status === 'canceled'
    return (
      <div
        key={p.id}
        onClick={() => setOpenProjectId(p.id)}
        className="group w-[calc(100%+24px)] -mx-3 flex cursor-pointer items-center gap-3 rounded-[10px] px-3 py-2 transition-colors hover:bg-[var(--bg-surface-hover)]"
      >
        <ProjectProgressRing ratio={p.progress.ratio} status={p.status} />
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span
            className={cn(
              'truncate text-[14px] font-medium leading-snug',
              isDone ? 'text-[var(--text-muted)] line-through' : 'text-[var(--text-primary)]',
            )}
          >
            {p.title}
          </span>
          <span className="shrink-0 rounded-[4px] border border-[var(--border-subtle)] px-1 text-[10.5px] font-medium leading-[15px] text-[var(--text-muted)] tabular-nums">
            {p.progress.done}/{p.progress.total}
          </span>
        </div>
        <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-muted)] opacity-0 transition-opacity group-hover:opacity-100" />
      </div>
    )
  }

  const activeOpenProject = openProjectId ? projects.find((p) => p.id === openProjectId) ?? null : null
  const somedayCount = somedayProjects.length + somedayMatters.length

  return (
    <>
      <PageShell
        title={t.title}
        icon={<Target className="h-[22px] w-[22px]" />}
        iconColor="var(--nav-goals)"
        size="reading"
        center={
          <TopSegmentedTabs
            value={tab}
            onChange={setTab}
            ariaLabel={t.title}
            options={[
              { value: 'schedule', label: t.tabSchedule },
              { value: 'projects', label: t.tabProjects },
              { value: 'completed', label: t.tabCompleted },
            ]}
          />
        }
        trailing={
          tab !== 'completed' ? (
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
                <div
                  data-matter-add-menu
                  className="liquid-glass-sheet absolute right-0 top-[44px] z-40 min-w-[152px] rounded-[12px] p-1.5 text-[12.5px] animate-popover-in"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setAddMenuOpen(false)
                      setEditingId(null)
                      setCreatingKind('matter')
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                    <span>{t.newMatter}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAddMenuOpen(false)
                      setEditingId(null)
                      setTab('projects')
                      setCreatingKind('project')
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
                  >
                    <FolderKanban className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                    <span>{t.newProject}</span>
                  </button>
                </div>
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
        ) : tab === 'schedule' ? (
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
            {availableAreas.length >= 2 && (
              <div className="-mt-2 flex flex-wrap items-center gap-1.5">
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
                {availableAreas.map((area) => (
                  <button
                    key={area}
                    type="button"
                    onClick={() => setSelectedArea((cur) => (cur === area ? null : area))}
                    className={cn(
                      'rounded-full px-2.5 py-0.5 text-[12px] transition-colors cursor-pointer',
                      selectedArea === area
                        ? 'bg-[var(--bg-pill)] font-medium text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    {area}
                  </button>
                ))}
              </div>
            )}

            {creatingKind && (
              <NewDraftCard
                kind={creatingKind}
                today={today}
                area={selectedArea}
                t={t}
                onCancel={() => setCreatingKind(null)}
                onCreate={handleCreateDraft}
              />
            )}

            {/* Space Dimension: each Project IS a clickable Section Heading with its matters directly beneath */}
            {activeProjects.map((p) => {
              const pMatters = matters.filter((m) => m.project_id === p.id)
              const openItems = pMatters.filter((m) => m.status === 'active' || m.status === 'someday')
              const doneItems = pMatters.filter((m) => m.status === 'done' || m.status === 'canceled')
              const showDone = Boolean(expandedProjectDone[p.id])

              return (
                <section key={p.id}>
                  <button
                    type="button"
                    onClick={() => setOpenProjectId(p.id)}
                    className="group/prj mb-2 flex w-full items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-1.5 text-left cursor-pointer"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <ProjectProgressRing ratio={p.progress.ratio} status={p.status} />
                      <span className="truncate text-[13.5px] font-semibold text-[var(--accent-primary)]">
                        {p.title}
                      </span>
                      <span className="shrink-0 text-[11px] tabular-nums text-[var(--text-muted)]">
                        {p.progress.done}/{p.progress.total}
                      </span>
                      {!selectedArea && (p.areas || []).map((a) => (
                        <span
                          key={a}
                          className="shrink-0 rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[10.5px] leading-none text-[var(--text-muted)]"
                        >
                          {a}
                        </span>
                      ))}
                    </span>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] opacity-0 transition-opacity group-hover/prj:opacity-100" />
                  </button>

                  <div className="space-y-0.5">
                    {openItems.map((m) => renderMatterRow(m))}
                  </div>

                  {doneItems.length > 0 && (
                    <div className="mt-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedProjectDone((prev) => ({ ...prev, [p.id]: !prev[p.id] }))
                        }
                        className="text-[11.5px] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        {showDone ? t.hideDoneInProject : t.showDoneInProject(String(doneItems.length))}
                      </button>
                      {showDone && (
                        <div className="mt-1 space-y-0.5">
                          {doneItems.map((m) => renderMatterRow(m))}
                        </div>
                      )}
                    </div>
                  )}
                </section>
              )
            })}

            {/* Unfiled standalone matters */}
            {unfiledMatters.length > 0 && (
              <section>
                <SectionHeading title={t.sectionUnfiled} />
                <div className="space-y-0.5">
                  {unfiledMatters.map((m) => renderMatterRow(m))}
                </div>
              </section>
            )}

            {activeProjects.length === 0 && unfiledMatters.length === 0 && somedayCount === 0 && !creatingKind && (
              <p className="py-12 text-center text-[13.5px] text-[var(--text-muted)]">{t.emptyProjects}</p>
            )}

            {/* Folded Someday */}
            {somedayCount > 0 && (
              <section className="pt-2">
                <button
                  type="button"
                  onClick={() => setSomedayOpen((v) => !v)}
                  className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {somedayOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                  <span>{t.sectionSomeday(String(somedayCount))}</span>
                </button>
                {somedayOpen && (
                  <div className="mt-2 space-y-0.5">
                    {somedayProjects.map(renderProjectRow)}
                    {somedayMatters.map((m) => renderMatterRow(m))}
                  </div>
                )}
              </section>
            )}
          </div>
        ) : (
          <div className="space-y-1">
            {completedProjects.length === 0 && completedMatters.length === 0 ? (
              <p className="py-12 text-center text-[13.5px] text-[var(--text-muted)]">{t.emptyCompleted}</p>
            ) : (
              <>
                {completedProjects.map(renderProjectRow)}
                {completedMatters.map((m) => renderMatterRow(m))}
              </>
            )}
          </div>
        )}
      </PageShell>

      {activeOpenProject && typeof document !== 'undefined' && (
        <ProjectDetailSheet
          project={activeOpenProject}
          allProjects={projects}
          matters={matters.filter((m) => m.project_id === activeOpenProject.id)}
          today={today}
          t={t}
          onClose={() => setOpenProjectId(null)}
          onSave={handleSave}
          onCreateInProject={handleCreateInProject}
          onToggleStatus={handleToggleStatus}
          onToggleScheduleActive={handleToggleScheduleActive}
          onDelete={handleDelete}
          onBringToChat={onBringToChat}
        />
      )}
    </>
  )
}
