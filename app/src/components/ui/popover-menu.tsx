import * as React from 'react'
import { cn } from '@/lib/utils'

export interface PopoverMenuProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Optional scroll container max-height; defaults to none. */
  scrollable?: boolean
}

/**
 * Unified floating popover container (standard `.liquid-glass` material, 10px crisp corners,
 * specular rim, zero native scrollbar clutter).
 * Used across right-click menus, Matters `#`, `@`, calendar popovers, `+` menu, and Area picker.
 */
export const PopoverMenu = React.forwardRef<HTMLDivElement, PopoverMenuProps>(
  ({ className, scrollable = false, ...props }, ref) => (
    <div
      ref={ref}
      className={cn(
        'liquid-glass-menu rounded-[10px] p-1.5 text-[12.5px] select-none animate-popover-in',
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
