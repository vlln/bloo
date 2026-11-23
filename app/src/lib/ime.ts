import * as React from 'react'

/** The Enter that confirms an IME word lands right after compositionend; this window absorbs it. */
export const IME_ENTER_GRACE_MS = 80

type KeyLike = Pick<KeyboardEvent, 'isComposing' | 'keyCode'>

export interface ImeGuard {
  /** True while a composition session is open (compositionstart seen, no end yet). */
  readonly composing: boolean
  onCompositionStart: () => void
  onCompositionEnd: () => void
  /**
   * Is this keydown an IME pick rather than a submit? Composition in progress,
   * the phantom 229, or an Enter inside the post-composition grace window.
   */
  guard: (event: KeyLike) => boolean
  /** Shorthand for `event.key === 'Enter' && guard(event)`. */
  isImeEnter: (event: KeyLike & { key: string }) => boolean
}

/** A self-contained IME state machine; the hook below is just `useMemo` around it. */
export function createImeGuard(now: () => number = Date.now): ImeGuard {
  let composing = false
  let lastCompositionEnd = 0
  const guard = (event: KeyLike) =>
    event.isComposing === true || event.keyCode === 229 || (now() - lastCompositionEnd) < IME_ENTER_GRACE_MS
  return {
    get composing() {
      return composing
    },
    onCompositionStart() {
      composing = true
    },
    onCompositionEnd() {
      composing = false
      lastCompositionEnd = now()
    },
    guard,
    isImeEnter: (event) => event.key === 'Enter' && guard(event),
  }
}

/**
 * One guard per input: wire `onCompositionStart`/`onCompositionEnd` onto the element and call
 * `guard(e.nativeEvent)` (or `isImeEnter`) at the top of its keydown handler before any submit.
 */
export function useImeGuard(): ImeGuard {
  return React.useMemo(() => createImeGuard(), [])
}
