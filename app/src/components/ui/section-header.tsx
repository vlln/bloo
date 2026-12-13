import * as React from 'react'
import { CaretRight as ChevronRight } from '@phosphor-icons/react'
import { cn } from '@/lib/utils'

export interface SectionHeaderProps {
  title: string
  icon?: React.ReactNode
  /** When provided, ONLY the title text + hover chevron is clickable (right side stays reserved for `trailing`). */
  onClick?: () => void
  onContextMenu?: React.MouseEventHandler<HTMLDivElement>
  ariaLabel?: string
  /** Optional inline tags rendered after the title button. */
  tags?: React.ReactNode
  /** Optional right-aligned controls (e.g. hover `+` button or timestamp). */
  trailing?: React.ReactNode
  /**
   * 'accent' = Things-style blue section heading with 1px bottom hairline (Matters).
   * 'muted' = compact secondary sidebar heading (AgentInfoPanel).
   */
  tone?: 'accent' | 'muted'
  className?: string
}

/**
 * Shared clickable section heading primitive:
 * - Only the title text + tightly adjacent hover `>` chevron is clickable (matching macOS / Things cadence)
 * - Right side is cleanly reserved for `trailing` actions (use `opacity-0 group-hover/row:opacity-100` for reveal-on-hover)
 * - `select-none` prevents accidental text highlighting during pointer drags
 */
export function SectionHeader({
  title,
  icon,
  onClick,
  onContextMenu,
  ariaLabel,
  tags,
  trailing,
  tone = 'accent',
  className,
}: SectionHeaderProps) {
  const isAccent = tone === 'accent'
  const titleTextClass = isAccent
    ? 'truncate text-[13.5px] font-semibold text-[var(--accent-primary)]'
    : 'truncate text-[11px] font-semibold text-[var(--text-muted)]'
  const chevronClass = cn(
    'h-3.5 w-3.5 shrink-0 opacity-0 transition-opacity group-hover/sec:opacity-100',
    isAccent ? 'text-[var(--accent-primary)]' : 'text-[var(--text-muted)]',
  )

  return (
    <div
      onContextMenu={onContextMenu}
      className={cn(
        'group/row flex items-center justify-between gap-2 select-none',
        isAccent && 'mb-2 border-b border-[var(--border-subtle)] pb-1.5',
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        {icon}
        {onClick ? (
          <button
            type="button"
            aria-label={ariaLabel}
            onClick={onClick}
            className="group/sec inline-flex min-w-0 items-center gap-0.5 text-left transition-opacity hover:opacity-80 cursor-pointer"
          >
            <span className={titleTextClass}>{title}</span>
            <ChevronRight aria-hidden="true" className={chevronClass} />
          </button>
        ) : (
          <span className={titleTextClass}>{title}</span>
        )}
        {tags}
      </div>
      {trailing && <div className="flex shrink-0 items-center gap-1">{trailing}</div>}
    </div>
  )
}
