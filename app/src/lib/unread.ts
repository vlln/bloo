/**
 * Pure unread-seen / unread-clear predicates shared by Chat MessageStream and App.
 *
 * Invariant: because <MessageStream> stays mounted under `hidden` when the user
 * switches to another L1 view, `atBottom` remains true in the background. Marking
 * unread messages as seen MUST require the chat surface to be visible AND the
 * window to be focused; otherwise the parent's away-cleanup clears the L1 unread
 * blue dot within 1s while the user is still on another tab.
 */

export interface UnreadSeenInput {
  hasUnread: boolean
  surfaceVisible: boolean
  atBottom: boolean
  documentHidden: boolean
  windowFocused: boolean
}

export function canMarkUnreadSeen(input: UnreadSeenInput): boolean {
  return (
    input.hasUnread &&
    input.surfaceVisible &&
    input.atBottom &&
    !input.documentHidden &&
    input.windowFocused
  )
}

export interface UnreadClearInput {
  hasUnread: boolean
  unreadSeen: boolean
  inChatView: boolean
  documentHidden: boolean
  windowFocused: boolean
}

export function shouldClearUnread(input: UnreadClearInput): boolean {
  if (!input.hasUnread || !input.unreadSeen) return false
  return !input.inChatView || input.documentHidden || !input.windowFocused
}
