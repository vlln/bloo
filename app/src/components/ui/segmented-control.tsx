import { cn } from '@/lib/utils'

export interface SegmentedOption<T extends string = string> {
  value: T
  label: string
  tooltip?: string
}

export interface SegmentedControlProps<T extends string = string> {
  value: T
  options: ReadonlyArray<SegmentedOption<T>>
  onValueChange: (value: T) => void
  role?: 'radiogroup' | 'tablist'
  disabled?: boolean
  'aria-label'?: string
  className?: string
}

/** macOS 风格分段控件：用于少量互斥选项（如颜色模式、视图切换），窄宽度下自动保持紧凑不裁切。 */
export function SegmentedControl<T extends string = string>({
  value,
  options,
  onValueChange,
  role = 'radiogroup',
  disabled = false,
  'aria-label': ariaLabel,
  className,
}: SegmentedControlProps<T>) {
  const isTablist = role === 'tablist'
  return (
    <div
      role={role}
      aria-label={ariaLabel}
      className={cn(
        'inline-flex max-w-full items-center rounded-[9px] bg-[var(--bg-track)] p-0.5 border border-[var(--border-hairline)]',
        disabled && 'opacity-50 pointer-events-none',
        className,
      )}
    >
      {options.map((opt) => {
        const selected = opt.value === value
        return (
          <button
            key={opt.value}
            type="button"
            role={isTablist ? 'tab' : 'radio'}
            aria-selected={isTablist ? selected : undefined}
            aria-checked={isTablist ? undefined : selected}
            title={opt.tooltip}
            disabled={disabled}
            onClick={() => onValueChange(opt.value)}
            className={cn(
              // 未选中态必须有「透明 1px 边框」占位：否则选中态切换瞬间 border 宽度
              // 从 0 跳到 1px，颜色从 currentColor（文字色，深/黑色）闪出一条黑边——
              // 暗色模式下尤其刺眼。边框只换色、不换宽度，过渡才干净。
              'h-6 px-2.5 rounded-[7px] text-[12px] font-medium whitespace-nowrap transition-colors duration-150 cursor-pointer border',
              selected
                ? 'control-white-surface text-[var(--text-primary)]'
                : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
            )}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}
