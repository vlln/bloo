import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import {
  Bell,
  Check,
  CaretDown as ChevronDown,
  CaretLeft as ChevronLeft,
  CaretRight as ChevronRight,
  FileText,
  Flag,
  Kanban as FolderKanban,
  ListChecks as ListTodo,
  DotsThree as MoreHorizontal,
  Plus,
  ArrowClockwise as RotateCw,
  Target,
  Trash as Trash2,
} from '@phosphor-icons/react'
import whaleLogoMarkUrl from '@/assets/whale-logo-mark.png'
import { Button } from '@/components/ui/button'
import { ContentUnavailable } from '@/components/ui/content-unavailable'
import { listRowClassName } from '@/components/ui/list-row'
import { PageShell } from '@/components/ui/page-shell'
import { PopoverMenu, PopoverMenuItem } from '@/components/ui/popover-menu'
import { SectionHeader } from '@/components/ui/section-header'
import { TopSegmentedTabs } from '@/components/ui/view-top-bar'
import {
  createMatter,
  deleteMatter,
  fetchMatters,
  restoreMatter,
  updateMatter,
  type ChecklistItem,
  type Matter,
  type MatterProject,
  type MatterStatus,
  type MatterTab,
} from '@/lib/matters-api'
import { cn } from '@/lib/utils'
import { computeInsertedOrder } from './matter-drag'
import { classifyScheduleBucket, combineWhen, splitWhen } from './matter-triggers'
import { mattersLocale, mattersMessages } from './matters-text'
import {
  formatDateBadge,
  formatDeadlineCountdown,
  formatRefBasename,
  getPendingDelivery,
  hashTagIndex,
  isRoutineCompletedToday,
  projectScheduleWhen,
  tagOutlineStyle,
  tagPillStyle,
  todayIsoDate,
  trashDaysRemaining,
} from './matter-helpers'
import { MatterCheckbox, ProjectProgressRing, SectionHeading } from './MatterPrimitives'
import { NewDraftCard } from './NewDraftCard'
import { MatterEditorCard } from './MatterEditorCard'
import {
  ItemContextMenu,
  ProjectDetailCanvas,
  UnfiledDetailCanvas,
  type ContextTarget,
} from './MatterCanvases'
import {
  DroppableMatterContainer,
  SortableMatterItem,
  type ActionDragData,
  type ContainerDragData,
  type MatterDragData,
} from './MatterSortable'

export interface MattersViewProps {
  connected: boolean
  focusId?: string | null
  focusRequest?: { id: string; title?: string; nonce: number } | null
  refreshTick?: number
  onOpenRef?: (ref: string) => void
  onBringToChat?: (id: string, title: string, customPrompt?: string) => void
  onToast?: (msg: string) => void
}

interface ActiveDragState {
  matter: Matter
  sourceContainerId: string
  overContainerId: string | null
  overAction: 'someday' | 'canceled' | null
}

