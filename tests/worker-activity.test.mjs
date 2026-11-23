import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, rm, writeFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDshWorkerDriver } from '../host/plugins/worker-dsh/index.mjs'
import { saveTargets } from '../host/plugins/worker-dsh/remote.mjs'
import { WorkStore, pollWork } from '../host/plugins/worker/store.mjs'
import { WorkerRegistry } from '../host/plugins/worker/registry.mjs'
import { TaskStore } from '../host/plugins/task/index.mjs'
import { appendActivity, activityPage, cliActivity } from '../host/protocol/activity.mjs'
import { normalizeWorkerCapabilities, validateWorkerDriver } from '../host/protocol/task.mjs'
import { handleWorkHttp } from '../host/lib/work-http.mjs'
import { readActivityImage } from '../host/lib/work-artifact.mjs'
import { createGateway } from '../host/gateway/index.mjs'
import { createDiscoveryBridge } from '../host/gateway/bridges.mjs'
import { mergeActivity, selectActivity, selectActivityTail } from '../app/src/components/work/activity-state.ts'
import { activityMessages, activityLocale, activityLabel, activityEventText } from '../app/src/components/work/activity-text.ts'

async function homeFor(t) {
  const home = await mkdtemp(join(tmpdir(), 'wg-activity-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  return home
}

function socketMock(t) {
  const sockets = []
  class Socket extends EventTarget {
    constructor(url, options) {
      super()
      this.url = url
      this.options = options
      sockets.push(this)
      queueMicrotask(() => this.dispatchEvent(new Event('open')))
    }
    send(raw) { this.request = JSON.parse(raw) }
    frame(value) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'item', streamId: this.request.streamId, value }) })) }
    close() { this.closed = true; this.dispatchEvent(new Event('close')) }
  }
  t.mock.method(globalThis, 'WebSocket', function (url, options) { return new Socket(url, options) })
  return sockets
}

async function connectedSocket(sockets) {
  await new Promise((resolve, reject) => {
    let attempts = 0
    const check = () => sockets.at(-1)?.request && !sockets.at(-1).closed ? resolve() : ++attempts > 500 ? reject(new Error('Subscription did not open')) : setTimeout(check, 5)
    check()
  })
  return sockets.at(-1)
}

const event = (seq, type, data = {}) => ({ type: 'event', event: { seq, type, data, time: 1_700_000_000_000 + seq } })
const assistant = (seq, text) => event(seq, 'assistant/message', { message: { content: [{ type: 'text', text }] } })

test('settled Tasks release DSH subscriptions and stop polling without aborting or deleting their sessions', async (t) => {
  const home = await homeFor(t)
  const sockets = socketMock(t)
  await saveTargets([{ origin: 'http://retired-activity.invalid', cookie: 'dsh-auth=fake' }], home)
  const tasks = new TaskStore(home), store = new WorkStore(home)
  const task = await tasks.create({ goal: 'finish task' })
  const work = await store.track({ taskId: task.id, target: 'http://retired-activity.invalid', session: 'retained-session', goal: task.goal })
  const driver = createDshWorkerDriver({ home })
  let reads = 0
  driver.read = async () => { reads++; return { turns: [], running: false } }
  driver.abort = async () => assert.fail('Resource retirement must not abort a session')
  let registry = new WorkerRegistry(store)
  registry.setTasks(tasks)
  registry.registerDriver(driver)
  t.after(() => registry.dispose())
  registry.watchActivity(work)
  const socket = await connectedSocket(sockets)
  await tasks.update(task.id, { status: 'done' })
  await pollWork(store, registry)
  assert.equal(socket.closed, true)
  assert.equal(registry.subscriptions.size, 0)
  assert.equal(reads, 0)
  const retired = (await store.list())[0]
  assert.equal(retired.active, false)
  assert.equal(retired.session, 'retained-session')
  registry.dispose()
  const reopened = new WorkStore(home)
  registry = new WorkerRegistry(reopened)
  registry.setTasks(tasks)
  registry.registerDriver(driver)
  await pollWork(reopened, registry)
  await pollWork(reopened, registry)
  assert.equal(sockets.length, 1)
  assert.equal(reads, 0)
  assert.equal((await reopened.list())[0].active, false)
})

