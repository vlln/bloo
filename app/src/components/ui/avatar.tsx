import { cn } from '@/lib/utils'

export type AvatarSize = 'xs' | 'sm' | 'row' | 'md' | 'lg'

export interface AvatarProps {
  /** Portrait image URL. When omitted, renders `fallback` inside a quiet neutral circle. */
  src?: string | null
  alt?: string
  /** Short fallback label (e.g. "你" / "You") rendered when `src` is absent. */
  fallback?: string
  /**
   * Unified 5-step avatar scale (4px/8px grid):
   * - `xs`  (20px): compact inline attribution
   * - `sm`  (24px): top bar pill, feed comments, detail title icon
   * - `row` (28px): system/settings list row (matches `IconTile` 28×28 footprint)
   * - `md`  (32px): feed post author portrait
   * - `lg`  (56px): hero identity header (inspector, setup screen)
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

/**
 * Single authoritative circular portrait primitive (circle = person/agent; square IconTile = tool/feature):
 * - Always `rounded-full` with subtle inset hairline (`ring-1 ring-inset ring-[var(--border-hairline)]`)
 * - Automatically applies `.avatar-soft` to tame bright portrait backdrops in dark mode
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
      ) : (
        <span className="font-medium leading-none text-[var(--text-secondary)]">
          {fallback}
        </span>
      )}
    </span>
  )
}
