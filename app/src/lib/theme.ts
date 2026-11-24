export type ThemePalette = 'arctic' | 'sage' | 'lavender' | 'amber'

export const THEME_PALETTES: ReadonlyArray<{
  id: ThemePalette
  swatch: string
  label: { zh: string; en: string }
}> = [
  { id: 'arctic', swatch: '#2176f5', label: { zh: '冰川蓝', en: 'Arctic' } },
  { id: 'sage', swatch: '#248a66', label: { zh: '鼠尾草', en: 'Sage' } },
  { id: 'lavender', swatch: '#6352d8', label: { zh: '暮光紫', en: 'Lavender' } },
  { id: 'amber', swatch: '#bd6b1f', label: { zh: '暖琥珀', en: 'Amber' } },
]

const STORAGE_KEY = 'whale.palette'

export function isThemePalette(value: unknown): value is ThemePalette {
  return value === 'arctic' || value === 'sage' || value === 'lavender' || value === 'amber'
}

export function readThemePalette(): ThemePalette {
  if (typeof window === 'undefined') return 'arctic'
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY)
    return isThemePalette(saved) ? saved : 'arctic'
  } catch {
    return 'arctic'
  }
}

export function applyThemePalette(palette: ThemePalette) {
  if (typeof document !== 'undefined') {
    if (palette === 'arctic') delete document.documentElement.dataset.theme
    else document.documentElement.dataset.theme = palette
  }
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, palette)
    } catch {
      // Ignore storage failures in restricted contexts.
    }
  }
}
