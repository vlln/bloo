import * as React from 'react'
import { cn } from '@/lib/utils'

interface OverlayScrollbarProps {
  /** Scrollable element ref (must use `.scroll-none` so native scrollbar never occupies layout width). */
  scrollRef: React.RefObject<HTMLElement | null>
  /** Top inset in px to keep the scrollbar clear of floating frosted-glass top bars (e.g. 56px). */
  topInset?: number
  /** Bottom inset in px. */
  bottomInset?: number
}

const MIN_THUMB_HEIGHT = 28
const HIDE_DELAY_MS = 900

/**
 * Apple-style floating overlay scrollbar:
 * - Zero layout shift (0px gutter, floats above content)
 * - Hidden at rest, fades in on scroll, fades out after idle delay
 * - Thin (4px) while scrolling, expands smoothly (7px) when hovered or dragged
 * - Respects `topInset` so it never bleeds into the top frosted-glass chrome
 */
export function OverlayScrollbar({
  scrollRef,
  topInset = 4,
  bottomInset = 4,
}: OverlayScrollbarProps) {
  const [metrics, setMetrics] = React.useState({ visible: false, top: 0, height: 0 })
  const [active, setActive] = React.useState(false)
  const [hovered, setHovered] = React.useState(false)
  const [dragging, setDragging] = React.useState(false)

  const hideTimerRef = React.useRef<number | null>(null)
  const dragStateRef = React.useRef<{ startY: number; startScrollTop: number; trackRange: number; maxScroll: number } | null>(null)
  const hoveredRef = React.useRef(false)
  const draggingRef = React.useRef(false)
  hoveredRef.current = hovered
  draggingRef.current = dragging

  const scheduleHide = React.useCallback((delay = HIDE_DELAY_MS) => {
    if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current)
    hideTimerRef.current = window.setTimeout(() => {
      if (!hoveredRef.current && !draggingRef.current) {
        setActive(false)
      }
      hideTimerRef.current = null
    }, delay)
  }, [])

  const recompute = React.useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const { scrollHeight, clientHeight, scrollTop } = el
    const maxScroll = scrollHeight - clientHeight
    const trackHeight = Math.max(0, clientHeight - topInset - bottomInset)
    if (maxScroll <= 1 || trackHeight <= MIN_THUMB_HEIGHT) {
      setMetrics((prev) => (prev.visible ? { visible: false, top: 0, height: 0 } : prev))
      return
    }
    const thumbHeight = Math.max(MIN_THUMB_HEIGHT, Math.round((clientHeight / scrollHeight) * trackHeight))
    const trackRange = Math.max(1, trackHeight - thumbHeight)
    const ratio = Math.min(1, Math.max(0, scrollTop / maxScroll))
    const thumbTop = Math.round(ratio * trackRange)
    setMetrics((prev) =>
      prev.visible && prev.top === thumbTop && prev.height === thumbHeight
        ? prev
        : { visible: true, top: thumbTop, height: thumbHeight },
    )
  }, [bottomInset, scrollRef, topInset])

  React.useEffect(() => {
    const el = scrollRef.current
    if (!el) return

    recompute()

    const onScroll = () => {
      recompute()
      setActive(true)
      scheduleHide()
    }

    el.addEventListener('scroll', onScroll, { passive: true })

    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => recompute())
      ro.observe(el)
      if (el.firstElementChild) ro.observe(el.firstElementChild)
    }

    return () => {
      el.removeEventListener('scroll', onScroll)
      ro?.disconnect()
      if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current)
    }
  }, [recompute, scheduleHide, scrollRef])

  if (!metrics.visible) return null

  const expanded = hovered || dragging
  const shown = active || expanded

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = scrollRef.current
    if (!el) return
    e.preventDefault()
    e.stopPropagation()
    const trackHeight = Math.max(1, el.clientHeight - topInset - bottomInset)
    const trackRange = Math.max(1, trackHeight - metrics.height)
    const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight)
    dragStateRef.current = {
      startY: e.clientY,
      startScrollTop: el.scrollTop,
      trackRange,
      maxScroll,
    }
    setDragging(true)
    setActive(true)
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = dragStateRef.current
    const el = scrollRef.current
    if (!st || !el) return
    const deltaY = e.clientY - st.startY
    el.scrollTop = st.startScrollTop + (deltaY / st.trackRange) * st.maxScroll
  }

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStateRef.current) return
    dragStateRef.current = null
    setDragging(false)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    scheduleHide()
  }

  return (
    <div
      aria-hidden="true"
      style={{ top: `${topInset}px`, bottom: `${bottomInset}px` }}
      onMouseEnter={() => {
        setHovered(true)
        setActive(true)
        if (hideTimerRef.current !== null) {
          window.clearTimeout(hideTimerRef.current)
          hideTimerRef.current = null
        }
      }}
      onMouseLeave={() => {
        setHovered(false)
        scheduleHide(500)
      }}
      className="pointer-events-auto absolute right-0.5 z-20 w-4 select-none"
    >
      <div
        role="presentation"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        style={{
          transform: `translateY(${metrics.top}px)`,
          height: `${metrics.height}px`,
        }}
        className={cn(
          'ml-auto mr-0.5 rounded-full transition-[opacity,width,background-color] duration-150 ease-out cursor-default',
          shown ? 'opacity-100' : 'opacity-0 pointer-events-none',
          expanded
            ? 'w-[11px] bg-[var(--scrollbar-thumb-hover)]'
            : 'w-[7px] bg-[var(--scrollbar-thumb)]',
        )}
      />
    </div>
  )
}

export interface ScrollAreaProps {
  className?: string
  viewportClassName?: string
  topInset?: number
  bottomInset?: number
  children: React.ReactNode
}

/**
 * Drop-in vertical scroll area using the app's unified Apple-style OverlayScrollbar
 * (0px layout shift, hidden at rest, 7px on scroll, 11px on hover/drag).
 */
export function ScrollArea({
  className,
  viewportClassName,
  topInset = 6,
  bottomInset = 6,
  children,
}: ScrollAreaProps) {
  const scrollRef = React.useRef<HTMLDivElement>(null)
  return (
    <div className={cn('relative flex min-h-0 flex-1 flex-col overflow-hidden', className)}>
      <div ref={scrollRef} className={cn('min-h-0 flex-1 overflow-y-auto scroll-none', viewportClassName)}>
        {children}
      </div>
      <OverlayScrollbar scrollRef={scrollRef} topInset={topInset} bottomInset={bottomInset} />
    </div>
  )
}
