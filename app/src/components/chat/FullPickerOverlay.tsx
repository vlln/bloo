import * as React from 'react'

/**
 * Fixed-position picker overlay portaled to document.body. Inline absolute mounting loses
 * twice over: the stream container clips horizontal overflow (overflow-y implies overflow-x
 * hidden), and nested stacking contexts let later bubbles paint over the panel. Portaling is
 * the standard popover escape — position computed from the anchor each frame-ish, flipping
 * vertically when the space above does not fit. The content view never scrolls for a popup.
 */
export function FullPickerOverlay({
  anchorEl,
  children,
}: {
  anchorEl: HTMLElement | null
  children: React.ReactNode
}) {
  const [pos, setPos] = React.useState<{ left: number; top: number } | null>(null)
  React.useEffect(() => {
    if (!anchorEl) return
    const panelWidth = 284
    const panelHeight = 300
    const margin = 12
    const update = () => {
      const rect = anchorEl.getBoundingClientRect()
      const above = rect.top
      const below = window.innerHeight - rect.bottom
      const openUp = above >= panelHeight + margin || above >= below
      const top = openUp ? rect.top - panelHeight - 6 : rect.bottom + 6
      let left = rect.left
      if (left + panelWidth > window.innerWidth - margin) left = window.innerWidth - margin - panelWidth
      if (left < margin) left = margin
      setPos({ left, top: Math.max(margin, top) })
    }
    update()
    window.addEventListener('resize', update)
    // capture scrolls from any ancestor container without scrolling anything ourselves
    window.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [anchorEl])
  if (!anchorEl || !pos) return null
  return (
    <div data-emoji-picker style={{ position: 'fixed', left: pos.left, top: pos.top, zIndex: 200 }}>
      {children}
    </div>
  )
}
