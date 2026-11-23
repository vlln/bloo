import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { TaskStore } from '../host/plugins/task/index.mjs'
import { WorkerRegistry } from '../host/plugins/worker/registry.mjs'
import { startWorkPolling, WorkStore } from '../host/plugins/worker/store.mjs'
import { createDshWorkerDriver } from '../host/plugins/worker-dsh/index.mjs'
import { saveTargets } from '../host/plugins/worker-dsh/remote.mjs'
import { registerMainTools } from '../host/plugins/worker/tools.mjs'
import { modelHostId } from '../host/plugins/worker/model-view.mjs'

const ok = (value) => ({ status: 200, json: async () => ({ result: { ok: true, value } }) })
const reject = (code) => ({ status: 200, json: async () => ({ result: { ok: false, error: { code } } }) })
const args = { goal: 'Prepare a draft', text: 'Use the original outline', facts: ['Ask before publishing'], requestId: 'source-1' }

async function harness(t) {
  const home = await mkdtemp(join(tmpdir(), 'wg-dispatch-'))
  const instances = []
  t.after(async () => {
    for (const { workers } of instances) workers.dispose()
    await Promise.all(instances.map(({ store }) => store.tail))
    await rm(home, { recursive: true, force: true })
  })
  const origin = `http://${basename(home).toLowerCase()}.invalid`
  t.mock.method(globalThis, 'WebSocket', function () { return { addEventListener() {}, close() {} } })
  await saveTargets([{ label: 'mock', origin, cookie: 'dsh-auth=fake' }], home)
  const host = {
    sessions: new Map(), creates: [], prompts: [], observations: [],
    createFailure: null, promptFailure: null, returnedId: null,
  }
  const snapshot = () => new TaskStore(home).list()
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(new URL(url).origin, origin)
    const method = new URL(url).pathname.slice(5)
    const { request, _request } = JSON.parse(options.body).payload.args
    const input = request ?? _request
    if (method === 'session/list') {
      return ok({ items: [...host.sessions].map(([sessionId, log]) =>
        ({ sessionId, projections: { kind: 'sequenced', asOfSeq: log.length - 1 } })) })
    }
    if (method === 'session/create') {
      host.observations.push((await snapshot()).find((task) => task.dispatch?.sessionId === input.sessionId))
      host.creates.push(input)
      const sessionId = host.returnedId ?? input.sessionId
      if (host.createFailure === 'before') throw new Error('connection lost')
      host.sessions.set(sessionId, [])
      if (host.createFailure === 'after') throw new Error('create receipt lost')
      return ok({ sessionId })
    }
    if (method === 'session/prompt' && input?.requestId) {
      host.observations.push((await snapshot()).find((task) => task.dispatch?.promptRequestId === input.requestId))
      host.prompts.push(input)
      if (host.promptFailure === 'before') throw new Error('connection lost')
      const log = host.sessions.get(input.sessionId)
      log.push({ type: 'event', event: { seq: log.length, type: 'agent/inbox/spliced',
        data: { inserted: [{ source: { kind: 'user', rpcId: input.requestId } }] } } })
      if (host.promptFailure === 'after') throw new Error('prompt receipt lost')
      return ok({ accepted: true })
    }
    if (method === 'session/page') {
      const log = host.sessions.get(input.address.sessionId)
      if (!log || input.throughSeq >= log.length) return reject('gateway/bad-request')
      const records = log.filter(({ event }) => event.seq <= input.throughSeq
        && (input.beforeSeq === undefined || event.seq < input.beforeSeq))
      const limit = input.maxMessages ?? 100
      return ok({ records: records.slice(-limit), hasMore: records.length > limit })
    }
    return reject('gateway/arguments-invalid')
  })
  function open(config) {
    const tasks = new TaskStore(home)
    const store = new WorkStore(home)
    const workers = new WorkerRegistry(store, config)
    workers.setTasks(tasks)
    workers.registerDriver(createDshWorkerDriver({ home }))
    instances.push({ workers, store })
    return { workers, tasks, store }
  }
  return { host, open, origin }
}

