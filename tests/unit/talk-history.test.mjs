import test from 'node:test'
import assert from 'node:assert/strict'
import { projectTalkHistory } from 'whale-girl-bot/lib/talk-history'
import { createTurnFactLog } from 'whale-girl-bot/lib/turn-facts'

const text = (t) => [{ type: 'text', text: t }]
const user = (seq, t, time, rpcId = 'gw-desktop:1') => ({ seq, time, type: 'user/message', data: { source: { kind: 'user', rpcId }, content: text(t) } })
const her = (seq, t, time) => ({ seq, time, type: 'assistant/message', data: { message: { content: text(t) } } })
const turn = (seq, time) => ({ seq, time, type: 'turn/start', data: {} })
const msgs = (items) => items.filter((i) => i.kind === 'message')
const folds = (items) => items.filter((i) => i.kind === 'transcript')

test('the timeline is projected from the session chain: anchored ids, folds in stream order, one cursor over both', () => {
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
  assert.deepEqual(all.items.map((i) => (i.kind === 'message' ? i.id : `fold:${i.channel}`)), [
    'uref-whale-old-2', 'uref-whale-old-3', 'fold:feishu', 'uref-whale-new-3', 'uref-whale-new-6',
  ], 'the fold sits where its first line happened, between the desktop messages around it')
  assert.deepEqual(msgs(all.items).map((m) => [m.id, m.role, m.text]), [
    ['uref-whale-old-2', 'user', '早'],
    ['uref-whale-old-3', 'her', '早呀'],
    ['uref-whale-new-3', 'her', '在的'],
    ['uref-whale-new-6', 'system', '你摸了摸鲸鱼娘'],
  ], 'Feishu speech is not a desktop bubble; ids are the session-log anchors')
  assert.equal(msgs(all.items)[2].proactive, false, 'his Feishu line still makes her reply a response, not proactive')
  assert.deepEqual(folds(all.items).map((seg) => [seg.channel, seg.lines.map((l) => [l.who, l.text])]), [
    ['feishu', [['owner', '在吗'], ['her', '飞书上回你了']]],
  ], 'her desktop reply in between does not cut the Feishu exchange')
  assert.equal(all.hasMore, false)

  const newest = projectTalkHistory({ sessions, cardStore: { get: () => undefined }, limit: 2 })
  assert.deepEqual(newest.items.map((i) => i.id), ['uref-whale-new-3', 'uref-whale-new-6'])
  assert.equal(newest.hasMore, true)
  const middle = projectTalkHistory({ sessions, cardStore: { get: () => undefined }, limit: 2, cursor: newest.nextCursor })
  assert.deepEqual(middle.items.map((i) => i.kind === 'message' ? i.id : `fold:${i.channel}`), ['uref-whale-old-3', 'fold:feishu'], 'a fold is one item of the page, like a message')
  const older = projectTalkHistory({ sessions, cardStore: { get: () => undefined }, limit: 2, cursor: middle.nextCursor })
  assert.deepEqual(older.items.map((i) => i.id), ['uref-whale-old-2'], 'the cursor walks into the older session')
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
  const { items } = projectTalkHistory({ sessions: [{ sessionId: 's', events }], cardStore: { get: () => undefined } })
  assert.deepEqual(folds(items).map((seg) => seg.lines.map((l) => l.text)), [['早', '嘿嘿', '再见'], ['欢迎']])
})

test('his words typed into the pet join the pet transcript, named by the whale:inbound marker', () => {
  const marker = (seq, channel, time) => ({ seq, time, type: 'user/message', data: { source: { kind: 'whale:inbound', channel }, content: text('<system-reminder>whale:turn</system-reminder>') } })
  const pet = (seq, t, time) => ({ seq, time, type: 'tool/call', data: { name: 'channel_send', arguments: JSON.stringify({ channel: 'pet', text: t }) } })
  const events = [
    turn(1, 1000), marker(2, 'pet', 1001), user(3, '摸摸', 1001, 'gw-in_1'), pet(4, '嘿', 1002),
    turn(5, 2000), marker(6, 'pet', 2001), user(7, '再来', 2001, 'gw-in_2'), pet(8, '好呀', 2002),
    turn(9, 3000), marker(10, 'desktop', 3001), user(11, '桌面上说', 3001, 'gw-in_3'),
  ]
  const h = projectTalkHistory({ sessions: [{ sessionId: 's', events }], cardStore: { get: () => undefined } })
  assert.deepEqual(msgs(h.items).map((m) => m.text), ['桌面上说'], 'only desktop words are desktop bubbles')
  assert.deepEqual(folds(h.items).map((seg) => seg.lines.map((l) => [l.who, l.text])), [[['owner', '摸摸'], ['her', '嘿'], ['owner', '再来'], ['her', '好呀']]])
})

test('paging hands every fold to exactly one page, including one between two desktop messages', () => {
  const feishu = (seq, t, time) => ({ seq, time, type: 'tool/call', data: { name: 'channel_send', arguments: JSON.stringify({ channel: 'feishu', text: t }) } })
  const events = [turn(1, 1000), user(2, 'a', 1000), user(3, 'b', 2000), feishu(4, '夹在两页之间', 2500), user(5, 'c', 3000), user(6, 'd', 4000)]
  const sessions = [{ sessionId: 's', events }]
  const seen = []
  let cursor = ''
  do {
    const h = projectTalkHistory({ sessions, cardStore: { get: () => undefined }, limit: 2, cursor })
    seen.push(...folds(h.items).map((seg) => seg.lines[0].text))
    cursor = h.nextCursor
  } while (cursor)
  assert.deepEqual(seen, ['夹在两页之间'])
})

