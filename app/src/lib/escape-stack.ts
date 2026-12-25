import * as React from 'react'

type EscapeEntry = {
  id: number
  onEscape: () => void
}

let nextId = 1
const stack: EscapeEntry[] = []
let listenerAttached = false

function handleWindowKeyDown(e: KeyboardEvent) {
  if (e.key !== 'Escape' || e.defaultPrevented || stack.length === 0) return
  const top = stack[stack.length - 1]
  e.preventDefault()
  e.stopPropagation()
  top.onEscape()
}

function ensureListener() {
  if (listenerAttached || typeof window === 'undefined') return
  window.addEventListener('keydown', handleWindowKeyDown)
  listenerAttached = true
}

function cleanupListener() {
  if (!listenerAttached || stack.length > 0 || typeof window === 'undefined') return
  window.removeEventListener('keydown', handleWindowKeyDown)
  listenerAttached = false
}

/**
 * Push a LIFO Escape handler onto the global modal/drawer stack.
 * Returns a disposer that removes this exact entry regardless of stack order.
 */
export function pushEscapeLayer(onEscape: () => void): () => void {
  ensureListener()
  const id = nextId++
  stack.push({ id, onEscape })
  return () => {
    const idx = stack.findIndex((item) => item.id === id)
    if (idx >= 0) stack.splice(idx, 1)
    cleanupListener()
  }
}

/**
 * React hook registering a LIFO Escape layer while `active` is true.
 * Pressing Escape always dismisses only the top-most active layer (modal > lightbox > drawer).
 */
export function useEscapeLayer(active: boolean, onEscape: () => void) {
  const fnRef = React.useRef(onEscape)
  fnRef.current = onEscape
  React.useEffect(() => {
    if (!active) return
    return pushEscapeLayer(() => fnRef.current())
  }, [active])
}

/** Pure test/bridge helper: dispatch Escape/Back against the top-most layer. */
export function dispatchTopEscapeForTest(): boolean {
  if (stack.length === 0) return false
  stack[stack.length - 1].onEscape()
  return true
}

if (typeof window !== 'undefined') {
  ;(window as unknown as { __blooAndroidBack?: () => boolean }).__blooAndroidBack = dispatchTopEscapeForTest
}
