import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createDoingNow, turnCause } from '../../host/lib/doing-now.mjs'
import { handleWorkHttp } from '../../host/lib/work-http.mjs'
import { createGateway } from '../../host/gateway/index.mjs'
import { createDiscoveryBridge } from '../../host/gateway/bridges.mjs'

const WAKE = '\u200b\u200b[wg] '
const said = (text, rpcId = 'gw-1') => ({ role: 'user', source: { kind: 'user', rpcId }, content: [{ type: 'text', text }] })
const spliced = (message) => ({ type: 'agent/inbox/spliced', data: { inserted: [message] } })
const call = (callId, name, args = {}) => ({ type: 'tool/call', data: { callId, name, arguments: JSON.stringify(args) } })
const result = (callId) => ({ type: 'tool/result', data: { message: { toolCallId: callId } } })
const triggerWake = said(`${WAKE}以下是你登记的触发器到点了，由宿主发出，不是用户发言。\n触发器 nightly（夜间清理）：定时 0 3 * * *，本次 x。\n按用法「nightly-cleanup」处理。`, 'trigger:nightly:1795352773428')

function tracker() {
  let clock = Date.parse('2026-11-22T10:00:00Z')
  const doing = createDoingNow({ room: 'whale-room', now: () => clock })
  return { doing, tick: (ms) => { clock += ms }, feed: (...events) => events.forEach((event) => doing.event('whale-room', event)) }
}

test('a turn is read as why it runs: his words, a trigger with its usage, her own check, or a host notice', () => {
  assert.deepEqual(turnCause(said('周会改到周四了')), { cause: 'talk' })
  assert.deepEqual(turnCause(triggerWake), { cause: 'trigger', trigger: 'nightly', usage: 'nightly-cleanup' })
  assert.deepEqual(turnCause(said(`${WAKE}触发器 ping：定时 @every 20s`, 'trigger:ping:20')), { cause: 'trigger', trigger: 'ping' })
  assert.deepEqual(turnCause(said(`${WAKE}以下不是你发的，是收件箱。`, 'whale-room-wake-1795352773428')), { cause: 'check' })
  assert.deepEqual(turnCause(said(`${WAKE}宿主通知，不是用户发言：用法 x 回放通过`, 'skill-gate:x:1:1')), { cause: 'notice' })
  // He can type anything, a trigger-looking request id included: without the host's mark it is him talking.
  assert.deepEqual(turnCause(said('按用法「x」处理', 'trigger:x:1')), { cause: 'talk' })
})

test('the room turn and the tool call it waits on are what she is doing; both end with the record', () => {
  const { doing, tick, feed } = tracker()
  assert.deepEqual(doing.snapshot(), { state: 'idle', activeTasks: 0, waitingTasks: 0 })

  feed(spliced(said('查一下东京明天的天气')), { type: 'turn/start', data: { turn: 1 } })
  doing.status('whale-room', 'running')
  assert.deepEqual(doing.snapshot(), { state: 'thinking', since: '2026-11-22T10:00:00.000Z', cause: 'talk', activeTasks: 0, waitingTasks: 0 })

  tick(2000)
  feed(call('c1', 'web_search', { query: '东京 明天 天气' }))
  assert.deepEqual(doing.snapshot(), { state: 'tool', since: '2026-11-22T10:00:02.000Z', cause: 'talk', tool: 'web_search', subject: '东京 明天 天气', activeTasks: 0, waitingTasks: 0 })
  // Two calls in one step: the latest one still open is the one shown.
  feed(call('c2', 'note', { action: 'read', path: 'Projects/trip.md' }), result('c2'))
  assert.equal(doing.snapshot().tool, 'web_search')
  feed(result('c1'))
  assert.equal(doing.snapshot().state, 'thinking')

  feed({ type: 'turn/end', data: { turn: 1 } })
  doing.status('whale-room', 'idle')
  assert.equal(doing.snapshot().state, 'idle')

  // A turn cut off mid-call leaves nothing behind once she is idle.
  feed(spliced(said('再查一次')), { type: 'turn/start', data: { turn: 2 } }, call('c3', 'bash', { command: 'sleep 600' }))
  doing.status('whale-room', 'idle')
  assert.equal(doing.snapshot().state, 'idle')
})

