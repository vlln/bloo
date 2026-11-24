import * as React from 'react'
import { Info } from 'lucide-react'
import { cn } from '@/lib/utils'

/**
 * Single view-level status banner for persistent connection / environment state.
 * Keep at most one per drawer/tab; never repeat inside sub-groups or cards.
 */
export function StatusBanner({
  message,
  action,
  className,
}: {
  message: React.ReactNode
  action?: React.ReactNode
  className?: string
}) {
  return (
    <div
      role="status"
      className={cn(
        'list-row-surface rounded-[14px] px-3.5 py-2.5 flex items-center justify-between gap-2.5 text-xs text-[var(--text-secondary)]',
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2 leading-relaxed">
        <Info aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
        <span className="min-w-0">{message}</span>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  )
}
