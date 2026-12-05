import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parseReactionEventText,
  reduceReactionEvents,
  reactionPresent,
  composeReactionInjection,
} from '../../host/protocol/reactions.mjs'

test('parseReactionEventText reads the attrs as the complete truth', () => {
  const text = '<system-reminder kind="channel:reaction" target="uref-s-1" emoji="😮" action="added">\n</system-reminder>'
  assert.deepEqual(parseReactionEventText(text), { target: 'uref-s-1', emoji: '😮', action: 'added', actor: 'user', channel: 'desktop' })
})

test('compose → parse round-trips, including edge chars', () => {
  const composed = composeReactionInjection({ target: 'uref-sess-42', emoji: '🐋', action: 'added' })
  assert.deepEqual(parseReactionEventText(composed), { target: 'uref-sess-42', emoji: '🐋', action: 'added', actor: 'user', channel: 'desktop' })
  const removed = composeReactionInjection({ target: 'uref-sess-42', emoji: '🐋', action: 'removed' })
  assert.equal(parseReactionEventText(removed).action, 'removed')
})

test('non-reaction reminders and plain text are not reactions', () => {
  assert.equal(parseReactionEventText('<system-reminder kind="channel:event" channel="desktop">\nhi\n</system-reminder>'), null)
  assert.equal(parseReactionEventText('hello there'), null)
  assert.equal(parseReactionEventText(''), null)
})

test('reduce folds add/remove in seq order — later events win', () => {
  const mk = (seq, target, emoji, action) => ({
    type: 'user/message', seq, time: 1000 + seq,
    data: { message: { content: [{ type: 'text', text: composeReactionInjection({ target, emoji, action }) }] } },
  })
  const state = reduceReactionEvents([
    mk(3, 'uref-s-1', '😮', 'removed'),   // shuffled input order
    mk(1, 'uref-s-1', '😮', 'added'),
    mk(2, 'uref-s-1', '🐋', 'added'),
    mk(4, 'uref-s-2', '😮', 'added'),
  ])
  // 😮 added then removed on s-1 → gone; 🐋 stays; s-2 stays
  assert.equal(Object.keys(state).length, 2)
  assert.ok(state['uref-s-1|🐋|user'])
  assert.ok(state['uref-s-2|😮|user'])
  assert.ok(!state['uref-s-1|😮|user'])
  assert.equal(reactionPresent([mk(1, 't', 'e', 'added')], 't', 'e'), true)
  assert.equal(reactionPresent([mk(1, 't', 'e', 'added'), mk(2, 't', 'e', 'removed')], 't', 'e'), false)
})

test('string-content events are also parsed', () => {
  const state = reduceReactionEvents([{
    type: 'user/message', seq: 1, time: 1,
    data: { message: { content: composeReactionInjection({ target: 't', emoji: '❤️', action: 'added' }) } },
  }])
  assert.ok(state['t|❤️|user'])
})

test('actor dimension: her reaction and his coexist; toggles never cross the actor line', () => {
  const mk = (seq, actor, action) => ({
    type: 'user/message', seq, time: 1000 + seq,
    data: { message: { content: [{ type: 'text', text: composeReactionInjection({ target: 't', emoji: '😂', action, actor }) }] } },
  })
  const both = reduceReactionEvents([mk(1, 'user', 'added'), mk(2, 'agent', 'added')])
  assert.ok(both['t|😂|user'] && both['t|😂|agent'], 'same emoji from both actors coexists')
  const afterHerRemove = reduceReactionEvents([mk(1, 'user', 'added'), mk(2, 'agent', 'added'), mk(3, 'agent', 'removed')])
  assert.ok(afterHerRemove['t|😂|user'], 'her remove must not delete his reaction')
  assert.ok(!afterHerRemove['t|😂|agent'])
  assert.equal(reactionPresent([mk(1, 'agent', 'added')], 't', '😂', 'agent'), true)
  assert.equal(reactionPresent([mk(1, 'agent', 'added')], 't', '😂', 'user'), false)
})