test('durable dispatch reserves a slot, keeps a FIFO queue on restart and deduplicates queued requests', async (t) => {
  const { host, open } = await harness(t)
  const initial = open({ maxConcurrent: 1 })
  const first = await initial.workers.dispatch(args)
  const queue = (workers, requestId) => workers.dispatch({ ...args, requestId })
  const [second, same] = await Promise.all([queue(initial.workers, 'second'), queue(initial.workers, 'second')])
  assert.deepEqual(same, second)
  assert.equal(second.queued, true)
  const third = await queue(initial.workers, 'third')
  assert.equal(third.queued, true)
  const restarted = open({ maxConcurrent: 1 })
  await restarted.workers.recoverDispatches()
  assert.equal(host.creates.length, 1)
  assert.equal((await restarted.tasks.readWork()).tasks.find(({ id }) => id === second.taskId).diagnostics.phase, 'queued')
  await restarted.tasks.update(first.taskId, { status: 'cancelled' })
  await restarted.workers.recoverDispatches()
  assert.equal(host.creates.length, 2)
  assert.equal(host.prompts.at(-1).requestId, `whale-start-${second.runId}`)
  assert.equal((await restarted.tasks.get(third.taskId)).dispatch.phase, 'planned')
})

test('timed-out create is reconciled after restart without a second create; timeout and request ref stay visible', async (t) => {
  const { host, open } = await harness(t)
  const initial = open({ dispatchTimeoutMs: 25 })
  let createSignal
  const driver = initial.workers.getDriver('dsh')
  const create = driver.createDispatchSession.bind(driver)
  t.mock.method(driver, 'createDispatchSession', async (input, options) => {
    createSignal = options.signal
    await create(input, options)
    return new Promise(() => {})
  })
  const rawId = 'https://host/?bearer=must-not-be-exposed'
  const first = await initial.workers.dispatch({ ...args, requestId: rawId })
  assert.equal(first.phase, 'creating')
  assert.equal(createSignal.aborted, true)
  const restarted = open()
  await restarted.workers.recoverDispatches()
  const [item] = (await restarted.tasks.readWork(0, await restarted.store.list())).tasks
  assert.equal(host.creates.length, 1)
  assert.equal(host.prompts.length, 1)
  assert.equal(item.diagnostics.phase, 'indexed')
  assert.equal(item.diagnostics.dispatchTimeouts, 1)
  assert.equal(item.diagnostics.dispatchIssue.code, 'timeout')
  assert.match(item.diagnostics.dispatchRef, /^[a-f0-9]{16}$/)
  assert.doesNotMatch(JSON.stringify(item), /must-not-be-exposed/)
})

test('preflight failure backs off durably and then retries safely before any create', async (t) => {
  const { host, open } = await harness(t)
  const initial = open()
  t.mock.method(initial.workers.getDriver('dsh'), 'prepareDispatchSession', async () => {
    throw Object.assign(new Error('credential detail not for Web'), { kind: 'unauthorized' })
  })
  const waiting = await initial.workers.dispatch(args)
  assert.equal(waiting.phase, 'reserved')
  assert.equal(host.creates.length, 0)
  const next = open()
  const clock = t.mock.method(Date, 'now', () => 0)
  await next.workers.recoverDispatches()
  assert.equal(host.creates.length, 0)
  const { dispatch } = await next.tasks.get(waiting.taskId)
  assert.equal(dispatch.issue.code, 'unauthorized')
  clock.mock.mockImplementation(() => dispatch.issue.retryAt + 1)
  await next.workers.recoverDispatches()
  clock.mock.restore()
  assert.equal(host.creates.length, 1)
  assert.equal(host.prompts.length, 1)
  assert.equal((await next.tasks.get(waiting.taskId)).dispatch.phase, 'indexed')
})

