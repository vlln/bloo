import * as React from 'react'
import { cn } from '@/lib/utils'

/**
 * Shared borderless list-row surface grammar used across Matters, Files, Memory, and Activity:
 * - Outset hit area (-mx-3 w-[calc(100%+24px)]) aligned to page content edges
 * - Unified 10px rounded corners, 12px horizontal / 8px vertical padding, 36px baseline height (compact: 34px)
 * - Unified soft accent selection fill and neutral hover surface
 */
export function listRowClassName({
  selected = false,
  interactive = true,
  density = 'default',
  className,
}: {
  selected?: boolean
  interactive?: boolean
  density?: 'default' | 'compact'
  className?: string
} = {}): string {
  return cn(
    density === 'compact'
      ? 'w-[calc(100%+16px)] -mx-2 min-h-[34px] rounded-[10px] px-2 py-1.5 transition-colors select-none'
      : 'w-[calc(100%+24px)] -mx-3 min-h-[36px] rounded-[10px] px-3 py-2 transition-colors select-none',
    interactive && 'cursor-pointer',
    selected
      ? 'bg-[var(--accent-soft)]'
      : interactive
        ? 'hover:bg-[var(--bg-hover)]'
        : undefined,
    className,
  )
}

export interface ListRowProps extends React.HTMLAttributes<HTMLDivElement> {
  selected?: boolean
  interactive?: boolean
  density?: 'default' | 'compact'
}

export const ListRow = React.forwardRef<HTMLDivElement, ListRowProps>(
  ({ selected = false, interactive = true, density = 'default', className, ...props }, ref) => (
    <div
      ref={ref}
      className={listRowClassName({
        selected,
        interactive,
        density,
        className: cn('flex items-center', density === 'compact' ? 'gap-2.5' : 'gap-3', className),
      })}
      {...props}
    />
  ),
)
ListRow.displayName = 'ListRow'

export interface UseListSelectionOptions {
  /** Unique scope name identifying rows belonging to this list (e.g. 'matters' | 'files' | 'memory'). */
  scope: string
  /** Optional CSS selector for the list's context menu so clicking menu items preserves selection. */
  contextMenuSelector?: string
  /** Whether pressing Escape clears selection (pass false while a modal, editor, or menu is open). */
  escapeEnabled?: boolean
  /** Skip selection when clicking nested interactive controls (`button, input, textarea, a`). */
  ignoreInteractiveChildren?: boolean
}

export interface ListSelectionController {
  selectedIds: ReadonlySet<string>
  isSelected: (id: string) => boolean
  selectOne: (id: string) => void
  clearSelection: () => void
  handleSelect: (id: string, e: React.MouseEvent) => void
  ensureSelectedForContextMenu: (id: string) => void
  rowDataProps: (id: string) => {
    'data-list-selectable': string
    'data-list-row-id': string
  }
}

/**
 * Single authoritative selection state machine for all selectable `<ListRow>` views
 * (Matters, Files, Memory): single-click selects, Cmd/Ctrl toggles, Shift selects range,
 * right-click ensures row is selected, outside-click & Escape clear selection.
 */
export function useListSelection({
  scope,
  contextMenuSelector,
  escapeEnabled = true,
  ignoreInteractiveChildren = false,
}: UseListSelectionOptions): ListSelectionController {
  const [selectedIds, setSelectedIds] = React.useState<Set<string>>(() => new Set())
  const anchorRef = React.useRef<string | null>(null)

  const clearSelection = React.useCallback(() => {
    setSelectedIds((prev) => (prev.size === 0 ? prev : new Set()))
    anchorRef.current = null
  }, [])

  const selectOne = React.useCallback((id: string) => {
    setSelectedIds(new Set([id]))
    anchorRef.current = id
  }, [])

  React.useEffect(() => {
    if (selectedIds.size === 0) return
    const rowSelector = `[data-list-selectable="${scope}"]`
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (!target) return
      if (target.closest(rowSelector)) return
      if (contextMenuSelector && target.closest(contextMenuSelector)) return
      clearSelection()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && escapeEnabled) clearSelection()
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [clearSelection, contextMenuSelector, escapeEnabled, scope, selectedIds.size])

  const handleSelect = React.useCallback(
    (id: string, e: React.MouseEvent) => {
      if (ignoreInteractiveChildren) {
        const targetEl = e.target as HTMLElement | null
        if (targetEl?.closest('button, input, textarea, a')) return
      }
      e.stopPropagation()

      if (e.shiftKey && anchorRef.current) {
        const visibleIds = Array.from(
          document.querySelectorAll<HTMLElement>(`[data-list-selectable="${scope}"]`),
        )
          .map((el) => el.dataset.listRowId)
          .filter((v): v is string => Boolean(v))
        const a = visibleIds.indexOf(anchorRef.current)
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
        anchorRef.current = id
        return
      }

      setSelectedIds(new Set([id]))
      anchorRef.current = id
    },
    [ignoreInteractiveChildren, scope],
  )

  const ensureSelectedForContextMenu = React.useCallback((id: string) => {
    setSelectedIds((prev) => {
      if (prev.has(id)) return prev
      anchorRef.current = id
      return new Set([id])
    })
  }, [])

  const isSelected = React.useCallback((id: string) => selectedIds.has(id), [selectedIds])

  const rowDataProps = React.useCallback(
    (id: string) => ({
      'data-list-selectable': scope,
      'data-list-row-id': id,
    }),
    [scope],
  )

  return {
    selectedIds,
    isSelected,
    selectOne,
    clearSelection,
    handleSelect,
    ensureSelectedForContextMenu,
    rowDataProps,
  }
}
