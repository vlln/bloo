import * as React from 'react'
import { cn } from '@/lib/utils'

export interface TopBarChromeValue {
  /** Extra left inset (px) when L1 sidebar is collapsed, clearing macOS traffic lights + sidebar toggle. */
  leadingInsetPx: number
  /** Cross-view return BackButton shown automatically when the active view provides no in-view `leading`. */
  fallbackLeading?: React.ReactNode
}

const TopBarChromeContext = React.createContext<TopBarChromeValue>({
  leadingInsetPx: 0,
})

export function TopBarChromeProvider({
  leadingInsetPx,
  fallbackLeading,
  children,
}: TopBarChromeValue & { children: React.ReactNode }) {
  const value = React.useMemo(
    () => ({ leadingInsetPx, fallbackLeading }),
    [leadingInsetPx, fallbackLeading],
  )
  return <TopBarChromeContext.Provider value={value}>{children}</TopBarChromeContext.Provider>
}

export function useTopBarChrome(): TopBarChromeValue {
  return React.useContext(TopBarChromeContext)
}

/**
 * Layer B 顶栏结构原语（Apple macOS 26 Tahoe Underlap + Hover Drag Bar）：
 * - 全应用顶栏统一高度 h-[52px]（52px），左右安全边距 px-4（16px），三段 Grid (1fr auto 1fr)；
 * - 默认绝对悬浮于主内容区顶部（floating=true），内容流通顶滚动从玻璃控件下方穿过；
 * - 统一消费 TopBarChromeContext：侧栏收起时自动让出交通灯与侧栏钮；无页内 leading 时自动呈现唯一跨视图返回钮。
 */
export function ViewTopBar({
  leading,
  center,
  trailing,
  floating = true,
  className,
}: {
  leading?: React.ReactNode
  center?: React.ReactNode
  trailing?: React.ReactNode
  floating?: boolean
  className?: string
}) {
  const { leadingInsetPx, fallbackLeading } = useTopBarChrome()
  const resolvedLeading = leading ?? fallbackLeading
  const [dragging, setDragging] = React.useState(false)

  React.useEffect(() => {
    if (!dragging) return
    const end = () => setDragging(false)
    const onMove = (e: MouseEvent) => {
      if (e.buttons === 0) setDragging(false)
    }
    window.addEventListener('mouseup', end, { capture: true })
    window.addEventListener('pointerup', end, { capture: true })
    window.addEventListener('blur', end)
    window.addEventListener('mousemove', onMove, { capture: true })
    return () => {
      window.removeEventListener('mouseup', end, { capture: true })
      window.removeEventListener('pointerup', end, { capture: true })
      window.removeEventListener('blur', end)
      window.removeEventListener('mousemove', onMove, { capture: true })
    }
  }, [dragging])

  const handleMouseDown = (e: React.MouseEvent<HTMLElement>) => {
    if (e.button !== 0) return
    const target = e.target as HTMLElement | null
    if (target?.closest('button, a, input, textarea, select, [role="button"], [role="tab"]')) return
    setDragging(true)
  }

  return (
    <header
      data-tauri-drag-region="deep"
      data-dragging={dragging ? 'true' : undefined}
      onMouseDown={handleMouseDown}
      className={cn(
        'group/topbar h-[52px] shrink-0 px-4 grid grid-cols-[1fr_auto_1fr] items-center gap-2 select-none z-20',
        floating ? 'absolute top-0 inset-x-0' : 'relative',
        className,
      )}
    >
      {/* macOS 26 frosted drag bar: 100% pure transparent at rest, fades in ONLY on top-edge hover */}
      {floating && (
        <div
          aria-hidden="true"
          data-tauri-drag-region="deep"
          className="top-drag-chrome pointer-events-none absolute inset-0"
        />
      )}

      <div
        style={leadingInsetPx > 0 ? { paddingLeft: leadingInsetPx } : undefined}
        className="relative z-10 flex items-center justify-start gap-1.5 min-w-0 transition-[padding-left] duration-200 ease-[var(--ease-panel)]"
      >
        {resolvedLeading}
      </div>
      <div className="relative z-10 flex items-center justify-center min-w-0">{center}</div>
      <div className="relative z-10 flex items-center justify-end gap-1.5 min-w-0">{trailing}</div>
    </header>
  )
}

export interface TopSegmentOption<T extends string> {
  value: T
  label: string
}

/**
 * Layer 2 顶层液态玻璃交互胶囊（如对话顶部的角色头胶囊，与 36px 玻璃圆钮等高共线）。
 */
export function ChromePill({
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      className={cn(
        'liquid-glass-pill h-9 rounded-full inline-flex items-center gap-2 cursor-pointer text-[var(--text-primary)]',
        className,
      )}
      {...props}
    />
  )
}

/**
 * Layer 2 顶层液态玻璃分段胶囊（L2 视图内切换统一原语，高度与 36px 玻璃圆钮对齐）。
 */
export function TopSegmentedTabs<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  role = 'group',
  className,
}: {
  value: T
  options: Array<TopSegmentOption<T>>
  onChange: (value: T) => void
  ariaLabel?: string
  role?: 'tablist' | 'group'
  className?: string
}) {
  const isTablist = role === 'tablist'
  return (
    <div
      role={role}
      aria-label={ariaLabel}
      className={cn('liquid-glass-pill h-9 rounded-full p-1 inline-flex items-center gap-0.5', className)}
    >
      {options.map((opt) => {
        const active = value === opt.value
        return (
          <button
            key={opt.value}
            type="button"
            role={isTablist ? 'tab' : undefined}
            aria-selected={isTablist ? active : undefined}
            aria-pressed={!isTablist ? active : undefined}
            onClick={() => onChange(opt.value)}
            className={cn(
              'h-7 px-3.5 rounded-full text-[13px] inline-flex items-center gap-1.5 cursor-pointer',
              'transition-[background-color,color,box-shadow] duration-[var(--duration-press)] ease-[var(--ease-spring)]',
              active
                ? 'bg-[var(--glass-pill-active)] text-[var(--text-primary)] font-semibold shadow-[var(--shadow-control)]'
                : 'text-[var(--text-secondary)] font-medium hover:text-[var(--text-primary)]',
            )}
          >
            <span>{opt.label}</span>
          </button>
        )
      })}
    </div>
  )
}
