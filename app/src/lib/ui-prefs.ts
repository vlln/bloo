/**
 * Unified localStorage persistence for desktop UI preferences (single source of truth).
 * Window bounds, pet visibility/position, and DND live in Tauri `<WHALE_ROOT>/app-state.json`.
 */

const PREFS_KEY = 'whale.ui.prefs.v1'

export interface UiPrefs {
  colorMode: 'light' | 'dark' | 'system'
  inspectorOpen: boolean
  inspectorWidth: number
}

const DEFAULTS: UiPrefs = {
  colorMode: 'system',
  inspectorOpen: false,
  inspectorWidth: 340,
}

export function readUiPrefs(): UiPrefs {
  if (typeof window === 'undefined') return { ...DEFAULTS }
  try {
    const raw = window.localStorage.getItem(PREFS_KEY)
    const parsed = raw ? JSON.parse(raw) : {}
    // Smooth migration from legacy `whale.theme` key if unified prefs don't have colorMode yet.
    const legacyTheme = window.localStorage.getItem('whale.theme')
    const rawMode = parsed?.colorMode ?? legacyTheme
    const colorMode: UiPrefs['colorMode'] = rawMode === 'light' || rawMode === 'dark' || rawMode === 'system'
      ? rawMode
      : DEFAULTS.colorMode
    const inspectorOpen = typeof parsed?.inspectorOpen === 'boolean'
      ? parsed.inspectorOpen
      : DEFAULTS.inspectorOpen
    const rawW = Number(parsed?.inspectorWidth)
    const inspectorWidth = Number.isFinite(rawW) && rawW >= 280 && rawW <= 440
      ? Math.round(rawW)
      : DEFAULTS.inspectorWidth
    return { colorMode, inspectorOpen, inspectorWidth }
  } catch {
    return { ...DEFAULTS }
  }
}

export function writeUiPrefs(patch: Partial<UiPrefs>): UiPrefs {
  const next = { ...readUiPrefs(), ...patch }
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify(next))
      if (patch.colorMode) window.localStorage.setItem('whale.theme', patch.colorMode)
    } catch {
      // Ignore storage quota errors.
    }
  }
  return next
}
