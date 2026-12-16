import assert from 'node:assert/strict'
import test from 'node:test'
import {
  decideNotificationRoute,
  findDuePersonalMatters,
} from './src/lib/notifications.ts'

test('4-layer notification router enforces single-outlet, silence, and cross-channel invariants', () => {
  // L0: silent anchor only
  assert.deepEqual(
    decideNotificationRoute({ level: 'L0', windowFocused: false, petOnline: false, dnd: false, fullscreenSpace: false }),
    { nativeBanner: false, petBubble: false, dockBadge: false, suppressed: false },
  )

  // Cross-channel (Feishu): desktop never double-notifies
  assert.deepEqual(
    decideNotificationRoute({ level: 'L2', windowFocused: false, petOnline: false, dnd: false, fullscreenSpace: false, sourceChannel: 'feishu' }),
    { nativeBanner: false, petBubble: false, dockBadge: false, suppressed: true },
  )

  // L2 foreground: suppressed (in-app blue dot / direct stream handles it)
  assert.deepEqual(
    decideNotificationRoute({ level: 'L2', windowFocused: true, petOnline: false, dnd: false, fullscreenSpace: false }),
    { nativeBanner: false, petBubble: false, dockBadge: false, suppressed: true },
  )

  // L2 background + pet online -> still sends native macOS banner so ordinary channel_send reminders are never dropped
  assert.deepEqual(
    decideNotificationRoute({ level: 'L2', windowFocused: false, petOnline: true, dnd: false, fullscreenSpace: false }),
    { nativeBanner: true, petBubble: false, dockBadge: false, suppressed: false },
  )

  // L2 background + no pet -> native macOS banner
  assert.deepEqual(
    decideNotificationRoute({ level: 'L2', windowFocused: false, petOnline: false, dnd: false, fullscreenSpace: false }),
    { nativeBanner: true, petBubble: false, dockBadge: false, suppressed: false },
  )

  // L2 background + fullscreen Space -> silent
  assert.deepEqual(
    decideNotificationRoute({ level: 'L2', windowFocused: false, petOnline: true, dnd: false, fullscreenSpace: true }),
    { nativeBanner: false, petBubble: false, dockBadge: false, suppressed: true },
  )

  // L2 background + DND -> silent
  assert.deepEqual(
    decideNotificationRoute({ level: 'L2', windowFocused: false, petOnline: false, dnd: true, fullscreenSpace: false }),
    { nativeBanner: false, petBubble: false, dockBadge: false, suppressed: true },
  )

  // L3 blocking confirmation in background -> native banner + Dock badge
  assert.deepEqual(
    decideNotificationRoute({ level: 'L3', windowFocused: false, petOnline: true, dnd: false, fullscreenSpace: false }),
    { nativeBanner: true, petBubble: false, dockBadge: true, suppressed: false },
  )

  // L3 blocking confirmation in DND or fullscreen -> Dock badge only, no banner
  assert.deepEqual(
    decideNotificationRoute({ level: 'L3', windowFocused: false, petOnline: false, dnd: true, fullscreenSpace: false }),
    { nativeBanner: false, petBubble: false, dockBadge: true, suppressed: false },
  )
  assert.deepEqual(
    decideNotificationRoute({ level: 'L3', windowFocused: false, petOnline: false, dnd: false, fullscreenSpace: true }),
    { nativeBanner: false, petBubble: false, dockBadge: true, suppressed: false },
  )
})

test('findDuePersonalMatters triggers only for open untimed-free personal matters and skips Agent routines', () => {
  const now = new Date(2026, 11, 16, 10, 0, 15).getTime()
  const fired = new Set(['m_already@2026-12-16 10:00'])
  const hits = findDuePersonalMatters(
    [
      { id: 'm_due', title: '开会', status: 'open', when: '2026-12-16 10:00' },
      { id: 'm_due_hhmm', title: '喝水', status: 'open', when: '10:00' },
      { id: 'm_already', title: '已响过', status: 'open', when: '2026-12-16 10:00' },
      { id: 'm_routine', title: '每日早报', status: 'open', when: '2026-12-16 10:00', routine_key: 'daily-news' },
      { id: 'm_done', title: '已完成', status: 'done', when: '2026-12-16 10:00' },
      { id: 'm_notime', title: '无时刻', status: 'open', when: '2026-12-16' },
      { id: 'm_future', title: '下午', status: 'open', when: '2026-12-16 15:00' },
    ],
    now,
    fired,
  )
  assert.equal(hits.length, 2)
  assert.equal(hits[0].matter.id, 'm_due')
  assert.equal(hits[0].fireKey, 'm_due@2026-12-16 10:00')
  assert.equal(hits[1].matter.id, 'm_due_hhmm')
  assert.equal(hits[1].fireKey, 'm_due_hhmm@2026-12-16 10:00')
})