test('activity reconciliation retires cancelled/escalated work but preserves review, repair and unbound sessions', async (t) => {
  const home = await homeFor(t), store = new WorkStore(home)
  const states = [{ id: 'cancelled', status: 'cancelled' }, { id: 'escalated', status: 'blocked', deliveryEscalation: { taskId: 'root' } },
    { id: 'review', status: 'in_review' }, { id: 'repair', status: 'in_progress' }, { id: 'question', status: 'blocked' }]
  const registry = new WorkerRegistry(store), read = [], closed = []
  t.after(() => registry.dispose())
  registry.setTasks({ list: async () => states })
  registry.registerDriver({ kind: 'fake', capabilities: {},
    subscribe: handle => () => closed.push(handle.sessionId),
    read: async handle => { read.push(handle.sessionId); return { turns: [], running: false } },
    spawn: async () => {}, send: async () => {}, abort: async () => assert.fail('Unexpected abort') })
  for (const name of [...states.map(x => x.id), 'unbound']) {
    const work = await store.track({ driver: 'fake', target: 'fake', session: name, goal: name,
      ...(name !== 'unbound' ? { taskId: name } : {}) })
    registry.watchActivity(work)
  }
  await pollWork(store, registry)
  assert.deepEqual(closed.sort(), ['cancelled', 'escalated'])
  assert.deepEqual(read.sort(), ['question', 'repair', 'review', 'unbound'])
  assert.equal(registry.subscriptions.size, 4)
})

test('empty or unavailable task state never discards active work during reconciliation', async (t) => {
  const home = await homeFor(t), store = new WorkStore(home), registry = new WorkerRegistry(store)
  t.after(() => registry.dispose())
  await registry.reconcileActivity()
  const work = await store.track({ taskId: 'unknown', target: 'fake', session: 's', goal: 'retain' })
  registry.setTasks({ list: async () => [] })
  await registry.reconcileActivity()
  assert.equal((await store.list())[0].active, true)
  registry.setTasks({ list: async () => { throw new Error('Task state unavailable') } })
  await assert.rejects(registry.reconcileActivity(), /Task state unavailable/)
  assert.equal((await store.list()).find(x => x.id === work.id).active, true)
})

