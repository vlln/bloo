import test from 'node:test'
import assert from 'node:assert/strict'
import { projectTalkHistory } from 'whale-girl-bot/lib/talk-history'
import { createTurnFactLog } from 'whale-girl-bot/lib/turn-facts'

const text = (t) => [{ type: 'text', text: t }]
const user = (seq, t, time, rpcId = 'gw-desktop:1') => ({ seq, time, type: 'user/message', data: { source: { kind: 'user', rpcId }, content: text(t) } })
const her = (seq, t, time) => ({ seq, time, type: 'assistant/message', data: { message: { content: text(t) } } })
const turn = (seq, time) => ({ seq, time, type: 'turn/start', data: {} })

test('the history page is projected from the session chain: anchored ids, channel transcripts aside, cursor into older sessions', () => {
  const sessions = [
    { sessionId: 'whale-old', events: [turn(1, 1000), user(2, '早', 1001), her(3, '早呀', 1002)] },
    {
      sessionId: 'whale-new',
      events: [
        turn(1, 2000), user(2, '在吗', 2001, 'gw-feishu:abc'), her(3, '在的', 2002),
        { seq: 4, time: 2003, type: 'tool/call', data: { name: 'channel_send', arguments: JSON.stringify({ channel: 'feishu', text: '飞书上回你了' }) } },
        turn(5, 3000), user(6, '<system-reminder>[channel:event desktop:pet pet]</system-reminder>', 3001, ''),
      ],
    },
  ]
  sessions[1].events[5].data.source.kind = 'system'
  const all = projectTalkHistory({ sessions, cardStore: { get: () => undefined }, personaName: '鲸鱼娘' })
  assert.deepEqual(all.messages.map((m) => [m.id, m.role, m.text]), [
    ['uref-whale-old-2', 'user', '早'],
    ['uref-whale-old-3', 'her', '早呀'],
    ['uref-whale-new-3', 'her', '在的'],
    ['uref-whale-new-6', 'system', '你摸了摸鲸鱼娘'],
  ], 'Feishu speech is not a desktop bubble; ids are the session-log anchors')
  assert.equal(all.messages[2].proactive, false, 'his Feishu line still makes her reply a response, not proactive')
  assert.deepEqual(all.transcripts.map((seg) => [seg.channel, seg.lines.map((l) => [l.who, l.text])]), [
    ['feishu', [['owner', '在吗'], ['her', '飞书上回你了']]],
  ], 'her desktop reply in between does not cut the Feishu exchange')
  assert.equal(all.hasMore, false)

  const newest = projectTalkHistory({ sessions, cardStore: { get: () => undefined }, limit: 2 })
  assert.deepEqual(newest.messages.map((m) => m.id), ['uref-whale-new-3', 'uref-whale-new-6'])
  assert.equal(newest.hasMore, true)
  const older = projectTalkHistory({ sessions, cardStore: { get: () => undefined }, limit: 2, cursor: newest.nextCursor })
  assert.deepEqual(older.messages.map((m) => m.id), ['uref-whale-old-2', 'uref-whale-old-3'], 'the cursor walks into the older session')
  assert.equal(older.hasMore, false)
})

test('the turn-fact log keeps DSH verdicts verbatim, pages by cursor and bounds its memory', () => {
  const log = createTurnFactLog({ limit: 3, epoch: 'e1' })
  log.record({ source: 'turn', sessionId: 's', kind: 'started' })
  log.record({ source: 'turn', sessionId: 's', reason: { kind: 'error', error: { code: 'PI_AI_ERROR', message: 'no key', status: 401 } } })
  log.record({ source: 'admission', error: Object.assign(new Error('Select a model'), { code: 'session/model-unavailable' }) })
  log.record({ source: 'worker', workerId: 'wrk_1', title: 't', reason: {} })
  const page = log.page(0)
  assert.equal(page.seq, 4)
  assert.equal(page.epoch, 'e1')
  assert.deepEqual(page.facts.map((f) => [f.seq, f.source, f.kind]), [[2, 'turn', 'error'], [3, 'admission', 'rejected'], [4, 'worker', 'completed']])
  assert.deepEqual([page.facts[0].code, page.facts[0].message, page.facts[0].status], ['PI_AI_ERROR', 'no key', 401])
  assert.equal(page.facts[1].code, 'session/model-unavailable')
  assert.deepEqual(log.page(3).facts.map((f) => f.seq), [4])
})

test('a channel episode ends only when the owner speaks on the desktop again', () => {
  const pet = (seq, t, time) => ({ seq, time, type: 'tool/call', data: { name: 'channel_send', arguments: JSON.stringify({ channel: 'pet', text: t }) } })
  const touch = (seq, time) => ({ seq, time, type: 'user/message', data: { source: { kind: 'system' }, content: text('<system-reminder>[channel:event desktop:pet pet]</system-reminder>') } })
  const events = [
    turn(1, 1000), pet(2, '早', 1001), touch(3, 1002), pet(4, '嘿嘿', 1003), her(5, '桌面上也说一句', 1004), pet(6, '再见', 1005),
    turn(7, 2000), user(8, '我回来了', 2001), pet(9, '欢迎', 2002),
  ]
  const { transcripts } = projectTalkHistory({ sessions: [{ sessionId: 's', events }], cardStore: { get: () => undefined } })
  assert.deepEqual(transcripts.map((seg) => seg.lines.map((l) => l.text)), [['早', '嘿嘿', '再见'], ['欢迎']])
})
