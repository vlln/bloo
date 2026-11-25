import * as React from 'react'
import { cn } from '@/lib/utils'

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'destructive'
  size?: 'sm' | 'md' | 'icon'
  /** 悬停说明文案（遵循按钮 1~2 词 + Tooltip 规范） */
  tooltip?: string
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'secondary', size = 'md', type = 'button', tooltip, title, ...props }, ref) => {
    const isDanger = variant === 'danger' || variant === 'destructive'
    return (
      <button
        ref={ref}
        type={type}
        title={tooltip ?? title}
        className={cn(
          'inline-flex shrink-0 whitespace-nowrap items-center justify-center gap-1.5 font-medium select-none',
          'transition-[background-color,color,border-color,transform,opacity] duration-[var(--duration-press)] ease-out',
          'active:scale-[0.985] disabled:pointer-events-none disabled:opacity-45 cursor-pointer',
          size === 'sm' && 'h-7 px-3 text-[12px] rounded-full',
          size === 'md' && 'h-8 px-4 text-[13px] rounded-full',
          size === 'icon' && 'h-7 w-7 rounded-full',
          variant === 'primary' &&
            'btn-primary-surface font-medium hover:brightness-105',
          variant === 'secondary' &&
            'btn-glass-surface hover:brightness-[1.03]',
          variant === 'ghost' &&
            'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-pill)]',
          isDanger &&
            'btn-glass-surface text-[var(--status-danger)] hover:bg-[var(--status-danger-soft)]',
          className,
        )}
        {...props}
      />
    )
  },
)
Button.displayName = 'Button'
