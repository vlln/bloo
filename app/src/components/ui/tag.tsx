import * as React from 'react'
import { X } from '@phosphor-icons/react'
import { cn } from '@/lib/utils'

/** Deterministic 6-hue index for user-authored tags (matches `--tag-0-*` .. `--tag-5-*` in tokens.css). */
export function hashTagIndex(tag: string): number {
  let h = 2166136261
  for (let i = 0; i < tag.length; i += 1) {
    h ^= tag.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0) % 6
}

export function tagColorStyle(tag: string): React.CSSProperties {
  const idx = hashTagIndex(tag)
  return {
    color: `var(--tag-${idx}-fg)`,
    backgroundColor: `var(--tag-${idx}-bg)`,
  }
}

export type TagTone = 'neutral' | 'accent' | 'warning' | 'danger'

export interface TagProps {
  children: React.ReactNode
  /** Semantic tone (ignored when `tagKey` is provided). */
  tone?: TagTone
  /** Deterministic 6-hue palette key for user-created tags (e.g. area name). */
  tagKey?: string
  icon?: React.ReactNode
  /** Optional primary click on the tag body (e.g. re-open schedule popover). */
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void
  /** Optional remove action rendered as a centered trailing `×` button. */
  onRemove?: (e: React.MouseEvent<HTMLButtonElement>) => void
  removeLabel?: string
  className?: string
}

const TONE_CLASS: Record<TagTone, string> = {
  neutral: 'bg-[var(--bg-pill)] text-[var(--text-secondary)]',
  accent: 'bg-[var(--bg-pill)] text-[var(--accent-primary)]',
  warning: 'bg-[var(--bg-pill)] text-[var(--status-warning)]',
  danger: 'bg-[var(--bg-pill)] text-[var(--status-danger)]',
}

/**
 * Unified data tag primitive:
 * - Fixed 22px height (`h-[22px]`) + `leading-none` + `inline-flex items-center` so CJK & Latin glyphs
 *   always sit optically centered regardless of body line-height.
 * - Always full pill (`rounded-full`).
 */
export function Tag({
  children,
  tone = 'neutral',
  tagKey,
  icon,
  onClick,
  onRemove,
  removeLabel,
  className,
}: TagProps) {
  const style = tagKey ? tagColorStyle(tagKey) : undefined
  const body = (
    <>
      {icon && <span className="inline-flex shrink-0 items-center justify-center">{icon}</span>}
      <span className="truncate leading-none">{children}</span>
    </>
  )

  return (
    <span
      style={style}
      className={cn(
        'inline-flex h-[22px] max-w-full items-center justify-center gap-1 rounded-full text-[12px] leading-none font-medium select-none',
        onRemove ? 'pl-2.5 pr-1' : 'px-2.5',
        !tagKey && TONE_CLASS[tone],
        className,
      )}
    >
      {onClick ? (
        <button
          type="button"
          onClick={onClick}
          className="inline-flex h-full min-w-0 items-center gap-1 cursor-pointer hover:opacity-85 transition-opacity"
        >
          {body}
        </button>
      ) : (
        body
      )}
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={removeLabel}
          className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full opacity-70 transition-[background-color,opacity] hover:bg-black/10 hover:opacity-100 dark:hover:bg-white/15 cursor-pointer"
        >
          <X className="h-2.5 w-2.5" weight="bold" />
        </button>
      )}
    </span>
  )
}

export interface FilterChipProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean
  /** Deterministic 6-hue key: renders leading color dot and tinted active fill. */
  tagKey?: string
}

/**
 * Nav-layer in-page filter pill (used in Matters area bar and Files type bar):
 * - Fixed 24px height (`h-6`) + `leading-none` + `inline-flex items-center justify-center`
 *   so text is strictly vertically centered.
 */
export const FilterChip = React.forwardRef<HTMLButtonElement, FilterChipProps>(
  ({ active = false, tagKey, className, style, children, type = 'button', ...props }, ref) => {
    const idx = tagKey ? hashTagIndex(tagKey) : null
    const mergedStyle = active && tagKey ? { ...tagColorStyle(tagKey), ...style } : style

    return (
      <button
        ref={ref}
        type={type}
        aria-pressed={active}
        style={mergedStyle}
        className={cn(
          'inline-flex h-6 shrink-0 items-center justify-center gap-1.5 rounded-full px-2.5 text-[12px] leading-none transition-colors select-none cursor-pointer',
          active
            ? tagKey
              ? 'font-medium'
              : 'bg-[var(--bg-pill)] font-medium text-[var(--text-primary)]'
            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
          className,
        )}
        {...props}
      >
        {idx !== null && (
          <span
            aria-hidden="true"
            style={{ backgroundColor: `var(--tag-${idx}-fg)` }}
            className="h-1.5 w-1.5 shrink-0 rounded-full opacity-80"
          />
        )}
        <span className="leading-none">{children}</span>
      </button>
    )
  },
)
FilterChip.displayName = 'FilterChip'
