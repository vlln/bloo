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

const GROUP_NAMES_ZH: Record<number, string> = {
  0: '笑脸与情感', 1: '人物与身体', 3: '动物与自然', 4: '食物与饮料',
  5: '旅行与地点', 6: '活动', 7: '物品', 8: '符号', 9: '旗帜',
}
const GROUP_NAMES_EN: Record<number, string> = {
  0: 'Smileys & emotion', 1: 'People & body', 3: 'Animals & nature', 4: 'Food & drink',
  5: 'Travel & places', 6: 'Activities', 7: 'Objects', 8: 'Symbols', 9: 'Flags',
}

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
}: {
  locale: string
  onPick: (emoji: string) => void
  className?: string
}) {
  const zh = locale === 'zh'
  const [emojis, setEmojis] = React.useState<EmojiEntry[]>([])
  const [query, setQuery] = React.useState('')
  React.useEffect(() => {
    let cancelled = false
    void loadEmojis(locale).then((list) => { if (!cancelled) setEmojis(list) })
    return () => { cancelled = true }
  }, [locale])

  const groups = React.useMemo(() => {
    const q = query.trim().toLowerCase()
    const filtered = q
      ? emojis.filter((e) => e.label.toLowerCase().includes(q) || e.tags?.some((t) => t.toLowerCase().includes(q)))
      : emojis
    const byGroup = new Map<number, EmojiEntry[]>()
    for (const e of filtered) {
      if (!byGroup.has(e.group)) byGroup.set(e.group, [])
      byGroup.get(e.group)!.push(e)
    }
    return [...byGroup.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([group, list]) => ({
        group,
        name: (zh ? GROUP_NAMES_ZH : GROUP_NAMES_EN)[group] ?? '',
        list: [...list].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
      }))
  }, [emojis, query, zh])

  return (
    <div
      className={cn(
        'flex h-[300px] w-[284px] flex-col overflow-hidden rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] shadow-[var(--shadow-panel)]',
        className,
      )}
    >
      <div className="border-b border-[var(--border-hairline)] px-2 py-1.5">
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={zh ? '搜索表情' : 'Search emoji'}
          aria-label={zh ? '搜索表情' : 'Search emoji'}
          className="w-full rounded-[7px] bg-[var(--bg-pill)] px-2 py-1 text-[12px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
        />
      </div>
      <div className="scroll-hover flex-1 overflow-y-auto px-2 py-1.5">
        {emojis.length === 0 && (
          <p className="py-6 text-center text-[12px] text-[var(--text-muted)]">…</p>
        )}
        {groups.map((g) => (
          <div key={g.group}>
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
        {emojis.length > 0 && groups.length === 0 && (
          <p className="py-6 text-center text-[12px] text-[var(--text-muted)]">{zh ? '无匹配' : 'No matches'}</p>
        )}
      </div>
    </div>
  )
}
