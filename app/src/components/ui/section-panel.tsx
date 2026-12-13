import * as React from 'react'
import { CaretRight as ChevronRight } from '@phosphor-icons/react'
import { cn } from '@/lib/utils'

/**
 * macOS System Settings 分组卡片容器：
 * 紧凑分组标题 + 圆角分组底板 + 内部 1px 细分隔线；用于「设置」「后台」等系统配置页。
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
    <section aria-label={title} className={cn('space-y-2', className)}>
      {title && (
        <h2 className="px-1 text-[13px] font-semibold leading-snug text-[var(--text-primary)]">
          {title}
        </h2>
      )}
      {description && (
        <p className="px-1 text-[12px] leading-relaxed text-[var(--text-secondary)]">
          {description}
        </p>
      )}
      <div className="rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-panel)]/70 divide-y divide-[var(--border-hairline)] overflow-hidden">
        {children}
      </div>
    </section>
  )
}

/**
 * L1 标准列表行（三种互斥形态）：
 * - 进入型（传入 onClick）：整行可点，hover 浅底，右侧静音 ChevronRight；
 * - 控件型（传入 control）：右侧放 Switch / SegmentedControl / secondary·destructive 按钮；
 * - compact：用于折叠行内部二级子行，紧凑密度以拉开父子视觉层次。
 */
export function PanelRow({
  icon,
  title,
  subtitle,
  trailingText,
  control,
  onClick,
  compact = false,
  highlighted = false,
  ariaLabel,
  className,
}: {
  icon?: React.ReactNode
  title: React.ReactNode
  subtitle?: React.ReactNode
  trailingText?: React.ReactNode
  control?: React.ReactNode
  onClick?: () => void
  compact?: boolean
  highlighted?: boolean
  ariaLabel?: string
  className?: string
}) {
  const inner = (
    <>
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        {icon}
        <div className="min-w-0 flex-1">
          <div
            className={cn(
              'font-medium leading-[18px] text-[var(--text-primary)] truncate',
              compact ? 'text-[13px]' : 'text-[13.5px]',
            )}
          >
            {title}
          </div>
          {subtitle && (
            <div className="mt-0.5 flex min-w-0 items-center text-[12px] leading-[16px] text-[var(--text-secondary)]">
              {typeof subtitle === 'string' || typeof subtitle === 'number' ? (
                <span className="truncate">{subtitle}</span>
              ) : (
                subtitle
              )}
            </div>
          )}
        </div>
      </div>
      {(trailingText || control || onClick) && (
        <div className="flex shrink-0 items-center gap-2">
          {trailingText && (
            <span className="text-[12px] text-[var(--text-muted)] tabular-nums">{trailingText}</span>
          )}
          {control}
          {onClick && !control && (
            <ChevronRight
              aria-hidden="true"
              className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform duration-150 group-hover/listrow:translate-x-0.5"
            />
          )}
        </div>
      )}
    </>
  )

  if (onClick) {
    return (
      <button
        type="button"
        aria-label={ariaLabel}
        onClick={onClick}
        className={cn(
          'group/listrow appearance-none flex w-full items-center justify-between gap-3 px-3.5 text-left text-xs cursor-pointer',
          'transition-colors duration-150 hover:bg-[var(--bg-surface-hover)] focus:outline-none',
          compact ? 'min-h-9 py-2' : subtitle ? 'min-h-[52px] py-2' : 'min-h-[44px] py-2',
          highlighted && 'bg-[var(--accent-soft)]/35',
          className,
        )}
      >
        {inner}
      </button>
    )
  }

  return (
    <div
      className={cn(
        'flex items-center justify-between gap-3 px-3.5 text-xs',
        compact ? 'min-h-9 py-2' : subtitle ? 'min-h-[52px] py-2' : 'min-h-[44px] py-2',
        highlighted && 'bg-[var(--accent-soft)]/35',
        className,
      )}
    >
      {inner}
    </div>
  )
}

/**
 * L2 可折叠行（CSS Grid 平滑展开 + 统一父子缩进层次）：
 * - 右侧固定状态摘要 + 顺时针旋转 90° 的 ChevronRight；
 * - 展开区与父标题左缘对齐缩进（有图标时 pl-[38px]，无图标时 pl-2），告别瞬切与负边距 hack。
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
  const [open, setOpen] = React.useState(defaultOpen)
  return (
    <div className={cn('min-w-0', className)}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          'appearance-none flex w-full cursor-pointer items-center justify-between gap-3 px-3.5 py-2 text-left text-xs select-none',
          subtitle ? 'min-h-[52px]' : 'min-h-[44px]',
          'transition-colors duration-150 hover:bg-[var(--bg-surface-hover)] focus:outline-none',
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          {icon}
          <div className="min-w-0 flex-1">
            <div className="text-[13.5px] font-medium leading-[18px] text-[var(--text-primary)]">{title}</div>
            {subtitle && (
              <div className="mt-0.5 flex min-w-0 items-center text-[12px] leading-[16px] text-[var(--text-secondary)]">
                {typeof subtitle === 'string' || typeof subtitle === 'number' ? (
                  <span className="truncate">{subtitle}</span>
                ) : (
                  subtitle
                )}
              </div>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {trailing}
          <ChevronRight
            aria-hidden="true"
            className={cn(
              'h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform duration-[var(--duration-panel)] ease-[var(--ease-panel)]',
              open && 'rotate-90',
            )}
          />
        </div>
      </button>
      <div className="disclosure-grid" data-open={open ? 'true' : 'false'}>
        <div className="disclosure-inner">
          <div className={cn('px-3.5 pt-1.5 pb-3 space-y-2 text-xs', icon && 'pl-[52px]')}>
            {children}
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * 列表尾部「更早 N 项」统一折叠开关：左侧旋转 ChevronRight + 弱灰小字。
 */
export function ListMoreToggle({
  open,
  label,
  onToggle,
  className,
}: {
  open: boolean
  label: string
  onToggle: () => void
  className?: string
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className={cn(
        'inline-flex items-center gap-1.5 py-1 text-[12.5px] font-medium text-[var(--text-secondary)]',
        'hover:text-[var(--text-primary)] transition-colors duration-150 cursor-pointer focus:outline-none',
        className,
      )}
    >
      <ChevronRight
        aria-hidden="true"
        className={cn(
          'h-3.5 w-3.5 shrink-0 transition-transform duration-[var(--duration-panel)] ease-[var(--ease-panel)]',
          open && 'rotate-90',
        )}
      />
      <span>{label}</span>
    </button>
  )
}
