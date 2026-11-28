import test from 'node:test'
import assert from 'node:assert/strict'
import { isRunInput, runReplies } from '../../host/protocol/run-replies.mjs'

const WAKE = '\u200b\u200b[wg] '
let seq = 0
const start = (turn) => ({ seq: (seq += 1), type: 'turn/start', data: { turn } })
const end = (turn) => ({ seq: (seq += 1), type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })
const input = (text, rpcId, kind = 'user') => ({ seq: (seq += 1), type: 'user/message', data: { source: { kind, rpcId }, content: [{ type: 'text', text }] } })
const reply = (text, call = false) => ({ seq: (seq += 1), type: 'assistant/message',
  data: { message: { content: [{ type: 'text', text }, ...(call ? [{ type: 'tool-call', name: 'read' }] : [])] } } })
const run = (id = 'weekly-digest') => input(`${WAKE}以下是你登记的触发器到点了，由宿主发出，不是用户发言。`, `trigger:${id}:1795420949429`)
const held = (events) => { const { dropped, waiting } = runReplies(events); return { dropped: [...dropped], waiting: [...waiting] } }

test('a scheduled run keeps only the reply that ends it, whoever wrote the usage', () => {
  // The recorded shape of a real run: an opening line with the first tool call, silent tool steps, then the result.
  const opener = reply('我先读一下最近几天的日记。', true)
  const step = reply('', true)
  const last = reply('这周有 4 天你让我查 Hacker News，要不要改成每天早上九点？')
  assert.deepEqual(held([start(1), run('automation-discovery'), opener, step, last, end(1)]), { dropped: [opener.seq, step.seq], waiting: [] })
  // A quiet run: the final 「（无事）」 is kept for the caller to treat as silence; the line before it is not his.
  const chatty = reply('我先看看。', true)
  const nothing = reply('（无事）')
  assert.deepEqual(held([start(2), run(), chatty, nothing, end(2)]), { dropped: [chatty.seq], waiting: [] })
  // A run that ends on a tool call (cut off, or the model stopped there) has no final reply at all.
  const cut = reply('我先读日记。', true)
  assert.deepEqual(held([start(3), run(), cut, end(3)]), { dropped: [cut.seq], waiting: [] })
})

test('nothing of a run leaves while it is still going', () => {
  const opener = reply('我先读一下最近几天的日记。', true)
  const events = [start(1), run(), opener]
  assert.deepEqual(held(events), { dropped: [], waiting: [opener.seq] })
  // Even a line without a tool call may not be the last one yet.
  const maybe = reply('看完了。')
  assert.deepEqual(held([...events, maybe]), { dropped: [], waiting: [opener.seq, maybe.seq] })
  assert.deepEqual(held([...events, maybe, end(1)]), { dropped: [opener.seq], waiting: [] })
  // A session cut off without a turn end: the next turn closes the run.
  const next = reply('在。')
  assert.deepEqual(held([...events, start(2), input('在吗', 'web-1'), next, end(2)]), { dropped: [opener.seq], waiting: [] })
})

test('conversation and other host wakes are delivered as before', () => {
  const first = reply('嗯，我先看一下。', true)
  const second = reply('看完了，是这样。')
  assert.deepEqual(held([start(1), input('帮我看下 CI', 'web-1'), first, second, end(1)]), { dropped: [], waiting: [] })
  // Her own check, a promise wake and the "trigger switched off" notice are not scheduled runs.
  for (const id of ['whale-inbox-wake-1795420949429', 'whale-promise-abc', 'trigger:weekly-digest:invalid:1795420949429']) {
    const said = reply('有件事要告诉你。', true)
    assert.deepEqual(held([start(2), input(`${WAKE}宿主通知，不是用户发言。`, id), said, reply('就这些。'), end(2)]), { dropped: [], waiting: [] })
    assert.equal(isRunInput({ source: { kind: 'user', rpcId: id } }), false)
  }
  assert.equal(isRunInput({ source: { kind: 'user', rpcId: 'trigger:weekly-digest:1795420949429' } }), true)
  assert.equal(isRunInput({ source: { kind: 'whale-confirmation', rpcId: 'trigger:weekly-digest:1795420949429' } }), false)
  // He speaks while a run is going: the run's lines so far stay back, and from his words on it is a
  // conversation, delivered line by line without waiting for the turn to end.
  const opener = reply('我先读一下日记。', true)
  const events = [start(3), run(), opener]
  assert.deepEqual(held(events).waiting, [opener.seq])
  assert.deepEqual(held([...events, input('等等，先别提了', 'web-2'), reply('好，', true), reply('不提了。')]), { dropped: [opener.seq], waiting: [] })
  // A run queued behind his own message in the same turn does not hold back her answer to him.
  assert.deepEqual(held([start(4), input('在吗', 'web-3'), run(), reply('在，', true), reply('刚好到点了。'), end(4)]), { dropped: [], waiting: [] })
  // A host notice arriving in the run (a confirmation result, runtime context) does not make it a conversation.
  const last = reply('（无事）')
  assert.deepEqual(held([...events, input('[宿主确认结果，不是用户消息]', undefined, 'whale-confirmation'), last, end(3)]), { dropped: [opener.seq], waiting: [] })
})
