import * as React from 'react'
import { IconContext } from '@phosphor-icons/react'
import { cn } from '@/lib/utils'

export type IconTileTone = 'blue' | 'green' | 'orange' | 'purple' | 'pink' | 'teal' | 'neutral'

const TONE_CLASSES: Record<IconTileTone, string> = {
  blue: 'bg-[#0a84ff] text-white',
  green: 'bg-[#30b750] text-white',
  orange: 'bg-[#f28c28] text-white',
  purple: 'bg-[#8e5ef7] text-white',
  pink: 'bg-[#e65578] text-white',
  teal: 'bg-[#2aa8a1] text-white',
  neutral: 'bg-[#7c8491] text-white',
}

const TILE_ICON_CTX = { weight: 'fill' as const, size: 15 }

/**
 * macOS System Settings solid-colored rounded icon tile (28×28, rounded-[7px])
 * with an automatic 15px white filled Phosphor icon inside.
 */
export function IconTile({
  tone = 'blue',
  className,
  children,
}: {
  tone?: IconTileTone
  className?: string
  children: React.ReactNode
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'h-7 w-7 shrink-0 rounded-[7px] flex items-center justify-center shadow-[inset_0_1px_0_rgba(255,255,255,0.22)]',
        TONE_CLASSES[tone],
        className,
      )}
    >
      <IconContext.Provider value={TILE_ICON_CTX}>{children}</IconContext.Provider>
    </span>
  )
}
