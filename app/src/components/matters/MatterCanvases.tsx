import { useEffect, useState, type ReactNode } from 'react'
import { Archive, Kanban as FolderKanban, Pause, Play, Quotes as Quote, ArrowCounterClockwise as RotateCcw, ArrowClockwise as RotateCw, Trash as Trash2, X } from '@phosphor-icons/react'
import { ContextMenu, PopoverMenuItem } from '@/components/ui/popover-menu'
import { updateMatter, type ChecklistItem, type Matter, type MatterProject, type MatterStatus } from '@/lib/matters-api'
import { cn } from '@/lib/utils'
import type { mattersMessages } from './matters-text'
import { ProjectProgressRing } from './MatterPrimitives'
import { DroppableActionSlot, DroppableMatterContainer } from './MatterSortable'
import { NewDraftCard } from './NewDraftCard'

export type ContextTarget =
  | { kind: 'matter'; item: Matter }
  | { kind: 'project'; item: MatterProject }

/** Right-click context menu for single or multi-selected Matter/Project items (portaled to document.body, Liquid Glass). */
export function ItemContextMenu({
  targets,
  x,
  y,
  t,
  onClose,
  onSave,
  onBatchStatus,
  onPromote,
  onToggleScheduleActive,
  onRestore,
  onDelete,
  onBringToChat,
}: {
  targets: ContextTarget[]
  x: number
  y: number
  t: typeof mattersMessages.zh
  onClose: () => void
  onSave: (patch: Parameters<typeof updateMatter>[0]) => Promise<void>
  onBatchStatus: (items: ContextTarget[], status: MatterStatus) => Promise<void>
  onPromote: (m: Matter) => Promise<void>
  onToggleScheduleActive: (m: Matter, next: boolean) => Promise<void>
  onRestore: (ids: string[]) => Promise<void>
  onDelete: (ids: string[], opts?: { permanent?: boolean }) => Promise<void>
  onBringToChat?: (id: string, title: string, customPrompt?: string) => void
}) {
  if (targets.length === 0) return null

  const isBatch = targets.length > 1
  const countStr = String(targets.length)
  const allTrash = targets.every((entry) => Boolean(entry.item.deleted_at))

  if (allTrash) {
    const ids = targets.map((entry) => entry.item.id)
    return (
      <ContextMenu x={x} y={y} onClose={onClose} dataAttr={{ 'data-matter-context-menu': 'true' }}>
        <PopoverMenuItem
          onClick={() => {
            onClose()
            void onRestore(ids)
          }}
        >
          <RotateCcw className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
          <span>{isBatch ? t.batchRestore(countStr) : t.restoreActive}</span>
        </PopoverMenuItem>
        <div className="my-1 border-t border-[var(--border-subtle)]/70" />
        <PopoverMenuItem
          danger
          onClick={() => {
            onClose()
            void onDelete(ids, { permanent: true })
          }}
        >
          <Trash2 className="h-3.5 w-3.5 shrink-0" />
          <span>{isBatch ? t.batchDeletePermanent(countStr) : t.deletePermanent}</span>
        </PopoverMenuItem>
      </ContextMenu>
    )
  }

  if (isBatch) {
    const ids = targets.map((entry) => entry.item.id)
    const openTargets = targets.filter((entry) => entry.item.status !== 'done' && entry.item.status !== 'canceled')
    const allSomeday = openTargets.length > 0 && openTargets.every((entry) => entry.item.status === 'someday')
    return (
      <ContextMenu x={x} y={y} onClose={onClose} dataAttr={{ 'data-matter-context-menu': 'true' }}>
        {openTargets.length > 0 && (
          <>
            <PopoverMenuItem
              onClick={() => {
                onClose()
                void onBatchStatus(openTargets, allSomeday ? 'active' : 'someday')
              }}
            >
              <Archive className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              <span>{allSomeday ? t.batchRestore(String(openTargets.length)) : t.batchSomeday(String(openTargets.length))}</span>
            </PopoverMenuItem>
            <div className="my-1 border-t border-[var(--border-subtle)]/70" />
          </>
        )}
        <PopoverMenuItem
          danger
          onClick={() => {
            onClose()
            void onDelete(ids)
          }}
        >
          <Trash2 className="h-3.5 w-3.5 shrink-0" />
          <span>{t.batchDelete(countStr)}</span>
        </PopoverMenuItem>
      </ContextMenu>
    )
  }

  const target = targets[0]
  const item = target.item
  const isMatter = target.kind === 'matter'
  const matter = isMatter ? target.item : null
  const isDone = item.status === 'done' || item.status === 'canceled'

  return (
    <ContextMenu x={x} y={y} onClose={onClose} dataAttr={{ 'data-matter-context-menu': 'true' }}>
      {onBringToChat && (
        <PopoverMenuItem
          onClick={() => {
            onClose()
            onBringToChat(item.id, item.title)
          }}
        >
          <Quote className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          <span>{t.bringToChat}</span>
        </PopoverMenuItem>
      )}

      {matter && !isDone && (
        <PopoverMenuItem
          onClick={() => {
            onClose()
            void onPromote(matter)
          }}
        >
          <FolderKanban className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
          <span>{t.promoteToProject}</span>
        </PopoverMenuItem>
      )}

      {matter && !matter.schedule && !isDone && onBringToChat && (
        <PopoverMenuItem
          onClick={() => {
            onClose()
            onBringToChat(matter.id, matter.title, t.bringRepeatPrefix(matter.id, matter.title))
          }}
        >
          <RotateCw className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
          <span>{t.setRepeat}</span>
        </PopoverMenuItem>
      )}

      {matter?.schedule && (
        <>
          <PopoverMenuItem
            onClick={() => {
              onClose()
              void onToggleScheduleActive(matter, !matter.schedule?.active)
            }}
          >
            {matter.schedule.active ? (
              <Pause className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            ) : (
              <Play className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
            )}
            <span>{matter.schedule.active ? t.pauseRoutine : t.resumeRoutine}</span>
          </PopoverMenuItem>
          <PopoverMenuItem
            onClick={() => {
              onClose()
              void onSave({ id: matter.id, rrule: null })
            }}
          >
            <X className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            <span>{t.clearRepeat}</span>
          </PopoverMenuItem>
        </>
      )}

      {!isDone && (
        <>
          <div className="my-1 border-t border-[var(--border-subtle)]/70" />
          <PopoverMenuItem
            onClick={() => {
              onClose()
              const nextStatus = item.status === 'someday' ? 'active' : 'someday'
              void onSave({ id: item.id, kind: target.kind, status: nextStatus })
            }}
          >
            <Archive className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            <span>{item.status === 'someday' ? t.restoreActive : t.somedayToggle}</span>
          </PopoverMenuItem>
        </>
      )}

      <div className="my-1 border-t border-[var(--border-subtle)]/70" />

      <PopoverMenuItem
        danger
        onClick={() => {
          onClose()
          void onDelete([item.id])
        }}
      >
        <Trash2 className="h-3.5 w-3.5 shrink-0" />
        <span>{t.delete}</span>
      </PopoverMenuItem>
    </ContextMenu>
  )
}