test('DSH follows in-progress events into durable activity, then retains final artifacts after stop and restart', async (t) => {
  const home = await homeFor(t)
  const sockets = socketMock(t)
  await saveTargets([{ origin: 'http://activity.invalid', cookie: 'dsh-auth=fake' }], home)
  const tasks = new TaskStore(home)
  const task = await tasks.create({ goal: 'stream a task', workspaceDir: home })
  const store = new WorkStore(home)
  const work = await store.track({ taskId: task.id, target: 'http://activity.invalid', session: 'session', goal: task.goal, workspaceDir: home,
    artifactRefs: [{ path: 'checks.tap', evidence: { kind: 'test', passed: 1, failed: 0, skipped: 0 } }] })
  await tasks.linkRun(task.id, work.id)
  let workers = new WorkerRegistry(store)
  workers.registerDriver(createDshWorkerDriver({ home }))
  t.after(() => workers.dispose())
  workers.watchActivity(work)
  const socket = await connectedSocket(sockets)
  assert.equal(socket.request.endpoint, 'session/follow')
  assert.equal(socket.request.payload.args.request.assistantStream, true)
  assert.equal(socket.options.headers.cookie, 'dsh-auth=fake')
  socket.frame({ type: 'snapshot', records: [event(1, 'turn/start', { turn: 1 }), event(2, 'step/start', { step: 1 })] })
  socket.frame({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'attempt', index: 0, time: Date.now(), chunk: { type: 'text-delta', index: 0, text: 'Inspecting ' } } })
  socket.frame({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'attempt', index: 1, time: Date.now(), chunk: { type: 'text-delta', index: 0, text: 'files' } } })
  socket.frame(event(3, 'tool/call', { callId: 'call', name: 'bash', arguments: '{"command":"printf test"}' }))
  socket.frame(event(4, 'tool/result', { message: { toolCallId: 'call', content: [{ type: 'text', text: 'test\n' }] } }))
  let current = (await store.list())[0]
  assert.equal(current.running, true)
  let page = activityPage(current, await tasks.get(task.id), 0, true)
  assert.equal(selectActivity(page).state, 'live')
  assert.ok(page.entries.some((entry) => entry.text === 'Inspecting files'))
  assert.ok(page.entries.some((entry) => entry.kind === 'tool_call' && entry.name === 'bash'))
  assert.ok(page.entries.some((entry) => entry.kind === 'stdout' && entry.text === 'test\n'))
  const cursor = page.after
  socket.frame(event(5, 'screen_frame', { path: 'screenshot.png', mime: 'image/png' }))
  socket.frame(assistant(6, 'Finished with one passing test.'))
  socket.frame(event(7, 'turn/end', { turn: 1, reason: { kind: 'completed' } }))
  current = (await store.list())[0]
  page = activityPage(current, await tasks.get(task.id), cursor, true)
  assert.equal(page.running, false)
  assert.equal(page.fallback.text, 'Finished with one passing test.')
  assert.ok(page.fallback.artifacts.some((ref) => ref.path === 'screenshot.png'))
  assert.ok(page.entries.every((entry) => entry.seq > cursor))
  assert.equal(selectActivity(page).state, 'stopped-with-artifacts')
  const tail = page.after
  await store.acknowledge(work.id, 7)
  workers.dispose()
  assert.equal(socket.closed, true)
  const restarted = new WorkStore(home)
  current = (await restarted.list())[0]
  assert.equal(activityPage(current, task, tail, true).fallback.text, 'Finished with one passing test.')
  assert.deepEqual(activityPage(current, task, tail, true).entries, [])
  assert.equal(activityPage(current, task, tail, true).fallback.artifacts[0].evidence.passed, 1)
  workers = new WorkerRegistry(restarted)
  workers.registerDriver(createDshWorkerDriver({ home }))
  workers.watchActivity(current)
  const next = await connectedSocket(sockets)
  next.frame({ type: 'snapshot', records: [assistant(6, 'Finished with one passing test.'), event(7, 'turn/end', { turn: 1, reason: { kind: 'completed' } })] })
  assert.equal((await restarted.list())[0].activity.seq, tail)
  next.frame(event(8, 'turn/start', { turn: 2 }))
  assert.equal((await restarted.list())[0].running, true)
  next.dispatchEvent(new Event('error'))
  current = (await restarted.list())[0]
  assert.equal(current.activity.error, 'stream_unavailable')
  assert.equal(activityPage(current, task).fallback.text, 'Finished with one passing test.')
  const reconnected = await connectedSocket(sockets)
  reconnected.frame({ type: 'snapshot', records: [], assistantStream: { activeAttempt: { attemptId: 'new', nextIndex: 1, stream: [{ type: 'text-chunks', time0: Date.now(), index: 0, texts: ['partial'] }] } } })
  reconnected.frame({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'new', index: 1, time: Date.now(), chunk: { type: 'text-delta', index: 0, text: ' text' } } })
  current = (await restarted.list())[0]
  assert.equal(current.activity.error, null)
  assert.equal(current.activity.entries.at(-1).text, 'partial text')
  reconnected.frame(event(9, 'turn/end', { turn: 2, reason: { kind: 'error', error: { code: 'MISSING_CREDENTIAL' } } }))
  current = (await restarted.list())[0]
  assert.equal(activityPage(current, task).fallback.reason, 'MISSING_CREDENTIAL')
})

