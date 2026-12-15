import test from 'node:test'
import assert from 'node:assert/strict'
import { canMarkUnreadSeen, shouldClearUnread } from './src/lib/unread.ts'

test('unread blue dot stays on when message arrives while user is on another L1 tab (chat hidden, atBottom=true)', () => {
  // User left chat at the bottom and is currently viewing Feed/Settings.
  const seen = canMarkUnreadSeen({
    hasUnread: true,
    surfaceVisible: false,
    atBottom: true,
    documentHidden: false,
    windowFocused: true,
  })
  assert.equal(seen, false, 'hidden MessageStream must not mark unread as seen')

  const cleared = shouldClearUnread({
    hasUnread: true,
    unreadSeen: seen,
    inChatView: false,
    documentHidden: false,
    windowFocused: true,
  })
  assert.equal(cleared, false, 'away-cleanup must not clear unread dot before user visits chat')
})

test('unread stays on while window is blurred or hidden even if chat is active at bottom', () => {
  assert.equal(
    canMarkUnreadSeen({
      hasUnread: true,
      surfaceVisible: true,
      atBottom: true,
      documentHidden: false,
      windowFocused: false,
    }),
    false,
  )
  assert.equal(
    canMarkUnreadSeen({
      hasUnread: true,
      surfaceVisible: true,
      atBottom: true,
      documentHidden: true,
      windowFocused: true,
    }),
    false,
  )
})

test('unread is marked seen once user returns to focused chat at bottom, then clears upon leaving', () => {
  const seenOnReturn = canMarkUnreadSeen({
    hasUnread: true,
    surfaceVisible: true,
    atBottom: true,
    documentHidden: false,
    windowFocused: true,
  })
  assert.equal(seenOnReturn, true)

  // While still reading in focused chat, divider stays visible.
  assert.equal(
    shouldClearUnread({
      hasUnread: true,
      unreadSeen: true,
      inChatView: true,
      documentHidden: false,
      windowFocused: true,
    }),
    false,
  )

  // Switching away after reading clears unread immediately.
  assert.equal(
    shouldClearUnread({
      hasUnread: true,
      unreadSeen: true,
      inChatView: false,
      documentHidden: false,
      windowFocused: true,
    }),
    true,
  )
})
