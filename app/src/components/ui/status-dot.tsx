import * as React from 'react'
import { cn } from '@/lib/utils'

export type StatusTone = 'neutral' | 'accent' | 'warning' | 'success' | 'danger'

export interface StatusDotProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: StatusTone
  pulse?: boolean
}

const DOT_COLORS: Record<StatusTone, string> = {
  neutral: 'bg-[var(--text-muted)]',
  accent: 'bg-[var(--accent-primary)]',
  warning: 'bg-[var(--status-warning)]',
  success: 'bg-[var(--status-success)]',
  danger: 'bg-[var(--status-danger)]',
}

/**
 * macOS Settings-style inline status indicator (`● Connected` / `● Not connected`).
 * Replaces boxed pill badges for system state across Settings, Background, Chat, and Inspector.
 */
export function StatusDot({
  className,
  tone = 'neutral',
  pulse = false,
  children,
  ...props
}: StatusDotProps) {
  return (
    <span
      className={cn(
        'inline-flex min-w-0 max-w-full items-center gap-1.5 text-[12px] leading-[16px] text-[var(--text-secondary)]',
        className,
      )}
      {...props}
    >
      <span
        aria-hidden="true"
        className={cn('h-2 w-2 rounded-full shrink-0', DOT_COLORS[tone], pulse && 'animate-pulse')}
      />
      {children != null && <span className="truncate">{children}</span>}
    </span>
  )
}
