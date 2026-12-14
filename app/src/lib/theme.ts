export type LightTheme = 'paper' | 'solarized-light' | 'rose-pine-dawn' | 'everforest-light'
export type DarkTheme = 'midnight' | 'catppuccin-mocha' | 'tokyo-night' | 'nord'

export interface ThemeOption<T extends string> {
  id: T
  bg: string
  accent: string
  label: { zh: string; en: string }
}

export const LIGHT_THEMES: ReadonlyArray<ThemeOption<LightTheme>> = [
  { id: 'paper', bg: '#ffffff', accent: '#2176f5', label: { zh: '蓝莓白', en: 'Bloo Paper' } },
  { id: 'solarized-light', bg: '#fdf6e3', accent: '#268bd2', label: { zh: 'Solarized 暖纸', en: 'Solarized Light' } },
  { id: 'rose-pine-dawn', bg: '#faf4ed', accent: '#907aa9', label: { zh: 'Rosé Pine 晨雾', en: 'Rosé Pine Dawn' } },
  { id: 'everforest-light', bg: '#f4f0d9', accent: '#6f8f45', label: { zh: 'Everforest 林间', en: 'Everforest Light' } },
]

export const DARK_THEMES: ReadonlyArray<ThemeOption<DarkTheme>> = [
  { id: 'midnight', bg: '#1e2127', accent: '#629cf0', label: { zh: '深海蓝', en: 'Bloo Night' } },
  { id: 'catppuccin-mocha', bg: '#1e1e2e', accent: '#b4befe', label: { zh: 'Catppuccin 摩卡', en: 'Catppuccin Mocha' } },
  { id: 'tokyo-night', bg: '#1a1b26', accent: '#7aa2f7', label: { zh: 'Tokyo Night', en: 'Tokyo Night' } },
  { id: 'nord', bg: '#2e3440', accent: '#88c0d0', label: { zh: 'Nord 冰川', en: 'Nord' } },
]

const LIGHT_KEY = 'whale.theme.light'
const DARK_KEY = 'whale.theme.dark'

export function isLightTheme(value: unknown): value is LightTheme {
  return value === 'paper' || value === 'solarized-light' || value === 'rose-pine-dawn' || value === 'everforest-light'
}

export function isDarkTheme(value: unknown): value is DarkTheme {
  return value === 'midnight' || value === 'catppuccin-mocha' || value === 'tokyo-night' || value === 'nord'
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
}