/** Pure-shadow drop slot shown in the folded zone while dragging an active item (moves to Someday). */
export function DragArchiveSplitZone({
  activeAction,
  t,
}: {
  activeAction: 'someday' | 'canceled' | null
  t: typeof mattersMessages.zh
}) {
  return (
    <div className="pt-1 animate-fade-up select-none">
      <DroppableActionSlot
        action="someday"
        className={cn(
          'flex h-11 items-center justify-center gap-2 rounded-[10px] text-[12.5px] font-medium transition-transform duration-150',
          activeAction === 'someday'
            ? 'bg-[var(--accent-primary)]/16 text-[var(--accent-primary)] shadow-[inset_0_2px_10px_rgba(0,0,0,0.18)] scale-[1.01]'
            : 'bg-[var(--bg-surface-hover)]/65 text-[var(--text-secondary)] shadow-[inset_0_2px_8px_rgba(0,0,0,0.16)]',
        )}
        activeClassName="bg-[var(--accent-primary)]/16 text-[var(--accent-primary)] shadow-[inset_0_2px_10px_rgba(0,0,0,0.18)] scale-[1.01]"
      >
        <Archive className="h-3.5 w-3.5 shrink-0" />
        <span>{t.somedayToggle}</span>
      </DroppableActionSlot>
    </div>
  )
}