test('bounded cursors, replay deduplication, compact updates, stale errors and persisted evidence counters', async (t) => {
  const home = await homeFor(t)
  const store = new WorkStore(home)
  const work = await store.track({ target: 'http://fake.invalid', session: 's', goal: 'bounded' })
  const events = Array.from({ length: 240 }, (_, seq) => ({ seq, type: 'worker/progress', summary: `step ${seq}` }))
  await store.observe(work.id, { running: true, events })
  await store.observe(work.id, { events })
  let current = (await store.list())[0]
  assert.equal(current.activity.entries.length, 200)
  assert.equal(current.activity.seq, 240)
  assert.equal(activityPage(current, {}, 1).reset, true)
  assert.equal(activityPage(current, {}, 999).entries.length, 200)
  assert.equal(activityPage(current, {}, 999).reset, true)
  assert.equal(activityPage(current, {}, 240).entries.length, 0)
  const error = { type: 'worker/activity_error' }
  await store.observe(work.id, { events: [error] })
  current = (await new WorkStore(home).list())[0]
  assert.equal(selectActivity(activityPage(current, {})).stale, true)
  assert.equal(current.activity.entries.length, 200)
  appendActivity(current, [{ type: 'worker/activity_ready' }])
  assert.equal(activityPage(current, {}).error, null)
  appendActivity(current, [{ type: 'worker/activity', activity: { kind: 'tool_call', name: 'a'.repeat(500), text: 'b'.repeat(5000) } }])
  assert.equal(current.activity.entries.at(-1).text.length, 2000)
  assert.equal(current.activity.entries.at(-1).name.length, 100)
  current.running = false
  const page = activityPage(current, { artifactRefs: [{ path: 'tests.tap', evidence: { kind: 'test', passed: 1, failed: 0, skipped: 0 } }] })
  assert.equal(page.fallback.artifacts[0].evidence.passed, 1)
})

test('keyed chunks, keyed finals, unkeyed completed copies and stopped replays remain one logical entry', async (t) => {
  const home = await homeFor(t)
  const store = new WorkStore(home)
  const work = await store.track({ target: 'http://duplicates.invalid', session: 's', goal: 'deduplicate' })
  let client = null
  const sample = async () => {
    const page = activityPage((await store.list())[0], {}, client?.after ?? 0, true)
    client = mergeActivity(client, page)
    return page
  }
  const send = (event) => store.observe(work.id, { events: [event] })
  for (const [kind, key, text, name] of [
    ['assistant', 'attempt:1:1', 'Empty workspace confirmed. Step 2: create notes.txt.', undefined],
    ['tool_call', 'attempt:1:2', '{"command":"ls -la; sleep 2"}', 'bash'],
    ['assistant', 'attempt:5:1', 'Final summary. '.repeat(200), undefined],
  ]) {
    const step = key.includes(':5:') ? 5 : 1
    const partial = { type: 'worker/activity', turn: 1, step, activity: { kind, key, text: text.slice(0, 12), name, streaming: true } }
    await send(partial)
    await sample()
    const before = client.after
    await send({ ...partial, activity: { kind, key, text: text.slice(12), append: true, streaming: true } })
    let updates = await sample()
    assert.ok(updates.after > before)
    assert.equal(updates.entries.at(-1).key, key)
    assert.equal(client.entries.filter((entry) => entry.key === key).length, 1)
    const final = { type: 'worker/activity', turn: 1, step, activity: { kind, key, text, name, final: true } }
    await send(final)
    await sample()
    await send({ ...final, activity: { kind, text, name, final: true } })
    updates = await sample()
    assert.equal(updates.entries.at(-1).key, key)
    assert.equal(client.entries.filter((entry) => entry.key === key).length, 1)
    assert.equal(client.entries.find((entry) => entry.key === key).text, text.slice(0, 2000))
    if (name) assert.equal(client.entries.find((entry) => entry.key === key).name, name)
  }
  const text = 'Final summary. '.repeat(200)
  const stop = { type: 'worker/turn_completed', seq: 100, turn: 1, text, final: true, outcome: 'completed' }
  await store.observe(work.id, { running: false, events: [stop] })
  await sample()
  assert.equal(client.entries.length, 3)
  const restarted = new WorkStore(home)
  await restarted.observe(work.id, { running: false, events: [stop, { ...stop, seq: 101 }] })
  await restarted.observe(work.id, { events: [{ type: 'worker/activity', turn: 1, step: 5,
    activity: { kind: 'assistant', key: 'attempt:5:1', text: 'stale partial', streaming: true, sourceId: 'late-replay' } }] })
  const page = activityPage((await restarted.list())[0], {}, client.after, true)
  client = mergeActivity(client, page)
  assert.equal(page.running, false)
  assert.equal(page.fallback.text, text)
  assert.equal(client.entries.length, 3)
  assert.equal(client.entries.find((entry) => entry.key === 'attempt:5:1').text, text.slice(0, 2000))
  assert.equal((await restarted.list())[0].activity.entries.length, 3)
})

