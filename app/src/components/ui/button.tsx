import * as React from 'react'
import { cn } from '@/lib/utils'

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger'
  size?: 'sm' | 'md' | 'icon'
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'secondary', size = 'md', type = 'button', ...props }, ref) => {
    return (
      <button
        ref={ref}
        type={type}
        className={cn(
          'inline-flex items-center justify-center gap-1.5 font-medium select-none',
          'transition-[background-color,color,border-color,transform,opacity] duration-[var(--duration-press)] ease-out',
          'active:scale-[0.985] disabled:pointer-events-none disabled:opacity-45 cursor-pointer',
          size === 'sm' && 'h-7 px-3 text-[12px] rounded-full',
          size === 'md' && 'h-8 px-3.5 text-[13px] rounded-full',
          size === 'icon' && 'h-7 w-7 rounded-full',
          variant === 'primary' &&
            'btn-primary-surface font-medium hover:brightness-105',
          variant === 'secondary' &&
            'btn-glass-surface hover:brightness-[1.03]',
          variant === 'ghost' &&
            'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-pill)]',
          variant === 'danger' &&
            'btn-glass-surface text-[var(--status-danger)] hover:bg-[var(--status-danger-soft)]',
          className,
        )}
        {...props}
      />
    )
  },
)
Button.displayName = 'Button'
