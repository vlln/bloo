import { User } from '@phosphor-icons/react'
import { cn } from '@/lib/utils'

export type AvatarSize = 'xs' | 'sm' | 'row' | 'md' | 'lg'

export interface AvatarProps {
  /** Portrait image URL. When omitted, renders a default user silhouette icon (or explicit `fallback` text). */
  src?: string | null
  alt?: string
  /** Optional short fallback text; omit to use the default silhouette icon. */
  fallback?: string
  /**
   * Unified 5-step avatar scale (4px/8px grid):
   * - `xs`  (20px): compact inline attribution
   * - `sm`  (24px): top bar pill, feed comments, detail title icon
   * - `row` (28px): system/settings list row (matches `IconTile` 28×28 footprint)
   * - `md`  (32px): feed post author portrait
   * - `lg`  (56px): hero identity header (inspector, account card, setup screen)
   */
  size?: AvatarSize
  className?: string
}

const SIZE_CLASS: Record<AvatarSize, string> = {
  xs: 'h-5 w-5 text-[10px]',
  sm: 'h-6 w-6 text-[11px]',
  row: 'h-7 w-7 text-[11px]',
  md: 'h-8 w-8 text-[12px]',
  lg: 'h-14 w-14 text-[16px]',
}

const ICON_SIZE_CLASS: Record<AvatarSize, string> = {
  xs: 'h-3 w-3',
  sm: 'h-3.5 w-3.5',
  row: 'h-4 w-4',
  md: 'h-[18px] w-[18px]',
  lg: 'h-7 w-7',
}

/**
 * Single authoritative circular portrait primitive (circle = person/agent; square IconTile = tool/feature):
 * - Always `rounded-full` with subtle inset hairline (`ring-1 ring-inset ring-[var(--border-hairline)]`)
 * - Automatically applies `.avatar-soft` to tame bright portrait backdrops in dark mode
 * - Default empty state is a clean silhouette icon rather than raw text
 */
export function Avatar({ src, alt = '', fallback, size = 'sm', className }: AvatarProps) {
  return (
    <span
      aria-hidden={alt === '' ? true : undefined}
      className={cn(
        'relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full select-none',
        'bg-[var(--bg-pill)] ring-1 ring-inset ring-[var(--border-hairline)]',
        SIZE_CLASS[size],
        className,
      )}
    >
      {src ? (
        <img
          src={src}
          alt={alt}
          draggable={false}
          className="avatar-soft h-full w-full object-cover"
        />
      ) : fallback ? (
        <span className="font-medium leading-none text-[var(--text-secondary)]">
          {fallback}
        </span>
      ) : (
        <User weight="fill" className={cn('text-[var(--text-muted)]', ICON_SIZE_CLASS[size])} />
      )}
    </span>
  )
}