/** In-place Project drill-in canvas (replaces modal sheet; reuses renderMatterRow directly). */
export function ProjectDetailCanvas({
  project,
  matters,
  t,
  hasExpandedMatter,
  creating,
  today,
  availableAreas,
  draggingActiveMatter,
  draggingFoldedMatter,
  activeDropAction,
  onCancelCreate,
  onCreateMatter,
  onBack,
  onSave,
  onOpenProjectContextMenu,
  renderActiveList,
  renderFoldedList,
  forceFoldedOpenNonce = 0,
}: {
  project: MatterProject
  matters: Matter[]
  t: typeof mattersMessages.zh
  hasExpandedMatter: boolean
  creating: boolean
  today: string
  availableAreas: string[]
  draggingActiveMatter: boolean
  draggingFoldedMatter: boolean
  activeDropAction: 'someday' | 'canceled' | null
  onCancelCreate: () => void
  onCreateMatter: (payload: {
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
  onBack: () => void
  onSave: (patch: Parameters<typeof updateMatter>[0]) => Promise<void>
  onOpenProjectContextMenu: (p: MatterProject, x: number, y: number) => void
  renderActiveList: (items: Matter[]) => ReactNode
  renderFoldedList: (items: Matter[]) => ReactNode
  forceFoldedOpenNonce?: number
}) {
  const [title, setTitle] = useState(project.title)
  const [notes, setNotes] = useState(project.notes)
  const [showFolded, setShowFolded] = useState(false)

  useEffect(() => {
    if (forceFoldedOpenNonce > 0) setShowFolded(true)
  }, [forceFoldedOpenNonce])

  useEffect(() => {
    setTitle(project.title)
    setNotes(project.notes)
  }, [project.id, project.notes, project.title])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !hasExpandedMatter && !creating) {
        const tag = (e.target as HTMLElement | null)?.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA') {
          ;(e.target as HTMLElement).blur()
          return
        }
        onBack()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [creating, hasExpandedMatter, onBack])

  const activeMatters = matters.filter((m) => m.status === 'active')
  const foldedMatters = matters.filter((m) => m.status !== 'active')

  const flushProjectMeta = () => {
    const tTrim = title.trim()
    const nTrim = notes.trim()
    if (tTrim && (tTrim !== project.title || nTrim !== project.notes)) {
      void onSave({ id: project.id, kind: 'project', title: tTrim, notes: nTrim })
    }
  }

  return (
    <div className="space-y-6">
      {/* Editable Project Header (right-clickable for Project context menu) */}
      <div
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          onOpenProjectContextMenu(project, e.clientX, e.clientY)
        }}
        className="space-y-2.5"
      >
        <div className="flex items-center gap-3">
          <ProjectProgressRing
            ratio={project.progress.ratio}
            status={project.status}
            size="lg"
            title={`${project.progress.done}/${project.progress.total}`}
          />
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={flushProjectMeta}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.currentTarget.blur()
              }
            }}
            className="min-w-0 flex-1 bg-transparent text-[24px] font-bold tracking-tight text-[var(--text-primary)] outline-none"
          />
        </div>

        {(project.areas || []).length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {(project.areas || []).map((a) => (
              <span
                key={a}
                className="rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[11px] leading-none text-[var(--text-muted)]"
              >
                {a}
              </span>
            ))}
          </div>
        )}

        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          onBlur={flushProjectMeta}
          placeholder={t.projectNotesPlaceholder}
          rows={notes.length > 80 ? 3 : 2}
          className="w-full resize-none bg-transparent text-[13.5px] leading-relaxed text-[var(--text-secondary)] placeholder:text-[var(--text-muted)] outline-none"
        />
      </div>

      {creating && (
        <NewDraftCard
          kind="matter"
          today={today}
          area={null}
          availableAreas={availableAreas}
          t={t}
          onCancel={onCancelCreate}
          onCreate={onCreateMatter}
        />
      )}

      {/* Active Project Matters (also accepts folded items dragged up to restore) */}
      {(activeMatters.length > 0 || draggingFoldedMatter) && (
        <DroppableMatterContainer
          containerId={project.id}
          projectId={project.id}
          items={activeMatters.map((m) => m.id)}
          className="min-h-[36px] space-y-0.5"
        >
          {renderActiveList(activeMatters)}
        </DroppableMatterContainer>
      )}

      {/* Dual archive/someday shadow slots appear while dragging an active item */}
      {draggingActiveMatter && (
        <DragArchiveSplitZone activeAction={activeDropAction} t={t} />
      )}

      {/* Unified folded section: Someday + Done + Canceled (also draggable) */}
      {foldedMatters.length > 0 && (
        <div className="space-y-1">
          <button
            type="button"
            onClick={() => setShowFolded((v) => !v)}
            className="-ml-2 inline-flex items-center gap-1 rounded-[6px] border border-transparent px-2 py-1 text-[12px] font-medium text-[var(--text-muted)] transition-colors hover:border-[var(--border-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            {showFolded ? t.hideFoldedItems : t.showFoldedItems(String(foldedMatters.length))}
          </button>
          {showFolded && (
            <DroppableMatterContainer
              containerId={`folded:${project.id}`}
              folded
              items={foldedMatters.map((m) => m.id)}
              className="space-y-0.5 pt-1"
            >
              {renderFoldedList(foldedMatters)}
            </DroppableMatterContainer>
          )}
        </div>
      )}
    </div>
  )
}