test('DSH stream identities survive durable messages, turn completion and reconnect without merging distinct calls or steps', async (t) => {
  const home = await homeFor(t)
  const sockets = socketMock(t)
  await saveTargets([{ origin: 'http://logical-activity.invalid', cookie: 'dsh-auth=fake' }], home)
  const driver = createDshWorkerDriver({ home })
  const work = { id: 'run', active: true }
  const receive = (ev) => appendActivity(work, [ev])
  let stop = driver.subscribe({ sessionId: 's', metadata: { targetOrigin: 'http://logical-activity.invalid' } }, receive)
  t.after(() => stop())
  const socket = await connectedSocket(sockets)
  socket.frame({ type: 'snapshot', records: [event(1, 'turn/start', { turn: 1 })] })
  const stream = (frame) => socket.frame({ type: 'assistant-stream', frame })
  const message = (seq, step, text) => event(seq, 'assistant/message', { turn: 1, step, message: { content: [{ type: 'text', text }] } })
  const call = (seq, callId) => event(seq, 'tool/call', { turn: 1, step: 1, callId, name: 'bash', arguments: '{"command":"ls"}' })
  stream({ type: 'start', attemptId: 's:1', turn: 1, step: 1 })
  stream({ type: 'chunk', attemptId: 's:1', index: 0, chunk: { type: 'text-delta', index: 1, text: 'Checking ' } })
  let client = activityPage(work, {}, 0, true)
  const cursor = client.after
  stream({ type: 'chunk', attemptId: 's:1', index: 1, chunk: { type: 'text-delta', index: 1, text: 'files' } })
  stream({ type: 'chunk', attemptId: 's:1', index: 2, chunk: { type: 'tool-call-delta', index: 2, id: 'call1', name: 'bash', argumentsDelta: '{"command":' } })
  stream({ type: 'chunk', attemptId: 's:1', index: 3, chunk: { type: 'tool-call-delta', index: 2, id: 'call1', argumentsDelta: '"ls"}' } })
  socket.frame(message(2, 1, 'Checking files'))
  socket.frame(call(3, 'call1'))
  const updates = activityPage(work, {}, cursor, true)
  assert.ok(updates.entries.some((entry) => entry.key === 'assistant:1:1' && entry.text === 'Checking files'))
  client = mergeActivity(client, updates)
  assert.equal(client.entries.filter((entry) => entry.kind === 'assistant').length, 1)
  assert.equal(client.entries.filter((entry) => entry.kind === 'tool_call').length, 1)
  assert.equal(client.entries.find((entry) => entry.kind === 'tool_call').name, 'bash')
  socket.frame(call(4, 'call2'))
  for (const step of [2, 3]) {
    stream({ type: 'start', attemptId: `s:${step}`, turn: 1, step })
    stream({ type: 'chunk', attemptId: `s:${step}`, index: 0, chunk: { type: 'text-delta', index: 1, text: 'Done' } })
    socket.frame(message(step + 3, step, 'Done'))
  }
  socket.frame(event(7, 'turn/end', { turn: 1, reason: { kind: 'completed' } }))
  assert.equal(work.activity.entries.filter((entry) => entry.kind === 'assistant').length, 3)
  assert.equal(work.activity.entries.filter((entry) => entry.kind === 'tool_call').length, 2)
  const last = work.activity.seq
  stop()
  stop = driver.subscribe({ sessionId: 's', metadata: { targetOrigin: 'http://logical-activity.invalid' } }, receive, { afterSeq: work.activity.durableSeq })
  const reconnected = await connectedSocket(sockets)
  reconnected.frame({ type: 'snapshot', records: [message(2, 1, 'Checking files'), call(3, 'call1'), call(4, 'call2'), message(5, 2, 'Done'), message(6, 3, 'Done'), event(7, 'turn/end', { turn: 1, reason: { kind: 'completed' } })] })
  assert.equal(work.activity.seq, last)
  assert.equal(activityPage(work, {}).fallback.text, 'Done')
})