test('only what names the work leaves the host: no command, message body or file content', () => {
  const { doing, feed } = tracker()
  const seen = (name, args) => { feed({ type: 'turn/start' }, call('x', name, args)); const now = doing.snapshot(); feed(result('x'), { type: 'turn/end' }); return now }
  assert.equal(seen('bash', { command: 'curl -H "authorization: Bearer sk-live-123" https://x' }).subject, undefined)
  assert.equal(seen('send_message', { channel: 'dingtalk', to: 'a', text: '密码是 hunter2' }).subject, undefined)
  assert.equal(seen('remember', { text: '他的生日是 3 月 4 日' }).subject, undefined)
  assert.equal(seen('write', { path: '/home/sam/notes/plan.md', content: 'secret plan' }).subject, 'plan.md')
  assert.equal(seen('web_fetch', { url: 'https://example.com/a?token=abc' }).subject, 'example.com')
  assert.equal(seen('work_start', { goal: `整理发布说明${'很长'.repeat(60)}` }).subject.length, 80)
  assert.equal(seen('web_search', 'not json').subject, undefined)
})

test('a trigger turn carries its usage, and his words in the same turn make it his', () => {
  const { doing, feed } = tracker()
  // The status can arrive before the message that explains the turn.
  doing.status('whale-room', 'running')
  assert.equal(doing.snapshot().cause, undefined)
  feed(spliced(triggerWake), { type: 'turn/start' }, { type: 'user/message', data: triggerWake }, call('c1', 'housekeeping', { action: 'scan' }))
  assert.deepEqual(doing.snapshot(), { state: 'tool', since: '2026-11-22T10:00:00.000Z', cause: 'trigger', usage: 'nightly-cleanup', trigger: 'nightly', tool: 'housekeeping', activeTasks: 0, waitingTasks: 0 })
  feed(result('c1'), spliced(said('先别清理了')))
  assert.deepEqual([doing.snapshot().cause, doing.snapshot().usage], ['talk', undefined])
  feed({ type: 'turn/end' })
  doing.status('whale-room', 'idle')

  // Other sessions (a Worker, a replay) never move the line.
  doing.status('worker-1', 'running')
  doing.event('worker-1', call('w1', 'bash', {}))
  assert.equal(doing.snapshot().state, 'idle')
})

test('between her turns the line falls back to Workers in flight, then to what waits on him', () => {
  const { doing, feed } = tracker()
  const tasks = [
    { id: 't1', title: '整理发布说明', status: 'in_progress', updatedAt: '2026-11-22T09:00:00.000Z' },
    { id: 't2', title: '给周报配图', status: 'in_review', updatedAt: '2026-11-22T09:30:00.000Z' },
    { id: 't3', title: '订会议室', status: 'blocked', updatedAt: '2026-11-22T09:40:00.000Z' },
    { id: 't4', title: '旧任务', status: 'done', updatedAt: '2026-11-22T09:50:00.000Z' },
  ]
  const works = [
    { id: 'w1', taskId: 't1', goal: '整理发布说明', active: true, status: 'running', createdAt: '2026-11-22T09:05:00.000Z' },
    { id: 'w0', taskId: 't4', goal: '旧任务', active: false, status: 'accepted', createdAt: '2026-11-22T08:00:00.000Z' },
    // Delivered and waiting for his acceptance: the record is still active and `dispatched`, the turn is over.
    { id: 'w2', taskId: 't2', goal: '给周报配图', active: true, status: 'dispatched', running: false, createdAt: '2026-11-22T09:10:00.000Z' },
  ]
  assert.deepEqual(doing.snapshot({ tasks, works }), {
    state: 'working', since: '2026-11-22T09:05:00.000Z', task: { id: 't1', title: '整理发布说明' }, activeTasks: 1, waitingTasks: 2,
  })
  assert.deepEqual(doing.snapshot({ tasks, works: works.slice(1) }), {
    state: 'waiting', since: '2026-11-22T09:40:00.000Z', task: { id: 't3', title: '订会议室' }, activeTasks: 0, waitingTasks: 2,
  })
  assert.deepEqual(doing.snapshot({ tasks: tasks.slice(3), works: [] }), { state: 'idle', activeTasks: 0, waitingTasks: 0 })
  // Sent back for another round: the Worker's turn is running again though the task still reads in review.
  assert.equal(doing.snapshot({ tasks, works: [{ ...works[2], running: true }] }).state, 'working')
  // A finished Worker (`running: false`) must NOT keep the topbar stuck in `working` even if its task is still open/in_progress.
  assert.equal(doing.snapshot({ tasks, works: [{ ...works[0], running: false }] }).state, 'waiting')
  assert.equal(doing.snapshot({ tasks, works: [{ ...works[0], running: false, status: 'delivered' }] }).state, 'waiting')
  assert.equal(doing.snapshot({ tasks: [tasks[0]], works: [{ ...works[0], running: false }] }).state, 'idle')
  assert.equal(doing.snapshot({ tasks, works: [{ ...works[0], running: false, status: 'interrupted' }] }).state, 'waiting')
  assert.equal(doing.snapshot({ works: [{ id: 'w9', goal: '查资料', active: true, status: 'dispatched' }] }).task.title, '查资料')
  assert.equal(doing.snapshot({ works: [{ id: 'w9', goal: '查资料', active: true, status: 'dispatched', running: false }] }).state, 'idle')
  // Her own turn outranks both, and still says how much is going on behind it.
  feed(spliced(said('进展如何')), { type: 'turn/start' })
  assert.deepEqual(doing.snapshot({ tasks, works }), { state: 'thinking', since: '2026-11-22T10:00:00.000Z', cause: 'talk', activeTasks: 1, waitingTasks: 2 })
})

