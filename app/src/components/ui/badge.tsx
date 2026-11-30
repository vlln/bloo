import * as React from 'react'
import { cn } from '@/lib/utils'

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: 'neutral' | 'accent' | 'warning' | 'success' | 'danger'
}

export function Badge({ className, tone = 'neutral', ...props }: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded-[4px] text-[11px] font-medium leading-tight',
        'transition-colors duration-150 border border-[var(--border-hairline)]',
        tone === 'neutral' && 'bg-[var(--bg-pill)] text-[var(--text-secondary)]',
        tone === 'accent' && 'bg-[var(--accent-soft)] text-[var(--accent-primary)]',
        tone === 'warning' && 'bg-[var(--status-warning-soft)] text-[var(--status-warning)]',
        tone === 'success' && 'bg-[var(--status-success-soft)] text-[var(--status-success)]',
        tone === 'danger' && 'bg-[var(--status-danger-soft)] text-[var(--status-danger)]',
        className,
      )}
      {...props}
    />
  )
}
