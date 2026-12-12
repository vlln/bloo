import * as React from 'react'
import { OverlayScrollbar } from '@/components/ui/overlay-scrollbar'
import { ViewTopBar } from '@/components/ui/view-top-bar'
import { cn } from '@/lib/utils'

export type PageShellSize = 'reading' | 'wide'

export interface PageShellProps {
  title?: React.ReactNode
  icon?: React.ReactNode
  iconColor?: string
  /** Optional inline element aligned to the right of the page title row */
  titleAside?: React.ReactNode
  /** Optional stationary L3 filter/tag pill bar directly under title (outside contentKey, uniform spacing) */
  filterBar?: React.ReactNode
  leading?: React.ReactNode
  center?: React.ReactNode
  trailing?: React.ReactNode
  /** 'reading' = 660px single-column (default); 'wide' = 920px grid/gallery */
  size?: PageShellSize
  /** Optional key on the inner content wrapper to replay animate-view-in on tab switch */
  contentKey?: string
  contentClassName?: string
  /** Optional modals/sheets rendered alongside the scroll viewport */
  overlay?: React.ReactNode
  children: React.ReactNode
}

/**
 * Unified L1 page layout primitive (Things 3 / macOS native cadence):
 * - Floating transparent ViewTopBar
 * - Consistent scroll viewport padding (px-8 pt-[64px] pb-14)
 * - 2-tier content width (reading 660px / wide 920px) so switching L1 tabs never shifts layout
 * - Unified 24px bold page title with optional semantic colored icon
 */
export function PageShell({
  title,
  icon,
  iconColor,
  titleAside,
  filterBar,
  leading,
  center,
  trailing,
  size = 'reading',
  contentKey,
  contentClassName,
  overlay,
  children,
}: PageShellProps) {
  const scrollRef = React.useRef<HTMLDivElement | null>(null)
  return (
    <div className="elevated-panel flex-1 min-w-0 h-full flex flex-col overflow-hidden relative">
      <ViewTopBar leading={leading} center={center} trailing={trailing} />
      <div ref={scrollRef} className="flex-1 min-w-0 overflow-y-auto scroll-none px-8 pb-14 pt-[64px]">
        <div
          className={cn(
            'mx-auto w-full',
            size === 'wide' ? 'max-w-[920px]' : 'max-w-[660px]',
            contentClassName,
          )}
        >
          {title && (
            <div className="mb-6 flex items-baseline justify-between gap-3">
              <h1 className="flex min-w-0 items-center gap-2.5 text-[24px] font-bold tracking-tight text-[var(--text-primary)]">
                {icon && (
                  <span
                    aria-hidden="true"
                    className="flex h-6 w-6 shrink-0 items-center justify-center"
                    style={iconColor ? { color: iconColor } : undefined}
                  >
                    {icon}
                  </span>
                )}
                <span className="min-w-0 truncate">{title}</span>
              </h1>
              {titleAside}
            </div>
          )}
          {filterBar && (
            <div className="-mt-3 mb-6 flex flex-wrap items-center gap-1.5">
              {filterBar}
            </div>
          )}
          <div key={contentKey} className={contentKey ? 'animate-view-in' : undefined}>
            {children}
          </div>
        </div>
      </div>
      <OverlayScrollbar scrollRef={scrollRef} topInset={56} />
      {overlay}
    </div>
  )
}