test('activity selector preserves prior data on errors and merges incremental replacements without mutation', () => {
  const base = { runId: 'r', running: true, supported: true, after: 1, reset: false, entries: [{ seq: 1, at: 1, kind: 'assistant', text: 'one', key: 'a' }], error: null, fallback: { text: '', artifacts: [], outcome: null } }
  assert.deepEqual(selectActivity(null), { state: 'nothing', reason: 'loading', stale: false })
  assert.equal(selectActivity(null, true).reason, 'unavailable')
  assert.equal(selectActivity(base, true).stale, true)
  assert.equal(selectActivity(base, true).state, 'live')
  assert.equal(selectActivity({ ...base, entries: [] }).reason, 'awaiting')
  assert.equal(selectActivity({ ...base, running: false, entries: [] }).reason, 'empty')
  assert.equal(selectActivity({ ...base, running: false, entries: [], supported: false }).reason, 'unsupported')
  assert.equal(selectActivity({ ...base, running: false }).state, 'stopped-with-artifacts')
  assert.equal(selectActivity({ ...base, running: false, entries: [], fallback: { text: 'final', artifacts: [] } }).state, 'stopped-with-artifacts')
  assert.equal(selectActivity({ ...base, running: false, entries: [], fallback: { text: '', artifacts: [{ path: 'screenshot.png' }] } }).state, 'stopped-with-artifacts')
  const next = mergeActivity(base, { ...base, after: 2, entries: [{ ...base.entries[0], seq: 2, text: 'two' }] })
  assert.equal(base.entries[0].text, 'one')
  assert.deepEqual(next.entries.map((entry) => entry.text), ['two'])
  assert.deepEqual(mergeActivity(base, { ...base, reset: true, entries: [] }).entries, [])
})

test('stopped activity tail omits retained assistant output by identity or exact text, without changing live data', () => {
  const entries = [
    { seq: 1, at: 1, kind: 'assistant', text: 'Working', key: 'assistant:1:1' },
    { seq: 2, at: 2, kind: 'tool_result', text: 'Finished', key: 'tool:1' },
    { seq: 3, at: 3, kind: 'assistant', text: 'Finished\n', key: 'assistant:1:2' },
    { seq: 4, at: 4, kind: 'assistant', text: 'Finished', key: 'assistant:1:3' },
  ]
  const page = { runId: 'r', running: false, supported: true, after: 4, reset: false, entries,
    error: null, fallback: { text: 'Finished', outcome: 'completed', artifacts: [] } }
  assert.deepEqual(selectActivityTail(null), [])
  assert.deepEqual(selectActivityTail(page).map((entry) => entry.seq), [1, 2, 3])
  assert.equal(selectActivityTail({ ...page, running: true }), entries)
  assert.equal(selectActivityTail({ ...page, fallback: { ...page.fallback, text: '' } }), entries)
  assert.deepEqual(selectActivityTail({ ...page, error: 'stream_unavailable' }).map((entry) => entry.seq), [1, 2, 3])
  const identified = { ...page, fallback: { ...page.fallback, text: 'A longer retained final output', entryKey: 'assistant:1:3' } }
  assert.deepEqual(selectActivityTail(identified).map((entry) => entry.seq), [1, 2, 3])
  assert.deepEqual(selectActivityTail({ ...page, fallback: { ...page.fallback, entryKey: 'assistant:1:2' } }).map((entry) => entry.seq), [1, 2, 4])
  assert.deepEqual(selectActivityTail({ ...page, entries: [entries[3]] }), [])
  assert.equal(page.entries, entries)
  assert.equal(page.entries.length, 4)
})

