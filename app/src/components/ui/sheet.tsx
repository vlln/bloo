import * as React from 'react'
import { createPortal } from 'react-dom'
import { useEscapeLayer } from '@/lib/escape-stack'
import { cn } from '@/lib/utils'

export type SheetSize = 'sm' | 'md' | 'lg'

const SIZE_CLASS: Record<SheetSize, string> = {
  sm: 'max-w-[460px] max-h-[80vh]',
  md: 'max-w-[680px] h-[80vh]',
  lg: 'w-[92vw] max-w-[900px] h-[80vh]',
}

/**
 * Single source of truth for all centered OS 26 Liquid Glass modal sheets:
 * - Always portal-mounted to `document.body`
 * - Unified backdrop (`--sheet-backdrop` + `backdrop-blur-[3px]`), paired mousedown+click dismiss & Esc
 * - Zero `×` close buttons (read-only dismisses via backdrop/Esc; edit mode uses explicit Cancel/Save)
 * - Three canonical sizes: `sm` (460px auto), `md` (680px × 80vh), `lg` (900px × 80vh)
 */
export function Sheet({
  title,
  ariaLabel,
  subtitle,
  icon,
  titleBadge,
  center,
  actions,
  header,
  footer,
  size = 'md',
  placement = 'center',
  onClose,
  children,
}: {
  title: string
  ariaLabel?: string
  subtitle?: string
  icon?: React.ReactNode
  titleBadge?: React.ReactNode
  center?: React.ReactNode
  actions?: React.ReactNode
  header?: React.ReactNode
  footer?: React.ReactNode
  size?: SheetSize
  placement?: 'center' | 'top'
  onClose: () => void
  children: React.ReactNode
}) {
  const backdropPressRef = React.useRef(false)
  const onCloseRef = React.useRef(onClose)
  onCloseRef.current = onClose

  useEscapeLayer(true, () => onCloseRef.current())

  const modal = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel ?? title}
      // Backdrop dismissal requires the press to both start and end on the backdrop —
      // a text-selection drag escaping the frame is not a close request.
      onMouseDown={(e) => {
        backdropPressRef.current = e.target === e.currentTarget
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && backdropPressRef.current) onCloseRef.current()
        backdropPressRef.current = false
      }}
      className={cn(
        'fixed inset-0 z-50 flex justify-center p-5 animate-backdrop-in',
        placement === 'top'
          ? 'items-start pt-[13vh] bg-black/10'
          : 'items-center bg-[var(--sheet-backdrop)] backdrop-blur-[3px]',
      )}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={cn(
          'w-full liquid-glass-sheet flex flex-col overflow-hidden animate-sheet-in',
          SIZE_CLASS[size],
        )}
      >
        {header ?? (
          <div
            className={cn(
              'h-[52px] shrink-0 px-5 border-b border-[var(--border-hairline)] items-center gap-3',
              center ? 'grid grid-cols-[1fr_auto_1fr]' : 'flex justify-between',
            )}
          >
            <div className="flex flex-1 items-center gap-3 min-w-0">
              {icon}
              <span className="text-[14px] font-semibold text-[var(--text-primary)] truncate shrink-0 max-w-[80%]">{title}</span>
              {titleBadge}
              {subtitle && <span className="text-[11px] text-[var(--text-secondary)] truncate min-w-0">{subtitle}</span>}
            </div>
            {center && <div className="flex items-center justify-center">{center}</div>}
            {(actions || center) && (
              <div className="flex items-center justify-end gap-1.5 shrink-0">
                {actions}
              </div>
            )}
          </div>
        )}

        {children}

        {footer && (
          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-hairline)] px-5 py-3">
            {footer}
          </div>
        )}
      </div>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal
}
