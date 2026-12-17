export type CommandGroup = 'nav' | 'matters' | 'files' | 'skills' | 'actions'

export interface CommandItem {
  id: string
  group: CommandGroup
  title: string
  subtitle?: string
  shortcut?: string
  keywords?: string[]
  run: () => void
}

function scoreMatch(haystack: string, needle: string): number {
  if (!needle) return 1
  const h = haystack.toLowerCase()
  if (h === needle) return 100
  if (h.startsWith(needle)) return 80
  const idx = h.indexOf(needle)
  if (idx >= 0) return 50 - Math.min(idx, 30)
  // Token-wise match (all space-separated tokens must appear)
  const tokens = needle.split(/\s+/).filter(Boolean)
  if (tokens.length > 1 && tokens.every((tok) => h.includes(tok))) {
    return 30
  }
  return 0
}

/**
 * Pure filtering & ranking engine for the ⌘K command palette.
 * Empty query returns items in their declared group order (capped per dynamic group).
 */
export function filterCommandItems(items: CommandItem[], rawQuery: string): CommandItem[] {
  const query = rawQuery.trim().toLowerCase()
  if (!query) {
    const counts: Partial<Record<CommandGroup, number>> = {}
    return items.filter((item) => {
      const cap = item.group === 'matters' || item.group === 'files' || item.group === 'skills' ? 5 : 20
      const next = (counts[item.group] ?? 0) + 1
      counts[item.group] = next
      return next <= cap
    })
  }

  const scored: Array<{ item: CommandItem; score: number; order: number }> = []
  items.forEach((item, order) => {
    let best = scoreMatch(item.title, query)
    if (item.subtitle) {
      best = Math.max(best, Math.floor(scoreMatch(item.subtitle, query) * 0.75))
    }
    if (item.keywords) {
      for (const kw of item.keywords) {
        best = Math.max(best, Math.floor(scoreMatch(kw, query) * 0.7))
      }
    }
    if (best > 0) {
      scored.push({ item, score: best, order })
    }
  })

  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.order - b.order))
  return scored.slice(0, 32).map((entry) => entry.item)
}
