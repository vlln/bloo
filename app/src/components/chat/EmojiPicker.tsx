import * as React from 'react'
import { cn } from '@/lib/utils'

// Full emoji picker behind the "+" affordance (owner's reference: the quick strip
// covers the common signals, everything else lives one click deeper). Data is
// emojibase compact zh/en — lazy-loaded on first open so the chat surface never
// pays for it, sorted by Unicode order within standard groups.
export interface EmojiEntry {
  unicode: string
  label: string
  group: number
  order: number
  hexcode?: string
  tags?: string[]
  skins?: { unicode: string }[]
}


const GROUP_TABS = [
  { group: 0, icon: '😀' }, { group: 1, icon: '👋' }, { group: 3, icon: '🐻' },
  { group: 4, icon: '🍚' }, { group: 5, icon: '✈️' }, { group: 6, icon: '⚽' },
  { group: 7, icon: '💡' }, { group: 8, icon: '🔥' }, { group: 9, icon: '🚩' },
] as const

let cachePromise: Promise<EmojiEntry[]> | null = null
function loadEmojis(locale: string): Promise<EmojiEntry[]> {
  if (!cachePromise) {
    cachePromise = (locale === 'zh'
      ? import('emojibase-data/zh/compact.json')
      : import('emojibase-data/en/compact.json')
    ).then((mod) => {
      const raw = (mod.default ?? mod) as unknown as EmojiEntry[]
      // Group 2 (component: skin tones etc.) renders as fragments — hide it;
      // everything else keeps unicode order inside its group.
      return raw.filter((e) => typeof e.group === 'number' && e.group !== 2 && e.unicode)
    }).catch(() => [] as EmojiEntry[])
  }
  return cachePromise
}

export function EmojiPickerPanel({
  locale,
  onPick,
  className,
  copy,
}: {
  locale: string
  onPick: (emoji: string) => void
  className?: string
  copy: { groups: Record<number, string> }
}) {
  const [emojis, setEmojis] = React.useState<EmojiEntry[]>([])
  const [activeGroup, setActiveGroup] = React.useState(0)
  const scrollRef = React.useRef<HTMLDivElement | null>(null)
  React.useEffect(() => {
    let cancelled = false
    void loadEmojis(locale).then((list) => { if (!cancelled) setEmojis(list) })
    return () => { cancelled = true }
  }, [locale])

  const groups = React.useMemo(() => {
    const filtered = emojis
    const byGroup = new Map<number, EmojiEntry[]>()
    for (const e of filtered) {
      if (!byGroup.has(e.group)) byGroup.set(e.group, [])
      byGroup.get(e.group)!.push(e)
    }
    return [...byGroup.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([group, list]) => ({
        group,
        name: copy.groups[group] ?? '',
        list: [...list].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
      }))
  }, [emojis])

  return (
    <div
      className={cn(
        'flex h-[300px] w-[284px] flex-col overflow-hidden rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] shadow-[var(--shadow-panel)]',
        className,
      )}
    >
      {/* Category navigation replaces search: users browse by shape, not by name —
          nobody knows the emoji they picture is called 'facepalm'. */}
      <div className="flex items-center gap-0.5 border-b border-[var(--border-hairline)] px-1.5 py-1">
        {GROUP_TABS.filter((t) => groups.some((g) => g.group === t.group)).map((t) => (
          <button
            key={t.group}
            type="button"
            title={copy.groups[t.group] ?? ''}
            aria-label={copy.groups[t.group] ?? ''}
            onClick={() => {
              // scrollIntoView scrolls EVERY scrollable ancestor — it would drag the whole
              // chat stream along and push the picker's own tab row out of view. Scroll only
              // the picker's own container by computing the offset manually.
              const container = scrollRef.current
              const el = container?.querySelector(`[data-emoji-group="${t.group}"]`)
              if (!container || !el) return
              const target = el.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop - 4
              container.scrollTo({ top: target, behavior: 'smooth' })
            }}
            className={cn(
              'flex h-6 w-6 items-center justify-center rounded-full text-[14px] leading-none cursor-pointer transition-all hover:bg-[var(--bg-pill)] hover:shadow-[var(--shadow-ghost-lift)] active:shadow-none',
              activeGroup === t.group && 'bg-[var(--bg-pill)]',
            )}
          >
            {t.icon}
          </button>
        ))}
      </div>
      {/* spec §9: overscroll-behavior contain — without it, hitting the boundary
          leaks scroll momentum into the chat stream underneath (ghost scrolling). */}
      <div
        ref={scrollRef}
        onScroll={(e) => {
          // Scroll spy: a group is active when its header has reached the top region
          // of the scroll viewport. getBoundingClientRect avoids offsetParent traps.
          const el = e.currentTarget
          const containerTop = el.getBoundingClientRect().top
          const heads = [...el.querySelectorAll<HTMLElement>('[data-emoji-group]')]
          let current = Number(heads[0]?.dataset.emojiGroup ?? 0)
          for (const h of heads) {
            if (h.getBoundingClientRect().top - containerTop <= 44) {
              current = Number(h.dataset.emojiGroup)
            }
          }
          if (current !== activeGroup) setActiveGroup(current)
        }}
        style={{ overscrollBehavior: 'contain' }}
        className="scroll-hover flex-1 overflow-y-auto px-2 py-1.5"
      >
        {emojis.length === 0 && (
          <p className="py-6 text-center text-[12px] text-[var(--text-muted)]">…</p>
        )}
        {groups.map((g) => (
          <div key={g.group} data-emoji-group={g.group}>
            <p className="px-0.5 pb-1 pt-2 text-[10px] font-medium text-[var(--text-muted)]">{g.name}</p>
            <div className="grid grid-cols-8">
              {g.list.map((e) => (
                <button
                  key={e.hexcode ?? e.unicode}
                  type="button"
                  title={e.label}
                  aria-label={e.label}
                  onClick={() => onPick(e.unicode)}
                  className="flex h-8 w-8 items-center justify-center rounded-[7px] text-[18px] leading-none cursor-pointer transition-colors hover:bg-[var(--bg-pill)] active:scale-95"
                >
                  {e.unicode}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
