import * as React from 'react'
import { createPortal } from 'react-dom'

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
  const [pos, setPos] = React.useState<{ left: number; top: number } | null>(null)
  const tipRef = React.useRef<HTMLDivElement>(null)
  const currentElRef = React.useRef<HTMLElement | null>(null)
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
    setPos(null)
  }, [clearTimer, restoreNativeTitle])

  React.useEffect(() => {
    const onPointerOver = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return
      const target = e.target as HTMLElement | null
      const host = target?.closest?.('[data-tooltip], [title], [data-whale-native-title]') as HTMLElement | null
      if (!host) {
        if (currentElRef.current) hideNow()
        return
      }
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
        setTip({ el: host, label: parsed.label, shortcut: parsed.shortcut, desc })
      }, warm ? WARM_DELAY_MS : SHOW_DELAY_MS)
    }

    const onPointerOut = (e: PointerEvent) => {
      const cur = currentElRef.current
      if (!cur) return
      const related = e.relatedTarget as Node | null
      if (related && cur.contains(related)) return
      hideNow()
    }

    const onDismiss = () => {
      if (currentElRef.current) hideNow()
    }

    document.addEventListener('pointerover', onPointerOver, true)
    document.addEventListener('pointerout', onPointerOut, true)
    document.addEventListener('pointerdown', onDismiss, true)
    document.addEventListener('keydown', onDismiss, true)
    window.addEventListener('scroll', onDismiss, true)
    window.addEventListener('blur', onDismiss)

    return () => {
      document.removeEventListener('pointerover', onPointerOver, true)
      document.removeEventListener('pointerout', onPointerOut, true)
      document.removeEventListener('pointerdown', onDismiss, true)
      document.removeEventListener('keydown', onDismiss, true)
      window.removeEventListener('scroll', onDismiss, true)
      window.removeEventListener('blur', onDismiss)
      hideNow()
    }
  }, [clearTimer, hideNow, restoreNativeTitle])

  React.useLayoutEffect(() => {
    if (!tip || !tipRef.current || !tip.el.isConnected) return
    const targetRect = tip.el.getBoundingClientRect()
    const tipRect = tipRef.current.getBoundingClientRect()

    // Prefer below target; flip above if bottom overflows viewport
    let top = targetRect.bottom + OFFSET_Y
    if (top + tipRect.height + VIEWPORT_MARGIN > window.innerHeight) {
      const above = targetRect.top - tipRect.height - OFFSET_Y
      if (above >= VIEWPORT_MARGIN) top = above
    }

    let left = targetRect.left + targetRect.width / 2 - tipRect.width / 2
    left = Math.max(VIEWPORT_MARGIN, Math.min(left, window.innerWidth - tipRect.width - VIEWPORT_MARGIN))

    setPos({ left: Math.round(left), top: Math.round(top) })
  }, [tip])

  if (!tip || typeof document === 'undefined') return null

  return createPortal(
    <div
      ref={tipRef}
      role="tooltip"
      style={
        pos
          ? { left: `${pos.left}px`, top: `${pos.top}px` }
          : { left: '-9999px', top: '-9999px' }
      }
      className="fixed z-[100] pointer-events-none liquid-glass-menu rounded-[9px] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] select-none animate-popover-in"
    >
      <div className="flex items-center justify-between gap-3">
        <span className="font-semibold leading-snug">{tip.label}</span>
        {tip.shortcut && (
          <span className="shrink-0 font-mono text-[11px] font-medium text-[var(--text-muted)]">
            {tip.shortcut}
          </span>
        )}
      </div>
      {tip.desc && (
        <div className="mt-0.5 max-w-[220px] text-[11.5px] leading-snug text-[var(--text-secondary)]">
          {tip.desc}
        </div>
      )}
    </div>,
    document.body,
  )
}