test('same tool call creates one Task before DSH side effects and links the accepted run', async (t) => {
  const { host, open, origin } = await harness(t)
  const { workers, tasks, store } = open()
  const tools = new Map()
  registerMainTools({ tools: { register: (tool) => tools.set(tool.name, tool) } }, workers)
  const { requestId: _unused, ...input } = args
  const start = () => tools.get('work_start').execute(input, { callId: 'same-call', agent: { id: 'whale' } })
  const [first, same] = await Promise.all([start(), start()])
  assert.equal(first.ok, true)
  assert.deepEqual(first, same)
  assert.equal(first.target, modelHostId(origin))
  const all = await tasks.list()
  assert.equal(all.length, 1)
  assert.equal(all[0].status, 'in_progress')
  assert.deepEqual(all[0].runIds, [first.work])
  assert.equal(all[0].dispatch.phase, 'indexed')
  assert.equal(all[0].dispatch.text, undefined)
  assert.equal(host.creates.length, 1)
  assert.equal(host.prompts.length, 1)
  assert.deepEqual(host.observations.map((task) => [task.id, task.status, task.dispatch.phase]), [
    [first.taskId, 'open', 'creating'], [first.taskId, 'open', 'sending'],
  ])
  assert.equal((await store.list())[0].taskId, first.taskId)
  assert.equal((await store.list())[0].target, origin)
})

test('deliver uses the final read result and current Task revision without model-supplied cursors', async (t) => {
  const { open } = await harness(t)
  const { workers, tasks, store } = open()
  const tools = new Map()
  registerMainTools({ tools: { register: (tool) => tools.set(tool.name, tool) } }, workers)
  const started = await workers.dispatch(args)
  const deliver = () => tools.get('deliver').execute({ work: started.taskId, text: 'Finished' })
  assert.equal((await deliver()).ok, false)
  let endSeq = 10
  workers.readForWork = async () => ({ turns: [{ endSeq, final: endSeq === 11, text: 'output' }], throughSeq: 15 })
  const read = () => tools.get('work_read').execute({ work: started.taskId })
  assert.equal((await read()).work.handledSeq, 10)
  assert.equal((await deliver()).ok, false)
  endSeq++
  assert.equal((await read()).work.handledSeq, 11)
  workers.setDeliveryReviewer(async () => ({ findings: [] }))
  const staged = await deliver()
  assert.equal(staged.ok, true, staged.error)
  assert.equal(staged.status, 'checking')
  assert.equal(staged.card, undefined)
  assert.deepEqual((await tasks.readWork()).events, [])
  await workers.flushDeliveryGate()
  const published = await deliver()
  assert.equal(published.status, 'published')
  assert.equal(published.card.endSeq, 11)
  assert.equal((await store.list())[0].pending.length, 0)
  assert.equal((await tasks.get(started.taskId)).status, 'in_review')
})