test('the work poll carries it from the host through the Web gateway to the owner', async (t) => {
  const { doing, feed } = tracker()
  const tasks = { readWork: async (after) => ({ after, events: [], tasks: [{ id: 't1', title: '整理发布说明', status: 'in_progress' }] }) }
  const workers = { store: { list: async () => [{ id: 'w1', taskId: 't1', active: true, status: 'running', createdAt: '2026-11-22T09:05:00.000Z' }] } }
  const serve = (services) => {
    const host = createServer((req, res) => {
      if (req.headers['x-whale-secret'] !== 'test-host-key') return void res.writeHead(403).end()
      void handleWorkHttp(req, res, new URL(req.url, 'http://127.0.0.1'), services).then((handled) => { if (!handled) res.writeHead(404).end() })
    })
    host.listen(0, '127.0.0.1')
    t.after(() => new Promise((resolve) => host.close(resolve)))
    return once(host, 'listening').then(() => createDiscoveryBridge({ baseUrl: `http://127.0.0.1:${host.address().port}`, secret: 'test-host-key' }))
  }
  const usages = { list: async () => [{ id: 'nightly-cleanup', name: '夜间清理' }] }
  const bridge = await serve({ tasks, workers, doing, usages })
  const srv = await createGateway({ workBridge: bridge.work }).startServer({ secret: 'test-owner-key' })
  t.after(() => srv.close())
  const read = async (key = 'test-owner-key', url = srv.url) => {
    const res = await fetch(`${url}/gateway/work?after=0`, { headers: { authorization: `Bearer ${key}` } })
    return { status: res.status, ...await res.json().catch(() => ({})) }
  }

  assert.equal((await read('someone-else')).status, 403)
  assert.deepEqual((await read()).now, { state: 'working', since: '2026-11-22T09:05:00.000Z', task: { id: 't1', title: '整理发布说明' }, activeTasks: 1, waitingTasks: 0 })
  // A usage run is sent with the name he knows the usage by.
  feed(spliced(triggerWake), { type: 'turn/start' })
  assert.deepEqual([(await read()).now.usage, (await read()).now.usageName], ['nightly-cleanup', '夜间清理'])
  feed({ type: 'turn/end' })
  feed(spliced(said('查天气')), { type: 'turn/start' }, call('c1', 'web_search', { query: '东京天气' }))
  assert.deepEqual((await read()).now, { state: 'tool', since: '2026-11-22T10:00:00.000Z', cause: 'talk', tool: 'web_search', subject: '东京天气', activeTasks: 1, waitingTasks: 0 })

  // A host without the tracker answers the poll as before, with no `now`.
  const plain = await serve({ tasks, workers })
  const old = await createGateway({ workBridge: plain.work }).startServer({ secret: 'test-owner-key' })
  t.after(() => old.close())
  const page = await read('test-owner-key', old.url)
  assert.deepEqual([page.status, 'now' in page, page.tasks.length], [200, false, 1])
})
