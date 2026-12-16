import * as React from 'react'
import { cn } from '@/lib/utils'

export function SkeletonBlock({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn('skeleton-shimmer rounded-[8px]', className)} />
}

const ROW_WIDTHS = ['w-2/5', 'w-3/5', 'w-1/2', 'w-2/3', 'w-5/12']
const SUB_WIDTHS = ['w-3/4', 'w-1/2', 'w-2/3', 'w-3/5', 'w-1/3']

/**
 * Unified delayed shimmer skeleton for list views (Matters / Activity / Feed / Files / Memory).
 * Delays visual appearance by `delayMs` (default 150ms) so fast local gateway responses never flash.
 */
export function SkeletonList({
  rows = 5,
  delayMs = 150,
  label,
  className,
}: {
  rows?: number
  delayMs?: number
  label?: React.ReactNode
  className?: string
}) {
  const [visible, setVisible] = React.useState(delayMs <= 0)

  React.useEffect(() => {
    if (delayMs <= 0) {
      setVisible(true)
      return
    }
    const timer = window.setTimeout(() => setVisible(true), delayMs)
    return () => window.clearTimeout(timer)
  }, [delayMs])

  return (
    <div role="status" className={cn('space-y-2 py-2', className)}>
      {label && <span className="sr-only">{label}</span>}
      {visible &&
        Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="flex items-center gap-3 px-2 py-2">
            <SkeletonBlock className="h-6 w-6 shrink-0 rounded-full" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <SkeletonBlock className={cn('h-3.5', ROW_WIDTHS[i % ROW_WIDTHS.length])} />
              <SkeletonBlock className={cn('h-2.5 opacity-70', SUB_WIDTHS[i % SUB_WIDTHS.length])} />
            </div>
          </div>
        ))}
    </div>
  )
}
