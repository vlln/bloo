import * as React from 'react'
import {
  Bell,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  Flag,
  FolderOpen,
  ListChecks,
  Plus,
  Repeat,
  Share,
  Sparkles,
  Target,
  Trash2,
  X,
} from 'lucide-react'
import { Button, IconAction } from '@/components/ui/button'
import { MiniCalendarPopover } from '@/components/ui/mini-calendar'
import { PageShell } from '@/components/ui/page-shell'
import { Select } from '@/components/ui/select'
import { StatusBanner } from '@/components/ui/status-banner'
import { Switch } from '@/components/ui/switch'
import { TopSegmentedTabs } from '@/components/ui/view-top-bar'
import { MarkdownText } from '@/components/chat/MarkdownText'
import { openExternalTarget } from '@/lib/gateway'
import { formatShortTime } from '@/lib/format-time'
import {
  createMatter,
  deleteMatter,
  fetchMatters,
  updateMatter,
  type MatterArea,
  type MatterChecklistItem,
  type MatterProject,
  type MatterTodo,
  type MatterView,
  type ProjectStatus,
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

function todayIsoDate(): string {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

type RepeatFreq = 'none' | 'daily' | 'weekly' | 'monthly' | 'hourly'

function parseRrule(rrule: string | null | undefined): { freq: RepeatFreq; time: string } {
  if (!rrule) return { freq: 'none', time: '09:00' }
  const upper = rrule.toUpperCase()
  let freq: RepeatFreq = 'none'
  if (upper.includes('FREQ=DAILY')) freq = 'daily'
  else if (upper.includes('FREQ=WEEKLY')) freq = 'weekly'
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

function buildRrule(freq: RepeatFreq, time: string, original: string | null): string | null {
  if (freq === 'none') return null
  if (original) {
    const prev = parseRrule(original)
    if (prev.freq === freq && (freq === 'hourly' || prev.time === time)) return original
  }
  if (freq === 'hourly') return 'FREQ=HOURLY'
  const [hh = '9', mm = '0'] = (time || '09:00').split(':')
  return `FREQ=${freq.toUpperCase()};BYHOUR=${Number(hh)};BYMINUTE=${Number(mm)}`
}

function formatRruleShort(rrule: string | null | undefined, t: (typeof mattersMessages)['zh']): string {
  if (!rrule) return ''
  const upper = rrule.toUpperCase()
  const byHour = upper.match(/BYHOUR=(\d{1,2})/)
  const byMin = upper.match(/BYMINUTE=(\d{1,2})/)
  const dtStart = upper.match(/DTSTART[^:]*:\d{8}T(\d{2})(\d{2})/)
  const hhmm = byHour
    ? `${byHour[1].padStart(2, '0')}:${(byMin?.[1] || '0').padStart(2, '0')}`
    : dtStart
      ? `${dtStart[1]}:${dtStart[2]}`
      : ''
  if (upper.includes('FREQ=DAILY')) return hhmm ? t.dailyAt(hhmm) : t.daily
  if (upper.includes('FREQ=HOURLY')) return t.hourly
  if (upper.includes('FREQ=WEEKLY')) return hhmm ? `${t.weekly} ${hhmm}` : t.weekly
  if (upper.includes('FREQ=MONTHLY')) return hhmm ? `${t.monthly} ${hhmm}` : t.monthly
  return rrule
}

function formatShortDateLabel(isoDate: string, todayStr: string, t: (typeof mattersMessages)['zh']): string {
  if (isoDate === 'someday') return t.whenSomeday
  if (isoDate === todayStr) return t.whenToday
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) return isoDate
  return t.monthDay(String(Number(m[2])), String(Number(m[3])))
}

function diffCalendarDays(targetIso: string, todayIso: string): number | null {
  const m1 = targetIso.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  const m2 = todayIso.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m1 || !m2) return null
  const t1 = Date.UTC(Number(m1[1]), Number(m1[2]) - 1, Number(m1[3]))
  const t2 = Date.UTC(Number(m2[1]), Number(m2[2]) - 1, Number(m2[3]))
  return Math.round((t1 - t2) / 86_400_000)
}

function formatDeadlineCountdown(
  deadlineIso: string,
  todayStr: string,
  t: (typeof mattersMessages)['zh'],
): { text: string; overdue: boolean } {
  const diff = diffCalendarDays(deadlineIso, todayStr)
  if (diff === null) return { text: deadlineIso, overdue: false }
  if (diff === 0) return { text: t.deadlineToday, overdue: false }
  if (diff > 0) return { text: t.deadlineDaysLeft(String(diff)), overdue: false }
  return { text: t.deadlineOverdue(String(Math.abs(diff))), overdue: true }
}

function dayBucket(iso?: string): 'today' | 'yesterday' | 'earlier' {
  if (!iso) return 'earlier'
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return 'earlier'
  const d = new Date(ts)
  const now = new Date()
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startTarget = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const diffDays = Math.round((startToday - startTarget) / 86_400_000)
  if (diffDays <= 0) return 'today'
  if (diffDays === 1) return 'yesterday'
  return 'earlier'
}

/** Things 3-style project progress pie ring (done / total). */
function ProjectProgressRing({
  ratio,
  status,
  className,
}: {
  ratio: number
  status: ProjectStatus
  className?: string
}) {
  if (status === 'done') {
    return (
      <span
        aria-hidden="true"
        className={cn(
          'inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--status-success-soft)] text-[var(--status-success)] border border-[var(--status-success)]',
          className,
        )}
      >
        <Check className="h-2.5 w-2.5" strokeWidth={2.6} />
      </span>
    )
  }
  if (status === 'canceled') {
    return (
      <span
        aria-hidden="true"
        className={cn(
          'inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-[var(--border-strong)] text-[var(--text-muted)]',
          className,
        )}
      >
        <X className="h-2.5 w-2.5" strokeWidth={2.4} />
      </span>
    )
  }
  const clamped = Math.max(0, Math.min(1, ratio || 0))
  const r = 6
  const cx = 8
  const cy = 8
  const angle = clamped * Math.PI * 2
  const x = cx + r * Math.sin(angle)
  const y = cy - r * Math.cos(angle)
  const largeArc = clamped > 0.5 ? 1 : 0
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className={cn('h-4 w-4 shrink-0 text-[var(--accent-primary)]', className)}
    >
      <circle
        cx={cx}
        cy={cy}
        r={r}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        opacity={status === 'someday' ? 0.45 : 0.85}
        strokeDasharray={status === 'someday' ? '2 2' : undefined}
      />
      {clamped >= 0.999 ? (
        <circle cx={cx} cy={cy} r={r - 1.5} fill="currentColor" />
      ) : clamped > 0 ? (
        <path
          d={`M ${cx} ${cy} L ${cx} ${cy - r} A ${r} ${r} 0 ${largeArc} 1 ${x} ${y} Z`}
          fill="currentColor"
          opacity={0.85}
        />
      ) : null}
    </svg>
  )
}

