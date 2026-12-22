import * as React from 'react'
import { Popover } from '@base-ui/react/popover'

export interface ParsedTooltip {
  label: string
  shortcut?: string
}

const PAREN_SHORTCUT_RE = /^(.*?)\s*\(([⌘⇧⌥⌃⏎↵⎋⌫⇥A-Za-z0-9,+\-/.[\];'\\=` ]{1,16})\)$/
const TRAILING_MAC_SHORTCUT_RE = /^(.*?)\s+([⌘⇧⌥⌃]+[A-Za-z0-9,./[\];'\\=`⏎↵⎋⌫⇥]?)$/

/** Parse `Label (⌘1)` or `Move ⇧⌘M` into structured `{ label, shortcut }` for Things-style two-column tooltips. */
export function parseTooltipText(raw: string): ParsedTooltip {
  const s = raw.trim()
  if (!s) return { label: '' }
  const paren = s.match(PAREN_SHORTCUT_RE)
  if (paren && paren[1].trim() && /[⌘⇧⌥⌃⏎↵⎋⌫⇥]/.test(paren[2])) {
    return { label: paren[1].trim(), shortcut: paren[2].trim() }
  }
  const trailing = s.match(TRAILING_MAC_SHORTCUT_RE)
  if (trailing && trailing[1].trim()) {
    return { label: trailing[1].trim(), shortcut: trailing[2].trim() }
  }
  return { label: s }
}

interface ActiveTip {
  el: HTMLElement
  label: string
  shortcut?: string
  desc?: string
}

const SHOW_DELAY_MS = 380
const WARM_DELAY_MS = 80
const WARM_WINDOW_MS = 280
const VIEWPORT_MARGIN = 8
const OFFSET_Y = 8

/**
 * Global Liquid Glass TooltipHost (mounted once at App root).
 * Intercepts all native `title` and `data-tooltip` attributes so every button across the app
 * automatically renders with our unified `.liquid-glass` material and Things-style shortcut layout.
 */
export function TooltipHost() {
  const [tip, setTip] = React.useState<ActiveTip | null>(null)
  const currentElRef = React.useRef<HTMLElement | null>(null)
  const suppressedElRef = React.useRef<HTMLElement | null>(null)
  const timerRef = React.useRef<number | null>(null)
  const lastHiddenAtRef = React.useRef(0)

  const clearTimer = React.useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const restoreNativeTitle = React.useCallback((el: HTMLElement | null) => {
    if (!el) return
    const saved = el.dataset.whaleNativeTitle
    if (saved !== undefined) {
      el.setAttribute('title', saved)
      delete el.dataset.whaleNativeTitle
    }
  }, [])

  const hideNow = React.useCallback(() => {
    clearTimer()
    if (currentElRef.current) {
      restoreNativeTitle(currentElRef.current)
      currentElRef.current = null
    }
    setTip((prev) => {
      if (prev) lastHiddenAtRef.current = Date.now()
      return null
    })
  }, [clearTimer, restoreNativeTitle])

  React.useEffect(() => {
    const onPointerOver = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return
      const target = e.target as HTMLElement | null
      const host = target?.closest?.('[data-tooltip], [title], [data-whale-native-title]') as HTMLElement | null
      if (!host) {
        suppressedElRef.current = null
        if (currentElRef.current) hideNow()
        return
      }
      if (host === suppressedElRef.current) return
      suppressedElRef.current = null
      if (host === currentElRef.current) return

      // Restore previous element before switching
      if (currentElRef.current) {
        restoreNativeTitle(currentElRef.current)
      }
      clearTimer()

      // Stash native `title` so WKWebView never renders the ugly OS tooltip
      const rawTitle = host.getAttribute('data-tooltip')
        ?? host.getAttribute('title')
        ?? host.dataset.whaleNativeTitle
        ?? ''
      if (host.hasAttribute('title')) {
        host.dataset.whaleNativeTitle = host.getAttribute('title') || ''
        host.removeAttribute('title')
      }

      const parsed = parseTooltipText(rawTitle)
      const explicitShortcut = host.getAttribute('data-tooltip-shortcut')?.trim() || undefined
      const shortcut = explicitShortcut ?? parsed.shortcut
      const desc = host.getAttribute('data-tooltip-desc')?.trim() || undefined
      if (!parsed.label && !desc) {
        currentElRef.current = null
        setTip(null)
        return
      }

      currentElRef.current = host
      const warm = Date.now() - lastHiddenAtRef.current < WARM_WINDOW_MS
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null
        if (currentElRef.current !== host || !host.isConnected) return
        setTip({ el: host, label: parsed.label, shortcut, desc })
      }, warm ? WARM_DELAY_MS : SHOW_DELAY_MS)
    }

    const onPointerOut = (e: PointerEvent) => {
      const related = e.relatedTarget as Node | null
      if (suppressedElRef.current && (!related || !suppressedElRef.current.contains(related))) {
        suppressedElRef.current = null
      }
      const cur = currentElRef.current
      if (!cur) return
      if (related && cur.contains(related)) return
      hideNow()
    }

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null
      const host = target?.closest?.('[data-tooltip], [title], [data-whale-native-title]') as HTMLElement | null
      if (host) suppressedElRef.current = host
      if (currentElRef.current) hideNow()
    }

    const onDismiss = () => {
      if (currentElRef.current) hideNow()
    }

    document.addEventListener('pointerover', onPointerOver, true)
    document.addEventListener('pointerout', onPointerOut, true)
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onDismiss, true)
    window.addEventListener('scroll', onDismiss, true)
    window.addEventListener('blur', onDismiss)

    return () => {
      document.removeEventListener('pointerover', onPointerOver, true)
      document.removeEventListener('pointerout', onPointerOut, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onDismiss, true)
      window.removeEventListener('scroll', onDismiss, true)
      window.removeEventListener('blur', onDismiss)
      hideNow()
    }
  }, [clearTimer, hideNow, restoreNativeTitle])

  if (!tip || !tip.el.isConnected || typeof document === 'undefined') return null
  const multiline = Boolean(tip.desc) || tip.label.length > 28

  return (
    <Popover.Root open modal={false}>
      <Popover.Portal>
        <Popover.Positioner
          anchor={tip.el}
          positionMethod="fixed"
          side="bottom"
          align="center"
          sideOffset={OFFSET_Y}
          collisionPadding={VIEWPORT_MARGIN}
          collisionAvoidance={{ side: 'flip', align: 'shift', fallbackAxisSide: 'none' }}
          className="z-[100] pointer-events-none"
        >
          <Popover.Popup
            role="tooltip"
            className={`pointer-events-none liquid-glass-menu max-w-[260px] text-[11.5px] text-[var(--text-primary)] select-none animate-popover-in outline-none ${
              multiline ? 'rounded-[12px] px-3 py-1.5' : 'rounded-full px-3 py-1'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <span className="min-w-0 font-medium leading-snug break-words line-clamp-3">{tip.label}</span>
              {tip.shortcut && (
                <span className="shrink-0 font-mono text-[10.5px] font-medium text-[var(--text-muted)]">
                  {tip.shortcut}
                </span>
              )}
            </div>
            {tip.desc && (
              <div className="mt-0.5 text-[11px] leading-snug text-[var(--text-secondary)] break-words line-clamp-3">
                {tip.desc}
              </div>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
