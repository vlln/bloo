import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Archive,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  Flag,
  ListTodo,
  Plus,
  Repeat,
  RotateCcw,
  Share,
  Sparkles,
  Target,
  Trash2,
  User,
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
  type Matter,
  type MatterAssignee,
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
type ActivePopover = 'when' | 'deadline' | 'repeat' | null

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

function latestRoutineSummary(m: Matter): string | null {
  if (m.schedule?.last_summary) return m.schedule.last_summary
  for (const e of m.entries || []) {
    const text = (e.text || '').trim()
    if (!text || /^Goal created:/i.test(text)) continue
    return text
  }
  return m.notes || null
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
        'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors cursor-pointer',
        checked
          ? 'border-[var(--status-success)] bg-[var(--status-success-soft)] text-[var(--status-success)]'
          : 'border-[var(--border-strong)] bg-transparent hover:border-[var(--accent-primary)]',
      )}
    >
      {checked && <Check className="h-2.5 w-2.5 stroke-[2.6]" />}
    </button>
  )
}

function MatterEditorCard({
  matter,
  submatters,
  today,
  t,
  onClose,
  onSave,
  onDelete,
  onToggleStatus,
  onToggleScheduleActive,
  onCreateSubmatter,
  onToggleSubmatter,
  onSwitchSubmatterAssignee,
  onDeleteSubmatter,
  onBringToChat,
}: {
  matter: Matter
  submatters: Matter[]
  today: string
  t: typeof mattersMessages.zh
  onClose: () => void
  onSave: (patch: Parameters<typeof updateMatter>[0]) => Promise<void>
  onDelete: () => Promise<void>
  onToggleStatus: (m: Matter) => Promise<void>
  onToggleScheduleActive: (m: Matter, next: boolean) => Promise<void>
  onCreateSubmatter: (parentId: string, title: string, assignee: MatterAssignee) => Promise<void>
  onToggleSubmatter: (sub: Matter) => Promise<void>
  onSwitchSubmatterAssignee: (sub: Matter) => Promise<void>
  onDeleteSubmatter: (sub: Matter) => Promise<void>
  onBringToChat?: (id: string, title: string) => void
}) {
  const isRoutine = Boolean(matter.schedule)
  const isTopLevel = matter.parent_id === null
  const [title, setTitle] = useState(matter.title)
  const [notes, setNotes] = useState(matter.notes)
  const [when, setWhen] = useState<string | null>(matter.when)
  const [deadline, setDeadline] = useState<string | null>(matter.deadline)
  const [assignee, setAssignee] = useState<MatterAssignee>(matter.assignee)
  const parsed = useMemo(() => parseRrule(matter.schedule?.rrule), [matter.schedule?.rrule])
  const [repeatFreq, setRepeatFreq] = useState<RepeatFreq>(parsed.freq)
  const [repeatTime, setRepeatTime] = useState(parsed.time)
  const [showSubs, setShowSubs] = useState(submatters.length > 0)
  const [newSubTitle, setNewSubTitle] = useState('')
  const [newSubAssignee, setNewSubAssignee] = useState<MatterAssignee>('user')
  const [activePopover, setActivePopover] = useState<ActivePopover>(null)

  const cardRef = useRef<HTMLDivElement>(null)
  const dirtyRef = useRef(false)
  const draftRef = useRef({ title, notes, when, deadline, assignee, repeatFreq, repeatTime })
  draftRef.current = { title, notes, when, deadline, assignee, repeatFreq, repeatTime }

  const flushAndClose = useCallback(async () => {
    const d = draftRef.current
    const trimmedTitle = d.title.trim()
    const nextRrule = isRoutine ? buildRrule(d.repeatFreq, d.repeatTime, matter.schedule?.rrule ?? null) : null
    const changed = dirtyRef.current
      || trimmedTitle !== matter.title
      || d.notes.trim() !== matter.notes
      || d.when !== matter.when
      || d.deadline !== matter.deadline
      || d.assignee !== matter.assignee
      || (isRoutine && nextRrule !== (matter.schedule?.rrule ?? null))

    if (changed && trimmedTitle) {
      await onSave({
        id: matter.id,
        title: trimmedTitle,
        notes: d.notes.trim(),
        when: d.when,
        deadline: d.deadline,
        assignee: d.assignee,
        ...(isRoutine && nextRrule ? { rrule: nextRrule } : {}),
      })
    }
    onClose()
  }, [isRoutine, matter, onClose, onSave])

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
        if (activePopover) {
          setActivePopover(null)
        } else {
          void flushAndClose()
        }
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
  const cadenceText = isRoutine ? formatRruleShort(buildRrule(repeatFreq, repeatTime, matter.schedule?.rrule ?? null), t) : ''
  const visibleEntries = (matter.entries || []).filter((e) => !/^Goal created:/i.test(e.text || '')).slice(0, 5)

  return (
    <div
      ref={cardRef}
      className="relative my-2 rounded-[12px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-3.5 shadow-[0_6px_24px_rgba(0,0,0,0.08)] animate-fade-up"
      onClick={(e) => e.stopPropagation()}
    >
      {/* Top row: status icon + title (+ routine cadence/switch) */}
      <div className="flex items-start gap-3">
        {isRoutine ? (
          <Repeat className="mt-1 h-4 w-4 shrink-0 text-[var(--accent-primary)]" strokeWidth={2.2} />
        ) : assignee === 'agent' ? (
          <Sparkles className="mt-1 h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
        ) : (
          <MatterCheckbox
            checked={matter.status === 'done'}
            onToggle={() => void onToggleStatus(matter)}
            title={matter.status === 'done' ? t.markActive : t.markDone}
          />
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
            {isRoutine && (
              <div className="flex shrink-0 items-center gap-2.5">
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setActivePopover((p) => (p === 'repeat' ? null : 'repeat'))}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[12px] text-[var(--text-secondary)] tabular-nums transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <Clock className="h-3 w-3" />
                    <span>{cadenceText}</span>
                  </button>
                  {activePopover === 'repeat' && (
                    <div
                      className="liquid-glass-sheet absolute right-0 top-9 z-40 w-[240px] rounded-[14px] p-3.5 animate-popover-in"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="space-y-2.5 text-[12px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[var(--text-muted)]">{t.repeatLabel}</span>
                          <Select
                            value={repeatFreq}
                            onValueChange={(v) => {
                              dirtyRef.current = true
                              setRepeatFreq(v as RepeatFreq)
                            }}
                            options={[
                              { value: 'daily', label: t.repeatDaily },
                              { value: 'weekly', label: t.repeatWeekly },
                              { value: 'monthly', label: t.repeatMonthly },
                              { value: 'hourly', label: t.repeatHourly },
                            ]}
                            className="h-7 w-[124px] text-[12px]"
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
                                setRepeatTime(e.target.value)
                              }}
                              className="h-7 w-[124px] rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-2 text-[12px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-primary)]"
                            />
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
                <Switch
                  checked={Boolean(matter.schedule?.active)}
                  onCheckedChange={(checked) => void onToggleScheduleActive(matter, checked)}
                  aria-label={matter.schedule?.active ? t.pauseRoutine : t.resumeRoutine}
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
            placeholder={isRoutine ? t.routineNotesPlaceholder : t.notesPlaceholder}
            rows={notes.length > 80 ? 3 : 2}
            className="mt-1.5 w-full resize-none bg-transparent text-[13px] leading-relaxed text-[var(--text-secondary)] placeholder:text-[var(--text-muted)] outline-none"
          />

          {/* Sub-matters section (max 1 level, only for top-level non-routine matters) */}
          {isTopLevel && !isRoutine && showSubs && (
            <div className="mt-3 space-y-1.5 border-t border-[var(--border-subtle)] pt-3">
              {submatters.map((sub) => (
                <div key={sub.id} className="group/sub flex items-center gap-2 py-0.5 text-[13px]">
                  {sub.assignee === 'agent' ? (
                    <button
                      type="button"
                      onClick={() => void onToggleSubmatter(sub)}
                      className={cn(
                        'flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--accent-primary)] transition-opacity cursor-pointer',
                        sub.status === 'done' && 'opacity-50',
                      )}
                      title={sub.status === 'done' ? t.markActive : t.markDone}
                    >
                      {sub.status === 'done' ? <Check className="h-3.5 w-3.5" /> : <Sparkles className="h-3.5 w-3.5" />}
                    </button>
                  ) : (
                    <MatterCheckbox
                      checked={sub.status === 'done'}
                      onToggle={() => void onToggleSubmatter(sub)}
                      title={sub.status === 'done' ? t.markActive : t.markDone}
                    />
                  )}
                  <span
                    className={cn(
                      'min-w-0 flex-1 truncate',
                      sub.status === 'done' ? 'text-[var(--text-muted)] line-through' : 'text-[var(--text-primary)]',
                    )}
                  >
                    {sub.title}
                  </span>
                  <button
                    type="button"
                    onClick={() => void onSwitchSubmatterAssignee(sub)}
                    className={cn(
                      'rounded px-1.5 py-0.5 text-[11px] transition-colors cursor-pointer',
                      sub.assignee === 'agent'
                        ? 'bg-[var(--accent-soft)] text-[var(--accent-primary)]'
                        : 'bg-[var(--bg-pill)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    {sub.assignee === 'agent' ? t.assigneeBadgeAgent : t.assigneeBadgeUser}
                  </button>
                  <button
                    type="button"
                    onClick={() => void onDeleteSubmatter(sub)}
                    className="opacity-0 text-[var(--text-muted)] transition-opacity hover:text-[var(--status-danger)] group-hover/sub:opacity-100 cursor-pointer"
                    aria-label={t.delete}
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))}
              <div className="flex items-center gap-2 pt-1">
                <Plus className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                <input
                  type="text"
                  value={newSubTitle}
                  onChange={(e) => setNewSubTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && newSubTitle.trim()) {
                      e.preventDefault()
                      const val = newSubTitle.trim()
                      setNewSubTitle('')
                      void onCreateSubmatter(matter.id, val, newSubAssignee)
                    }
                  }}
                  placeholder={t.submatterPlaceholder}
                  className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
                />
                <button
                  type="button"
                  onClick={() => setNewSubAssignee((a) => (a === 'user' ? 'agent' : 'user'))}
                  className={cn(
                    'rounded px-1.5 py-0.5 text-[11px] transition-colors cursor-pointer',
                    newSubAssignee === 'agent'
                      ? 'bg-[var(--accent-soft)] text-[var(--accent-primary)]'
                      : 'bg-[var(--bg-pill)] text-[var(--text-secondary)]',
                  )}
                >
                  {newSubAssignee === 'agent' ? t.assigneeBadgeAgent : t.assigneeBadgeUser}
                </button>
              </div>
            </div>
          )}

          {/* Middle-layer refs */}
          {matter.refs.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5 border-t border-[var(--border-subtle)] pt-2.5">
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
            <div className="mt-3 border-t border-[var(--border-subtle)] pt-2.5">
              <div className="mb-1.5 text-[11px] font-medium text-[var(--text-muted)]">{t.recentDeliveries}</div>
              <div className="space-y-1">
                {visibleEntries.map((entry) => (
                  <div key={entry.id} className="flex items-baseline gap-2 text-[12px] leading-relaxed">
                    <span className="shrink-0 tabular-nums text-[11px] text-[var(--text-muted)]">
                      {formatShortTime(entry.at, t)}
                    </span>
                    <span className="min-w-0 flex-1 text-[var(--text-secondary)]">{entry.text}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Footer: left metadata chips + right minimal micro-icon toolbar */}
      <div className="mt-3.5 flex items-center justify-between gap-2 pl-7">
        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          {!isRoutine && whenBadge && (
            <span
              className={cn(
                'inline-flex items-center gap-1',
                whenBadge.tone === 'overdue'
                  ? 'text-[var(--status-danger)] font-medium'
                  : whenBadge.tone === 'today'
                    ? 'rounded-md bg-[var(--accent-soft)] px-2 py-0.5 font-medium text-[var(--accent-primary)]'
                    : 'text-[var(--text-secondary)]',
              )}
            >
              <Calendar className="h-3 w-3" />
              <span>{whenBadge.text}</span>
            </span>
          )}
          {!isRoutine && deadlineBadge && (
            <span
              className={cn(
                'inline-flex items-center gap-1',
                deadlineBadge.tone === 'overdue'
                  ? 'text-[var(--status-danger)] font-medium'
                  : deadlineBadge.tone === 'today'
                    ? 'text-[var(--status-warning)] font-medium'
                    : 'text-[var(--text-secondary)]',
              )}
            >
              <Flag className="h-3 w-3" />
              <span>{deadlineBadge.text}</span>
            </span>
          )}
          {matter.area && (
            <span className="rounded bg-[var(--bg-pill)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
              {matter.area}
            </span>
          )}
        </div>

        <div className="relative flex items-center gap-1">
          {!isRoutine && (
            <>
              {/* When calendar popover */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setActivePopover((p) => (p === 'when' ? null : 'when'))}
                  title={t.whenLabel}
                  className={cn(
                    'flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer',
                    (when || activePopover === 'when') && 'text-[var(--accent-primary)]',
                  )}
                >
                  <Calendar className="h-3.5 w-3.5" />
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

              {/* Deadline calendar popover */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setActivePopover((p) => (p === 'deadline' ? null : 'deadline'))}
                  title={t.deadlineLabel}
                  className={cn(
                    'flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer',
                    (deadline || activePopover === 'deadline') && 'text-[var(--status-warning)]',
                  )}
                >
                  <Flag className="h-3.5 w-3.5" />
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

              {/* Sub-matters toggle (only top-level) */}
              {isTopLevel && (
                <button
                  type="button"
                  onClick={() => setShowSubs((v) => !v)}
                  title={t.submattersToggle}
                  className={cn(
                    'flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer',
                    showSubs && 'text-[var(--accent-primary)]',
                  )}
                >
                  <ListTodo className="h-3.5 w-3.5" />
                </button>
              )}

              {/* Assignee toggle (who can complete: user / agent) */}
              <button
                type="button"
                onClick={() => {
                  dirtyRef.current = true
                  setAssignee((a) => (a === 'user' ? 'agent' : 'user'))
                }}
                title={assignee === 'agent' ? t.assigneeAgent : t.assigneeUser}
                className={cn(
                  'inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] transition-colors cursor-pointer',
                  assignee === 'agent'
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-primary)]'
                    : 'text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                )}
              >
                {assignee === 'agent' ? <Sparkles className="h-3 w-3" /> : <User className="h-3 w-3" />}
                <span>{assignee === 'agent' ? t.assigneeAgent : t.assigneeUser}</span>
              </button>
            </>
          )}

          {/* Someday / Restore toggle */}
          <button
            type="button"
            onClick={() => {
              const nextStatus = matter.status === 'someday' ? 'active' : 'someday'
              void onSave({ id: matter.id, status: nextStatus }).then(onClose)
            }}
            title={matter.status === 'someday' ? t.restoreActive : t.somedayToggle}
            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            {matter.status === 'someday' ? <RotateCcw className="h-3.5 w-3.5" /> : <Archive className="h-3.5 w-3.5" />}
          </button>

          {/* Discuss in chat */}
          {onBringToChat && (
            <button
              type="button"
              onClick={() => onBringToChat(matter.id, title.trim() || matter.title)}
              title={isRoutine ? t.adjustWithAgent : t.bringToChat}
              className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <Share className="h-3.5 w-3.5" />
            </button>
          )}

          {/* Delete */}
          <button
            type="button"
            onClick={() => void onDelete()}
            title={t.delete}
            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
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

  const [tab, setTab] = useState<MatterTab>('current')
  const [selectedArea, setSelectedArea] = useState<string | null>(null)
  const [matters, setMatters] = useState<Matter[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [somedayOpen, setSomedayOpen] = useState(false)
  const [expandedDoneParents, setExpandedDoneParents] = useState<Record<string, boolean>>({})
  const [quickTitle, setQuickTitle] = useState('')

  const reload = useCallback(async () => {
    try {
      setError(null)
      const snap = await fetchMatters()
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
    if (!focusId || matters.length === 0) return
    const target = matters.find((m) => m.id === focusId)
    if (!target) return
    if (target.status === 'done' || target.status === 'canceled') setTab('completed')
    else setTab('current')
    if (target.status === 'someday') setSomedayOpen(true)
    setEditingId(target.id)
  }, [focusId, matters])

  const submattersByParent = useMemo(() => {
    const map = new Map<string, Matter[]>()
    for (const m of matters) {
      if (!m.parent_id) continue
      const list = map.get(m.parent_id) ?? []
      list.push(m)
      map.set(m.parent_id, list)
    }
    return map
  }, [matters])

  const activeTopMatters = useMemo(
    () => matters.filter((m) => m.status === 'active' && m.parent_id === null),
    [matters],
  )

  const availableAreas = useMemo(() => {
    const set = new Set<string>()
    for (const m of activeTopMatters) {
      if (m.area) set.add(m.area)
    }
    return [...set]
  }, [activeTopMatters])

  const filteredActiveTop = useMemo(() => {
    if (!selectedArea) return activeTopMatters
    return activeTopMatters.filter((m) => m.area === selectedArea)
  }, [activeTopMatters, selectedArea])

  const userSectionMatters = useMemo(
    () => filteredActiveTop.filter((m) => m.assignee === 'user' || (submattersByParent.get(m.id)?.length ?? 0) > 0),
    [filteredActiveTop, submattersByParent],
  )

  const agentSectionMatters = useMemo(
    () => filteredActiveTop.filter((m) => m.assignee === 'agent' && (submattersByParent.get(m.id)?.length ?? 0) === 0),
    [filteredActiveTop, submattersByParent],
  )

  const somedayMatters = useMemo(
    () => matters.filter((m) => m.status === 'someday' && m.parent_id === null),
    [matters],
  )

  const completedMatters = useMemo(
    () => matters
      .filter((m) => (m.status === 'done' || m.status === 'canceled') && m.parent_id === null)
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
    const nextStatus = m.status === 'done' ? 'active' : 'done'
    await handleSave({ id: m.id, status: nextStatus })
  }, [handleSave])

  const handleToggleScheduleActive = useCallback(async (m: Matter, next: boolean) => {
    await handleSave({ id: m.id, active: next })
  }, [handleSave])

  const handleDelete = useCallback(async (id: string) => {
    try {
      await deleteMatter({ id })
      if (editingId === id) setEditingId(null)
      await reload()
      onToast?.(t.toastDeleted)
    } catch {
      onToast?.(t.toastFailed)
    }
  }, [editingId, onToast, reload, t.toastDeleted, t.toastFailed])

  const handleQuickAdd = useCallback(async () => {
    const title = quickTitle.trim()
    if (!title) return
    setQuickTitle('')
    try {
      await createMatter({
        title,
        assignee: 'user',
        ...(selectedArea ? { area: selectedArea } : {}),
      })
      await reload()
    } catch {
      onToast?.(t.toastFailed)
    }
  }, [onToast, quickTitle, reload, selectedArea, t.toastFailed])

  const handleCreateSubmatter = useCallback(async (parentId: string, title: string, assignee: MatterAssignee) => {
    try {
      await createMatter({ title, parent_id: parentId, assignee })
      await reload()
    } catch {
      onToast?.(t.toastFailed)
    }
  }, [onToast, reload, t.toastFailed])

  const handleSwitchSubmatterAssignee = useCallback(async (sub: Matter) => {
    await handleSave({ id: sub.id, assignee: sub.assignee === 'user' ? 'agent' : 'user' })
  }, [handleSave])

  const renderMatterRow = (m: Matter) => {
    const subs = submattersByParent.get(m.id) ?? []
    if (editingId === m.id) {
      return (
        <MatterEditorCard
          key={m.id}
          matter={m}
          submatters={subs}
          today={today}
          t={t}
          onClose={() => setEditingId(null)}
          onSave={handleSave}
          onDelete={() => handleDelete(m.id)}
          onToggleStatus={handleToggleStatus}
          onToggleScheduleActive={handleToggleScheduleActive}
          onCreateSubmatter={handleCreateSubmatter}
          onToggleSubmatter={handleToggleStatus}
          onSwitchSubmatterAssignee={handleSwitchSubmatterAssignee}
          onDeleteSubmatter={(sub) => handleDelete(sub.id)}
          onBringToChat={onBringToChat}
        />
      )
    }

    const isRoutine = Boolean(m.schedule)
    const isAgent = m.assignee === 'agent'
    const isDone = m.status === 'done' || m.status === 'canceled'
    const whenBadge = formatDateBadge(m.when, today, t)
    const deadlineBadge = formatDeadlineCountdown(m.deadline, today, t)
    const cadence = isRoutine ? formatRruleShort(m.schedule?.rrule, t) : ''
    const routineSummary = isRoutine ? latestRoutineSummary(m) : null
    const openSubs = subs.filter((s) => s.status === 'active' || s.status === 'someday')
    const doneSubs = subs.filter((s) => s.status === 'done' || s.status === 'canceled')
    const showDoneForParent = Boolean(expandedDoneParents[m.id])

    return (
      <div key={m.id} className="group/row">
        <div
          onClick={() => setEditingId(m.id)}
          className="w-[calc(100%+24px)] -mx-3 flex cursor-pointer items-start gap-3 rounded-[10px] px-3 py-2.5 transition-colors hover:bg-[var(--bg-surface-hover)]"
        >
          {/* Left semantic icon: never show checkbox on agent routines */}
          {isRoutine ? (
            <Repeat
              className={cn(
                'mt-0.5 h-4 w-4 shrink-0',
                m.schedule?.active ? 'text-[var(--accent-primary)]' : 'text-[var(--text-muted)]',
              )}
              strokeWidth={2.1}
            />
          ) : isAgent && subs.length === 0 ? (
            <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
          ) : (
            <MatterCheckbox
              checked={isDone}
              onToggle={() => void handleToggleStatus(m)}
              title={isDone ? t.markActive : t.markDone}
            />
          )}

          {/* Middle content */}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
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
              {m.progress && (
                <span className="shrink-0 rounded-[4px] border border-[var(--border-subtle)] px-1 text-[10.5px] font-medium leading-[15px] text-[var(--text-muted)] tabular-nums">
                  {m.progress.done}/{m.progress.total}
                </span>
              )}
              {m.area && !selectedArea && (
                <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
                  {m.area}
                </span>
              )}
            </div>

            {isRoutine && routineSummary && (
              <div className="mt-0.5 truncate text-[12px] text-[var(--text-secondary)]">
                {routineSummary}
              </div>
            )}
            {!isRoutine && m.notes && subs.length === 0 && (
              <div className="mt-0.5 truncate text-[12px] text-[var(--text-secondary)]">
                {m.notes}
              </div>
            )}
          </div>

          {/* Right trailing controls */}
          <div className="flex shrink-0 items-center gap-2.5 pt-0.5 text-[12px]">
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
                {!deadlineBadge && whenBadge && !isDone && (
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
                {isAgent && !isDone && onBringToChat && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      onBringToChat(m.id, m.title)
                    }}
                    title={t.bringToChat}
                    className="opacity-0 text-[var(--text-muted)] transition-opacity hover:text-[var(--text-primary)] group-hover/row:opacity-100 cursor-pointer"
                  >
                    <Share className="h-3.5 w-3.5" />
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {/* Inline 1-level sub-matters for composite matters */}
        {subs.length > 0 && !isDone && (
          <div className="mb-1.5 ml-7 space-y-0.5 border-l border-[var(--border-subtle)] pl-3">
            {openSubs.map((sub) => (
              <div
                key={sub.id}
                onClick={() => setEditingId(sub.id)}
                className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1 text-[13px] transition-colors hover:bg-[var(--bg-surface-hover)]"
              >
                {sub.assignee === 'agent' ? (
                  <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
                ) : (
                  <MatterCheckbox
                    checked={sub.status === 'done'}
                    onToggle={() => void handleToggleStatus(sub)}
                    title={t.markDone}
                  />
                )}
                <span className="min-w-0 flex-1 truncate text-[var(--text-primary)]">{sub.title}</span>
                <span
                  className={cn(
                    'shrink-0 rounded px-1.5 py-0.5 text-[10px]',
                    sub.assignee === 'agent'
                      ? 'bg-[var(--accent-soft)] text-[var(--accent-primary)]'
                      : 'bg-[var(--bg-pill)] text-[var(--text-secondary)]',
                  )}
                >
                  {sub.assignee === 'agent' ? t.assigneeBadgeAgent : t.assigneeBadgeUser}
                </span>
              </div>
            ))}
            {doneSubs.length > 0 && (
              <div className="pt-0.5">
                <button
                  type="button"
                  onClick={() =>
                    setExpandedDoneParents((prev) => ({ ...prev, [m.id]: !prev[m.id] }))
                  }
                  className="px-2 py-0.5 text-[11px] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {showDoneForParent ? t.hideDoneSubs : t.showDoneSubs(String(doneSubs.length))}
                </button>
                {showDoneForParent && (
                  <div className="mt-0.5 space-y-0.5">
                    {doneSubs.map((sub) => (
                      <div
                        key={sub.id}
                        onClick={() => setEditingId(sub.id)}
                        className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1 text-[13px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)]"
                      >
                        <Check className="h-3.5 w-3.5 shrink-0 text-[var(--status-success)]" />
                        <span className="min-w-0 flex-1 truncate line-through">{sub.title}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    )
  }

  return (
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
            { value: 'current', label: t.tabCurrent },
            { value: 'completed', label: t.tabCompleted },
          ]}
        />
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
      ) : tab === 'current' ? (
        <div className="space-y-8">
          {/* Optional soft Area filter pills (maintained by Agent, shown only when >= 2 areas exist) */}
          {availableAreas.length >= 2 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setSelectedArea(null)}
                className={cn(
                  'rounded-full px-2.5 py-0.5 text-[12px] transition-colors cursor-pointer',
                  selectedArea === null
                    ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent-primary)]'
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
                      ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                  )}
                >
                  {area}
                </button>
              ))}
            </div>
          )}

          {/* Block 1: Waiting on You */}
          <section>
            <SectionHeading title={t.sectionUser} />
            {userSectionMatters.length > 0 && (
              <div className="space-y-0.5">{userSectionMatters.map(renderMatterRow)}</div>
            )}
            {/* Ultra-light inline quick add */}
            <div className="mt-1 flex items-center gap-3 px-0 py-2">
              <Plus className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
              <input
                type="text"
                value={quickTitle}
                onChange={(e) => setQuickTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && quickTitle.trim()) {
                    e.preventDefault()
                    void handleQuickAdd()
                  }
                }}
                placeholder={t.quickAddPlaceholder}
                className="w-full bg-transparent text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
              />
            </div>
          </section>

          {/* Block 2: Handled by Her (routines & delegations) */}
          {agentSectionMatters.length > 0 && (
            <section>
              <SectionHeading title={t.sectionAgent} />
              <div className="space-y-0.5">{agentSectionMatters.map(renderMatterRow)}</div>
            </section>
          )}

          {userSectionMatters.length === 0 && agentSectionMatters.length === 0 && somedayMatters.length === 0 && (
            <p className="py-4 text-[13.5px] text-[var(--text-muted)]">{t.emptyCurrent}</p>
          )}

          {/* Block 3: Someday (collapsed by default at bottom) */}
          {somedayMatters.length > 0 && (
            <section className="pt-2">
              <button
                type="button"
                onClick={() => setSomedayOpen((v) => !v)}
                className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] cursor-pointer"
              >
                {somedayOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                <span>{t.sectionSomeday(String(somedayMatters.length))}</span>
              </button>
              {somedayOpen && (
                <div className="mt-2 space-y-0.5">{somedayMatters.map(renderMatterRow)}</div>
              )}
            </section>
          )}
        </div>
      ) : (
        <div className="space-y-1">
          {completedMatters.length === 0 ? (
            <p className="py-12 text-center text-[13.5px] text-[var(--text-muted)]">{t.emptyCompleted}</p>
          ) : (
            completedMatters.map(renderMatterRow)
          )}
        </div>
      )}
    </PageShell>
  )
}
