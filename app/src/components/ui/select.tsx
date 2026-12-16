import * as React from 'react'
import { Check, CaretDown as ChevronDown, CaretUpDown as ChevronsUpDown } from '@phosphor-icons/react'
import { AnchoredPopover, PopoverMenu, PopoverMenuItem } from '@/components/ui/popover-menu'
import { cn } from '@/lib/utils'

export interface SelectOption<T extends string = string> {
  value: T
  label: string
  description?: string
  disabled?: boolean
}

export interface SelectProps<T extends string = string> {
  value: T
  options: SelectOption<T>[]
  onValueChange: (value: T) => void
  placeholder?: string
  disabled?: boolean
  'aria-label'?: string
  className?: string
  /**
   * 'boxed'  — standalone bordered dropdown button (dialogs, standalone filters).
   * 'inline' — Apple macOS System Settings row control: frameless right-aligned label +
   *            soft rounded chevron badge, zero nested box inside PanelRow.
   */
  variant?: 'boxed' | 'inline'
}

/**
 * Custom Liquid Glass dropdown built on the unified AnchoredPopover + PopoverMenu primitives
 * (portal-mounted to document.body so PanelRow/SectionPanel overflow-hidden never clips it).
 */
export function Select<T extends string = string>({
  value,
  options,
  onValueChange,
  placeholder = '',
  disabled = false,
  'aria-label': ariaLabel,
  className,
  variant = 'boxed',
}: SelectProps<T>) {
  const [open, setOpen] = React.useState(false)
  const rootRef = React.useRef<HTMLDivElement | null>(null)
  const menuRef = React.useRef<HTMLDivElement | null>(null)

  const current = options.find((opt) => opt.value === value)

  React.useEffect(() => {
    if (!open) return
    const onMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('keydown', onKeyDown)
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
          'press-pill cursor-pointer outline-none disabled:opacity-45 disabled:pointer-events-none',
          variant === 'inline'
            ? '-mr-1.5 inline-flex h-full items-center justify-end gap-2 rounded-full bg-transparent px-2 text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
            : 'btn-glass-surface inline-flex h-full w-full items-center justify-between gap-2 rounded-[7px] px-2.5 text-[12px] font-medium text-[var(--text-primary)]',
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
        <AnchoredPopover align="right">
          <PopoverMenu
            ref={menuRef}
            role="listbox"
            className="min-w-[160px] max-w-[240px] space-y-0.5"
            onClick={(e) => e.stopPropagation()}
          >
            {options.map((opt) => {
              const selected = opt.value === value
              return (
                <PopoverMenuItem
                  key={opt.value}
                  role="option"
                  aria-selected={selected}
                  disabled={opt.disabled}
                  active={selected}
                  onClick={() => {
                    onValueChange(opt.value)
                    setOpen(false)
                  }}
                >
                  <Check
                    aria-hidden="true"
                    className={cn('h-3.5 w-3.5 shrink-0', selected ? 'opacity-100' : 'opacity-0')}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{opt.label}</span>
                    {opt.description && (
                      <span className="block text-[11px] font-normal text-[var(--text-secondary)]">
                        {opt.description}
                      </span>
                    )}
                  </span>
                </PopoverMenuItem>
              )
            })}
          </PopoverMenu>
        </AnchoredPopover>
      )}
    </div>
  )
}
