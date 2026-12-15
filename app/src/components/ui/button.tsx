import * as React from 'react'
import { CaretLeft } from '@phosphor-icons/react'
import { cn } from '@/lib/utils'

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /**
   * 三层按钮体系：
   * - Tier 2: `chrome`（顶层液态玻璃圆钮，固定 36×36，必填 tooltip）
   * - Tier 1: `primary` / `secondary` / `ghost` / `destructive`（内容任务按钮，胶囊形）
   */
  variant?: 'chrome' | 'primary' | 'secondary' | 'ghost' | 'destructive'
  size?: 'sm' | 'md' | 'icon'
  /** 悬停说明文案（1~2 词纯动作，禁止内嵌快捷键） */
  tooltip?: string
  /** 结构化快捷键（如 `⌘[`、`⌘.`），由 TooltipHost 自动渲染为右对齐键帽 */
  shortcut?: string
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'secondary', size = 'md', type = 'button', tooltip, shortcut, title, ...props }, ref) => {
    const isChrome = variant === 'chrome'
    return (
      <button
        ref={ref}
        type={type}
        data-tooltip={props.disabled ? undefined : (tooltip ?? title)}
        data-tooltip-shortcut={props.disabled ? undefined : shortcut}
        className={cn(
          'inline-flex shrink-0 whitespace-nowrap items-center justify-center gap-1.5 font-medium select-none',
          'disabled:pointer-events-none disabled:opacity-45 cursor-pointer',
          isChrome
            ? 'liquid-glass-btn h-9 w-9 rounded-full'
            : [
                'transition-[background-color,color,border-color,transform,opacity] duration-[var(--duration-press)] ease-out',
                'active:scale-[0.98]',
                size === 'sm' && 'h-7 px-3 text-[12px] rounded-full',
                size === 'md' && 'h-8 px-4 text-[13px] rounded-full',
                size === 'icon' && 'h-7 w-7 rounded-full',
                variant === 'primary' &&
                  'btn-primary-surface font-medium',
                variant === 'secondary' &&
                  'btn-glass-surface hover:brightness-[1.03]',
                variant === 'ghost' &&
                  'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-pill)]',
                variant === 'destructive' &&
                  'btn-destructive-surface',
              ],
          className,
        )}
        {...props}
      />
    )
  },
)
Button.displayName = 'Button'

/**
 * 唯一返回圆钮原语：跨视图返回（App.tsx）与页内下钻返回（Settings / Matters / Memory / Files / Agents）
 * 共用同一套液态玻璃圆钮、统一 Tooltip 与 `⌘[` 快捷键提示，杜绝双重逻辑漂移。
 */
export function BackButton({
  label,
  onClick,
  className,
}: {
  label: string
  onClick: () => void
  className?: string
}) {
  return (
    <Button
      variant="chrome"
      onClick={onClick}
      aria-label={label}
      tooltip={label}
      shortcut="⌘["
      className={className}
    >
      <CaretLeft className="h-4 w-4" />
    </Button>
  )
}

export interface IconActionProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'title'> {
  /** 必填：同时作为无障碍名称与 Tooltip 文案（纯动作，禁止内嵌快捷键） */
  label: string
  /** 结构化快捷键（如 `⌘.`），由 TooltipHost 自动渲染 */
  shortcut?: string
  /** 行内工具行用 sm (24×24)；Sheet 关闭等独立操作用 md (28×28) */
  size?: 'sm' | 'md'
  /** 激活高亮态（如已点赞、评论框已展开） */
  active?: boolean
  /** 语义色调（默认中性；danger 用于点赞心形或删除图标） */
  tone?: 'neutral' | 'danger'
  /** 若包含数字计数（如留言数），自动横向延展为胶囊 */
  badge?: React.ReactNode
}

/**
 * Tier 0 · 行内图标幽灵按钮（混合血统 B）：
 * 静止态透明无投影；hover 浮现正圆底色 + 轻投影；active 投影归零且零缩放。
 */
export const IconAction = React.forwardRef<HTMLButtonElement, IconActionProps>(
  ({ className, label, shortcut, size = 'sm', active = false, tone = 'neutral', badge, type = 'button', children, ...props }, ref) => {
    const hasBadge = badge !== undefined && badge !== null && badge !== false
    return (
      <button
        ref={ref}
        type={type}
        aria-label={label}
        data-tooltip={props.disabled ? undefined : label}
        data-tooltip-shortcut={props.disabled ? undefined : shortcut}
        className={cn(
          'inline-flex shrink-0 items-center justify-center gap-1 rounded-full select-none cursor-pointer',
          'transition-[background-color,color,box-shadow,opacity] duration-[var(--duration-press)] ease-out',
          'hover:bg-[var(--bg-pill)] hover:shadow-[var(--shadow-ghost-lift)] active:shadow-none',
          'disabled:pointer-events-none disabled:opacity-45',
          size === 'sm' && (hasBadge ? 'h-6 px-1.5' : 'h-6 w-6'),
          size === 'md' && (hasBadge ? 'h-7 px-2' : 'h-7 w-7'),
          active
            ? tone === 'danger'
              ? 'text-[var(--status-danger)] hover:text-[var(--status-danger)]'
              : 'bg-[var(--bg-pill)] text-[var(--text-primary)]'
            : tone === 'danger'
              ? 'text-[var(--text-muted)] hover:text-[var(--status-danger)]'
              : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
          className,
        )}
        {...props}
      >
        {children}
        {hasBadge && <span className="text-[11px] font-mono tabular-nums leading-none">{badge}</span>}
      </button>
    )
  },
)
IconAction.displayName = 'IconAction'
