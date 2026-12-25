export type LightTheme = 'paper' | 'ivory' | 'mist' | 'sage'
export type DarkTheme = 'midnight' | 'graphite' | 'espresso' | 'pine'

export interface ThemeOption<T extends string> {
  id: T
  bg: string
  accent: string
  label: { zh: string; en: string }
}

export const LIGHT_THEMES: ReadonlyArray<ThemeOption<LightTheme>> = [
  { id: 'paper', bg: '#f6f7f9', accent: '#3676d6', label: { zh: '蓝莓白', en: 'Paper' } },
  { id: 'ivory', bg: '#f7f4ee', accent: '#b86b35', label: { zh: '暖纸', en: 'Ivory' } },
  { id: 'mist', bg: '#f5f4fa', accent: '#7c63b8', label: { zh: '晨雾', en: 'Mist' } },
  { id: 'sage', bg: '#f1f5f2', accent: '#3d8361', label: { zh: '林间', en: 'Sage' } },
]

export const DARK_THEMES: ReadonlyArray<ThemeOption<DarkTheme>> = [
  { id: 'midnight', bg: '#1e1e1e', accent: '#589cf7', label: { zh: '石墨', en: 'Graphite' } },
  { id: 'graphite', bg: '#1c1f26', accent: '#8e88f5', label: { zh: '深空', en: 'Indigo' } },
  { id: 'espresso', bg: '#201d1b', accent: '#e09b52', label: { zh: '暖炭', en: 'Espresso' } },
  { id: 'pine', bg: '#1c2322', accent: '#52b8a8', label: { zh: '松影', en: 'Pine' } },
]

const LIGHT_KEY = 'whale.theme.light'
const DARK_KEY = 'whale.theme.dark'

export function isLightTheme(value: unknown): value is LightTheme {
  return value === 'paper' || value === 'ivory' || value === 'mist' || value === 'sage'
}

export function isDarkTheme(value: unknown): value is DarkTheme {
  return value === 'midnight' || value === 'graphite' || value === 'espresso' || value === 'pine'
}

export function readLightTheme(): LightTheme {
  if (typeof window === 'undefined') return 'paper'
  try {
    const saved = window.localStorage.getItem(LIGHT_KEY)
    return isLightTheme(saved) ? saved : 'paper'
  } catch {
    return 'paper'
  }
}

export function readDarkTheme(): DarkTheme {
  if (typeof window === 'undefined') return 'midnight'
  try {
    const saved = window.localStorage.getItem(DARK_KEY)
    return isDarkTheme(saved) ? saved : 'midnight'
  } catch {
    return 'midnight'
  }
}

export function writeLightTheme(theme: LightTheme) {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(LIGHT_KEY, theme)
  } catch {
    // Ignore storage failures in restricted contexts.
  }
}

export function writeDarkTheme(theme: DarkTheme) {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(DARK_KEY, theme)
  } catch {
    // Ignore storage failures in restricted contexts.
  }
}

export function applyThemeSelection(isDark: boolean, lightTheme: LightTheme, darkTheme: DarkTheme) {
  if (typeof document === 'undefined') return
  const active = isDark ? darkTheme : lightTheme
  if (active === 'paper' || active === 'midnight') {
    delete document.documentElement.dataset.theme
  } else {
    document.documentElement.dataset.theme = active
  }
  if (typeof window !== 'undefined') {
    ;(window as unknown as { BlooAndroid?: { setLightStatusBars?: (light: boolean) => void } })
      .BlooAndroid?.setLightStatusBars?.(!isDark)
  }
}
