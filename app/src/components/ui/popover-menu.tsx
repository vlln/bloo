import * as React from 'react'
import { cn } from '@/lib/utils'

export interface PopoverMenuProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Optional scroll container max-height; defaults to none. */
  scrollable?: boolean
}

/**
 * Unified floating popover container (10px crisp corners, solid elevated surface,
 * 1px subtle hairline border, zero native scrollbar clutter).
 * Used across Matters `#`, `@`, calendar quick-picks, `···` overflow, `+` add menu, and Area picker.
 */
export const PopoverMenu = React.forwardRef<HTMLDivElement, PopoverMenuProps>(
  ({ className, scrollable = false, ...props }, ref) => (
    <div
      ref={ref}
      className={cn(
        'rounded-[10px] border border-[var(--border-subtle)] bg-[var(--focus-card-bg)] p-1.5 text-[12.5px] shadow-[var(--focus-card-shadow)] select-none animate-popover-in',
        scrollable && 'overflow-y-auto scroll-none',
        className,
      )}
      {...props}
    />
  ),
)
PopoverMenu.displayName = 'PopoverMenu'

export interface PopoverMenuItemProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean
  danger?: boolean
}

/**
 * Unified popover menu row: fixed 28px height, 6px radius, 12.5px medium text,
 * consistent 8px icon/label gap and accent/hover states.
 */
export const PopoverMenuItem = React.forwardRef<HTMLButtonElement, PopoverMenuItemProps>(
  ({ className, active = false, danger = false, type = 'button', ...props }, ref) => (
    <button
      ref={ref}
      type={type}
      className={cn(
        'flex h-[28px] w-full items-center gap-2 rounded-[6px] px-2 text-left text-[12.5px] font-medium transition-colors cursor-pointer',
        active
          ? 'bg-[var(--accent-primary)] text-white'
          : danger
            ? 'text-[var(--status-danger)] hover:bg-[var(--status-danger-soft)]'
            : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]',
        className,
      )}
      {...props}
    />
  ),
)
PopoverMenuItem.displayName = 'PopoverMenuItem'