test('delivery gate survives lost repair acknowledgement and restart, then reports expiry only once', async (t) => {
  const { host, open } = await harness(t)
  const first = open()
  const started = await first.workers.dispatch(args)
  first.workers.readForWork = async () => ({ turns: [{ endSeq: 20, final: true, text: 'Draft' }] })
  await first.workers.readNew((await first.store.list())[0])
  const original = await first.tasks.get(started.taskId)
  const candidate = { taskId: original.id, runId: started.work, expectedRevision: original.revision,
    endSeq: 20, text: 'Draft', requireRead: true }
  await first.workers.publishWorkCard(candidate)
  const resumed = open({ deliveryRevisionTimeoutMs: 60_000 })
  resumed.workers.readForWork = async () => ({ turns: [{ endSeq: 20, final: true, text: 'Draft' }] })
  resumed.workers.setDeliveryReviewer(async () => ({ findings: ['Missing required section'] }))
  await resumed.workers.flushDeliveryGate()
  assert.deepEqual((await resumed.tasks.readWork()).events, [])
  host.promptFailure = 'after'
  await resumed.workers.flushDeliveryGate()
  const repairing = await resumed.tasks.get(original.id)
  assert.equal(repairing.deliveryGate.phase, 'repair')
  assert.equal(host.prompts.length, 2)
  assert.equal(host.prompts[1].sessionId, host.prompts[0].sessionId)
  assert.equal(host.prompts[1].requestId, `whale-quality-${started.work}-20`)
  await resumed.tasks.advanceDeliveryGate(repairing, { retryAt: null })
  const next = open()
  await Promise.all([next.workers.flushDeliveryGate(), next.workers.flushDeliveryGate()])
  const awaiting = await next.tasks.get(original.id)
  assert.equal(awaiting.deliveryGate.phase, 'awaiting')
  assert.equal(host.prompts.length, 2)
  assert.deepEqual((await next.tasks.readWork()).events, [])
  await next.tasks.advanceDeliveryGate(awaiting, { deadline: Date.now() })
  await Promise.all([next.workers.flushDeliveryGate(), next.workers.flushDeliveryGate()])
  const { events } = await next.tasks.readWork()
  assert.equal(events.length, 1)
  assert.equal(events[0].quality.status, 'unresolved')
  assert.match(events[0].text, /Missing required section/)
  assert.equal((await next.workers.publishWorkCard(candidate)).card.id, events[0].id)
  assert.equal((await next.tasks.list()).length, 1)
  assert.equal((await next.store.list()).length, 1)
})

test('lost create response reattaches the requested session on restart before sending once', async (t) => {
  const { host, open } = await harness(t)
  host.createFailure = 'after'
  const first = await open().workers.dispatch(args)
  assert.equal(first.phase, 'creating')
  assert.equal(host.prompts.length, 0)
  const next = open()
  await next.workers.recoverDispatches()
  assert.equal(host.creates.length, 1)
  assert.equal(host.prompts.length, 1)
  assert.equal(host.prompts[0].sessionId, host.creates[0].sessionId)
  assert.equal((await next.tasks.get(first.taskId)).status, 'in_progress')
  assert.equal((await next.store.list())[0].id, first.runId)
})

test('no evidence of creation stays unconfirmed without another create or prompt', async (t) => {
  const { host, open } = await harness(t)
  host.createFailure = 'after'
  host.returnedId = 'host-selected-another-id'
  const first = await open().workers.dispatch(args)
  assert.equal(first.phase, 'creating')
  const next = open()
  await next.workers.recoverDispatches()
  assert.deepEqual(await next.workers.dispatch({ ...args, taskId: first.taskId }), first)
  assert.equal(host.creates.length, 1)
  assert.equal(host.prompts.length, 0)
  assert.equal((await next.tasks.get(first.taskId)).status, 'open')
})

test('lost prompt response recovers the exact durable receipt before the host polls results', async (t) => {
  const { host, open } = await harness(t)
  host.returnedId = 'host-selected-id'
  host.promptFailure = 'after'
  const first = await open().workers.dispatch(args)
  assert.equal(first.phase, 'sending')
  const { workers, tasks, store } = open()
  const observed = []
  const poll = startWorkPolling({
    store, beforePoll: () => workers.recoverDispatches(),
    resolveRemote: async () => ({ readTurns: async (session) => {
      observed.push(session)
      return { turns: [], running: false }
    } }),
    notify: async () => {},
  })
  await poll.tick()
  await poll.stop()
  const recovered = await workers.dispatch(args)
  assert.equal(recovered.accepted, true)
  assert.equal(recovered.work, first.runId)
  assert.equal(recovered.session, host.returnedId)
  assert.deepEqual(observed, [host.returnedId])
  assert.equal(host.creates.length, 1)
  assert.equal(host.prompts.length, 1)
  assert.equal((await tasks.get(first.taskId)).status, 'in_progress')
})

