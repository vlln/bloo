import * as React from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'
import { uiLocale, uiMessages } from './ui-text'

export interface SelectOption<T extends string = string> {
  value: T
  label: string
  description?: string
  disabled?: boolean
}

export interface SelectProps<T extends string = string> {
  value: T
  options: ReadonlyArray<SelectOption<T>>
  onValueChange: (value: T) => void
  placeholder?: string
  disabled?: boolean
  'aria-label'?: string
  className?: string
}

/** macOS 风格弹出列表选择器，替代浏览器原生下拉框。 */
export function Select<T extends string = string>({
  value,
  options,
  onValueChange,
  placeholder = uiMessages[uiLocale()].selectPlaceholder,
  disabled = false,
  'aria-label': ariaLabel,
  className,
}: SelectProps<T>) {
  const [open, setOpen] = React.useState(false)
  const rootRef = React.useRef<HTMLDivElement | null>(null)
  const current = options.find((opt) => opt.value === value)

  React.useEffect(() => {
    if (!open) return
    const handleClickOutside = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('keydown', handleEscape)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleEscape)
    }
  }, [open])

  return (
    <div ref={rootRef} className={cn('relative inline-block', className)}>
      <button
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
        className={cn(
          'btn-glass-surface inline-flex h-8 min-w-[120px] items-center justify-between gap-2 rounded-[9px] px-3 text-[12px] font-medium text-[var(--text-primary)]',
          'cursor-pointer outline-none transition-colors disabled:opacity-45 disabled:pointer-events-none',
        )}
      >
        <span className="truncate">{current?.label ?? placeholder}</span>
        <ChevronDown
          aria-hidden="true"
          className={cn('h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform duration-150', open && 'rotate-180')}
        />
      </button>

      {open && (
        <ul
          role="listbox"
          className="absolute right-0 z-40 mt-1.5 min-w-[180px] max-w-[260px] rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-surface-solid)] p-1 shadow-[var(--shadow-popover)]"
        >
          {options.map((opt) => {
            const selected = opt.value === value
            return (
              <li key={opt.value} role="option" aria-selected={selected}>
                <button
                  type="button"
                  disabled={opt.disabled}
                  onClick={() => {
                    onValueChange(opt.value)
                    setOpen(false)
                  }}
                  className={cn(
                    'flex w-full items-start gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[12px] cursor-pointer transition-colors',
                    selected
                      ? 'bg-[var(--accent-soft)] text-[var(--accent-primary)] font-medium'
                      : 'text-[var(--text-primary)] hover:bg-[var(--bg-pill)]',
                    'disabled:opacity-45 disabled:pointer-events-none',
                  )}
                >
                  <Check
                    aria-hidden="true"
                    className={cn('mt-0.5 h-3.5 w-3.5 shrink-0', selected ? 'opacity-100' : 'opacity-0')}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{opt.label}</span>
                    {opt.description && (
                      <span className="block text-[11px] font-normal text-[var(--text-secondary)]">{opt.description}</span>
                    )}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