test('CLI JSONL activity normalizes assistant, tool arguments, results and terminal output', () => {
  assert.equal(cliActivity(null, 'terminal output')[0].kind, 'stdout')
  const claude = cliActivity({ message: { content: [{ type: 'text', text: 'checking' }, { type: 'tool_use', name: 'Read', input: { path: 'a' } }, { type: 'tool_result', content: 'result' }] } })
  assert.deepEqual(claude.map((entry) => entry.kind), ['assistant', 'tool_call', 'tool_result'])
  assert.equal(claude[1].text, '{"path":"a"}')
  const codex = cliActivity({ item: { id: 'cmd', type: 'command_execution', command: 'npm test', aggregated_output: 'passed' } })
  assert.deepEqual(codex.map((entry) => entry.kind), ['tool_call', 'stdout'])
  assert.deepEqual(cliActivity({ type: 'unknown' }), [])
  const driver = { kind: 'fake', spawn() {}, send() {}, read() {}, abort() {}, capabilities: { screen: true }, captureScreen() { return null } }
  assert.equal(validateWorkerDriver(driver).capabilities.screen, true)
  assert.equal(normalizeWorkerCapabilities({}).screen, undefined)
  assert.throws(() => validateWorkerDriver({ ...driver, captureScreen: true }), /captureScreen/)
})

test('incremental activity API authenticates through gateway and host and rejects cross-task/run and invalid cursors', async (t) => {
  const home = await homeFor(t)
  const tasks = new TaskStore(home)
  const task = await tasks.create({ goal: 'API', workspaceDir: home })
  const other = await tasks.create({ goal: 'other' })
  const store = new WorkStore(home)
  const work = await store.track({ taskId: task.id, target: 'http://mock.invalid', session: 's', goal: task.goal, workspaceDir: home })
  await tasks.linkRun(task.id, work.id)
  await store.observe(work.id, { running: false, events: [{ seq: 1, type: 'worker/turn_completed', text: 'final', final: true }, { seq: 2, type: 'screen_frame', path: 'image.png' }] })
  await writeFile(join(home, 'image.png'), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]))
  const workers = new WorkerRegistry(store)
  t.after(() => workers.dispose())
  const host = createServer((req, res) => {
    if (req.headers['x-whale-secret'] !== 'host-key') return res.writeHead(403).end()
    void handleWorkHttp(req, res, new URL(req.url, 'http://local'), { tasks, workers }).then((handled) => { if (!handled) res.writeHead(404).end() })
  })
  host.listen(0, '127.0.0.1')
  await once(host, 'listening')
  t.after(() => new Promise((resolve) => host.close(resolve)))
  const origin = `http://127.0.0.1:${host.address().port}`
  const bridge = createDiscoveryBridge({ baseUrl: origin, secret: 'host-key' })
  const gateway = await createGateway({ workBridge: bridge.work }).startServer({ secret: 'owner-key' })
  t.after(() => gateway.close())
  const query = new URLSearchParams({ taskId: task.id, runId: work.id, after: '0' })
  const get = (params = query, auth = true, suffix = '') => fetch(`${gateway.url}/gateway/work/activity${suffix}?${params}`, { headers: auth ? { authorization: 'Bearer owner-key' } : {} })
  assert.equal((await get(query, false)).status, 403)
  assert.equal((await fetch(`${origin}/whale/work/activity?${query}`)).status, 403)
  const result = await get()
  assert.equal(result.status, 200)
  const page = await result.json()
  assert.equal(page.fallback.text, 'final')
  assert.equal((await (await get(new URLSearchParams({ taskId: task.id, runId: work.id, after: String(page.after) }))).json()).entries.length, 0)
  assert.equal((await get(new URLSearchParams({ taskId: other.id, runId: work.id }))).status, 404)
  assert.equal((await get(new URLSearchParams({ taskId: task.id, runId: 'missing' }))).status, 404)
  for (const after of ['-1', 'NaN', '1.5', '9007199254740992']) assert.equal((await get(new URLSearchParams({ taskId: task.id, runId: work.id, after }))).status, 400)
  assert.equal((await get(new URLSearchParams({ taskId: '../escape', runId: work.id }))).status, 400)
  const imageQuery = new URLSearchParams({ taskId: task.id, runId: work.id, index: '0' })
  const image = await get(imageQuery, true, '/artifact')
  assert.equal(image.status, 200)
  assert.equal((await image.json()).mime, 'image/png')
  assert.equal((await get(imageQuery, false, '/artifact')).status, 403)
  assert.equal((await get(new URLSearchParams({ taskId: other.id, runId: work.id, index: '0' }), true, '/artifact')).status, 404)
  assert.equal((await get(new URLSearchParams({ taskId: task.id, runId: work.id, index: '99' }), true, '/artifact')).status, 404)
  assert.equal((await fetch(`${gateway.url}/gateway/work/screen?${query}`, { headers: { authorization: 'Bearer owner-key' } })).status, 404)
})