test('an unrelated history entry cannot confirm an uncertain prompt or cause a resend', async (t) => {
  const { host, open } = await harness(t)
  host.promptFailure = 'before'
  const first = await open().workers.dispatch(args)
  const session = host.creates[0].sessionId
  host.sessions.set(session, [{ type: 'event', event: { seq: 0, type: 'user/message',
    data: { source: { kind: 'user', rpcId: 'other-request' } } } }])
  const { workers, tasks, store } = open()
  await workers.recoverDispatches()
  assert.equal((await tasks.get(first.taskId)).dispatch.phase, 'sending')
  assert.equal((await store.list()).length, 0)
  assert.equal(host.prompts.length, 1)
  assert.equal(host.creates.length, 1)
})

test('recovery repairs a missing work-index entry without another create or send; legacy tasks stay untouched', async (t) => {
  const { host, open } = await harness(t)
  const { workers, tasks, store } = open()
  const legacy = await tasks.create({ id: 'legacy', goal: 'Previously assigned' })
  t.mock.method(store, 'track', async () => { throw new Error('index write interrupted') })
  const first = await workers.dispatch(args)
  assert.equal(first.phase, 'accepted')
  const next = open()
  await next.workers.recoverDispatches()
  const task = await next.tasks.get(first.taskId)
  assert.equal(task.dispatch.phase, 'indexed')
  assert.equal((await next.store.list())[0].id, first.runId)
  assert.deepEqual(await next.tasks.get(legacy.id), legacy)
  assert.equal(host.creates.length, 1)
  assert.equal(host.prompts.length, 1)
  await assert.rejects(next.tasks.update(task.id, { expectedRevision: task.revision - 1, status: 'done' }), /revision changed/)
  assert.equal((await next.tasks.get(task.id)).status, 'in_progress')
})

test('losing an already indexed active run rebuilds its identity without dispatching again', async (t) => {
  const { host, open } = await harness(t)
  const { workers, store } = open()
  const first = await workers.dispatch(args)
  await rm(store.path)
  const next = open()
  await next.workers.recoverDispatches()
  const [work] = await next.store.list()
  assert.equal(work.id, first.work)
  assert.equal(work.taskId, first.taskId)
  assert.equal(work.session, first.session)
  assert.equal(host.creates.length, 1)
  assert.equal(host.prompts.length, 1)
})

test('independent assignments remain separate when dispatched concurrently', async (t) => {
  const { host, open } = await harness(t)
  const { workers, tasks, store } = open()
  const result = await Promise.all([
    workers.dispatch(args),
    workers.dispatch({ ...args, requestId: 'source-2' }),
  ])
  assert.equal(new Set(result.map((run) => run.session)).size, 2)
  assert.equal(new Set(host.prompts.map((prompt) => prompt.requestId)).size, 2)
  assert.equal((await tasks.list()).length, 2)
  const index = new Map((await store.list()).map((work) => [work.id, work]))
  for (const run of result) assert.equal(index.get(run.work)?.taskId, run.taskId)
})

test('a caller with an existing Task links it without creating a second Task', async (t) => {
  const { open, host } = await harness(t)
  const { tasks, workers } = open()
  const existing = await tasks.create({ id: 'existing', goal: 'Existing goal', workspaceDir: '/tmp/project' })
  await assert.rejects(workers.dispatch({ ...args, taskId: 'bogus' }), /Unknown task/)
  assert.equal(host.creates.length, 0)
  const result = await workers.dispatch({ ...args, taskId: existing.id })
  assert.equal(result.taskId, existing.id)
  assert.equal((await tasks.list()).length, 1)
  assert.equal(host.creates[0].cwd, existing.workspaceDir)
})

test('legacy callers without durable dispatch opt-in keep their existing work-index flow', async (t) => {
  const { open, host } = await harness(t)
  const { tasks, workers, store } = open()
  const result = await workers.dispatch({ goal: args.goal, text: args.text })
  await open().workers.recoverDispatches()
  assert.equal(result.accepted, true)
  assert.equal((await tasks.list()).length, 0)
  assert.equal((await store.list())[0].id, result.work)
  assert.equal(host.prompts.length, 1)
})
