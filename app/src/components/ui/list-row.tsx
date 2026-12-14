import * as React from 'react'
import { cn } from '@/lib/utils'

/**
 * Shared borderless list-row surface grammar used across Matters, Resources, Memory, and Activity:
 * - Outset hit area (-mx-3 w-[calc(100%+24px)]) aligned to page content edges
 * - Unified 10px rounded corners, 12px horizontal / 8px vertical padding
 * - Strict 2-tier row heights for default density: 1-line 36px / 2-line 52px (compact: 34px)
 * - Unified soft accent selection fill and neutral hover surface
 */
export function listRowClassName({
  selected = false,
  interactive = true,
  density = 'default',
  lines = 1,
  className,
}: {
  selected?: boolean
  interactive?: boolean
  density?: 'default' | 'compact'
  lines?: 1 | 2
  className?: string
} = {}): string {
  return cn(
    density === 'compact'
      ? 'w-[calc(100%+16px)] -mx-2 min-h-[34px] rounded-[10px] px-2 py-1.5 transition-colors select-none'
      : lines === 2
        ? 'w-[calc(100%+24px)] -mx-3 min-h-[52px] rounded-[10px] px-3 py-2 transition-colors select-none'
        : 'w-[calc(100%+24px)] -mx-3 min-h-[36px] rounded-[10px] px-3 py-2 transition-colors select-none',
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
  density?: 'default' | 'compact'
  lines?: 1 | 2
}

export const ListRow = React.forwardRef<HTMLDivElement, ListRowProps>(
  ({ selected = false, interactive = true, density = 'default', lines = 1, className, ...props }, ref) => (
    <div
      ref={ref}
      className={listRowClassName({
        selected,
        interactive,
        density,
        lines,
        className: cn('flex items-center', density === 'compact' ? 'gap-2.5' : 'gap-3', className),
      })}
      {...props}
    />
  ),
)
ListRow.displayName = 'ListRow'
