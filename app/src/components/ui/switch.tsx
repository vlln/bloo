import { cn } from '@/lib/utils'

interface SwitchProps {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  disabled?: boolean
  'aria-label'?: string
  className?: string
}

export function Switch({
  checked,
  onCheckedChange,
  disabled,
  'aria-label': ariaLabel,
  className,
}: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        'relative inline-flex h-[18px] w-8 shrink-0 items-center rounded-full p-[2px] cursor-pointer outline-none',
        'transition-all duration-150 ease-[var(--ease-panel)]',
        'disabled:opacity-45 disabled:pointer-events-none',
        checked
          ? 'bg-[var(--accent-primary)] border border-transparent'
          : 'bg-[var(--bg-track)] border border-[var(--border-hairline)]',
        className,
      )}
    >
      <span
        className={cn(
          'pointer-events-none block h-[14px] w-[14px] rounded-full bg-white shadow-[0_1px_2px_rgba(15,23,42,0.22)]',
          'transition-transform duration-150 ease-[var(--ease-panel)]',
          checked ? 'translate-x-[14px]' : 'translate-x-0',
        )}
      />
    </button>
  )
}
