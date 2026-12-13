import * as React from 'react'
import { cn } from '@/lib/utils'

/**
 * Shared borderless list-row surface grammar used across Matters, Resources, and Activity:
 * - Outset hit area (-mx-3 w-[calc(100%+24px)]) aligned to page content edges
 * - Unified 10px rounded corners, 12px horizontal / 8px vertical padding
 * - Unified soft accent selection fill and neutral hover surface
 */
export function listRowClassName({
  selected = false,
  interactive = true,
  className,
}: {
  selected?: boolean
  interactive?: boolean
  className?: string
} = {}): string {
  return cn(
    'w-[calc(100%+24px)] -mx-3 min-h-[36px] rounded-[10px] px-3 py-2 transition-colors select-none',
    interactive && 'cursor-pointer',
    selected
      ? 'bg-[var(--accent-soft)]'
      : interactive
        ? 'hover:bg-[var(--bg-surface-hover)]'
        : undefined,
    className,
  )
}

export interface ListRowProps extends React.HTMLAttributes<HTMLDivElement> {
  selected?: boolean
  interactive?: boolean
}

export const ListRow = React.forwardRef<HTMLDivElement, ListRowProps>(
  ({ selected = false, interactive = true, className, ...props }, ref) => (
    <div
      ref={ref}
      className={listRowClassName({
        selected,
        interactive,
        className: cn('flex items-center gap-3', className),
      })}
      {...props}
    />
  ),
)
ListRow.displayName = 'ListRow'
