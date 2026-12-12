import * as React from 'react'
import { createPortal } from 'react-dom'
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

export interface AnchoredPopoverProps {
  /** Horizontal alignment relative to the trigger element (default: `'right'`). */
  align?: 'left' | 'right'
  /** Vertical gap between trigger and popover in px (default: `6`). */
  sideOffset?: number
  children: React.ReactNode
}

/**
 * Collision-aware Portal wrapper for floating popovers:
 * - Renders into `document.body` (`position: fixed`) so no ancestor `overflow` ever clips it
 * - Automatically flips above the trigger when bottom viewport space is insufficient
 * - Clamps horizontally & vertically inside the viewport (8px margin)
 * - Re-measures via `ResizeObserver` so height transitions (e.g. 3-week strip -> waterfall calendar) flip cleanly
 */
export function AnchoredPopover({
  align = 'right',
  sideOffset = 6,
  children,
}: AnchoredPopoverProps) {
  const markerRef = React.useRef<HTMLSpanElement | null>(null)
  const contentRef = React.useRef<HTMLDivElement | null>(null)
  const [pos, setPos] = React.useState<{ top: number; left: number; ready: boolean }>({
    top: -9999,
    left: -9999,
    ready: false,
  })

  const reposition = React.useCallback(() => {
    const anchor = markerRef.current?.parentElement
    const pop = contentRef.current
    if (!anchor || !pop) return
    const ar = anchor.getBoundingClientRect()
    const pr = pop.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    const pad = 8

    let top = ar.bottom + sideOffset
    const spaceBelow = vh - ar.bottom - sideOffset - pad
    const spaceAbove = ar.top - sideOffset - pad
    if (pr.height > spaceBelow && spaceAbove > spaceBelow) {
      top = Math.max(pad, ar.top - sideOffset - pr.height)
    } else if (top + pr.height > vh - pad) {
      top = Math.max(pad, vh - pad - pr.height)
    }

    let left = align === 'left' ? ar.left : ar.right - pr.width
    left = Math.max(pad, Math.min(left, vw - pad - pr.width))

    setPos((prev) =>
      prev.ready && Math.abs(prev.top - top) < 0.5 && Math.abs(prev.left - left) < 0.5
        ? prev
        : { top, left, ready: true },
    )
  }, [align, sideOffset])

  React.useLayoutEffect(() => {
    reposition()
    const pop = contentRef.current
    const ro = typeof ResizeObserver !== 'undefined' && pop ? new ResizeObserver(reposition) : null
    if (ro && pop) ro.observe(pop)
    window.addEventListener('resize', reposition)
    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', reposition)
    }
  }, [reposition])

  return (
    <>
      <span ref={markerRef} className="pointer-events-none hidden" aria-hidden="true" />
      {typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={contentRef}
            data-card-popover="true"
            style={{
              position: 'fixed',
              top: pos.top,
              left: pos.left,
              zIndex: 60,
              visibility: pos.ready ? 'visible' : 'hidden',
            }}
          >
            {children}
          </div>,
          document.body,
        )}
    </>
  )
}

const CLOSE_POPOVERS_EVENT = 'whale:close-popovers'

/** Broadcast to immediately dismiss any portaled context menus (e.g. on L1 view switch). */
export function dispatchClosePopovers(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(CLOSE_POPOVERS_EVENT))
  }
}

export interface ContextMenuProps {
  x: number
  y: number
  onClose: () => void
  className?: string
  dataAttr?: Record<string, string>
  children: React.ReactNode
}

/**
 * Unified right-click ContextMenu primitive (same `.liquid-glass-menu` surface & padding as `#`/`@` popovers).
 * Uses capture-phase pointerdown, Escape, scroll, window blur, and view-switch broadcast so portaled menus
 * never linger across L1 view switches or background polls.
 */
export function ContextMenu({
  x,
  y,
  onClose,
  className,
  dataAttr,
  children,
}: ContextMenuProps) {
  const menuRef = React.useRef<HTMLDivElement>(null)
  const onCloseRef = React.useRef(onClose)
  onCloseRef.current = onClose
  const [pos, setPos] = React.useState({ left: x, top: y })

  React.useLayoutEffect(() => {
    const el = menuRef.current
    if (!el) return
    const reposition = () => {
      const rect = el.getBoundingClientRect()
      const margin = 8
      setPos({
        left: Math.max(margin, Math.min(x, window.innerWidth - rect.width - margin)),
        top: Math.max(margin, Math.min(y, window.innerHeight - rect.height - margin)),
      })
    }
    reposition()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(reposition) : null
    ro?.observe(el)
    return () => ro?.disconnect()
  }, [x, y])

  React.useEffect(() => {
    const close = () => onCloseRef.current()
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current?.contains(e.target as Node)) return
      close()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        close()
      }
    }
    const onScroll = () => close()
    const onBlur = () => close()
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('blur', onBlur)
    window.addEventListener(CLOSE_POPOVERS_EVENT, close)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener(CLOSE_POPOVERS_EVENT, close)
    }
  }, [])

  if (typeof document === 'undefined') return null

  return createPortal(
    <div
      ref={menuRef}
      {...dataAttr}
      style={{ left: pos.left, top: pos.top }}
      className="fixed z-[90]"
      onContextMenu={(e) => e.preventDefault()}
    >
      <PopoverMenu className={cn('min-w-[180px] space-y-0.5', className)} onClick={(e) => e.stopPropagation()}>
        {children}
      </PopoverMenu>
    </div>,
    document.body,
  )
}