/** In-place Unfiled (Inbox) drill-in canvas: mirrors ProjectDetailCanvas for standalone matters. */
export function UnfiledDetailCanvas({
  activeMatters,
  somedayMatters,
  somedayProjects,
  loggedMatters,
  t,
  hasExpandedMatter,
  creating,
  today,
  availableAreas,
  draggingActiveMatter,
  draggingFoldedMatter,
  activeDropAction,
  onCancelCreate,
  onCreateMatter,
  onBack,
  renderActiveList,
  renderFoldedList,
  renderProjectRow,
  forceFoldedOpenNonce = 0,
}: {
  activeMatters: Matter[]
  somedayMatters: Matter[]
  somedayProjects: MatterProject[]
  loggedMatters: Matter[]
  t: typeof mattersMessages.zh
  hasExpandedMatter: boolean
  creating: boolean
  today: string
  availableAreas: string[]
  draggingActiveMatter: boolean
  draggingFoldedMatter: boolean
  activeDropAction: 'someday' | 'canceled' | null
  onCancelCreate: () => void
  onCreateMatter: (payload: {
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
  onBack: () => void
  renderActiveList: (items: Matter[]) => ReactNode
  renderFoldedList: (items: Matter[]) => ReactNode
  renderProjectRow: (p: MatterProject) => ReactNode
  forceFoldedOpenNonce?: number
}) {
  const [showFolded, setShowFolded] = useState(false)

  useEffect(() => {
    if (forceFoldedOpenNonce > 0) setShowFolded(true)
  }, [forceFoldedOpenNonce])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !hasExpandedMatter && !creating) {
        onBack()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [creating, hasExpandedMatter, onBack])

  const foldedCount = somedayProjects.length + somedayMatters.length + loggedMatters.length

  return (
    <div className="space-y-6">
      <h1 className="text-[24px] font-bold tracking-tight text-[var(--text-primary)]">{t.sectionUnfiled}</h1>

      {creating && (
        <NewDraftCard
          kind="matter"
          today={today}
          area={null}
          availableAreas={availableAreas}
          t={t}
          onCancel={onCancelCreate}
          onCreate={onCreateMatter}
        />
      )}

      {(activeMatters.length > 0 || draggingFoldedMatter) && (
        <DroppableMatterContainer
          containerId="unfiled"
          projectId={null}
          items={activeMatters.map((m) => m.id)}
          className="min-h-[36px] space-y-0.5"
        >
          {renderActiveList(activeMatters)}
        </DroppableMatterContainer>
      )}

      {draggingActiveMatter && (
        <DragArchiveSplitZone activeAction={activeDropAction} t={t} />
      )}

      {foldedCount > 0 && (
        <div className="space-y-1">
          <button
            type="button"
            onClick={() => setShowFolded((v) => !v)}
            className="-ml-2 inline-flex items-center gap-1 rounded-[6px] border border-transparent px-2 py-1 text-[12px] font-medium text-[var(--text-muted)] transition-colors hover:border-[var(--border-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            {showFolded ? t.hideFoldedItems : t.showFoldedItems(String(foldedCount))}
          </button>
          {showFolded && (
            <DroppableMatterContainer
              containerId="folded:unfiled"
              folded
              items={[...somedayMatters, ...loggedMatters].map((m) => m.id)}
              className="space-y-0.5 pt-1"
            >
              {somedayProjects.map(renderProjectRow)}
              {renderFoldedList([...somedayMatters, ...loggedMatters])}
            </DroppableMatterContainer>
          )}
        </div>
      )}
    </div>
  )
}

