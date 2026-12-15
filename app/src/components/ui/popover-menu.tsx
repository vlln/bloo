import * as React from 'react'
import { Popover } from '@base-ui/react/popover'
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
          'liquid-glass-menu overscroll-contain rounded-[14px] p-1.5 text-[12.5px] select-none animate-popover-in',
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
 * Collision-aware Portal wrapper for floating popovers backed by `@base-ui/react/popover` (Floating UI):
 * - Renders into `document.body` (`position: fixed`) so no ancestor `overflow` ever clips it
 * - Automatically flips above the trigger when bottom viewport space is insufficient
 * - Shifts horizontally & vertically inside the viewport (8px margin)
 * - Tracks trigger/content size changes automatically via Floating UI's `autoUpdate`
 */
export function AnchoredPopover({
  align = 'right',
  sideOffset = 6,
  children,
}: AnchoredPopoverProps) {
  const markerRef = React.useRef<HTMLSpanElement | null>(null)
  const [anchor, setAnchor] = React.useState<HTMLElement | null>(null)

  React.useLayoutEffect(() => {
    setAnchor(markerRef.current?.parentElement ?? null)
  }, [])

  return (
    <>
      <span ref={markerRef} className="pointer-events-none hidden" aria-hidden="true" />
      {anchor && (
        <Popover.Root open modal={false}>
          <Popover.Portal>
            <Popover.Positioner
              anchor={anchor}
              positionMethod="fixed"
              side="bottom"
              align={align === 'left' ? 'start' : 'end'}
              sideOffset={sideOffset}
              collisionPadding={8}
              collisionAvoidance={{ side: 'flip', align: 'shift', fallbackAxisSide: 'none' }}
              className="z-[60]"
            >
              <Popover.Popup data-card-popover="true" className="outline-none">
                {children}
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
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
 * Unified right-click ContextMenu primitive backed by `@base-ui/react/popover` (Floating UI).
 * Handles collision flipping, outside-press, Escape, scroll, window blur, and view-switch broadcast.
 */
export function ContextMenu({
  x,
  y,
  onClose,
  className,
  dataAttr,
  children,
}: ContextMenuProps) {
  const onCloseRef = React.useRef(onClose)
  onCloseRef.current = onClose

  const virtualAnchor = React.useMemo(
    () => ({
      getBoundingClientRect: () => ({
        x,
        y,
        top: y,
        left: x,
        right: x,
        bottom: y,
        width: 0,
        height: 0,
        toJSON: () => ({}),
      }),
    }),
    [x, y],
  )

  React.useEffect(() => {
    const close = () => onCloseRef.current()
    window.addEventListener('scroll', close, true)
    window.addEventListener('blur', close)
    window.addEventListener(CLOSE_POPOVERS_EVENT, close)
    return () => {
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('blur', close)
      window.removeEventListener(CLOSE_POPOVERS_EVENT, close)
    }
  }, [])

  if (typeof document === 'undefined') return null

  return (
    <Popover.Root
      open
      modal={false}
      onOpenChange={(next) => {
        if (!next) onCloseRef.current()
      }}
    >
      <Popover.Portal>
        <Popover.Positioner
          anchor={virtualAnchor}
          positionMethod="fixed"
          side="bottom"
          align="start"
          sideOffset={2}
          collisionPadding={8}
          collisionAvoidance={{ side: 'flip', align: 'shift', fallbackAxisSide: 'none' }}
          className="z-[90]"
        >
          <Popover.Popup
            {...dataAttr}
            className="outline-none"
            onContextMenu={(e) => e.preventDefault()}
          >
            <PopoverMenu className={cn('min-w-[180px] space-y-0.5', className)} onClick={(e) => e.stopPropagation()}>
              {children}
            </PopoverMenu>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
