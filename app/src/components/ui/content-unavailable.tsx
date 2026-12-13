import * as React from 'react'
import { WarningCircle as AlertCircle } from '@phosphor-icons/react'
import { cn } from '@/lib/utils'

/**
 * Apple HIG `ContentUnavailableView` primitive (macOS 26 Tahoe):
 * Centered, calm, non-alarming unavailable/error state for empty or failed views.
 * Never pushes down existing content — only render when the view has no content to display.
 */
export function ContentUnavailable({
  icon,
  title,
  description,
  action,
  compact = false,
  className,
}: {
  icon?: React.ReactNode
  title: React.ReactNode
  description?: React.ReactNode
  action?: React.ReactNode
  compact?: boolean
  className?: string
}) {
  return (
    <div
      role="status"
      className={cn(
        'flex flex-col items-center justify-center text-center select-none',
        compact ? 'py-6 px-3 gap-1.5' : 'py-16 px-6 gap-2',
        className,
      )}
    >
      <div className="text-[var(--text-muted)]/60">
        {icon ?? <AlertCircle className={compact ? 'h-5 w-5' : 'h-8 w-8'} />}
      </div>
      <div className={cn('font-semibold text-[var(--text-primary)]', compact ? 'text-[12.5px]' : 'text-[14.5px]')}>
        {title}
      </div>
      {description && (
        <p className={cn('text-[var(--text-muted)] max-w-[280px] leading-relaxed', compact ? 'text-[11.5px]' : 'text-[12.5px]')}>
          {description}
        </p>
      )}
      {action && <div className={compact ? 'mt-1' : 'mt-2'}>{action}</div>}
    </div>
  )
}
