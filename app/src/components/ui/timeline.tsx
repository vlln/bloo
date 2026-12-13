import * as React from 'react'
import { cn } from '@/lib/utils'

export interface TimelineProps extends React.HTMLAttributes<HTMLDivElement> {}

/**
 * Minimal vertical rail timeline for threaded comments and collapsed channel transcripts.
 */
export function Timeline({ className, ...props }: TimelineProps) {
  return <div className={cn('flex flex-col', className)} {...props} />
}

export interface TimelineItemProps {
  /** Custom node rendered on the left rail (e.g. avatar). Defaults to a subtle 6px dot. */
  node?: React.ReactNode
  /** Whether a connector line should extend downward to the next item. */
  hasNext?: boolean
  title?: React.ReactNode
  titleTone?: 'default' | 'accent'
  time?: React.ReactNode
  /** Align timestamp to the far right (Feed comments) or inline next to title (Transcript). */
  timeAlign?: 'inline' | 'end'
  children?: React.ReactNode
  className?: string
}

export function TimelineItem({
  node,
  hasNext = false,
  title,
  titleTone = 'default',
  time,
  timeAlign = 'inline',
  children,
  className,
}: TimelineItemProps) {
  return (
    <div className={cn('flex items-stretch gap-2.5', className)}>
      <div className="flex flex-col items-center shrink-0">
        {node ?? (
          <span
            aria-hidden="true"
            className="mt-[6px] h-1.5 w-1.5 rounded-full bg-[var(--text-muted)]/60 shrink-0"
          />
        )}
        {hasNext && (
          <span
            aria-hidden="true"
            className="my-1 w-[1.5px] flex-1 rounded-full bg-[var(--border-subtle)]"
          />
        )}
      </div>
      <div className={cn('min-w-0 flex-1', hasNext && 'pb-3')}>
        {(title != null || time != null) && (
          <div
            className={cn(
              'flex items-baseline gap-2 mb-0.5',
              timeAlign === 'end' && 'justify-between',
            )}
          >
            {title != null && (
              <span
                className={cn(
                  'text-[12px] font-medium truncate',
                  titleTone === 'accent'
                    ? 'text-[var(--accent-primary)]'
                    : 'text-[var(--text-primary)]',
                )}
              >
                {title}
              </span>
            )}
            {time != null && (
              <span className="text-[11px] font-normal tabular-nums text-[var(--text-muted)] shrink-0">
                {time}
              </span>
            )}
          </div>
        )}
        {children}
      </div>
    </div>
  )
}