test('activity labels use the UI language with matching translation keys and preserve raw output', () => {
  assert.deepEqual(Object.keys(activityMessages.zh).sort(), Object.keys(activityMessages.en).sort())
  assert.equal(activityLocale('zh-CN'), 'zh')
  assert.equal(activityLocale('en-US'), 'en')
  assert.equal(activityLocale(''), 'zh')
  assert.equal(activityLocale(), 'zh')
  for (const kind of ['step', 'tool_call', 'tool_result', 'stdout', 'assistant', 'status', 'completed']) {
    assert.match(activityLabel(kind, 'zh'), /[\u4e00-\u9fff]/u)
    assert.notEqual(activityLabel(kind, 'zh'), activityLabel(kind, 'en'))
  }
  assert.equal(activityLabel('new-driver-outcome', 'zh'), '未知状态')
  assert.equal(activityEventText('status', 'completed', 'zh'), '已完成')
  assert.equal(activityEventText('step', 'Step 3', 'zh'), '步骤 3')
  assert.equal(activityEventText('stdout', 'completed', 'zh'), 'completed')
  assert.equal(activityEventText('assistant', 'Step 3', 'zh'), 'Step 3')
  assert.equal(activityEventText('status', 'driver supplied raw output', 'zh'), 'driver supplied raw output')
})

test('reported image artifact reads only bounded magic-validated files in the run workspace', async (t) => {
  const home = await homeFor(t)
  const workspace = join(home, 'workspace')
  await mkdir(workspace)
  const bytes = Buffer.from([255, 216, 255, 1])
  await writeFile(join(workspace, 'valid.jpg'), bytes)
  await writeFile(join(home, 'outside.jpg'), bytes)
  await symlink(join(home, 'outside.jpg'), join(workspace, 'escape.jpg'))
  await writeFile(join(workspace, 'invalid.png'), '<script>not an image</script>')
  await writeFile(join(workspace, 'large.png'), Buffer.alloc(5 * 1024 * 1024 + 1))
  const read = (path) => readActivityImage({ workspaceDir: workspace }, {}, { path })
  assert.equal((await read('valid.jpg')).mime, 'image/jpeg')
  for (const path of ['../outside.jpg', 'escape.jpg', 'invalid.png', 'large.png', 'missing.png']) assert.equal(await read(path), null)
  assert.equal(await readActivityImage({}, {}, { path: '/etc/passwd' }), null)
})
