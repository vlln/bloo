import * as React from 'react'
import { cn } from '@/lib/utils'

/**
 * Prevent wheel events inside a floating popover/menu from chaining to the outer page scroll container.
 * Allows scrolling any inner scrollable viewport until it hits its top/bottom edge, then absorbs the wheel event.
 */
export function attachPopoverWheelGuard(root: HTMLElement | null): () => void {
  if (!root) return () => {}
  const onWheel = (e: WheelEvent) => {
    let node = e.target as HTMLElement | null
    while (node && node !== root) {
      if (node.scrollHeight > node.clientHeight + 1) {
        const style = window.getComputedStyle(node)
        if (style.overflowY === 'auto' || style.overflowY === 'scroll') {
          const atTop = node.scrollTop <= 0 && e.deltaY < 0
          const atBottom = node.scrollTop + node.clientHeight >= node.scrollHeight - 1 && e.deltaY > 0
          if (!atTop && !atBottom) return
          e.preventDefault()
          e.stopPropagation()
          return
        }
      }
      node = node.parentElement
    }
    if (root.scrollHeight > root.clientHeight + 1) {
      const style = window.getComputedStyle(root)
      if (style.overflowY === 'auto' || style.overflowY === 'scroll') {
        const atTop = root.scrollTop <= 0 && e.deltaY < 0
        const atBottom = root.scrollTop + root.clientHeight >= root.scrollHeight - 1 && e.deltaY > 0
        if (!atTop && !atBottom) return
      }
    }
    e.preventDefault()
    e.stopPropagation()
  }
  root.addEventListener('wheel', onWheel, { passive: false })
  return () => root.removeEventListener('wheel', onWheel)
}

let openPopoverCount = 0

function onGlobalWheelWhilePopoverOpen(e: WheelEvent) {
  const target = e.target as HTMLElement | null
  if (target?.closest('[data-popover-menu]')) return
  e.preventDefault()
}

function retainPopoverBackgroundScrollLock(): () => void {
  if (typeof window === 'undefined') return () => {}
  openPopoverCount += 1
  if (openPopoverCount === 1) {
    window.addEventListener('wheel', onGlobalWheelWhilePopoverOpen, { passive: false, capture: true })
  }
  return () => {
    openPopoverCount = Math.max(0, openPopoverCount - 1)
    if (openPopoverCount === 0) {
      window.removeEventListener('wheel', onGlobalWheelWhilePopoverOpen, { capture: true })
    }
  }
}

export interface PopoverMenuProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Optional scroll container max-height; defaults to none. */
  scrollable?: boolean
}

/**
 * Unified floating popover container (standard `.liquid-glass-menu` material, 10px crisp corners,
 * built-in scroll-chaining guard so scrolling inside popovers never scrolls the outer page).
 * Used across right-click menus, Matters `#`, `@`, calendar popovers, `+` menu, and Area picker.
 */
export const PopoverMenu = React.forwardRef<HTMLDivElement, PopoverMenuProps>(
  ({ className, scrollable = false, ...props }, ref) => {
    const innerRef = React.useRef<HTMLDivElement | null>(null)
    const setRefs = React.useCallback(
      (node: HTMLDivElement | null) => {
        innerRef.current = node
        if (typeof ref === 'function') ref(node)
        else if (ref) ref.current = node
      },
      [ref],
    )

    React.useEffect(() => {
      const releaseInner = attachPopoverWheelGuard(innerRef.current)
      const releaseOuter = retainPopoverBackgroundScrollLock()
      return () => {
        releaseInner()
        releaseOuter()
      }
    }, [])

    return (
      <div
        ref={setRefs}
        data-popover-menu="true"
        className={cn(
          'liquid-glass-menu overscroll-contain rounded-[10px] p-1.5 text-[12.5px] select-none animate-popover-in',
          scrollable && 'overflow-y-auto scroll-none',
          className,
        )}
        {...props}
      />
    )
  },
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
