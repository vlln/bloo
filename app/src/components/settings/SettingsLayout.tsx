import * as React from 'react'
import { ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'

/**
 * macOS System Settings grouped inset list:
 * external non-collapsible section title + one unified divided card + optional footer caption.
 */
export function SettingsGroup({
  title,
  description,
  children,
}: {
  title: string
  description?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <section aria-label={title} className="space-y-1.5">
      <h2 className="px-1.5 text-[11px] font-medium tracking-wide text-[var(--text-secondary)]">
        {title}
      </h2>
      {description && (
        <p className="px-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
          {description}
        </p>
      )}
      <div className="list-row-surface rounded-[14px] overflow-hidden divide-y divide-[var(--border-hairline)]">
        {children}
      </div>
    </section>
  )
}

/** Standard horizontal Settings row: left title + optional subtitle, right control/status. */
export function SettingsRow({
  icon,
  title,
  subtitle,
  control,
  highlighted = false,
  className,
}: {
  icon?: React.ReactNode
  title: React.ReactNode
  subtitle?: React.ReactNode
  control?: React.ReactNode
  highlighted?: boolean
  className?: string
}) {
  return (
    <div
      className={cn(
        'flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs',
        highlighted && 'bg-[var(--accent-soft)]/35',
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        {icon}
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium leading-snug text-[var(--text-primary)]">{title}</div>
          {subtitle && (
            <div className="mt-0.5 text-[11px] leading-snug text-[var(--text-secondary)]">{subtitle}</div>
          )}
        </div>
      </div>
      {control && <div className="shrink-0">{control}</div>}
    </div>
  )
}

/** In-card collapsible row for dense or multi-step details (macOS `> Advanced` pattern). */
export function SettingsDisclosureRow({
  title,
  subtitle,
  trailing,
  defaultOpen = false,
  className,
  children,
}: {
  title: React.ReactNode
  subtitle?: React.ReactNode
  trailing?: React.ReactNode
  defaultOpen?: boolean
  className?: string
  children: React.ReactNode
}) {
  return (
    <details open={defaultOpen} className={cn('group/row', className)}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-3.5 py-2.5 text-xs select-none [&::-webkit-details-marker]:hidden">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <ChevronRight
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform duration-150 group-open/row:rotate-90"
          />
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium leading-snug text-[var(--text-primary)]">{title}</div>
            {subtitle && (
              <div className="mt-0.5 text-[11px] leading-snug text-[var(--text-secondary)]">{subtitle}</div>
            )}
          </div>
        </div>
        {trailing && <div className="shrink-0">{trailing}</div>}
      </summary>
      <div className="px-3.5 pb-3 pt-1 space-y-2.5 text-xs border-t border-[var(--border-hairline)]/60">
        {children}
      </div>
    </details>
  )
}