test('the replay shows quotes and her explicit desktop sends as the live view did', () => {
  const marker = (seq, replyTo, time) => ({ seq, time, type: 'user/message', data: { source: { kind: 'whale:inbound', channel: 'desktop', ...(replyTo ? { replyTo } : {}) }, content: text('<system-reminder>m</system-reminder>') } })
  const send = (seq, args, time) => ({ seq, time, type: 'tool/call', data: { name: 'channel_send', arguments: JSON.stringify(args) } })
  const events = [
    turn(1, 1000), user(2, '今天吃什么', 1000), her(3, '吃面吧', 1001),
    turn(4, 2000), marker(5, { envelopeId: 'uref-s-3', excerpt: '吃面吧' }, 2000), user(6, '> 吃面吧\n\n好主意', 2000),
    send(7, { channel: 'desktop', text: '那就这么定了', quote: '好主意' }, 2001),
    turn(8, 3000), marker(9, null, 3000), user(10, '> 我自己写的引用\n\n不是回复', 3000),
  ]
  const { items } = projectTalkHistory({ sessions: [{ sessionId: 's', events }], cardStore: { get: () => undefined } })
  const m = msgs(items)
  assert.deepEqual(m.map((x) => [x.role, x.text]), [
    ['user', '今天吃什么'], ['her', '吃面吧'], ['user', '好主意'], ['her', '那就这么定了'], ['user', '> 我自己写的引用\n\n不是回复'],
  ], 'the quote prefix is lifted only when the marker says it was a quote; her desktop send is a message')
  assert.deepEqual(m[2].replyTo, { envelopeId: 'uref-s-3', excerpt: '吃面吧' })
  assert.deepEqual(m[3].replyTo, { excerpt: '好主意' })
  assert.equal(m[4].replyTo, undefined)
})

test('what he attached is shown from the attachment store, and a file alone is still his message', () => {
  const ref = { attachmentId: 'sha256:abc', name: 'a.pdf', bytes: 3 }
  const withFile = { seq: 2, time: 1000, type: 'user/message', data: { source: { kind: 'user', rpcId: 'gw-1' }, content: [{ type: 'file', attachment: ref }] } }
  const { items } = projectTalkHistory({
    sessions: [{ sessionId: 's', events: [turn(1, 1000), withFile] }],
    cardStore: { get: () => undefined },
    attachmentPath: (kind, r) => (kind === 'file' && r.attachmentId === 'sha256:abc' ? '/dsh/attachments/v1/abc/a.pdf' : undefined),
  })
  assert.deepEqual(msgs(items).map((m) => [m.role, m.text, m.attachments]), [['user', '', [{ kind: 'file', name: 'a.pdf', path: '/dsh/attachments/v1/abc/a.pdf' }]]])
})

test('a video attachment keeps its mediaType so the client can render it inline instead of a file row', () => {
  const ref = { attachmentId: 'sha256:vid', name: 'clip.mp4', bytes: 3, mediaType: 'video/mp4' }
  const withVideo = { seq: 2, time: 1000, type: 'user/message', data: { source: { kind: 'user', rpcId: 'gw-1' }, content: [{ type: 'file', attachment: ref }] } }
  const { items } = projectTalkHistory({
    sessions: [{ sessionId: 's', events: [turn(1, 1000), withVideo] }],
    cardStore: { get: () => undefined },
    attachmentPath: (kind, r) => (r.attachmentId === 'sha256:vid' ? '/dsh/attachments/v1/vid/clip.mp4' : undefined),
  })
  assert.deepEqual(msgs(items).map((m) => m.attachments), [[{ kind: 'file', name: 'clip.mp4', mediaType: 'video/mp4', path: '/dsh/attachments/v1/vid/clip.mp4' }]])
})

test('feed comments stamped with whale:inbound fold into the feed transcript alongside her channel_send(feed) reply', () => {
  const events = [
    turn(1, 1000),
    {
      seq: 2,
      time: 1001,
      type: 'user/message',
      data: {
        source: { kind: 'whale:inbound', form: 'context', channel: 'feed', replyTo: { target: 'whale://feed/fd_1', title: '标题' } },
        content: [{ type: 'text', text: '<system-reminder kind="whale:inbound" channel="feed">\nThe next user message arrived via feed (whale://feed/fd_1 「标题」).\n</system-reminder>' }],
      },
    },
    {
      seq: 3,
      time: 1001,
      type: 'user/message',
      data: {
        source: { kind: 'user', rpcId: 'feed-cmt-1' },
        content: [{ type: 'text', text: 'hi' }],
      },
    },
    {
      seq: 4,
      time: 1002,
      type: 'tool/call',
      data: {
        name: 'channel_send',
        arguments: JSON.stringify({ channel: 'feed', reply_to: 'fd_1', text: '收到啦' }),
      },
    },
  ]
  const { items } = projectTalkHistory({
    sessions: [{ sessionId: 's', events }],
    cardStore: { get: () => undefined },
  })
  const fold = items.find((i) => i.kind === 'transcript')
  assert.ok(fold, 'feed exchange should fold into a transcript episode')
  assert.equal(fold.channel, 'feed')
  assert.deepEqual(fold.lines.map((l) => [l.who, l.text]), [
    ['owner', 'hi'],
    ['her', '收到啦'],
  ])
})
