import * as React from 'react'
import { Check, CaretDown as ChevronDown, CaretUpDown as ChevronsUpDown } from '@phosphor-icons/react'
import { cn } from '@/lib/utils'
import { attachPopoverWheelGuard } from './popover-menu'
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
  /** `inline`: macOS Settings borderless picker (`Value ⇕`). */
  variant?: 'default' | 'inline'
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
  variant = 'default',
  'aria-label': ariaLabel,
  className,
}: SelectProps<T>) {
  const [open, setOpen] = React.useState(false)
  const rootRef = React.useRef<HTMLDivElement | null>(null)
  const listRef = React.useRef<HTMLUListElement | null>(null)
  const current = options.find((opt) => opt.value === value)

  React.useEffect(() => {
    if (!open) return
    return attachPopoverWheelGuard(listRef.current)
  }, [open])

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
    <div ref={rootRef} className={cn('relative inline-flex', variant === 'inline' ? 'h-7' : 'h-8 min-w-[104px]', className)}>
      <button
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
        className={cn(
          variant === 'inline'
            ? 'inline-flex h-full items-center justify-end gap-2 bg-transparent px-0 text-[13px] font-medium text-[var(--text-primary)] hover:opacity-80'
            : 'btn-glass-surface inline-flex h-full w-full items-center justify-between gap-2 rounded-[7px] px-2.5 text-[12.5px] font-medium text-[var(--text-primary)]',
          'cursor-pointer outline-none transition-colors disabled:opacity-45 disabled:pointer-events-none',
        )}
      >
        <span className="truncate">{current?.label ?? placeholder}</span>
        {variant === 'inline' ? (
          <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--bg-pill)] text-[var(--text-secondary)]">
            <ChevronsUpDown aria-hidden="true" className="h-3 w-3" />
          </span>
        ) : (
          <ChevronDown
            aria-hidden="true"
            className={cn('h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform duration-150', open && 'rotate-180')}
          />
        )}
      </button>

      {open && (
        <ul
          ref={listRef}
          role="listbox"
          className="liquid-glass-menu overscroll-contain absolute right-0 top-full z-40 mt-1.5 min-w-full w-max max-w-[240px] space-y-0.5 rounded-[10px] p-1.5 text-[12.5px] select-none animate-popover-in"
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
                    'flex min-h-[28px] w-full items-center gap-2 rounded-[6px] px-2 py-1 text-left text-[12.5px] font-medium cursor-pointer transition-colors',
                    selected
                      ? 'bg-[var(--accent-primary)] text-white'
                      : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]',
                    'disabled:opacity-45 disabled:pointer-events-none',
                  )}
                >
                  <Check
                    aria-hidden="true"
                    className={cn('h-3.5 w-3.5 shrink-0', selected ? 'opacity-100' : 'opacity-0')}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{opt.label}</span>
                    {opt.description && (
                      <span
                        className={cn(
                          'block text-[11px] font-normal',
                          selected ? 'text-white/80' : 'text-[var(--text-secondary)]',
                        )}
                      >
                        {opt.description}
                      </span>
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
