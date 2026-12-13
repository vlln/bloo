import * as React from 'react'
import { cn } from '@/lib/utils'

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean
  /** `inline`: macOS Settings borderless row input (transparent, right-aligned, no focus box). */
  variant?: 'default' | 'inline'
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, invalid = false, variant = 'default', ...props }, ref) => (
    <input
      ref={ref}
      aria-invalid={invalid || undefined}
      className={cn(
        variant === 'inline'
          ? [
              'min-w-0 w-full h-7 border-0 bg-transparent px-0 text-right text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]',
              'outline-none focus:outline-none focus:ring-0',
              invalid && 'text-[var(--status-danger)]',
            ]
          : [
              'min-w-0 w-full h-8 rounded-[7px] border bg-[var(--bg-pill)] px-2.5 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]',
              'outline-none transition-colors duration-150',
              invalid
                ? 'border-[var(--status-danger)] focus:border-[var(--status-danger)]'
                : 'border-[var(--border-hairline)] focus:border-[var(--accent-primary)]',
            ],
        'disabled:opacity-45 disabled:cursor-not-allowed',
        className,
      )}
      {...props}
    />
  ),
)
Input.displayName = 'Input'

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean
}

export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ className, invalid = false, ...props }, ref) => (
    <textarea
      ref={ref}
      aria-invalid={invalid || undefined}
      className={cn(
        'min-w-0 w-full rounded-[9px] border bg-[var(--bg-surface-solid)] p-3 text-[12px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)]',
        'outline-none transition-colors duration-150',
        invalid
          ? 'border-[var(--status-danger)] focus:border-[var(--status-danger)]'
          : 'border-[var(--border-hairline)] focus:border-[var(--accent-primary)]',
        'disabled:opacity-45 disabled:cursor-not-allowed',
        className,
      )}
      {...props}
    />
  ),
)
Textarea.displayName = 'Textarea'
