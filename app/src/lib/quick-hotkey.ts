function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

export const MOD_CMD = 1 << 0
export const MOD_SHIFT = 1 << 1
export const MOD_ALT = 1 << 2
export const MOD_CTRL = 1 << 3

export interface QuickHotkeyConfig {
  enabled: boolean
  keyCode: number
  modifiers: number
  label: string
}

export const DEFAULT_QUICK_HOTKEY: QuickHotkeyConfig = {
  enabled: true,
  keyCode: 49, // kVK_Space
  modifiers: MOD_ALT,
  label: '⌥Space',
}

/** Map standard KeyboardEvent.code values to macOS Carbon virtual key codes (HIToolbox/Events.h). */
const CODE_TO_MAC_VK: Record<string, { vk: number; label: string }> = {
  KeyA: { vk: 0x00, label: 'A' },
  KeyS: { vk: 0x01, label: 'S' },
  KeyD: { vk: 0x02, label: 'D' },
  KeyF: { vk: 0x03, label: 'F' },
  KeyH: { vk: 0x04, label: 'H' },
  KeyG: { vk: 0x05, label: 'G' },
  KeyZ: { vk: 0x06, label: 'Z' },
  KeyX: { vk: 0x07, label: 'X' },
  KeyC: { vk: 0x08, label: 'C' },
  KeyV: { vk: 0x09, label: 'V' },
  KeyB: { vk: 0x0b, label: 'B' },
  KeyQ: { vk: 0x0c, label: 'Q' },
  KeyW: { vk: 0x0d, label: 'W' },
  KeyE: { vk: 0x0e, label: 'E' },
  KeyR: { vk: 0x0f, label: 'R' },
  KeyY: { vk: 0x10, label: 'Y' },
  KeyT: { vk: 0x11, label: 'T' },
  Digit1: { vk: 0x12, label: '1' },
  Digit2: { vk: 0x13, label: '2' },
  Digit3: { vk: 0x14, label: '3' },
  Digit4: { vk: 0x15, label: '4' },
  Digit6: { vk: 0x16, label: '6' },
  Digit5: { vk: 0x17, label: '5' },
  Equal: { vk: 0x18, label: '=' },
  Digit9: { vk: 0x19, label: '9' },
  Digit7: { vk: 0x1a, label: '7' },
  Minus: { vk: 0x1b, label: '-' },
  Digit8: { vk: 0x1c, label: '8' },
  Digit0: { vk: 0x1d, label: '0' },
  BracketRight: { vk: 0x1e, label: ']' },
  KeyO: { vk: 0x1f, label: 'O' },
  KeyU: { vk: 0x20, label: 'U' },
  BracketLeft: { vk: 0x21, label: '[' },
  KeyI: { vk: 0x22, label: 'I' },
  KeyP: { vk: 0x23, label: 'P' },
  KeyL: { vk: 0x25, label: 'L' },
  KeyJ: { vk: 0x26, label: 'J' },
  Quote: { vk: 0x27, label: "'" },
  KeyK: { vk: 0x28, label: 'K' },
  Semicolon: { vk: 0x29, label: ';' },
  Backslash: { vk: 0x2a, label: '\\' },
  Comma: { vk: 0x2b, label: ',' },
  Slash: { vk: 0x2c, label: '/' },
  KeyN: { vk: 0x2d, label: 'N' },
  KeyM: { vk: 0x2e, label: 'M' },
  Period: { vk: 0x2f, label: '.' },
  Tab: { vk: 0x30, label: 'Tab' },
  Space: { vk: 0x31, label: 'Space' },
  Backquote: { vk: 0x32, label: '`' },
  F1: { vk: 0x7a, label: 'F1' },
  F2: { vk: 0x78, label: 'F2' },
  F3: { vk: 0x63, label: 'F3' },
  F4: { vk: 0x76, label: 'F4' },
  F5: { vk: 0x60, label: 'F5' },
  F6: { vk: 0x61, label: 'F6' },
  F7: { vk: 0x62, label: 'F7' },
  F8: { vk: 0x64, label: 'F8' },
  F9: { vk: 0x65, label: 'F9' },
  F10: { vk: 0x6d, label: 'F10' },
  F11: { vk: 0x67, label: 'F11' },
  F12: { vk: 0x6f, label: 'F12' },
}

export interface KeyEventLike {
  code: string
  metaKey: boolean
  shiftKey: boolean
  altKey: boolean
  ctrlKey: boolean
}

/**
 * Convert a keyboard event into a macOS Carbon hotkey spec.
 * Returns null if the key is a bare modifier, unsupported key, or lacks a modifier.
 */
export function keyboardEventToHotkey(
  e: KeyEventLike,
  enabled = true,
): QuickHotkeyConfig | null {
  const mapped = CODE_TO_MAC_VK[e.code]
  if (!mapped) return null
  let modifiers = 0
  let prefix = ''
  if (e.ctrlKey) {
    modifiers |= MOD_CTRL
    prefix += '⌃'
  }
  if (e.altKey) {
    modifiers |= MOD_ALT
    prefix += '⌥'
  }
  if (e.shiftKey) {
    modifiers |= MOD_SHIFT
    prefix += '⇧'
  }
  if (e.metaKey) {
    modifiers |= MOD_CMD
    prefix += '⌘'
  }
  if (modifiers === 0) return null
  return {
    enabled,
    keyCode: mapped.vk,
    modifiers,
    label: `${prefix}${mapped.label}`,
  }
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<T>(cmd, args)
}

export async function getQuickHotkey(): Promise<QuickHotkeyConfig> {
  if (!isTauriRuntime()) return DEFAULT_QUICK_HOTKEY
  try {
    return await tauriInvoke<QuickHotkeyConfig>('get_quick_hotkey')
  } catch {
    return DEFAULT_QUICK_HOTKEY
  }
}

export async function setQuickHotkey(config: QuickHotkeyConfig): Promise<QuickHotkeyConfig> {
  if (!isTauriRuntime()) return config
  return tauriInvoke<QuickHotkeyConfig>('set_quick_hotkey', { config })
}

export async function hideQuickWindow(restoreFocus = true): Promise<void> {
  if (!isTauriRuntime()) return
  await tauriInvoke<void>('hide_quick_window', { restoreFocus }).catch(() => {})
}

export async function resizeQuickWindow(height: number, radius?: number): Promise<void> {
  if (!isTauriRuntime()) return
  await tauriInvoke<void>('resize_quick_window', { height, radius }).catch(() => {})
}

export async function setQuickBlurHideSuppressed(suppressed: boolean): Promise<void> {
  if (!isTauriRuntime()) return
  await tauriInvoke<void>('set_quick_blur_hide_suppressed', { suppressed }).catch(() => {})
}

export type GlassTier = 'native-liquid' | 'native-vibrancy' | 'css'

export async function getGlassTier(): Promise<GlassTier> {
  if (!isTauriRuntime()) return 'css'
  try {
    return await tauriInvoke<GlassTier>('get_glass_tier')
  } catch {
    return 'css'
  }
}

export async function focusMainWindowFromQuick(): Promise<void> {
  if (!isTauriRuntime()) return
  await tauriInvoke<void>('hide_quick_window', { restoreFocus: false }).catch(() => {})
  await tauriInvoke<void>('focus_main_window').catch(() => {})
}