export function MattersView({
  connected,
  focusId,
  focusRequest,
  refreshTick,
  onOpenRef,
  onBringToChat,
  onToast,
}: MattersViewProps) {
  const locale = mattersLocale()
  const t = mattersMessages[locale]
  const today = useMemo(() => todayIsoDate(), [])

  const [tab, setTab] = useState<MatterTab>('today')
  const [selectedArea, setSelectedArea] = useState<string | null>(null)
  const [areaOverflowOpen, setAreaOverflowOpen] = useState(false)
  const [projects, setProjects] = useState<MatterProject[]>([])
  const [matters, setMatters] = useState<Matter[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [openProjectId, setOpenProjectId] = useState<string | null>(null)
  const [openUnfiled, setOpenUnfiled] = useState(false)
  const [addMenuOpen, setAddMenuOpen] = useState(false)
  const [creatingKind, setCreatingKind] = useState<'matter' | 'project' | null>(null)
  const [creatingProjectId, setCreatingProjectId] = useState<string | null>(null)
  const [archivedOpen, setArchivedOpen] = useState(false)
  const [trashOpen, setTrashOpen] = useState(false)
  const [forceFoldedOpenNonce, setForceFoldedOpenNonce] = useState(0)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const selectionAnchorRef = useRef<string | null>(null)
  const [contextMenu, setContextMenu] = useState<{ targets: ContextTarget[]; x: number; y: number } | null>(null)
  const [activeDrag, setActiveDrag] = useState<ActiveDragState | null>(null)
  const dragContainersRef = useRef<Map<string, Matter[]>>(new Map())

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 6 },
    }),
  )

  const clearSelection = useCallback(() => {
    setSelectedIds((prev) => (prev.size === 0 ? prev : new Set()))
    selectionAnchorRef.current = null
  }, [])

  const pendingFocusSelectRef = useRef<string | null>(null)

  // Clear selection when switching tabs or drilling into/out of a project
  useEffect(() => {
    if (pendingFocusSelectRef.current) {
      const targetId = pendingFocusSelectRef.current
      pendingFocusSelectRef.current = null
      setSelectedIds(new Set([targetId]))
      selectionAnchorRef.current = targetId
      return
    }
    clearSelection()
  }, [clearSelection, openProjectId, openUnfiled, tab])

  // Clear selection on Escape or clicking outside selectable rows / context menu
  useEffect(() => {
    if (selectedIds.size === 0) return
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (!target) return
      if (target.closest('[data-matter-selectable-id]') || target.closest('[data-matter-context-menu]')) return
      clearSelection()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !editingId && !creatingKind && !contextMenu) {
        clearSelection()
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [clearSelection, contextMenu, creatingKind, editingId, selectedIds.size])

  const handleSelectRow = useCallback((id: string, e: ReactMouseEvent) => {
    const targetEl = e.target as HTMLElement | null
    if (targetEl?.closest('button, input, textarea, a')) return
    e.stopPropagation()

    if (e.shiftKey && selectionAnchorRef.current) {
      const visibleIds = Array.from(document.querySelectorAll<HTMLElement>('[data-matter-selectable-id]'))
        .map((el) => el.dataset.matterSelectableId)
        .filter((v): v is string => Boolean(v))
      const a = visibleIds.indexOf(selectionAnchorRef.current)
      const b = visibleIds.indexOf(id)
      if (a !== -1 && b !== -1) {
        const [start, end] = a < b ? [a, b] : [b, a]
        const range = visibleIds.slice(start, end + 1)
        setSelectedIds((prev) => {
          const next = new Set(e.metaKey || e.ctrlKey ? prev : [])
          for (const itemId of range) next.add(itemId)
          return next
        })
        return
      }
    }

    if (e.metaKey || e.ctrlKey) {
      setSelectedIds((prev) => {
        const next = new Set(prev)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      })
      selectionAnchorRef.current = id
      return
    }

    setSelectedIds(new Set([id]))
    selectionAnchorRef.current = id
  }, [])

  const openContextForTarget = useCallback((target: ContextTarget, x: number, y: number) => {
    if (selectedIds.has(target.item.id) && selectedIds.size > 1) {
      const byProject = new Map(projects.map((p) => [p.id, p]))
      const byMatter = new Map(matters.map((m) => [m.id, m]))
      const batch: ContextTarget[] = []
      for (const id of selectedIds) {
        const m = byMatter.get(id)
        if (m) {
          batch.push({ kind: 'matter', item: m })
          continue
        }
        const p = byProject.get(id)
        if (p) batch.push({ kind: 'project', item: p })
      }
      if (batch.length > 0) {
        setContextMenu({ targets: batch, x, y })
        return
      }
    }
    setSelectedIds(new Set([target.item.id]))
    selectionAnchorRef.current = target.item.id
    setContextMenu({ targets: [target], x, y })
  }, [matters, projects, selectedIds])

  const handleOpenMatterContextMenu = useCallback((matter: Matter, x: number, y: number) => {
    openContextForTarget({ kind: 'matter', item: matter }, x, y)
  }, [openContextForTarget])

  const handleOpenProjectContextMenu = useCallback((project: MatterProject, x: number, y: number) => {
    openContextForTarget({ kind: 'project', item: project }, x, y)
  }, [openContextForTarget])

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
    if (!areaOverflowOpen) return
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (target?.closest('[data-area-overflow]')) return
      setAreaOverflowOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [areaOverflowOpen])

  const effectiveFocusId = focusRequest?.id ?? focusId ?? null
  const effectiveFocusTitle = focusRequest?.title
  const effectiveFocusNonce = focusRequest?.nonce ?? 0

  useEffect(() => {
    if (!effectiveFocusId || (matters.length === 0 && projects.length === 0)) return
    const scrollRowIntoView = (id: string) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const el = document.querySelector<HTMLElement>(`[data-matter-selectable-id="${CSS.escape(id)}"]`)
          el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
        })
      })
    }
    const p = projects.find((x) => x.id === effectiveFocusId)
      ?? (effectiveFocusTitle ? projects.find((x) => !x.deleted_at && x.title === effectiveFocusTitle) : undefined)
    if (p) {
      pendingFocusSelectRef.current = p.id
      setEditingId(null)
      if (p.deleted_at) {
        setTab('completed')
        setTrashOpen(true)
        setOpenProjectId(null)
      } else {
        setTab(p.status === 'done' || p.status === 'canceled' ? 'completed' : 'projects')
        setOpenProjectId(p.id)
      }
      setSelectedIds(new Set([p.id]))
      selectionAnchorRef.current = p.id
      scrollRowIntoView(p.id)
      return
    }
    const m = matters.find((x) => x.id === effectiveFocusId)
      ?? (effectiveFocusTitle ? matters.find((x) => !x.deleted_at && x.title === effectiveFocusTitle) : undefined)
    if (m) {
      pendingFocusSelectRef.current = m.id
      setEditingId(null)
      if (m.deleted_at) {
        setTab('completed')
        setTrashOpen(true)
        setOpenProjectId(null)
        setOpenUnfiled(false)
      } else if (m.status === 'done' || m.status === 'canceled') {
        setTab('completed')
        setOpenProjectId(null)
        setOpenUnfiled(false)
      } else {
        setTab('projects')
        if (m.status === 'someday') {
          if (m.project_id) {
            setOpenProjectId(m.project_id)
            setOpenUnfiled(false)
          } else {
            setOpenProjectId(null)
            setOpenUnfiled(true)
          }
          setForceFoldedOpenNonce((n) => n + 1)
        } else {
          setOpenProjectId(null)
          setOpenUnfiled(false)
        }
      }
      setSelectedIds(new Set([m.id]))
      selectionAnchorRef.current = m.id
      scrollRowIntoView(m.id)
    }
  }, [effectiveFocusId, effectiveFocusTitle, effectiveFocusNonce, matters, projects])

  const projectById = useMemo(
    () => new Map(projects.map((p) => [p.id, p])),
    [projects],
  )

  const availableAreas = useMemo(() => {
    const latest = new Map<string, string>()
    const touch = (area: string, ts: string) => {
      const prev = latest.get(area)
      if (!prev || ts > prev) latest.set(area, ts)
    }
    for (const p of projects) {
      if (!p.deleted_at && p.status === 'active') (p.areas || []).forEach((a) => touch(a, p.updated_at || p.created_at || ''))
    }
    for (const m of matters) {
      if (!m.deleted_at && m.status === 'active') (m.areas || []).forEach((a) => touch(a, m.updated_at || m.created_at || ''))
    }
    return [...latest.entries()]
      .sort((a, b) => b[1].localeCompare(a[1]))
      .map(([name]) => name)
  }, [matters, projects])

  const matchesArea = useCallback(
    (areas: string[] | undefined) => !selectedArea || (areas || []).includes(selectedArea),
    [selectedArea],
  )

  const matchesMatterArea = useCallback(
    (m: Matter) => {
      if (!selectedArea) return true
      if ((m.areas || []).includes(selectedArea)) return true
      const owner = m.project_id ? projectById.get(m.project_id) : null
      return Boolean(owner && (owner.areas || []).includes(selectedArea))
    },
    [projectById, selectedArea],
  )

  // Time dimension: shortest-unique natural calendar buckets
  // Today -> Tomorrow -> This Week -> Next Week -> This Month -> Month (YYYY-MM)
  const { todayMatters, upcomingGroups } = useMemo(() => {
    const activeAll = matters.filter((m) => !m.deleted_at && m.status === 'active' && matchesMatterArea(m))
    const todayList: Matter[] = []
    const tomorrowList: Matter[] = []
    const thisWeekList: Matter[] = []
    const nextWeekList: Matter[] = []
    const thisMonthList: Matter[] = []
    const monthBuckets = new Map<string, { year: number; month: number; items: Matter[] }>()
    const routineFallbackList: Matter[] = []
    const todayYear = Number(today.slice(0, 4))

    for (const m of activeAll) {
      const isDailyOrHourly = Boolean(
        m.schedule?.active
        && (m.schedule.rrule.toUpperCase().includes('FREQ=DAILY') || m.schedule.rrule.toUpperCase().includes('FREQ=HOURLY')),
      )
      const whenDate = splitWhen(m.when).date
      const nextRunDate = splitWhen(projectScheduleWhen(m.schedule, today)).date
      const dueDate = whenDate || m.deadline || nextRunDate

      if ((whenDate && whenDate <= today) || (m.deadline && m.deadline <= today) || isDailyOrHourly || (nextRunDate && nextRunDate <= today)) {
        todayList.push(m)
        continue
      }

      if (dueDate) {
        const bucket = classifyScheduleBucket(dueDate, today)
        if (bucket.key === 'today') todayList.push(m)
        else if (bucket.key === 'tomorrow') tomorrowList.push(m)
        else if (bucket.key === 'this_week') thisWeekList.push(m)
        else if (bucket.key === 'next_week') nextWeekList.push(m)
        else if (bucket.key === 'this_month') thisMonthList.push(m)
        else if ('year' in bucket) {
          const existing = monthBuckets.get(bucket.key)
          if (existing) existing.items.push(m)
          else monthBuckets.set(bucket.key, { year: bucket.year, month: bucket.month, items: [m] })
        }
      } else if (m.schedule?.active) {
        routineFallbackList.push(m)
      }
    }

    const groups: Array<{ key: string; label: string; items: Matter[] }> = []
    if (tomorrowList.length > 0) groups.push({ key: 'tomorrow', label: t.upcomingTomorrow, items: tomorrowList })
    if (thisWeekList.length > 0) groups.push({ key: 'this_week', label: t.upcomingThisWeek, items: thisWeekList })
    if (nextWeekList.length > 0) groups.push({ key: 'next_week', label: t.upcomingNextWeek, items: nextWeekList })
    if (thisMonthList.length > 0) groups.push({ key: 'this_month', label: t.upcomingThisMonth, items: thisMonthList })

    const sortedMonths = [...monthBuckets.entries()].sort(([a], [b]) => a.localeCompare(b))
    for (const [key, entry] of sortedMonths) {
      const label = entry.year === todayYear
        ? t.upcomingMonthOnly(String(entry.month))
        : t.monthYear(String(entry.year), String(entry.month))
      groups.push({ key, label, items: entry.items })
    }

    if (routineFallbackList.length > 0) {
      groups.push({ key: 'routines', label: t.upcomingRoutines, items: routineFallbackList })
    }

    return { todayMatters: todayList, upcomingGroups: groups }
  }, [
    matchesMatterArea,
    matters,
    t,
    today,
  ])

  // Space dimension: Projects (each as a heading) + Unfiled + Someday
  const activeProjects = useMemo(
    () => projects.filter((p) => !p.deleted_at && p.status === 'active' && matchesArea(p.areas)),
    [matchesArea, projects],
  )

  const unfiledMatters = useMemo(
    () => matters.filter((m) => !m.deleted_at && m.status === 'active' && !m.project_id && matchesArea(m.areas)),
    [matchesArea, matters],
  )

  const somedayProjects = useMemo(
    () => projects.filter((p) => !p.deleted_at && p.status === 'someday'),
    [projects],
  )
  const somedayMatters = useMemo(
    () => matters.filter((m) => !m.deleted_at && m.status === 'someday' && !m.project_id),
    [matters],
  )

  const completedProjects = useMemo(
    () => projects.filter((p) => !p.deleted_at && (p.status === 'done' || p.status === 'canceled')),
    [projects],
  )
  const completedMatters = useMemo(
    () => matters
      .filter((m) => !m.deleted_at && (m.status === 'done' || m.status === 'canceled') && !m.project_id)
      .sort((a, b) => (b.completed_at || b.updated_at).localeCompare(a.completed_at || a.updated_at)),
    [matters],
  )

  const trashProjects = useMemo(
    () => projects
      .filter((p) => Boolean(p.deleted_at))
      .sort((a, b) => (b.deleted_at || b.updated_at).localeCompare(a.deleted_at || a.updated_at)),
    [projects],
  )
  const trashMatters = useMemo(() => {
    const deletedProjectIds = new Set(trashProjects.map((p) => p.id))
    return matters
      .filter((m) => Boolean(m.deleted_at) && (!m.project_id || !deletedProjectIds.has(m.project_id)))
      .sort((a, b) => (b.deleted_at || b.updated_at).localeCompare(a.deleted_at || a.updated_at))
  }, [matters, trashProjects])

  const handleSave = useCallback(async (patch: Parameters<typeof updateMatter>[0]) => {
    // 0ms optimistic local state update before network roundtrip
    if (patch.kind === 'project') {
      setProjects((prev) =>
        prev.map((p) =>
          p.id !== patch.id
            ? p
            : {
                ...p,
                ...(patch.title !== undefined ? { title: patch.title } : {}),
                ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
                ...(patch.status !== undefined ? { status: patch.status } : {}),
                ...(patch.areas !== undefined ? { areas: patch.areas } : {}),
              },
        ),
      )
    } else {
      setMatters((prev) =>
        prev.map((m) => {
          if (m.id !== patch.id) return m
          const nextSchedule = patch.rrule === null
            ? null
            : typeof patch.rrule === 'string'
              ? {
                  rrule: patch.rrule,
                  active: patch.active ?? m.schedule?.active ?? true,
                  schedule_id: m.schedule?.schedule_id ?? null,
                  next_run_at: m.schedule?.next_run_at ?? null,
                }
              : (patch.active !== undefined || patch.last_done_date !== undefined) && m.schedule
                ? {
                    ...m.schedule,
                    ...(patch.active !== undefined ? { active: patch.active } : {}),
                    ...(patch.last_done_date !== undefined ? { last_done_date: patch.last_done_date } : {}),
                  }
                : m.schedule
          return {
            ...m,
            ...(patch.title !== undefined ? { title: patch.title } : {}),
            ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
            ...(patch.status !== undefined ? { status: patch.status } : {}),
            ...(patch.when !== undefined ? { when: patch.when } : {}),
            ...(patch.deadline !== undefined ? { deadline: patch.deadline } : {}),
            ...(patch.project_id !== undefined ? { project_id: patch.project_id } : {}),
            ...(patch.areas !== undefined ? { areas: patch.areas } : {}),
            ...(patch.checklist !== undefined ? { checklist: patch.checklist } : {}),
            ...(patch.order !== undefined ? { order: patch.order } : {}),
            schedule: nextSchedule,
          }
        }),
      )
    }

    try {
      await updateMatter(patch)
      void reload()
    } catch {
      onToast?.(t.toastFailed)
      void reload()
    }
  }, [onToast, reload, t.toastFailed])

  const handleToggleStatus = useCallback(async (m: Matter) => {
    if (m.schedule) {
      if (isRoutineCompletedToday(m, today)) return
      await handleSave({ id: m.id, last_done_date: today })
      onToast?.(t.toastRoutineDoneToday)
      return
    }
    await handleSave({ id: m.id, status: m.status === 'done' ? 'active' : 'done' })
  }, [handleSave, onToast, t.toastRoutineDoneToday, today])

  const handleToggleScheduleActive = useCallback(async (m: Matter, next: boolean) => {
    await handleSave({ id: m.id, active: next })
  }, [handleSave])

  const handlePromoteToProject = useCallback(async (m: Matter) => {
    try {
      await updateMatter({ id: m.id, promote: true })
      if (editingId === m.id) setEditingId(null)
      await reload()
      onToast?.(t.toastPromoted)
    } catch {
      onToast?.(t.toastFailed)
    }
  }, [editingId, onToast, reload, t.toastFailed, t.toastPromoted])

  const handleDragStart = useCallback((event: DragStartEvent) => {
    const data = event.active.data.current as MatterDragData | undefined
    if (!data || data.type !== 'matter') return
    setEditingId(null)
    setActiveDrag({
      matter: data.matter,
      sourceContainerId: data.containerId,
      overContainerId: data.containerId,
      overAction: null,
    })
  }, [])

  const handleDragOver = useCallback((event: DragOverEvent) => {
    const overData = event.over?.data.current as MatterDragData | ContainerDragData | ActionDragData | undefined
    if (!overData) {
      setActiveDrag((prev) => (prev && (prev.overContainerId !== null || prev.overAction !== null)
        ? { ...prev, overContainerId: null, overAction: null }
        : prev))
      return
    }
    if (overData.type === 'action') {
      setActiveDrag((prev) => (prev && (prev.overAction !== overData.action || prev.overContainerId !== null)
        ? { ...prev, overContainerId: null, overAction: overData.action }
        : prev))
      return
    }
    const nextContainerId = overData.containerId
    setActiveDrag((prev) => (prev && (prev.overContainerId !== nextContainerId || prev.overAction !== null)
      ? { ...prev, overContainerId: nextContainerId, overAction: null }
      : prev))
  }, [])

  const handleDragEnd = useCallback(async (event: DragEndEvent) => {
    setActiveDrag(null)
    const activeData = event.active.data.current as MatterDragData | undefined
    const over = event.over
    if (!activeData || activeData.type !== 'matter' || !over) return
    const matter = activeData.matter
    const overData = over.data.current as MatterDragData | ContainerDragData | ActionDragData | undefined
    if (!overData) return

    // 1. Dropped onto action slot (Someday / Canceled)
    if (overData.type === 'action') {
      const nextStatus: MatterStatus = overData.action
      if (matter.status === nextStatus) return
      setMatters((prev) => prev.map((m) => (m.id === matter.id ? { ...m, status: nextStatus } : m)))
      await handleSave({ id: matter.id, status: nextStatus })
      return
    }

    const targetContainerId = overData.containerId
    const targetProjectId = overData.projectId
    const targetFolded = Boolean(overData.folded)
    const rawItems = dragContainersRef.current.get(targetContainerId) ?? []
    const siblings = rawItems.filter((x) => x.id !== matter.id)

    let targetIndex = siblings.length
    if (overData.type === 'matter') {
      const overIdx = siblings.findIndex((x) => x.id === overData.matter.id)
      if (overIdx !== -1) {
        const oldIdx = rawItems.findIndex((x) => x.id === matter.id)
        const overFullIdx = rawItems.findIndex((x) => x.id === overData.matter.id)
        targetIndex = oldIdx !== -1 && oldIdx < overFullIdx ? overIdx + 1 : overIdx
      }
    }

    const nextOrder = computeInsertedOrder(siblings, targetIndex)
    const nextProjectId = targetProjectId === undefined ? matter.project_id : targetProjectId
    const restoreToActive = matter.status !== 'active' && !targetFolded
    const nextStatus: MatterStatus = restoreToActive ? 'active' : matter.status

    const projectChanged = nextProjectId !== matter.project_id
    const statusChanged = nextStatus !== matter.status
    const currentIndex = rawItems.findIndex((x) => x.id === matter.id)
    const sameSpot = !projectChanged && !statusChanged && currentIndex !== -1 && currentIndex === targetIndex
    if (sameSpot) return

    setMatters((prev) =>
      prev
        .map((m) =>
          m.id === matter.id
            ? { ...m, project_id: nextProjectId, status: nextStatus, order: nextOrder }
            : m,
        )
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    )

    const patch: Parameters<typeof updateMatter>[0] = { id: matter.id, order: nextOrder }
    if (projectChanged) patch.project_id = nextProjectId
    if (statusChanged) patch.status = nextStatus
    await handleSave(patch)
  }, [handleSave])

  const handleDragCancel = useCallback(() => {
    setActiveDrag(null)
  }, [])

  const handleDelete = useCallback(async (ids: string[], opts?: { permanent?: boolean }) => {
    if (ids.length === 0) return
    try {
      await Promise.all(ids.map((id) => deleteMatter({ id, ...(opts?.permanent ? { permanent: true } : {}) })))
      if (editingId && ids.includes(editingId)) setEditingId(null)
      if (openProjectId && ids.includes(openProjectId)) setOpenProjectId(null)
      clearSelection()
      await reload()
      onToast?.(t.toastDeleted)
    } catch {
      onToast?.(t.toastFailed)
    }
  }, [clearSelection, editingId, onToast, openProjectId, reload, t.toastDeleted, t.toastFailed])

  const handleRestore = useCallback(async (ids: string[]) => {
    if (ids.length === 0) return
    try {
      await Promise.all(ids.map((id) => restoreMatter({ id })))
      clearSelection()
      await reload()
      onToast?.(t.toastRestored)
    } catch {
      onToast?.(t.toastFailed)
    }
  }, [clearSelection, onToast, reload, t.toastFailed, t.toastRestored])

  const handleBatchStatus = useCallback(async (items: ContextTarget[], status: MatterStatus) => {
    if (items.length === 0) return
    try {
      await Promise.all(items.map((entry) => updateMatter({ id: entry.item.id, kind: entry.kind, status })))
      clearSelection()
      await reload()
    } catch {
      onToast?.(t.toastFailed)
    }
  }, [clearSelection, onToast, reload, t.toastFailed])

  const handleCreateDraft = useCallback(async (payload: {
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
  }) => {
    try {
      const targetProjectId = payload.kind === 'matter' ? (creatingProjectId ?? openProjectId ?? null) : null
      if (payload.kind === 'project') {
        const { checklist: initialMatters, ...projPayload } = payload
        const res = await createMatter(projPayload)
        const newProjId = res.item?.id
        if (newProjId && initialMatters && initialMatters.length > 0) {
          for (const item of initialMatters) {
            if (item.title.trim()) {
              await createMatter({ kind: 'matter', title: item.title.trim(), project_id: newProjId })
            }
          }
        }
        await reload()
        if (newProjId) {
          setTab('projects')
          setOpenUnfiled(false)
          setOpenProjectId(newProjId)
        }
        return
      }

      const basePayload = targetProjectId ? { ...payload, project_id: targetProjectId } : payload
      const finalPayload = !targetProjectId
        && !openUnfiled
        && (tab === 'today' || tab === 'schedule')
        && !basePayload.when
        && !basePayload.rrule
        && basePayload.status !== 'someday'
        ? { ...basePayload, when: today }
        : basePayload
      await createMatter(finalPayload)
      setCreatingProjectId(null)
      await reload()
    } catch {
      onToast?.(t.toastFailed)
    }
  }, [creatingProjectId, onToast, openProjectId, openUnfiled, reload, t.toastFailed, tab, today])

  const renderMatterRow = (
    m: Matter,
    opts?: {
      showProjectBadge?: boolean
      dragContainerId?: string
      dragProjectId?: string | null
    },
  ) => {
    if (editingId === m.id) {
      return (
        <MatterEditorCard
          key={m.id}
          matter={m}
          availableAreas={availableAreas}
          today={today}
          t={t}
          onClose={() => setEditingId(null)}
          onSave={handleSave}
          onToggleStatus={handleToggleStatus}
          onToggleScheduleActive={handleToggleScheduleActive}
          onOpenRef={onOpenRef}
        />
      )
    }

    const isRoutine = Boolean(m.schedule)
    const isTrashed = Boolean(m.deleted_at)
    const isSelected = selectedIds.has(m.id)
    const isDone = m.status === 'done' || m.status === 'canceled'
    const doneToday = isRoutine && isRoutineCompletedToday(m, today)
    const scheduledWhen = isRoutine ? projectScheduleWhen(m.schedule, today) : null
    const effectiveWhen = m.when
      ? (splitWhen(m.when).time ? m.when : combineWhen(splitWhen(m.when).date, splitWhen(scheduledWhen).time) ?? m.when)
      : scheduledWhen
    const whenBadge = formatDateBadge(effectiveWhen, today, t)
    const deadlineBadge = formatDeadlineCountdown(m.deadline, today, t)
    const hasNotes = Boolean(m.notes)
    const pendingDelivery = isTrashed ? null : getPendingDelivery(m)
    const hasChecklist = (m.checklist?.length ?? 0) > 0
    const ownerProject = opts?.showProjectBadge && m.project_id ? projectById.get(m.project_id) : null
    const canDrag = !isTrashed && Boolean(opts?.dragContainerId)

    const rowInner = (
      <>
        {isTrashed ? (
          <span className="flex h-4 w-4 shrink-0 items-center justify-center text-[var(--text-muted)] opacity-70">
            <Trash2 className="h-3.5 w-3.5" />
          </span>
        ) : (
          <MatterCheckbox
            checked={isRoutine ? doneToday : m.status === 'done'}
            variant={m.status === 'canceled' ? 'canceled' : m.status === 'someday' ? 'someday' : 'default'}
            onToggle={() => void handleToggleStatus(m)}
            title={
              isRoutine
                ? doneToday
                  ? t.routineDoneToday
                  : t.routineMarkToday
                : isDone
                  ? t.markActive
                  : t.markDone
            }
          />
        )}

        <div className="min-w-0 flex-1">
          <div className="flex min-h-[20px] min-w-0 items-center gap-1.5">
            <span
              className={cn(
                'truncate text-[14px] leading-snug',
                isTrashed || m.status === 'canceled'
                  ? 'text-[var(--text-muted)] line-through'
                  : m.status === 'done' || m.status === 'someday' || (isRoutine && !m.schedule?.active)
                    ? 'text-[var(--text-muted)]'
                    : 'text-[var(--text-primary)]',
              )}
            >
              {m.title}
            </span>
            {hasNotes && <FileText aria-hidden="true" className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />}
            {hasChecklist && <ListTodo aria-hidden="true" className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />}
            {pendingDelivery && (
              pendingDelivery.refs.length > 0 ? (
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation()
                    onOpenRef?.(pendingDelivery.refs[0])
                  }}
                  title={pendingDelivery.summary}
                  className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full bg-[var(--accent-primary-soft)] px-2 text-[11px] font-medium leading-none text-[var(--accent-primary)] hover:bg-[var(--accent-primary)]/20 transition-colors cursor-pointer"
                >
                  <img src={whaleLogoMarkUrl} alt="" aria-hidden="true" className="h-3 w-3 shrink-0 rounded-full object-contain" />
                  <span className="max-w-[120px] truncate">{formatRefBasename(pendingDelivery.refs[0])}</span>
                  {pendingDelivery.refs.length > 1 && (
                    <span className="opacity-75">+{pendingDelivery.refs.length - 1}</span>
                  )}
                </button>
              ) : (
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation()
                    setCreatingKind(null)
                    setCreatingProjectId(null)
                    setEditingId(m.id)
                  }}
                  title={pendingDelivery.summary}
                  className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full bg-[var(--accent-primary-soft)] px-2 text-[11px] font-medium leading-none text-[var(--accent-primary)] hover:bg-[var(--accent-primary)]/20 transition-colors cursor-pointer"
                >
                  <img src={whaleLogoMarkUrl} alt="" aria-hidden="true" className="h-3 w-3 shrink-0 rounded-full object-contain" />
                  <span>{t.deliveredTag}</span>
                </button>
              )
            )}
            {isRoutine && (
              <span
                className={cn(
                  'inline-flex shrink-0 items-center',
                  m.schedule?.active ? 'text-[var(--accent-primary)]' : 'text-[var(--text-muted)] opacity-55',
                )}
              >
                <RotateCw aria-hidden="true" className="h-3 w-3" />
              </span>
            )}
            {!isRoutine && whenBadge?.time && <Bell aria-hidden="true" className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />}
            {!selectedArea && (m.areas || []).map((a) => (
              <span
                key={a}
                style={tagOutlineStyle(a)}
                className="inline-flex h-4 shrink-0 items-center rounded-full border px-2 text-[10.5px] leading-none"
              >
                {a}
              </span>
            ))}
          </div>
          {ownerProject && (
            <div className="mt-0.5 truncate text-[12px] leading-tight text-[var(--text-muted)]">
              {ownerProject.title}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2.5 text-[12px] leading-none">
          {isTrashed && m.deleted_at ? (
            <span className="tabular-nums text-[var(--text-muted)]">
              {t.trashDaysLeft(String(trashDaysRemaining(m.deleted_at)))}
            </span>
          ) : (
            <>
              {!isRoutine && deadlineBadge && !isDone && (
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
              {(isRoutine || !deadlineBadge) && whenBadge && !isDone && (tab !== 'today' && tab !== 'schedule' || whenBadge.time) && (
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
                  {(tab === 'today' || tab === 'schedule') && whenBadge.time ? whenBadge.time : whenBadge.text}
                </span>
              )}
            </>
          )}
        </div>
      </>
    )

    const handleRowClick = (e: ReactMouseEvent<HTMLDivElement>) => {
      handleSelectRow(m.id, e)
    }
    const handleRowDoubleClick = () => {
      if (isTrashed) return
      clearSelection()
      setCreatingKind(null)
      setCreatingProjectId(null)
      setEditingId(m.id)
    }
    const handleRowContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
      e.preventDefault()
      e.stopPropagation()
      handleOpenMatterContextMenu(m, e.clientX, e.clientY)
    }

    if (canDrag && opts?.dragContainerId) {
      return (
        <SortableMatterItem
          key={m.id}
          matter={m}
          containerId={opts.dragContainerId}
          projectId={opts.dragProjectId}
          folded={opts.dragContainerId.startsWith('folded:')}
        >
          {({ setNodeRef, dragProps, style, isDragging }) => (
            <div
              ref={setNodeRef}
              style={style}
              {...dragProps}
              data-matter-selectable-id={m.id}
              onClick={handleRowClick}
              onDoubleClick={handleRowDoubleClick}
              onContextMenu={handleRowContextMenu}
              className={listRowClassName({
                selected: isSelected,
                className: cn(
                  'flex min-h-[36px] items-center gap-3',
                  isDragging && 'opacity-30 bg-[var(--bg-surface-hover)]/75 shadow-[inset_0_2px_10px_rgba(0,0,0,0.20)]',
                ),
              })}
            >
              {rowInner}
            </div>
          )}
        </SortableMatterItem>
      )
    }

    return (
      <div
        key={m.id}
        data-matter-selectable-id={m.id}
        onClick={handleRowClick}
        onDoubleClick={handleRowDoubleClick}
        onContextMenu={handleRowContextMenu}
        className={listRowClassName({
          selected: isSelected,
          className: 'flex min-h-[36px] items-center gap-3',
        })}
      >
        {rowInner}
      </div>
    )
  }

  const renderProjectRow = (p: MatterProject) => {
    const isTrashed = Boolean(p.deleted_at)
    const isSelected = selectedIds.has(p.id)
    const isCanceled = p.status === 'canceled'
    const isMuted = p.status === 'done' || p.status === 'canceled' || p.status === 'someday'
    return (
      <div
        key={p.id}
        data-matter-selectable-id={p.id}
        onClick={(e) => {
          if (isTrashed || e.metaKey || e.ctrlKey || e.shiftKey) {
            handleSelectRow(p.id, e)
            return
          }
          clearSelection()
          setCreatingKind(null)
          setEditingId(null)
          setOpenProjectId(p.id)
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          handleOpenProjectContextMenu(p, e.clientX, e.clientY)
        }}
        className={listRowClassName({
          selected: isSelected,
          className: 'group/sec flex items-center gap-3',
        })}
      >
        {isTrashed ? (
          <span className="flex h-4 w-4 shrink-0 items-center justify-center text-[var(--text-muted)] opacity-70">
            <Trash2 className="h-3.5 w-3.5" />
          </span>
        ) : (
          <ProjectProgressRing
            ratio={p.progress.ratio}
            status={p.status}
            title={`${p.progress.done}/${p.progress.total}`}
          />
        )}
        <div className="flex min-w-0 flex-1 items-center gap-0.5">
          <span
            className={cn(
              'truncate text-[14px] font-medium leading-snug',
              isTrashed || isCanceled
                ? 'text-[var(--text-muted)] line-through'
                : isMuted
                  ? 'text-[var(--text-muted)]'
                  : 'text-[var(--text-primary)]',
            )}
          >
            {p.title}
          </span>
          {!isTrashed && (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] opacity-0 transition-opacity group-hover/sec:opacity-100" />
          )}
        </div>
        {isTrashed && p.deleted_at && (
          <span className="shrink-0 text-[12px] tabular-nums text-[var(--text-muted)]">
            {t.trashDaysLeft(String(trashDaysRemaining(p.deleted_at)))}
          </span>
        )}
      </div>
    )
  }

  const renderDraggableItems = (
    containerId: string,
    items: Matter[],
    opts?: { showProjectBadge?: boolean; dragProjectId?: string | null },
  ) => {
    dragContainersRef.current.set(containerId, items)
    return items.map((m) =>
      renderMatterRow(m, {
        showProjectBadge: opts?.showProjectBadge,
        dragContainerId: containerId,
        dragProjectId: opts?.dragProjectId,
      }),
    )
  }

  const activeOpenProject = openProjectId ? projects.find((p) => p.id === openProjectId) ?? null : null
  const inDetailView = Boolean(activeOpenProject || openUnfiled)
  const somedayCount = somedayProjects.length + somedayMatters.length

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDragEnd={(e) => void handleDragEnd(e)}
      onDragCancel={handleDragCancel}
    >
      <PageShell
        title={inDetailView ? null : t.title}
        icon={inDetailView ? undefined : <Target className="h-[22px] w-[22px]" />}
        iconColor="var(--nav-goals)"
        size="reading"
        leading={
          inDetailView ? (
            <Button
              variant="chrome"
              onClick={() => {
                setEditingId(null)
                setCreatingKind(null)
                setOpenProjectId(null)
                setOpenUnfiled(false)
              }}
              aria-label={t.back}
              tooltip={t.back}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
          ) : undefined
        }
        center={
          <TopSegmentedTabs
            value={tab}
            onChange={(next) => {
              setOpenProjectId(null)
              setOpenUnfiled(false)
              setEditingId(null)
              setCreatingKind(null)
              setTab(next)
            }}
            ariaLabel={t.title}
            options={[
              { value: 'today', label: t.tabToday },
              { value: 'schedule', label: t.tabSchedule },
              { value: 'projects', label: t.tabProjects },
              { value: 'completed', label: t.tabCompleted },
            ]}
          />
        }
        trailing={
          inDetailView ? (
            <Button
              variant="chrome"
              size="icon"
              title={t.newMatter}
              aria-label={t.newMatter}
              onClick={() => {
                setEditingId(null)
                setCreatingKind('matter')
              }}
            >
              <Plus className="h-4 w-4" />
            </Button>
          ) : tab !== 'completed' ? (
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
                <PopoverMenu
                  data-matter-add-menu
                  className="absolute right-0 top-[44px] z-40 min-w-[148px] space-y-0.5"
                >
                  <PopoverMenuItem
                    onClick={() => {
                      setAddMenuOpen(false)
                      setEditingId(null)
                      setCreatingKind('matter')
                    }}
                  >
                    <Plus className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
                    <span>{t.newMatter}</span>
                  </PopoverMenuItem>
                  <PopoverMenuItem
                    onClick={() => {
                      setAddMenuOpen(false)
                      setEditingId(null)
                      setTab('projects')
                      setCreatingKind('project')
                    }}
                  >
                    <FolderKanban className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
                    <span>{t.newProject}</span>
                  </PopoverMenuItem>
                </PopoverMenu>
              )}
            </div>
          ) : undefined
        }
        filterBar={
          !loading && !error && !activeOpenProject && !openUnfiled && tab !== 'completed' && availableAreas.length >= 1 ? (() => {
            const primaryAreas = availableAreas.slice(0, 5)
            const overflowAreas = availableAreas.slice(5)
            const overflowSelected = Boolean(selectedArea && overflowAreas.includes(selectedArea))
            return (
              <>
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
                {primaryAreas.map((area) => {
                  const active = selectedArea === area
                  const idx = hashTagIndex(area)
                  return (
                    <button
                      key={area}
                      type="button"
                      onClick={() => setSelectedArea((cur) => (cur === area ? null : area))}
                      style={active ? tagPillStyle(area) : undefined}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12px] transition-colors cursor-pointer',
                        active
                          ? 'font-medium'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                      )}
                    >
                      <span
                        aria-hidden="true"
                        style={{ backgroundColor: `var(--tag-${idx}-fg)` }}
                        className="h-1.5 w-1.5 shrink-0 rounded-full opacity-80"
                      />
                      <span>{area}</span>
                    </button>
                  )
                })}
                {overflowAreas.length > 0 && (
                  <div className="relative" data-area-overflow>
                    <button
                      type="button"
                      onClick={() => setAreaOverflowOpen((v) => !v)}
                      title={t.areaMore}
                      aria-label={t.areaMore}
                      className={cn(
                        'flex h-6 items-center gap-1 rounded-full px-2 text-[12px] transition-colors cursor-pointer',
                        overflowSelected
                          ? 'bg-[var(--bg-pill)] font-medium text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                      )}
                    >
                      {overflowSelected ? <span>{selectedArea}</span> : <MoreHorizontal className="h-3.5 w-3.5" />}
                    </button>
                    {areaOverflowOpen && (
                      <PopoverMenu className="absolute left-0 top-7 z-40 min-w-[144px] space-y-0.5">
                        {overflowAreas.map((area) => (
                          <PopoverMenuItem
                            key={area}
                            onClick={() => {
                              setSelectedArea((cur) => (cur === area ? null : area))
                              setAreaOverflowOpen(false)
                            }}
                            className="justify-between"
                          >
                            <span className="truncate">{area}</span>
                            {selectedArea === area && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />}
                          </PopoverMenuItem>
                        ))}
                      </PopoverMenu>
                    )}
                  </div>
                )}
              </>
            )
          })() : undefined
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
        ) : activeOpenProject ? (
          <ProjectDetailCanvas
            project={activeOpenProject}
            matters={matters.filter((m) => !m.deleted_at && m.project_id === activeOpenProject.id)}
            t={t}
            hasExpandedMatter={Boolean(editingId)}
            creating={creatingKind === 'matter'}
            today={today}
            availableAreas={availableAreas}
            draggingActiveMatter={Boolean(activeDrag && activeDrag.matter.status === 'active')}
            draggingFoldedMatter={Boolean(activeDrag && activeDrag.matter.status !== 'active')}
            activeDropAction={activeDrag?.overAction ?? null}
            onCancelCreate={() => setCreatingKind(null)}
            onCreateMatter={handleCreateDraft}
            onBack={() => {
              setEditingId(null)
              setCreatingKind(null)
              setOpenProjectId(null)
            }}
            onSave={handleSave}
            onOpenProjectContextMenu={handleOpenProjectContextMenu}
            renderActiveList={(items) =>
              renderDraggableItems(activeOpenProject.id, items, { dragProjectId: activeOpenProject.id })
            }
            renderFoldedList={(items) =>
              renderDraggableItems(`folded:${activeOpenProject.id}`, items, { dragProjectId: activeOpenProject.id })
            }
            forceFoldedOpenNonce={forceFoldedOpenNonce}
          />
        ) : openUnfiled ? (
          <UnfiledDetailCanvas
            activeMatters={unfiledMatters}
            somedayMatters={somedayMatters}
            somedayProjects={somedayProjects}
            loggedMatters={completedMatters}
            t={t}
            hasExpandedMatter={Boolean(editingId)}
            creating={creatingKind === 'matter'}
            today={today}
            availableAreas={availableAreas}
            draggingActiveMatter={Boolean(activeDrag && activeDrag.matter.status === 'active')}
            draggingFoldedMatter={Boolean(activeDrag && activeDrag.matter.status !== 'active')}
            activeDropAction={activeDrag?.overAction ?? null}
            onCancelCreate={() => setCreatingKind(null)}
            onCreateMatter={handleCreateDraft}
            onBack={() => {
              setEditingId(null)
              setCreatingKind(null)
              setOpenUnfiled(false)
            }}
            renderActiveList={(items) =>
              renderDraggableItems('unfiled', items, { dragProjectId: null })
            }
            renderFoldedList={(items) =>
              renderDraggableItems('folded:unfiled', items, { dragProjectId: null })
            }
            renderProjectRow={renderProjectRow}
            forceFoldedOpenNonce={forceFoldedOpenNonce}
          />
        ) : (
          <>
            {tab === 'today' ? (() => {
              const todayOneShot = todayMatters.filter((m) => !m.schedule)
              const todayRoutines = todayMatters.filter((m) => Boolean(m.schedule))
              return (
                <div>
                  {creatingKind === 'matter' && (
                    <NewDraftCard
                      kind="matter"
                      today={today}
                      area={selectedArea}
                      availableAreas={availableAreas}
                      t={t}
                      onCancel={() => setCreatingKind(null)}
                      onCreate={handleCreateDraft}
                    />
                  )}
                  {todayMatters.length > 0 ? (
                    <div className="space-y-8">
                      {todayOneShot.length > 0 && (
                        <section>
                          <SectionHeading title={t.todayTodoLabel} />
                          <DroppableMatterContainer
                            containerId="today"
                            items={todayOneShot.map((m) => m.id)}
                            className="space-y-0.5"
                          >
                            {renderDraggableItems('today', todayOneShot, { showProjectBadge: true })}
                          </DroppableMatterContainer>
                        </section>
                      )}
                      {todayRoutines.length > 0 && (
                        <section>
                          <SectionHeading title={t.todayRoutinesLabel} />
                          <DroppableMatterContainer
                            containerId="today-routines"
                            items={todayRoutines.map((m) => m.id)}
                            className="space-y-0.5"
                          >
                            {renderDraggableItems('today-routines', todayRoutines, { showProjectBadge: true })}
                          </DroppableMatterContainer>
                        </section>
                      )}
                    </div>
                  ) : !creatingKind && (
                    <ContentUnavailable
                      icon={<Target className="h-8 w-8" />}
                      title={t.emptyToday}
                    />
                  )}
                </div>
              )
            })() : tab === 'schedule' ? (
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
                        availableAreas={availableAreas}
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
                  <ContentUnavailable
                    icon={<Target className="h-8 w-8" />}
                    title={t.emptySchedule}
                  />
                )}
              </div>
            ) : tab === 'projects' ? (
              <div className="space-y-8">
                {creatingKind && !creatingProjectId && (
                  <NewDraftCard
                    kind={creatingKind}
                    today={today}
                    area={selectedArea}
                    availableAreas={availableAreas}
                    t={t}
                    onCancel={() => setCreatingKind(null)}
                    onCreate={handleCreateDraft}
                  />
                )}

            {/* Space Dimension: each Project uses shared SectionHeader (only title+arrow clickable, right + adds matter) */}
            {activeProjects.map((p) => {
              const activeItems = matters.filter((m) => m.project_id === p.id && m.status === 'active')
              const isDropOver = activeDrag?.overContainerId === p.id && activeDrag.sourceContainerId !== p.id

              return (
                <DroppableMatterContainer
                  key={p.id}
                  as="section"
                  containerId={p.id}
                  projectId={p.id}
                  items={activeItems.map((m) => m.id)}
                  className={cn(
                    'rounded-[12px] transition-colors',
                    isDropOver && '-mx-3 bg-[var(--accent-primary)]/5 px-3 py-2',
                  )}
                >
                  <SectionHeader
                    title={p.title}
                    icon={
                      <ProjectProgressRing
                        ratio={p.progress.ratio}
                        status={p.status}
                        title={`${p.progress.done}/${p.progress.total}`}
                      />
                    }
                    onClick={() => {
                      setCreatingKind(null)
                      setCreatingProjectId(null)
                      setEditingId(null)
                      setOpenProjectId(p.id)
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      handleOpenProjectContextMenu(p, e.clientX, e.clientY)
                    }}
                    tags={
                      !selectedArea && (p.areas || []).length > 0 ? (
                        <>
                          {(p.areas || []).map((a) => (
                            <span
                              key={a}
                              className="shrink-0 rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[10.5px] leading-none text-[var(--text-muted)]"
                            >
                              {a}
                            </span>
                          ))}
                        </>
                      ) : undefined
                    }
                    trailing={
                      <button
                        type="button"
                        title={t.newMatter}
                        aria-label={t.newMatter}
                        onClick={() => {
                          setEditingId(null)
                          setCreatingProjectId(p.id)
                          setCreatingKind('matter')
                        }}
                        className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] opacity-0 transition-opacity hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] group-hover/row:opacity-100 cursor-pointer"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    }
                  />

                  {creatingKind === 'matter' && creatingProjectId === p.id && (
                    <NewDraftCard
                      kind="matter"
                      today={today}
                      area={selectedArea}
                      availableAreas={availableAreas}
                      t={t}
                      onCancel={() => {
                        setCreatingKind(null)
                        setCreatingProjectId(null)
                      }}
                      onCreate={handleCreateDraft}
                    />
                  )}

                  {(activeItems.length > 0 || isDropOver) && (
                    <div className="space-y-0.5">
                      {renderDraggableItems(p.id, activeItems, { dragProjectId: p.id })}
                    </div>
                  )}
                </DroppableMatterContainer>
              )
            })}

            {/* Unfiled standalone matters (uses shared SectionHeader; also magnetic drop zone) */}
            {(unfiledMatters.length > 0 || somedayCount > 0 || Boolean(activeDrag?.matter.project_id)) && (
              <DroppableMatterContainer
                as="section"
                containerId="unfiled"
                projectId={null}
                items={unfiledMatters.map((m) => m.id)}
                className={cn(
                  'rounded-[12px] transition-colors',
                  activeDrag?.overContainerId === 'unfiled' && activeDrag.sourceContainerId !== 'unfiled' && '-mx-3 bg-[var(--accent-primary)]/5 px-3 py-2',
                )}
              >
                <SectionHeader
                  title={t.sectionUnfiled}
                  onClick={() => {
                    setCreatingKind(null)
                    setCreatingProjectId(null)
                    setEditingId(null)
                    setOpenUnfiled(true)
                  }}
                />
                {(unfiledMatters.length > 0 || activeDrag?.overContainerId === 'unfiled') ? (
                  <div className="space-y-0.5">
                    {renderDraggableItems('unfiled', unfiledMatters, { dragProjectId: null })}
                  </div>
                ) : activeDrag?.matter.project_id ? (
                  <div className="rounded-[10px] border border-dashed border-[var(--border-subtle)] px-3 py-3 text-center text-[12px] text-[var(--text-muted)]">
                    {t.dropToUnfile}
                  </div>
                ) : null}
              </DroppableMatterContainer>
            )}

            {activeProjects.length === 0 && unfiledMatters.length === 0 && somedayCount === 0 && !creatingKind && (
              <ContentUnavailable
                icon={<Target className="h-8 w-8" />}
                title={t.emptyProjects}
              />
            )}
          </div>
        ) : (() => {
          const archiveCutoffMs = Date.now() - 7 * 86400000
          const isArchivedItem = (item: { status: MatterStatus; completed_at?: string; updated_at: string }) => {
            if (item.status === 'canceled') return true
            const ts = Date.parse(item.completed_at || item.updated_at)
            return !Number.isNaN(ts) && ts < archiveCutoffMs
          }
          const recentProjects = completedProjects.filter((p) => !isArchivedItem(p))
          const recentMatters = completedMatters.filter((m) => !isArchivedItem(m))
          const archivedProjects = completedProjects.filter((p) => isArchivedItem(p))
          const archivedMatters = completedMatters.filter((m) => isArchivedItem(m))
          const archivedCount = archivedProjects.length + archivedMatters.length
          const trashCount = trashProjects.length + trashMatters.length
          const totalCount = completedProjects.length + completedMatters.length + trashCount

          return (
            <div className="space-y-6">
              {totalCount === 0 ? (
                <ContentUnavailable
                  icon={<Target className="h-8 w-8" />}
                  title={t.emptyCompleted}
                />
              ) : (
                <>
                  {(recentProjects.length > 0 || recentMatters.length > 0) && (
                    <section className="space-y-1">
                      <SectionHeader title={t.completedSectionLabel} />
                      <div className="space-y-0.5">
                        {recentProjects.map(renderProjectRow)}
                        {recentMatters.map((m) => renderMatterRow(m, { showProjectBadge: true }))}
                      </div>
                    </section>
                  )}
                  {archivedCount > 0 && (
                    <section className="space-y-1">
                      <button
                        type="button"
                        onClick={() => setArchivedOpen((v) => !v)}
                        className="-ml-2 inline-flex items-center gap-1 rounded-[6px] border border-transparent px-2 py-1 text-[12px] font-medium text-[var(--text-muted)] transition-colors hover:border-[var(--border-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        {archivedOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                        <span>{t.archivedSection(String(archivedCount))}</span>
                      </button>
                      {archivedOpen && (
                        <div className="space-y-0.5 pt-1">
                          {archivedProjects.map(renderProjectRow)}
                          {archivedMatters.map((m) => renderMatterRow(m, { showProjectBadge: true }))}
                        </div>
                      )}
                    </section>
                  )}
                  {trashCount > 0 && (
                    <section className="space-y-1">
                      <button
                        type="button"
                        onClick={() => setTrashOpen((v) => !v)}
                        className="-ml-2 inline-flex items-center gap-1 rounded-[6px] border border-transparent px-2 py-1 text-[12px] font-medium text-[var(--text-muted)] transition-colors hover:border-[var(--border-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        {trashOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                        <span>{t.trashSection(String(trashCount))}</span>
                      </button>
                      {trashOpen && (
                        <div className="space-y-0.5 pt-1">
                          {trashProjects.map(renderProjectRow)}
                          {trashMatters.map((m) => renderMatterRow(m, { showProjectBadge: true }))}
                        </div>
                      )}
                    </section>
                  )}
                </>
              )}
            </div>
          )
        })()}
          </>
        )}
      </PageShell>

      <DragOverlay dropAnimation={{ duration: 180, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }}>
        {activeDrag ? (
          <div className="flex items-center gap-3 rounded-[10px] bg-[var(--focus-card-bg)] px-3 py-2 shadow-[0_20px_44px_rgba(0,0,0,0.36),0_6px_16px_rgba(0,0,0,0.22)] select-none scale-[1.02]">
            <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border border-[var(--border-strong)]" />
            <span className="min-w-0 flex-1 truncate text-[14px] leading-snug text-[var(--text-primary)]">
              {activeDrag.matter.title}
            </span>
          </div>
        ) : null}
      </DragOverlay>

      {contextMenu && (
        <ItemContextMenu
          targets={contextMenu.targets}
          x={contextMenu.x}
          y={contextMenu.y}
          t={t}
          onClose={() => setContextMenu(null)}
          onSave={handleSave}
          onBatchStatus={handleBatchStatus}
          onPromote={handlePromoteToProject}
          onToggleScheduleActive={handleToggleScheduleActive}
          onRestore={handleRestore}
          onDelete={handleDelete}
          onBringToChat={onBringToChat}
        />
      )}
    </DndContext>
  )
}

