import * as React from 'react'
import { ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'

/**
 * macOS 分区面板根容器（4px 网格）：
 * 始终是同一个圆角分组容器，内部按 PanelRow 排布与分隔，不拆成多个碎片卡片。
 */
export function SectionPanel({
  title,
  description,
  children,
  className,
}: {
  title?: string
  description?: React.ReactNode
  children: React.ReactNode
  className?: string
}) {
  return (
    <section aria-label={title} className={cn('space-y-1.5', className)}>
      {title && (
        <h2 className="px-1 text-[11px] font-medium tracking-wide text-[var(--text-secondary)]">
          {title}
        </h2>
      )}
      {description && (
        <p className="px-1 text-[11px] leading-relaxed text-[var(--text-secondary)]">
          {description}
        </p>
      )}
      <div className="list-row-surface rounded-[14px] overflow-hidden divide-y divide-[var(--border-hairline)]">
        {children}
      </div>
    </section>
  )
}

/** 标准水平行（左右 16px、上下 10px、最小高度 40px）。 */
export function PanelRow({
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
        'flex min-h-10 items-center justify-between gap-3 px-4 py-2.5 text-xs',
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

/**
 * 可折叠分区行 / 面板（单一根容器 + macOS 右侧/左侧标准 Disclosure Chevron）：
 * 收起时显示标题与右侧摘要，展开时在同一容器内显示子表单，不另贴底部异形箭头。
 */
export function CollapsibleSectionRow({
  icon,
  title,
  subtitle,
  trailing,
  defaultOpen = false,
  className,
  children,
}: {
  icon?: React.ReactNode
  title: React.ReactNode
  subtitle?: React.ReactNode
  trailing?: React.ReactNode
  defaultOpen?: boolean
  className?: string
  children: React.ReactNode
}) {
  return (
    <details open={defaultOpen} className={cn('group/row min-w-0', className)}>
      <summary className="flex min-h-10 w-full cursor-pointer list-none items-center justify-between gap-3 px-4 py-2.5 text-left text-xs select-none transition-colors hover:bg-[var(--bg-pill)]/50 [&::-webkit-details-marker]:hidden">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          {icon}
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium leading-snug text-[var(--text-primary)]">{title}</div>
            {subtitle && (
              <div className="mt-0.5 text-[11px] leading-snug text-[var(--text-secondary)]">{subtitle}</div>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {trailing}
          <ChevronRight
            aria-hidden="true"
            className="h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform duration-150 group-open/row:rotate-90"
          />
        </div>
      </summary>
      <div className="border-t border-[var(--border-hairline)]/60 px-4 py-3 space-y-3 text-xs">
        {children}
      </div>
    </details>
  )
}