export function MattersView({
  connected,
  focusId,
  refreshTick = 0,
  onBringToChat,
  onToast,
}: MattersViewProps) {
  const locale = mattersLocale()
  const t = mattersMessages[locale]

  const [activeTab, setActiveTab] = React.useState<MatterView>('anytime')
  const [areas, setAreas] = React.useState<MatterArea[]>([])
  const [projects, setProjects] = React.useState<MatterProject[]>([])
  const [todos, setTodos] = React.useState<MatterTodo[]>([])
  const [loaded, setLoaded] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [reloadTick, setReloadTick] = React.useState(0)

  // In-place floating edit card for To-Do
  const [editingTodoId, setEditingTodoId] = React.useState<string | null>(null)
  const [todoDraft, setTodoDraft] = React.useState<{
    title: string
    notes: string
    when: string
    deadline: string
    parentKey: string // '' | 'area:<id>' | 'project:<id>'
    originalRrule: string | null
    repeatFreq: RepeatFreq
    repeatTime: string
    prompt: string
    showChecklist: boolean
    openPicker: 'when' | 'deadline' | 'automation' | 'parent' | null
    checklist: MatterChecklistItem[]
    newCheckItem: string
  } | null>(null)
  const [savingTodo, setSavingTodo] = React.useState(false)
  const [showProjectLogged, setShowProjectLogged] = React.useState(false)

  // Project Detail Sheet
  const [sheetProjectId, setSheetProjectId] = React.useState<string | null>(null)
  const [newProjectTodoTitle, setNewProjectTodoTitle] = React.useState('')
  const [newHeadingTitle, setNewHeadingTitle] = React.useState('')
  const sheetBackdropDownRef = React.useRef(false)

  // Quick-add popover (+)
  const [addOpen, setAddOpen] = React.useState(false)
  const [addKind, setAddKind] = React.useState<'todo' | 'project' | 'area'>('todo')
  const [addTitle, setAddTitle] = React.useState('')
  const [addNotes, setAddNotes] = React.useState('')
  const [addParentKey, setAddParentKey] = React.useState('')
  const [addSaving, setAddSaving] = React.useState(false)

  // Collapsible sections
  const [showSomeday, setShowSomeday] = React.useState(false)
  const [showEarlierDone, setShowEarlierDone] = React.useState(false)

  const refresh = React.useCallback(async () => {
    if (!connected) return
    try {
      const snap = await fetchMatters()
      setAreas(snap.areas ?? [])
      setProjects(snap.projects ?? [])
      setTodos(snap.todos ?? [])
      setError(null)
      setLoaded(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setLoaded(true)
    }
  }, [connected])

  React.useEffect(() => {
    void refresh()
  }, [refresh, refreshTick, reloadTick])

  // Deep-link focusId support (whale://matter/<id>)
  React.useEffect(() => {
    if (!focusId || !loaded) return
    if (projects.some((p) => p.id === focusId)) {
      setSheetProjectId(focusId)
      return
    }
    const td = todos.find((item) => item.id === focusId)
    if (td) {
      if (td.status !== 'open') setActiveTab('logbook')
      else setActiveTab('anytime')
      openTodoEditor(td)
    }
  }, [focusId, loaded])

  // Close add popover on outside click / Esc
  React.useEffect(() => {
    if (!addOpen) return
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (target?.closest('[data-matter-add-popover], [data-matter-add-trigger]')) return
      setAddOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAddOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [addOpen])

  // Close Project Sheet on Esc
  React.useEffect(() => {
    if (!sheetProjectId) {
      setShowProjectLogged(false)
      return
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !editingTodoId) setSheetProjectId(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sheetProjectId, editingTodoId])

  const openTodoEditor = (td: MatterTodo) => {
    const parsed = parseRrule(td.rrule)
    setEditingTodoId(td.id)
    setTodoDraft({
      title: td.title,
      notes: td.notes || '',
      when: td.when || '',
      deadline: td.deadline || '',
      parentKey: td.project_id ? `project:${td.project_id}` : td.area_id ? `area:${td.area_id}` : '',
      originalRrule: td.rrule || null,
      repeatFreq: parsed.freq,
      repeatTime: parsed.time,
      prompt: td.prompt || '',
      showChecklist: (td.checklist?.length ?? 0) > 0,
      openPicker: null,
      checklist: td.checklist ? [...td.checklist] : [],
      newCheckItem: '',
    })
  }

  const closeTodoEditor = () => {
    setEditingTodoId(null)
    setTodoDraft(null)
  }

  const handleToggleTodoDone = async (td: MatterTodo) => {
    const nextStatus = td.status === 'done' ? 'open' : 'done'
    setTodos((prev) => prev.map((x) => (x.id === td.id ? { ...x, status: nextStatus } : x)))
    try {
      await updateMatter({ id: td.id, kind: 'todo', status: nextStatus })
      await refresh()
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : t.toastFailed)
      await refresh()
    }
  }

  const handleToggleTodoActive = async (td: MatterTodo, nextActive: boolean) => {
    setTodos((prev) => prev.map((x) => (x.id === td.id ? { ...x, active: nextActive } : x)))
    try {
      await updateMatter({ id: td.id, kind: 'todo', active: nextActive })
      await refresh()
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : t.toastFailed)
      await refresh()
    }
  }

  const handleSaveTodoDraft = React.useCallback(async (td: MatterTodo, { silent = false } = {}) => {
    if (!todoDraft || savingTodo) return
    const cleanTitle = todoDraft.title.trim()
    if (!cleanTitle) {
      closeTodoEditor()
      return
    }
    setSavingTodo(true)
    try {
      let project_id: string | null = null
      let area_id: string | null = null
      if (todoDraft.parentKey.startsWith('project:')) {
        project_id = todoDraft.parentKey.slice('project:'.length)
      } else if (todoDraft.parentKey.startsWith('area:')) {
        area_id = todoDraft.parentKey.slice('area:'.length)
      }
      const nextRrule = buildRrule(todoDraft.repeatFreq, todoDraft.repeatTime, todoDraft.originalRrule)
      await updateMatter({
        id: td.id,
        kind: 'todo',
        title: cleanTitle,
        notes: todoDraft.notes.trim(),
        when: todoDraft.when.trim() || null,
        deadline: todoDraft.deadline.trim() || null,
        project_id,
        area_id,
        rrule: nextRrule,
        prompt: todoDraft.prompt.trim() || null,
        checklist: todoDraft.checklist,
      })
      closeTodoEditor()
      if (!silent) onToast?.(t.toastSaved)
      await refresh()
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : t.toastFailed)
    } finally {
      setSavingTodo(false)
    }
  }, [todoDraft, savingTodo, onToast, t.toastSaved, t.toastFailed, refresh])

  // Things 3 auto-save & collapse when clicking outside the floating To-Do card or pressing Esc
  React.useEffect(() => {
    if (!editingTodoId || !todoDraft) return
    const activeTd = todos.find((x) => x.id === editingTodoId)
    if (!activeTd) return
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (target?.closest('[data-matter-todo-card]')) return
      void handleSaveTodoDraft(activeTd, { silent: true })
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        void handleSaveTodoDraft(activeTd, { silent: true })
      }
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [editingTodoId, todoDraft, todos, handleSaveTodoDraft])

  const handleDeleteTodo = async (id: string) => {
    try {
      await deleteMatter({ id, kind: 'todo' })
      if (editingTodoId === id) closeTodoEditor()
      onToast?.(t.toastDeleted)
      await refresh()
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : t.toastFailed)
    }
  }

  const handleCreateQuick = async (e: React.FormEvent) => {
    e.preventDefault()
    const cleanTitle = addTitle.trim()
    if (!cleanTitle || addSaving) return
    setAddSaving(true)
    try {
      if (addKind === 'area') {
        await createMatter({ kind: 'area', title: cleanTitle })
      } else if (addKind === 'project') {
        const areaId = addParentKey.startsWith('area:') ? addParentKey.slice('area:'.length) : null
        await createMatter({
          kind: 'project',
          title: cleanTitle,
          description: addNotes.trim(),
          area_id: areaId,
        })
      } else {
        const projectId = addParentKey.startsWith('project:') ? addParentKey.slice('project:'.length) : null
        const areaId = addParentKey.startsWith('area:') ? addParentKey.slice('area:'.length) : null
        await createMatter({
          kind: 'todo',
          title: cleanTitle,
          notes: addNotes.trim(),
          project_id: projectId,
          area_id: areaId,
          when: activeTab === 'today' ? todayIsoDate() : null,
        })
      }
      setAddTitle('')
      setAddNotes('')
      setAddParentKey('')
      setAddOpen(false)
      onToast?.(t.toastCreated)
      await refresh()
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : t.toastFailed)
    } finally {
      setAddSaving(false)
    }
  }

  const handleProjectStatus = async (project: MatterProject, status: ProjectStatus) => {
    try {
      await updateMatter({ id: project.id, kind: 'project', status })
      onToast?.(t.toastSaved)
      await refresh()
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : t.toastFailed)
    }
  }

  const handleAddProjectTodo = async (projectId: string) => {
    const clean = newProjectTodoTitle.trim()
    if (!clean) return
    try {
      await createMatter({ kind: 'todo', project_id: projectId, title: clean })
      setNewProjectTodoTitle('')
      await refresh()
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : t.toastFailed)
    }
  }

  const handleAddHeading = async (projectId: string) => {
    const clean = newHeadingTitle.trim()
    if (!clean) return
    try {
      await createMatter({ kind: 'heading', project_id: projectId, title: clean })
      setNewHeadingTitle('')
      await refresh()
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : t.toastFailed)
    }
  }

  const todayStr = todayIsoDate()
  const projectById = React.useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects])
  const areaById = React.useMemo(() => new Map(areas.map((a) => [a.id, a])), [areas])

  // Pure view filters
  const todayTodos = React.useMemo(() => {
    return todos.filter((td) => {
      if (td.status !== 'open') return false
      if (td.when && td.when !== 'someday' && td.when <= todayStr) return true
      if (td.deadline && td.deadline <= todayStr) return true
      if (td.rrule && td.active && td.next_run_at && td.next_run_at.slice(0, 10) <= todayStr) return true
      return false
    })
  }, [todos, todayStr])

  const upcomingTodos = React.useMemo(() => {
    return todos
      .filter((td) => {
        if (td.status !== 'open') return false
        if (td.when && td.when !== 'someday' && td.when > todayStr) return true
        if (td.deadline && td.deadline > todayStr) return true
        if (td.rrule && td.active) return true
        return false
      })
      .sort((a, b) => {
        const ka = a.when && a.when !== 'someday' ? a.when : a.deadline || a.next_run_at || '9999'
        const kb = b.when && b.when !== 'someday' ? b.when : b.deadline || b.next_run_at || '9999'
        return ka.localeCompare(kb)
      })
  }, [todos, todayStr])

  const upcomingGroups = React.useMemo(() => {
    const routines: MatterTodo[] = []
    const tomorrow: MatterTodo[] = []
    const thisWeek: MatterTodo[] = []
    const thisMonth: MatterTodo[] = []
    const later: MatterTodo[] = []
    const todayMonth = todayStr.slice(0, 7)

    for (const td of upcomingTodos) {
      if (td.rrule && td.active) {
        routines.push(td)
        continue
      }
      const dateKey = td.when && td.when !== 'someday' ? td.when : td.deadline || ''
      const diff = dateKey ? diffCalendarDays(dateKey, todayStr) : null
      if (diff !== null && diff <= 1) tomorrow.push(td)
      else if (diff !== null && diff <= 7) thisWeek.push(td)
      else if (dateKey.slice(0, 7) === todayMonth) thisMonth.push(td)
      else later.push(td)
    }
    return { routines, tomorrow, thisWeek, thisMonth, later }
  }, [upcomingTodos, todayStr])

  const unfiledTodos = React.useMemo(
    () => todos.filter((td) => td.status === 'open' && td.when !== 'someday' && !td.project_id && !td.area_id),
    [todos],
  )
  const standaloneActiveProjects = React.useMemo(
    () => projects.filter((p) => p.status === 'active' && !p.area_id),
    [projects],
  )
  const somedayProjects = React.useMemo(
    () => projects.filter((p) => p.status === 'someday'),
    [projects],
  )
  const somedayTodos = React.useMemo(
    () => todos.filter((td) => td.status === 'open' && td.when === 'someday'),
    [todos],
  )

  const logbookItems = React.useMemo(() => {
    const doneTodos = todos.filter((td) => td.status === 'done' || td.status === 'canceled')
    const doneProjects = projects.filter((p) => p.status === 'done' || p.status === 'canceled')
    const buckets: Record<'today' | 'yesterday' | 'earlier', { todos: MatterTodo[]; projects: MatterProject[] }> = {
      today: { todos: [], projects: [] },
      yesterday: { todos: [], projects: [] },
      earlier: { todos: [], projects: [] },
    }
    for (const td of doneTodos) buckets[dayBucket(td.completed_at || td.updated_at)].todos.push(td)
    for (const p of doneProjects) buckets[dayBucket(p.completed_at || p.updated_at)].projects.push(p)
    return buckets
  }, [todos, projects])

  const activeSheetProject = sheetProjectId ? projectById.get(sheetProjectId) ?? null : null
  const activeSheetTodos = React.useMemo(
    () => (sheetProjectId ? todos.filter((td) => td.project_id === sheetProjectId) : []),
    [todos, sheetProjectId],
  )

  const renderTodoRow = (td: MatterTodo, opts?: { showParent?: boolean }) => {
    const isEditing = editingTodoId === td.id && todoDraft !== null
    const isRecurring = Boolean(td.rrule)
    const done = td.status === 'done'
    const canceled = td.status === 'canceled'
    const cadence = formatRruleShort(td.rrule, t)
    const checkDone = td.checklist.filter((c) => c.done).length
    const checkTotal = td.checklist.length
    const parentLabel = opts?.showParent
      ? (td.project_id ? projectById.get(td.project_id)?.title : td.area_id ? areaById.get(td.area_id)?.title : '')
      : ''

    if (isEditing && todoDraft) {
      const draftParentTitle = todoDraft.parentKey.startsWith('project:')
        ? projectById.get(todoDraft.parentKey.slice('project:'.length))?.title
        : todoDraft.parentKey.startsWith('area:')
          ? areaById.get(todoDraft.parentKey.slice('area:'.length))?.title
          : ''
      const draftDeadlineInfo = todoDraft.deadline ? formatDeadlineCountdown(todoDraft.deadline, todayStr, t) : null
      const draftRruleShort =
        todoDraft.repeatFreq !== 'none'
          ? formatRruleShort(buildRrule(todoDraft.repeatFreq, todoDraft.repeatTime, todoDraft.originalRrule), t)
          : ''

      return (
        <div
          key={td.id}
          data-matter-todo-card
          className="my-2 rounded-[12px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-3.5 shadow-[0_6px_24px_rgba(0,0,0,0.08)] space-y-2.5 animate-fade-up"
        >
          <div className="flex items-start gap-2.5">
            {isRecurring && !done && !canceled ? (
              <Repeat className="mt-1 h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" strokeWidth={2.2} />
            ) : (
              <button
                type="button"
                aria-label={done ? t.markOpen : t.markDone}
                onClick={() => void handleToggleTodoDone(td)}
                className={cn(
                  'mt-1 h-3.5 w-3.5 rounded-[4px] border shrink-0 flex items-center justify-center transition-colors cursor-pointer',
                  done
                    ? 'border-[var(--status-success)] bg-[var(--status-success-soft)] text-[var(--status-success)]'
                    : 'border-[var(--border-strong)] hover:border-[var(--accent-primary)]',
                )}
              >
                {done && <Check className="h-2.5 w-2.5" strokeWidth={2.6} />}
              </button>
            )}
            <div className="min-w-0 flex-1 space-y-1">
              <input
                type="text"
                autoFocus
                value={todoDraft.title}
                onChange={(e) => setTodoDraft((d) => (d ? { ...d, title: e.target.value } : d))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    void handleSaveTodoDraft(td, { silent: true })
                  }
                }}
                placeholder={t.titlePlaceholderTodo}
                className="w-full bg-transparent text-[14.5px] font-medium text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
              />
              <textarea
                value={todoDraft.notes}
                onChange={(e) => setTodoDraft((d) => (d ? { ...d, notes: e.target.value } : d))}
                placeholder={t.notesPlaceholder}
                rows={todoDraft.notes ? 2 : 1}
                className="w-full resize-none bg-transparent text-[13px] leading-relaxed text-[var(--text-secondary)] placeholder:text-[var(--text-muted)] outline-none"
              />
            </div>
          </div>

          {/* Checklist: only shown if items exist or user clicked Checklist icon */}
          {(todoDraft.showChecklist || todoDraft.checklist.length > 0) && (
            <div className="pl-6 space-y-1.5 pt-1">
              {todoDraft.checklist.map((item) => (
                <div key={item.id} className="flex items-center gap-2 text-[13px]">
                  <button
                    type="button"
                    onClick={() =>
                      setTodoDraft((d) =>
                        d
                          ? {
                              ...d,
                              checklist: d.checklist.map((c) => (c.id === item.id ? { ...c, done: !c.done } : c)),
                            }
                          : d,
                      )
                    }
                    className={cn(
                      'h-3.5 w-3.5 rounded-full border flex items-center justify-center shrink-0 cursor-pointer',
                      item.done
                        ? 'border-[var(--status-success)] bg-[var(--status-success-soft)] text-[var(--status-success)]'
                        : 'border-[var(--border-strong)]',
                    )}
                  >
                    {item.done && <Check className="h-2.5 w-2.5" />}
                  </button>
                  <span className={cn('flex-1 min-w-0 truncate', item.done && 'line-through text-[var(--text-muted)]')}>
                    {item.title}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setTodoDraft((d) =>
                        d ? { ...d, checklist: d.checklist.filter((c) => c.id !== item.id) } : d,
                      )
                    }
                    className="text-[var(--text-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
              <input
                type="text"
                value={todoDraft.newCheckItem}
                onChange={(e) => setTodoDraft((d) => (d ? { ...d, newCheckItem: e.target.value } : d))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    const text = todoDraft.newCheckItem.trim()
                    if (!text) return
                    setTodoDraft((d) =>
                      d
                        ? {
                            ...d,
                            checklist: [...d.checklist, { id: `chk_${Date.now()}`, title: text, done: false }],
                            newCheckItem: '',
                          }
                        : d,
                    )
                  }
                }}
                placeholder={t.checklistPlaceholder}
                className="w-full bg-transparent py-0.5 text-[12.5px] text-[var(--text-secondary)] placeholder:text-[var(--text-muted)] outline-none"
              />
            </div>
          )}

          {/* Things 3 minimal bottom bar: pure white card (zero nested gray boxes); all pickers float as single-layer popovers */}
          <div className="pl-6 flex items-center justify-between gap-2 pt-1">
            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              {todoDraft.when && (
                <span className="inline-flex items-center gap-1 rounded-md bg-[var(--accent-soft)] px-2 py-0.5 font-medium text-[var(--accent-primary)]">
                  <button
                    type="button"
                    onClick={() =>
                      setTodoDraft((d) => (d ? { ...d, openPicker: d.openPicker === 'when' ? null : 'when' } : d))
                    }
                    className="inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Calendar className="h-3 w-3 shrink-0" />
                    <span>{formatShortDateLabel(todoDraft.when, todayStr, t)}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={t.whenClear}
                    onClick={() => setTodoDraft((d) => (d ? { ...d, when: '' } : d))}
                    className="ml-0.5 opacity-70 hover:opacity-100 cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              )}
              {todoDraft.deadline && draftDeadlineInfo && (
                <span
                  className={cn(
                    'inline-flex items-center gap-1 text-[12px] tabular-nums',
                    draftDeadlineInfo.overdue ? 'text-[var(--status-danger)] font-medium' : 'text-[var(--text-primary)]',
                  )}
                >
                  <button
                    type="button"
                    onClick={() =>
                      setTodoDraft((d) => (d ? { ...d, openPicker: d.openPicker === 'deadline' ? null : 'deadline' } : d))
                    }
                    className="inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Flag className="h-3 w-3 shrink-0" />
                    <span>{formatShortDateLabel(todoDraft.deadline, todayStr, t)}</span>
                    <span className="text-[var(--text-muted)]">· {draftDeadlineInfo.text}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={t.whenClear}
                    onClick={() => setTodoDraft((d) => (d ? { ...d, deadline: '' } : d))}
                    className="ml-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              )}
              {draftRruleShort && (
                <button
                  type="button"
                  onClick={() =>
                    setTodoDraft((d) => (d ? { ...d, openPicker: d.openPicker === 'automation' ? null : 'automation' } : d))
                  }
                  className="inline-flex items-center gap-1 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] tabular-nums cursor-pointer"
                >
                  <Repeat className="h-3 w-3 shrink-0 text-[var(--accent-primary)]" />
                  <span>{draftRruleShort}</span>
                </button>
              )}
              {draftParentTitle && (
                <button
                  type="button"
                  onClick={() =>
                    setTodoDraft((d) => (d ? { ...d, openPicker: d.openPicker === 'parent' ? null : 'parent' } : d))
                  }
                  className="inline-flex items-center gap-1 text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <FolderOpen className="h-3 w-3 shrink-0" />
                  <span>{draftParentTitle}</span>
                </button>
              )}
            </div>

            {/* Right icon-only action strip (Things 3 style) */}
            <div className="relative flex items-center gap-0.5 shrink-0">
              <IconAction
                label={t.whenLabel}
                active={todoDraft.openPicker === 'when' || Boolean(todoDraft.when)}
                onClick={() =>
                  setTodoDraft((d) => (d ? { ...d, openPicker: d.openPicker === 'when' ? null : 'when' } : d))
                }
              >
                <Calendar className="h-3.5 w-3.5" />
              </IconAction>
              <IconAction
                label={t.deadlineLabel}
                active={todoDraft.openPicker === 'deadline' || Boolean(todoDraft.deadline)}
                onClick={() =>
                  setTodoDraft((d) => (d ? { ...d, openPicker: d.openPicker === 'deadline' ? null : 'deadline' } : d))
                }
              >
                <Flag className="h-3.5 w-3.5" />
              </IconAction>
              <IconAction
                label={t.checklistToggle}
                active={todoDraft.showChecklist}
                onClick={() => setTodoDraft((d) => (d ? { ...d, showChecklist: !d.showChecklist, openPicker: null } : d))}
              >
                <ListChecks className="h-3.5 w-3.5" />
              </IconAction>
              <IconAction
                label={t.automationToggle}
                active={todoDraft.openPicker === 'automation' || todoDraft.repeatFreq !== 'none'}
                onClick={() =>
                  setTodoDraft((d) => (d ? { ...d, openPicker: d.openPicker === 'automation' ? null : 'automation' } : d))
                }
              >
                <Repeat className="h-3.5 w-3.5" />
              </IconAction>
              <IconAction
                label={t.parentLabel}
                active={todoDraft.openPicker === 'parent' || Boolean(todoDraft.parentKey)}
                onClick={() =>
                  setTodoDraft((d) => (d ? { ...d, openPicker: d.openPicker === 'parent' ? null : 'parent' } : d))
                }
              >
                <FolderOpen className="h-3.5 w-3.5" />
              </IconAction>
              {onBringToChat && (
                <IconAction
                  label={t.bringToChat}
                  onClick={() => {
                    void handleSaveTodoDraft(td, { silent: true })
                    onBringToChat(td.id, todoDraft.title.trim() || td.title)
                  }}
                >
                  <Share className="h-3.5 w-3.5" />
                </IconAction>
              )}
              <IconAction
                label={t.delete}
                tone="danger"
                onClick={() => void handleDeleteTodo(td.id)}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </IconAction>

              {/* Single-layer Liquid Glass Popovers (zero nested card boxes) */}
              {todoDraft.openPicker === 'when' && (
                <MiniCalendarPopover
                  className="absolute right-0 top-9 z-40"
                  value={todoDraft.when}
                  todayStr={todayStr}
                  allowSomeday
                  labels={{
                    today: t.whenToday,
                    tomorrow: t.whenTomorrow,
                    someday: t.whenSomeday,
                    clear: t.whenClear,
                    weekdays: t.weekdays.split(','),
                    monthYear: t.monthYear,
                  }}
                  onSelect={(next) => setTodoDraft((d) => (d ? { ...d, when: next, openPicker: null } : d))}
                />
              )}
              {todoDraft.openPicker === 'deadline' && (
                <MiniCalendarPopover
                  className="absolute right-0 top-9 z-40"
                  value={todoDraft.deadline}
                  todayStr={todayStr}
                  labels={{
                    today: t.whenToday,
                    tomorrow: t.whenTomorrow,
                    someday: t.whenSomeday,
                    clear: t.whenClear,
                    weekdays: t.weekdays.split(','),
                    monthYear: t.monthYear,
                  }}
                  onSelect={(next) => setTodoDraft((d) => (d ? { ...d, deadline: next, openPicker: null } : d))}
                />
              )}
              {todoDraft.openPicker === 'automation' && (
                <div className="absolute right-0 top-9 z-40 w-[300px] liquid-glass-sheet rounded-[14px] p-3.5 space-y-3 text-[12px] animate-popover-in">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--text-muted)]">{t.rruleLabel}</span>
                    <Select
                      aria-label={t.rruleLabel}
                      value={todoDraft.repeatFreq}
                      onValueChange={(next) => setTodoDraft((d) => (d ? { ...d, repeatFreq: next as RepeatFreq } : d))}
                      options={[
                        { value: 'none', label: t.repeatNone },
                        { value: 'daily', label: t.repeatDaily },
                        { value: 'weekly', label: t.repeatWeekly },
                        { value: 'monthly', label: t.repeatMonthly },
                        { value: 'hourly', label: t.repeatHourly },
                      ]}
                    />
                  </div>
                  {todoDraft.repeatFreq !== 'none' && todoDraft.repeatFreq !== 'hourly' && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[var(--text-muted)]">{t.repeatTimeLabel}</span>
                      <input
                        type="time"
                        value={todoDraft.repeatTime}
                        onChange={(e) => setTodoDraft((d) => (d ? { ...d, repeatTime: e.target.value } : d))}
                        className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-2 py-1 text-[12px] text-[var(--text-primary)] tabular-nums outline-none"
                      />
                    </div>
                  )}
                  <label className="block space-y-1">
                    <span className="text-[var(--text-muted)]">{t.promptLabel}</span>
                    <textarea
                      value={todoDraft.prompt}
                      onChange={(e) => setTodoDraft((d) => (d ? { ...d, prompt: e.target.value } : d))}
                      placeholder={t.promptPlaceholder}
                      rows={3}
                      className="w-full resize-none rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-2.5 py-1.5 text-[12.5px] leading-relaxed text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)]"
                    />
                  </label>
                </div>
              )}
              {todoDraft.openPicker === 'parent' && (
                <div className="absolute right-0 top-9 z-40 min-w-[190px] liquid-glass-sheet rounded-[14px] p-2.5 animate-popover-in">
                  <Select
                    aria-label={t.parentLabel}
                    value={todoDraft.parentKey}
                    onValueChange={(next) => setTodoDraft((d) => (d ? { ...d, parentKey: next, openPicker: null } : d))}
                    className="w-full"
                    options={[
                      { value: '', label: t.parentNone },
                      ...areas.map((a) => ({ value: `area:${a.id}`, label: a.title })),
                      ...projects
                        .filter((p) => p.status === 'active' || p.status === 'someday')
                        .map((p) => ({ value: `project:${p.id}`, label: p.title })),
                    ]}
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      )
    }

    return (
      <div
        key={td.id}
        className="group w-[calc(100%+24px)] -mx-3 flex items-start gap-3 rounded-[10px] px-3 py-2.5 transition-colors hover:bg-[var(--bg-surface-hover)]"
      >
        {/* Left interactive prefix */}
        {isRecurring && !done && !canceled ? (
          <button
            type="button"
            aria-label={td.active ? t.pauseAuto : t.resumeAuto}
            onClick={() => void handleToggleTodoActive(td, !td.active)}
            className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center cursor-pointer"
          >
            <Repeat
              className={cn(
                'h-3.5 w-3.5 transition-colors',
                td.active ? 'text-[var(--accent-primary)]' : 'text-[var(--text-muted)]',
              )}
              strokeWidth={2.2}
            />
          </button>
        ) : (
          <button
            type="button"
            aria-label={done ? t.markOpen : t.markDone}
            onClick={() => void handleToggleTodoDone(td)}
            className={cn(
              'mt-1 h-3.5 w-3.5 rounded-[4px] border shrink-0 flex items-center justify-center transition-colors cursor-pointer',
              done
                ? 'border-[var(--status-success)] bg-[var(--status-success-soft)] text-[var(--status-success)]'
                : canceled
                  ? 'border-[var(--border-strong)] text-[var(--text-muted)]'
                  : 'border-[var(--border-strong)] hover:border-[var(--accent-primary)]',
            )}
          >
            {done && <Check className="h-2.5 w-2.5" strokeWidth={2.6} />}
            {canceled && <X className="h-2.5 w-2.5" strokeWidth={2.4} />}
          </button>
        )}

        {/* Clickable body -> opens in-place floating white card */}
        <button
          type="button"
          onClick={() => openTodoEditor(td)}
          className="min-w-0 flex-1 text-left focus:outline-none cursor-pointer"
        >
          <span className="flex items-center gap-1.5 min-w-0">
            <span
              className={cn(
                'truncate text-[14.5px] font-medium leading-snug',
                done || canceled ? 'text-[var(--text-muted)] line-through' : 'text-[var(--text-primary)]',
              )}
            >
              {td.title}
            </span>
            {td.prompt && !done && !canceled && (
              <Sparkles aria-hidden="true" className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            )}
            {isRecurring && !td.prompt && !done && !canceled && (
              <Bell aria-hidden="true" className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            )}
            {checkTotal > 0 && (
              <span className="shrink-0 rounded-[4px] border border-[var(--border-subtle)] px-1 text-[10.5px] font-medium leading-[15px] text-[var(--text-muted)] tabular-nums">
                {checkDone}/{checkTotal}
              </span>
            )}
            {td.notes && (
              <FileText aria-hidden="true" className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            )}
          </span>
          {(parentLabel || td.notes) && (
            <span className="mt-0.5 flex items-center gap-2 text-[12px] text-[var(--text-muted)]">
              {parentLabel ? (
                <span className="truncate">{parentLabel}</span>
              ) : (
                <span className="truncate text-[var(--text-secondary)]">{td.notes}</span>
              )}
            </span>
          )}
        </button>

        {/* Right controls: deadline countdown / cadence + inline Switch for recurring, hover Share to chat */}
        <div className="flex items-center gap-2 shrink-0">
          {td.deadline && !done && !canceled && (() => {
            const info = formatDeadlineCountdown(td.deadline, todayStr, t)
            return (
              <span
                className={cn(
                  'inline-flex items-center gap-1 text-[12px] tabular-nums',
                  info.overdue ? 'text-[var(--status-danger)] font-medium' : 'text-[var(--text-muted)]',
                )}
              >
                <Flag className="h-3 w-3 shrink-0" />
                <span>{info.text}</span>
              </span>
            )
          })()}
          {cadence && !done && !canceled && (
            <span className="text-[12px] text-[var(--text-muted)] tabular-nums">{cadence}</span>
          )}
          {td.when && td.when !== 'someday' && !td.deadline && !cadence && !done && !canceled && activeTab === 'upcoming' && (
            <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
              {formatShortDateLabel(td.when, todayStr, t)}
            </span>
          )}
          {onBringToChat && (
            <IconAction
              label={t.bringToChat}
              onClick={() => onBringToChat(td.id, td.title)}
              className="opacity-0 group-hover:opacity-100 focus:opacity-100"
            >
              <Share className="h-3.5 w-3.5" />
            </IconAction>
          )}
          {isRecurring && !done && !canceled && (
            <Switch
              checked={td.active}
              disabled={!connected}
              aria-label={td.active ? t.pauseAuto : t.resumeAuto}
              onCheckedChange={(checked) => void handleToggleTodoActive(td, checked)}
            />
          )}
        </div>
      </div>
    )
  }

  const renderProjectRow = (p: MatterProject) => {
    const done = p.status === 'done'
    const canceled = p.status === 'canceled'
    return (
      <button
        key={p.id}
        type="button"
        onClick={() => setSheetProjectId(p.id)}
        className="group w-[calc(100%+24px)] -mx-3 flex items-center gap-3 rounded-[10px] px-3 py-2.5 text-left transition-colors hover:bg-[var(--bg-surface-hover)] cursor-pointer focus:outline-none"
      >
        <ProjectProgressRing ratio={p.progress.ratio} status={p.status} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5 min-w-0">
            <span
              className={cn(
                'truncate text-[14.5px] font-medium leading-snug',
                done || canceled ? 'text-[var(--text-muted)] line-through' : 'text-[var(--text-primary)]',
              )}
            >
              {p.title}
            </span>
            {p.progress.total > 0 && (
              <span className="shrink-0 rounded-[4px] border border-[var(--border-subtle)] px-1 text-[10.5px] font-medium leading-[15px] text-[var(--text-muted)] tabular-nums">
                {p.progress.done}/{p.progress.total}
              </span>
            )}
            {p.paths.length > 0 && (
              <FolderOpen aria-hidden="true" className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            )}
          </span>
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-muted)] opacity-0 group-hover:opacity-100 transition-opacity" />
      </button>
    )
  }

  const somedayCount = somedayProjects.length + somedayTodos.length
  const earlierDoneCount = logbookItems.earlier.todos.length + logbookItems.earlier.projects.length

  return (
    <>
      <PageShell
        title={t.title}
        icon={<Target className="h-[22px] w-[22px]" strokeWidth={2.1} />}
        iconColor="var(--nav-goals)"
        contentKey={activeTab}
        contentClassName="space-y-8"
        center={
          <TopSegmentedTabs
            value={activeTab}
            onChange={setActiveTab}
            ariaLabel={t.title}
            options={[
              { value: 'today', label: t.tabToday },
              { value: 'upcoming', label: t.tabUpcoming },
              { value: 'anytime', label: t.tabAnytime },
              { value: 'logbook', label: t.tabLogbook },
            ]}
          />
        }
        trailing={
          <div className="relative flex items-center">
            <Button
              variant="chrome"
              size="icon"
              data-matter-add-trigger
              aria-expanded={addOpen}
              aria-label={t.addTitle}
              title={t.addTitle}
              onClick={() => setAddOpen((v) => !v)}
            >
              <Plus className="h-4 w-4" />
            </Button>

            {addOpen && (
              <form
                data-matter-add-popover
                onSubmit={(e) => void handleCreateQuick(e)}
                className="absolute right-0 top-[44px] z-40 w-[340px] max-w-[calc(100vw-32px)] liquid-glass-sheet rounded-[16px] p-4 space-y-3 animate-popover-in"
              >
                <div className="flex items-center gap-1 rounded-lg bg-[var(--bg-panel)] p-1 text-[12px]">
                  {(['todo', 'project', 'area'] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setAddKind(k)}
                      className={cn(
                        'flex-1 rounded-md py-1 font-medium transition-colors cursor-pointer',
                        addKind === k
                          ? 'bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-xs'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                      )}
                    >
                      {k === 'todo' ? t.kindTodo : k === 'project' ? t.kindProject : t.kindArea}
                    </button>
                  ))}
                </div>

                <input
                  type="text"
                  autoFocus
                  value={addTitle}
                  onChange={(e) => setAddTitle(e.target.value)}
                  placeholder={
                    addKind === 'todo'
                      ? t.titlePlaceholderTodo
                      : addKind === 'project'
                        ? t.titlePlaceholderProject
                        : t.titlePlaceholderArea
                  }
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-3 py-2 text-[13.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
                />

                {addKind !== 'area' && (
                  <textarea
                    value={addNotes}
                    onChange={(e) => setAddNotes(e.target.value)}
                    placeholder={addKind === 'project' ? t.descriptionPlaceholder : t.notesPlaceholder}
                    rows={2}
                    className="w-full resize-none rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-3 py-2 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
                  />
                )}

                {addKind !== 'area' && (areas.length > 0 || (addKind === 'todo' && projects.length > 0)) && (
                  <Select
                    aria-label={t.parentLabel}
                    value={addParentKey}
                    onValueChange={setAddParentKey}
                    className="w-full"
                    options={[
                      { value: '', label: t.parentNone },
                      ...areas.map((a) => ({ value: `area:${a.id}`, label: a.title })),
                      ...(addKind === 'todo'
                        ? projects
                            .filter((p) => p.status === 'active' || p.status === 'someday')
                            .map((p) => ({ value: `project:${p.id}`, label: p.title }))
                        : []),
                    ]}
                  />
                )}

                <div className="flex items-center justify-end gap-2 pt-1">
                  <Button type="button" variant="ghost" size="sm" onClick={() => setAddOpen(false)}>
                    {t.cancel}
                  </Button>
                  <Button type="submit" variant="solid" size="sm" disabled={!addTitle.trim() || addSaving}>
                    {t.create}
                  </Button>
                </div>
              </form>
            )}
          </div>
        }
      >
        {error && (
          <StatusBanner
            message={error}
            action={
              <Button size="sm" variant="ghost" onClick={() => setReloadTick((n) => n + 1)}>
                {t.retry}
              </Button>
            }
          />
        )}

        {!loaded ? (
          <div role="status" className="py-12 text-center text-[13px] text-[var(--text-secondary)]">
            {t.loading}
          </div>
        ) : (
          <>
            {/* VIEW 1: Today */}
            {activeTab === 'today' && (
              <div className="space-y-1">
                {todayTodos.length > 0 ? (
                  todayTodos.map((td) => renderTodoRow(td, { showParent: true }))
                ) : (
                  <p className="py-12 text-center text-[13.5px] text-[var(--text-muted)]">{t.emptyToday}</p>
                )}
              </div>
            )}

            {/* VIEW 2: Upcoming (grouped timeline like Things 3) */}
            {activeTab === 'upcoming' && (
              <div className="space-y-8">
                {upcomingGroups.routines.length > 0 && (
                  <section aria-label={t.upcomingRoutines} className="space-y-1">
                    <h2 className="section-heading-things mb-2">{t.upcomingRoutines}</h2>
                    {upcomingGroups.routines.map((td) => renderTodoRow(td, { showParent: true }))}
                  </section>
                )}
                {upcomingGroups.tomorrow.length > 0 && (
                  <section aria-label={t.upcomingTomorrow} className="space-y-1">
                    <h2 className="section-heading-things mb-2">{t.upcomingTomorrow}</h2>
                    {upcomingGroups.tomorrow.map((td) => renderTodoRow(td, { showParent: true }))}
                  </section>
                )}
                {upcomingGroups.thisWeek.length > 0 && (
                  <section aria-label={t.upcomingThisWeek} className="space-y-1">
                    <h2 className="section-heading-things mb-2">{t.upcomingThisWeek}</h2>
                    {upcomingGroups.thisWeek.map((td) => renderTodoRow(td, { showParent: true }))}
                  </section>
                )}
                {upcomingGroups.thisMonth.length > 0 && (
                  <section aria-label={t.upcomingThisMonth} className="space-y-1">
                    <h2 className="section-heading-things mb-2">{t.upcomingThisMonth}</h2>
                    {upcomingGroups.thisMonth.map((td) => renderTodoRow(td, { showParent: true }))}
                  </section>
                )}
                {upcomingGroups.later.length > 0 && (
                  <section aria-label={t.upcomingLater} className="space-y-1">
                    <h2 className="section-heading-things mb-2">{t.upcomingLater}</h2>
                    {upcomingGroups.later.map((td) => renderTodoRow(td, { showParent: true }))}
                  </section>
                )}
                {upcomingTodos.length === 0 && (
                  <p className="py-12 text-center text-[13.5px] text-[var(--text-muted)]">{t.emptyUpcoming}</p>
                )}
              </div>
            )}

            {/* VIEW 3: Anytime (All active: Unfiled -> Projects -> Areas -> Someday fold) */}
            {activeTab === 'anytime' && (
              <div className="space-y-8">
                {unfiledTodos.length > 0 && (
                  <section aria-label={t.sectionInbox} className="space-y-1">
                    <h2 className="section-heading-things mb-2">{t.sectionInbox}</h2>
                    {unfiledTodos.map((td) => renderTodoRow(td))}
                  </section>
                )}

                {standaloneActiveProjects.length > 0 && (
                  <section aria-label={t.sectionProjects} className="space-y-1">
                    <h2 className="section-heading-things mb-2">{t.sectionProjects}</h2>
                    {standaloneActiveProjects.map((p) => renderProjectRow(p))}
                  </section>
                )}

                {areas.map((area) => {
                  const areaProjects = projects.filter((p) => p.area_id === area.id && p.status === 'active')
                  const areaTodos = todos.filter(
                    (td) => td.area_id === area.id && !td.project_id && td.status === 'open' && td.when !== 'someday',
                  )
                  return (
                    <section key={area.id} aria-label={area.title} className="space-y-1">
                      <h2 className="section-heading-things mb-2">{area.title}</h2>
                      {areaProjects.map((p) => renderProjectRow(p))}
                      {areaTodos.map((td) => renderTodoRow(td))}
                    </section>
                  )
                })}

                {somedayCount > 0 && (
                  <section className="space-y-1">
                    <button
                      type="button"
                      onClick={() => setShowSomeday((v) => !v)}
                      className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      {showSomeday ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                      <span>{t.sectionSomeday(String(somedayCount))}</span>
                    </button>
                    {showSomeday && (
                      <div className="pt-1 space-y-1">
                        {somedayProjects.map((p) => renderProjectRow(p))}
                        {somedayTodos.map((td) => renderTodoRow(td, { showParent: true }))}
                      </div>
                    )}
                  </section>
                )}

                {unfiledTodos.length === 0 &&
                  standaloneActiveProjects.length === 0 &&
                  areas.length === 0 &&
                  somedayCount === 0 && (
                    <p className="py-12 text-center text-[13.5px] text-[var(--text-muted)]">{t.emptyAnytime}</p>
                  )}
              </div>
            )}

            {/* VIEW 4: Logbook (Done & Canceled) */}
            {activeTab === 'logbook' && (
              <div className="space-y-6">
                {(logbookItems.today.projects.length > 0 || logbookItems.today.todos.length > 0) && (
                  <section className="space-y-1">
                    <h2 className="section-heading-things mb-2">{t.sectionToday}</h2>
                    {logbookItems.today.projects.map((p) => renderProjectRow(p))}
                    {logbookItems.today.todos.map((td) => renderTodoRow(td, { showParent: true }))}
                  </section>
                )}
                {(logbookItems.yesterday.projects.length > 0 || logbookItems.yesterday.todos.length > 0) && (
                  <section className="space-y-1">
                    <h2 className="section-heading-things mb-2">{t.sectionYesterday}</h2>
                    {logbookItems.yesterday.projects.map((p) => renderProjectRow(p))}
                    {logbookItems.yesterday.todos.map((td) => renderTodoRow(td, { showParent: true }))}
                  </section>
                )}
                {earlierDoneCount > 0 && (
                  <section className="space-y-1">
                    <button
                      type="button"
                      onClick={() => setShowEarlierDone((v) => !v)}
                      className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      {showEarlierDone ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                      <span>{t.sectionEarlier(String(earlierDoneCount))}</span>
                    </button>
                    {showEarlierDone && (
                      <div className="pt-1 space-y-1">
                        {logbookItems.earlier.projects.map((p) => renderProjectRow(p))}
                        {logbookItems.earlier.todos.map((td) => renderTodoRow(td, { showParent: true }))}
                      </div>
                    )}
                  </section>
                )}
                {logbookItems.today.projects.length === 0 &&
                  logbookItems.today.todos.length === 0 &&
                  logbookItems.yesterday.projects.length === 0 &&
                  logbookItems.yesterday.todos.length === 0 &&
                  earlierDoneCount === 0 && (
                    <p className="py-12 text-center text-[13.5px] text-[var(--text-muted)]">{t.emptyLogbook}</p>
                  )}
              </div>
            )}
          </>
        )}
      </PageShell>

      {/* Project Detail Sheet (680px × 80vh, zero X button, Esc + backdrop dismiss) */}
      {activeSheetProject && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={activeSheetProject.title}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/20 backdrop-blur-[3px] p-6 animate-backdrop-in"
          onMouseDown={(e) => { sheetBackdropDownRef.current = e.target === e.currentTarget }}
          onMouseUp={(e) => {
            if (sheetBackdropDownRef.current && e.target === e.currentTarget) setSheetProjectId(null)
            sheetBackdropDownRef.current = false
          }}
        >
          <div className="liquid-glass-sheet w-full max-w-[680px] h-[80vh] flex flex-col overflow-hidden animate-sheet-in">
            <div className="h-[52px] px-5 flex items-center justify-between gap-3 border-b border-[var(--border-hairline)] shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <ProjectProgressRing ratio={activeSheetProject.progress.ratio} status={activeSheetProject.status} />
                <h2 className="text-[15px] font-bold text-[var(--text-primary)] truncate">{activeSheetProject.title}</h2>
                {activeSheetProject.progress.total > 0 && (
                  <span className="text-[12px] text-[var(--text-muted)] tabular-nums shrink-0">
                    {activeSheetProject.progress.done}/{activeSheetProject.progress.total}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <Select
                  aria-label={activeSheetProject.title}
                  value={activeSheetProject.status}
                  onValueChange={(next) => void handleProjectStatus(activeSheetProject, next as ProjectStatus)}
                  options={[
                    { value: 'active', label: t.statusActive },
                    { value: 'someday', label: t.statusSomeday },
                    { value: 'done', label: t.statusDone },
                    { value: 'canceled', label: t.statusCanceled },
                  ]}
                />
                {onBringToChat && (
                  <IconAction
                    label={t.bringToChat}
                    onClick={() => {
                      setSheetProjectId(null)
                      onBringToChat(activeSheetProject.id, activeSheetProject.title)
                    }}
                  >
                    <Share className="h-4 w-4" />
                  </IconAction>
                )}
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto scroll-hover px-6 py-5 space-y-6">
              {activeSheetProject.description && (
                <div className="text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
                  <MarkdownText text={activeSheetProject.description} />
                </div>
              )}

              {/* Child To-Dos grouped by Headings (open by default; logged items folded below) */}
              <section className="space-y-3">
                <h3 className="section-heading-things">{t.todosHeading}</h3>
                {activeSheetTodos.filter((td) => td.status === 'open' && !td.heading_id).map((td) => renderTodoRow(td))}
                {activeSheetProject.headings.map((hdg) => (
                  <div key={hdg.id} className="pt-2 space-y-1">
                    <div className="section-heading-things mb-1">{hdg.title}</div>
                    {activeSheetTodos.filter((td) => td.status === 'open' && td.heading_id === hdg.id).map((td) => renderTodoRow(td))}
                  </div>
                ))}
                {activeSheetTodos.filter((td) => td.status === 'open').length === 0 && (
                  <p className="text-[12.5px] text-[var(--text-muted)]">{t.noTodosInProject}</p>
                )}

                {(() => {
                  const logged = activeSheetTodos.filter((td) => td.status !== 'open')
                  if (logged.length === 0) return null
                  return (
                    <div className="pt-1 space-y-1">
                      <button
                        type="button"
                        onClick={() => setShowProjectLogged((v) => !v)}
                        className="text-[12px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                      >
                        {showProjectLogged ? t.hideLoggedItems : t.showLoggedItems(String(logged.length))}
                      </button>
                      {showProjectLogged && logged.map((td) => renderTodoRow(td))}
                    </div>
                  )
                })()}

                {/* Borderless Things 3-style inline add To-Do / Heading inside Project */}
                <div className="flex items-center gap-4 pt-2 border-t border-[var(--border-hairline)]">
                  <div className="flex flex-1 min-w-0 items-center gap-2 py-1">
                    <Plus className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                    <input
                      type="text"
                      value={newProjectTodoTitle}
                      onChange={(e) => setNewProjectTodoTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          void handleAddProjectTodo(activeSheetProject.id)
                        }
                      }}
                      placeholder={t.addTodo}
                      className="flex-1 min-w-0 bg-transparent text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
                    />
                  </div>
                  <div className="flex w-[140px] shrink-0 items-center gap-1.5 py-1 border-l border-[var(--border-hairline)] pl-3">
                    <Plus className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                    <input
                      type="text"
                      value={newHeadingTitle}
                      onChange={(e) => setNewHeadingTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          void handleAddHeading(activeSheetProject.id)
                        }
                      }}
                      placeholder={t.headingPlaceholder}
                      className="w-full bg-transparent text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
                    />
                  </div>
                </div>
              </section>

              {/* Linked local paths */}
              {activeSheetProject.paths.length > 0 && (
                <section className="space-y-2">
                  <h3 className="section-heading-things">{t.pathsHeading}</h3>
                  <div className="space-y-1">
                    {activeSheetProject.paths.map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => void openExternalTarget(p)}
                        className="flex items-center gap-2 text-[12.5px] font-mono text-[var(--text-secondary)] hover:text-[var(--accent-primary)] cursor-pointer"
                      >
                        <FolderOpen className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">{p}</span>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {/* Timeline entries */}
              {activeSheetProject.entries.length > 0 && (
                <section className="space-y-2">
                  <h3 className="section-heading-things">{t.timelineHeading}</h3>
                  <div className="space-y-2">
                    {[...activeSheetProject.entries].reverse().map((ent) => (
                      <div key={ent.id} className="text-[12.5px] leading-relaxed">
                        <span className="text-[11.5px] text-[var(--text-muted)] tabular-nums mr-2">
                          {formatShortTime(ent.at, locale)}
                        </span>
                        <span className="text-[var(--text-secondary)]">{ent.text}</span>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
