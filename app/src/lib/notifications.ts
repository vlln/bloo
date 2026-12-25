/**
 * 4-layer notification router & macOS native bridge.
 * Implements `docs/1-requirements/interface-and-experience.md#6`:
 *   - L0: silent anchor (unread blue dot only)
 *   - L2: proactive light reach (assistant reply, personal matter due, worker delivery)
 *   - L3: blocking decision / fault (pending confirmation, auth broken, disconnect)
 * Single-outlet invariant: each event interrupts at most once at any moment.
 */

export type NotificationLevel = 'L0' | 'L2' | 'L3'

export interface NotificationContext {
  level: NotificationLevel
  windowFocused: boolean
  petOnline: boolean
  dnd: boolean
  fullscreenSpace: boolean
  /** External channel that originated/delivered this event (e.g. 'feishu'). */
  sourceChannel?: string
}

export interface NotificationDecision {
  nativeBanner: boolean
  petBubble: boolean
  dockBadge: boolean
  suppressed: boolean
}

export interface LiveNotificationEvent {
  level: 'L2' | 'L3'
  title?: string
  body: string
  channel?: string
  dedupeKey: string
}

const LOCAL_CHANNELS = new Set(['', 'desktop', 'web', 'pet'])

/** Pure 4-layer routing table — zero side effects, 100% unit-testable. */
export function decideNotificationRoute(ctx: NotificationContext): NotificationDecision {
  const ch = (ctx.sourceChannel ?? '').trim().toLowerCase()
  // Cross-channel invariant: messages delivered via Feishu/external channels never buzz desktop twice.
  if (ch && !LOCAL_CHANNELS.has(ch)) {
    return { nativeBanner: false, petBubble: false, dockBadge: false, suppressed: true }
  }

  if (ctx.level === 'L0') {
    return { nativeBanner: false, petBubble: false, dockBadge: false, suppressed: false }
  }

  if (ctx.level === 'L2') {
    if (ctx.dnd || ctx.windowFocused || ctx.fullscreenSpace) {
      return { nativeBanner: false, petBubble: false, dockBadge: false, suppressed: true }
    }
    return { nativeBanner: true, petBubble: false, dockBadge: false, suppressed: false }
  }

  // L3: blocking confirmation / critical fault
  if (ctx.windowFocused) {
    return { nativeBanner: false, petBubble: false, dockBadge: false, suppressed: true }
  }
  if (ctx.dnd || ctx.fullscreenSpace) {
    return { nativeBanner: false, petBubble: false, dockBadge: true, suppressed: false }
  }
  return { nativeBanner: true, petBubble: false, dockBadge: true, suppressed: false }
}

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

const recentDedupe = new Map<string, number>()
const COALESCE_WINDOW_MS = 2000

/** Send a native macOS Notification Center alert with 2s per-key coalescing. */
export async function dispatchNativeNotification(opts: {
  title: string
  body: string
  dedupeKey: string
}): Promise<boolean> {
  const now = Date.now()
  const prev = recentDedupe.get(opts.dedupeKey)
  if (prev && now - prev < COALESCE_WINDOW_MS) return false
  recentDedupe.set(opts.dedupeKey, now)
  if (recentDedupe.size > 64) {
    for (const [k, ts] of recentDedupe) {
      if (now - ts > 60_000) recentDedupe.delete(k)
    }
  }
  if (!isTauriRuntime()) {
    const bridge = typeof window !== 'undefined'
      ? (window as unknown as { BlooAndroid?: { notify?: (title: string, body: string) => void } }).BlooAndroid
      : undefined
    if (typeof bridge?.notify === 'function') {
      try {
        bridge.notify(opts.title.slice(0, 80), opts.body.replace(/\s+/g, ' ').trim().slice(0, 180))
        return true
      } catch {
        return false
      }
    }
    return false
  }
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('send_native_notification', {
      title: opts.title.slice(0, 80),
      body: opts.body.replace(/\s+/g, ' ').trim().slice(0, 180),
    })
    return true
  } catch {
    return false
  }
}

/** Update macOS Dock icon badge count (`0` clears badge). */
export async function syncDockBadge(count: number): Promise<void> {
  if (!isTauriRuntime()) return
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('set_dock_badge', { label: count > 0 ? String(count) : null })
  } catch {
    // Non-fatal outside macOS/Tauri.
  }
}

let cachedFullscreen: { value: boolean; at: number } | null = null

/** Query whether macOS active Space is in native fullscreen (2s TTL cache). */
export async function queryFullscreenSpace(): Promise<boolean> {
  if (!isTauriRuntime()) return false
  const now = Date.now()
  if (cachedFullscreen && now - cachedFullscreen.at < 2000) {
    return cachedFullscreen.value
  }
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    const value = Boolean(await invoke<boolean>('is_fullscreen_space'))
    cachedFullscreen = { value, at: now }
    return value
  } catch {
    return false
  }
}

export interface RemindableMatter {
  id: string
  title: string
  status?: string
  when?: string | null
  routine_key?: string | null
  deleted_at?: string | null
}

/**
 * Pure matcher for personal matters with an explicit local reminder time (`YYYY-MM-DD HH:MM`).
 * Skips closed/deleted matters and matters bound to an Agent routine (to avoid double-ringing).
 */
export function findDuePersonalMatters(
  matters: RemindableMatter[],
  nowMs: number,
  firedKeys: Set<string>,
): Array<{ matter: RemindableMatter; fireKey: string }> {
  const due: Array<{ matter: RemindableMatter; fireKey: string }> = []
  for (const m of matters) {
    if (m.deleted_at) continue
    if (m.status && m.status !== 'open' && m.status !== 'active') continue
    if (m.routine_key) continue
    const raw = (m.when ?? '').trim()
    const fullMatch = /^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})$/.exec(raw)
    const timeOnlyMatch = !fullMatch ? /^(\d{2}):(\d{2})$/.exec(raw) : null
    if (!fullMatch && !timeOnlyMatch) continue
    const nowDate = new Date(nowMs)
    const ts = fullMatch
      ? new Date(
          Number(fullMatch[1]),
          Number(fullMatch[2]) - 1,
          Number(fullMatch[3]),
          Number(fullMatch[4]),
          Number(fullMatch[5]),
          0,
          0,
        ).getTime()
      : new Date(
          nowDate.getFullYear(),
          nowDate.getMonth(),
          nowDate.getDate(),
          Number(timeOnlyMatch![1]),
          Number(timeOnlyMatch![2]),
          0,
          0,
        ).getTime()
    if (!Number.isFinite(ts)) continue
    const delta = nowMs - ts
    if (delta >= -30_000 && delta <= 60_000) {
      const dayKey = fullMatch
        ? raw
        : `${nowDate.getFullYear()}-${String(nowDate.getMonth() + 1).padStart(2, '0')}-${String(nowDate.getDate()).padStart(2, '0')} ${raw}`
      const fireKey = `${m.id}@${dayKey}`
      if (!firedKeys.has(fireKey)) {
        due.push({ matter: m, fireKey })
      }
    }
  }
  return due
}
