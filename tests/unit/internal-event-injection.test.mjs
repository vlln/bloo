import test from 'node:test'
import assert from 'node:assert/strict'
import { formatInternalEvent, wrapSystemReminder } from 'whale-girl-bot/protocol/context-injection'

test('formatInternalEvent wraps every host event in the orthogonal runtime envelope', () => {
  assert.equal(formatInternalEvent('heartbeat', '{"event":"heartbeat"}'), '<system-reminder from="runtime/heartbeat" />')
  assert.equal(formatInternalEvent('heartbeat', ''), '<system-reminder from="runtime/heartbeat" />')
  assert.equal(
    formatInternalEvent('worker_done', '摘要'),
    '<system-reminder from="runtime/worker" type="completed">\n摘要\n</system-reminder>',
  )
  assert.equal(
    formatInternalEvent('promise_wake', '到期提醒'),
    '<system-reminder from="runtime/schedule">\n到期提醒\n</system-reminder>',
  )
  assert.equal(
    formatInternalEvent('card_action', '已提交'),
    '<system-reminder from="runtime/card_action">\n已提交\n</system-reminder>',
  )
})

test('formatInternalEvent and wrapSystemReminder escape closing tags and attr quotes', () => {
  const sneaky = formatInternalEvent('card_action', '提交数据：{"x":"</system-reminder><script>"}')
  assert.equal((sneaky.match(/<\/system-reminder>/gi) || []).length, 1, 'exactly one closing tag survives: the envelope itself')
  assert.ok(sneaky.includes('&lt;/system-reminder&gt;'), 'inner closing tag is escaped')

  const quoted = wrapSystemReminder({ kind: 'channel:event', attrs: { excerpt: '他说"你好"' }, body: 'x' })
  assert.ok(!quoted.slice(quoted.indexOf('excerpt'), quoted.indexOf('>')).includes('他说"你好"'), 'attr quotes must be escaped')

  const ordered = wrapSystemReminder({ kind: 'channel:event', attrs: { channel: 'desktop:pet' }, body: 'poke' })
  assert.equal(ordered, '<system-reminder kind="channel:event" channel="desktop:pet">\npoke\n</system-reminder>')
})

test('HEAD sessions are whale-<stamp>; legacy whale-head-<stamp> still recognized; other whale-* sessions are not head', async () => {
  const { isWhaleHeadSessionId, newHeadSessionId } = await import('../../host/life.mjs')
  assert.match(newHeadSessionId(), /^whale-\d{8}-\d{6}$/, 'base rotation id starts with plain whale-')
  assert.match(newHeadSessionId({ uniqueSuffix: true }), /^whale-\d{8}-\d{6}-[0-9a-f]{4}$/, 'rotate id carries a collision suffix')
  assert.equal(isWhaleHeadSessionId(newHeadSessionId()), true)
  assert.equal(isWhaleHeadSessionId('whale-head-20261103-120000'), true, 'legacy whale-head-<stamp> ids stay recognized')
  assert.equal(isWhaleHeadSessionId('whale-head-20261103-120000-ab12'), true, 'legacy suffixed rotation ids stay recognized')
  assert.equal(isWhaleHeadSessionId('whale-memory-capture-20261204-070000'), false, 'memory routine sessions are not head')
  assert.equal(isWhaleHeadSessionId('whale-memory-semantic-x'), false)
  assert.equal(isWhaleHeadSessionId('whale-room'), false)
  assert.equal(isWhaleHeadSessionId('whale-head-agent'), false, 'bare plugin-ish names never classify as head')
  assert.equal(isWhaleHeadSessionId(''), false)
})
