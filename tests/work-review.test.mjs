import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createGateway } from '../host/gateway/index.mjs'
import { createDiscoveryBridge } from '../host/gateway/bridges.mjs'
import { handleWorkHttp } from '../host/lib/work-http.mjs'
import { TaskStore } from '../host/plugins/task/index.mjs'
import { WorkerRegistry } from '../host/plugins/worker/registry.mjs'
import { WorkStore } from '../host/plugins/worker/store.mjs'
import { nativeQuestionBridge } from '../host/plugins/worker-dsh/questions.mjs'
import { ExtensionRegistry } from '../host/plugins/extensions/index.mjs'

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'wg-review-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const sent = []
  const received = new Set()
  const simulated = { loseNextReceipt: false, creates: 0 }
  const extensions = new ExtensionRegistry(home)
  const driver = {
    kind: 'dsh',
    async listTargets() { return [{ label: 'test DSH', origin: 'http://worker.invalid', cookie: 'private-cookie' }] },
    async resolveDispatchTarget() { return 'http://worker.invalid' },
    async createDispatchSession({ sessionId }) { simulated.creates++; return sessionId },
    async sendDispatch() { return { accepted: true } },
    async spawn() { throw new Error('No legacy dispatch expected') },
    async send(handle, text, { requestId, mode }) {
      sent.push({ session: handle.sessionId, text, requestId, mode })
      if (received.has(requestId)) return { accepted: true }
      received.add(requestId)
      if (simulated.loseNextReceipt) {
        simulated.loseNextReceipt = false
        throw new Error('Reply accepted, response lost')
      }
      return { accepted: true }
    },
    async read() { return {} },
    async abort() {},
  }
  let tasks, store, workers
  const restart = () => {
    tasks = new TaskStore(home)
    store = new WorkStore(home)
    workers = new WorkerRegistry(store)
    workers.setTasks(tasks)
    workers.registerDriver(driver)
  }
  restart()
  let hostOnline = true
  const host = createServer((req, res) => {
    if (!hostOnline || req.headers['x-whale-secret'] !== 'test-host-key') {
      res.writeHead(hostOnline ? 403 : 503).end()
      return
    }
    void handleWorkHttp(req, res, new URL(req.url, 'http://127.0.0.1'), {
      tasks, workers, extensions,
      readBody: async (request) => JSON.parse((await Array.fromAsync(request)).join('')),
    }).then((handled) => { if (!handled) res.writeHead(404).end() })
  })
  host.listen(0, '127.0.0.1')
  await once(host, 'listening')
  t.after(() => new Promise((resolve) => host.close(resolve)))
  const bridge = createDiscoveryBridge({ baseUrl: `http://127.0.0.1:${host.address().port}`, secret: 'test-host-key' })
  let srv
  const restartGateway = async () => {
    await srv?.close()
    srv = await createGateway({ workBridge: bridge.work }).startServer({ secret: 'test-owner-key' })
  }
  t.after(() => srv?.close())
  await restartGateway()
  const headers = { authorization: 'Bearer test-owner-key' }
  return {
    home, hostUrl: `http://127.0.0.1:${host.address().port}`,
    sent, received, simulated, driver, extensions, restart, restartGateway, setHostOnline: (online) => { hostOnline = online },
    tasks: () => tasks, store: () => store, workers: () => workers,
    get: (after = 0, authorized = true) => fetch(`${srv.url}/gateway/work?after=${after}`, {
      headers: authorized ? headers : {},
    }),
    settings: (authorized = true) => fetch(`${srv.url}/gateway/work/settings`, { headers: authorized ? headers : {} }),
    act: (work, cardId, actionId, comment, authorized = true) => fetch(`${srv.url}/gateway/work/actions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(authorized ? headers : {}) },
      body: JSON.stringify({ taskId: work.taskId, cardId, actionId, comment }),
    }),
    acknowledge: (receipts, authorized = true) => fetch(`${srv.url}/gateway/work/receipts`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(authorized ? headers : {}) },
      body: JSON.stringify({ receipts }),
    }),
  }
}

test('Web settings project real registry entries and non-default limits only for an authorized owner', async (t) => {
  const h = await fixture(t)
  h.workers().configureRuns({ maxConcurrent: 3, dispatchTimeoutMs: 1475 })
  await h.extensions.register({
    id: 'nightly', kind: 'trigger', name: 'Nightly', schedule: '0 2 * * *', endpoint: 'https://example.test/?token=private-bearer',
  })
  await h.extensions.register({
    id: 'docs', kind: 'connector', name: 'Docs', transport: 'mcp', entrypoint: 'https://example.test/?key=private-key',
  })
  assert.equal((await h.settings(false)).status, 403)
  const res = await h.settings()
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('cache-control'), 'no-store')
  const settings = await res.json()
  assert.deepEqual(settings.workerLimits, { maxConcurrent: 3, dispatchTimeoutMs: 1475 })
  assert.deepEqual(settings.drivers, ['dsh'])
  assert.deepEqual(settings.pairedHosts, ['test DSH'])
  assert.equal(settings.extensions.find(({ id }) => id === 'nightly').schedule, '0 2 * * *')
  assert.equal(settings.extensions.find(({ id }) => id === 'docs').transport, 'mcp')
  assert.doesNotMatch(JSON.stringify(settings), /private-|worker\.invalid|example\.test/)
})

async function dispatch(h, goal) {
  return h.workers().dispatch({ goal, text: goal, requestId: goal })
}

async function publish(h, work, input) {
  const result = await h.workers().publishWorkCard({
    taskId: work.taskId, runId: work.work, expectedRevision: (await h.tasks().get(work.taskId)).revision, ...input,
  })
  if (result.status !== 'checking') return result.card ?? result
  // These transport/card contracts start after the quality verdict.
  return h.tasks().finishDeliveryGate(await h.tasks().get(work.taskId), { status: 'passed', findings: [], rounds: 0 })
}

async function read(h, after) {
  const response = await h.get(after)
  assert.equal(response.status, 200)
  return response.json()
}

test('authorized Web diagnostics persist across host and Gateway restart, with distinct turn and task outcomes', async (t) => {
  const h = await fixture(t)
  const work = await dispatch(h, 'Measure a baseline')
  const empty = await dispatch(h, 'Measure missing accounting')
  const response = await h.get(0, false)
  assert.equal(response.status, 403)

  const turns = [
    { endSeq: 1, outcome: 'error', at: Date.now(), durationMs: 400, text: 'sensitive provider failure',
      usage: { steps: 1, meteredSteps: 0, tokens: {} } },
    { endSeq: 2, outcome: 'aborted', at: Date.now(), durationMs: 300 },
    { endSeq: 3, outcome: 'timeout', at: Date.now() },
    { endSeq: 4, outcome: 'completed', final: true, at: Date.now(), durationMs: 800,
      usage: { steps: 1, meteredSteps: 1, tokens: { inputTokens: 11, outputTokens: 4 } } },
  ]
  await h.store().observe(work.work, { turns })
  await h.store().observe(work.work, { turns })
  await h.store().failed(work.work, new DOMException('cookie=dsh-auth=secret', 'TimeoutError'))
  await h.store().observe(empty.work, { turns: [turns[0]] })
  await h.tasks().update(empty.taskId, { status: 'cancelled' })
  const cancelled = (await h.tasks().get(empty.taskId)).cancelledAt
  await h.tasks().addComment(empty.taskId, { body: 'Cancel timestamp must stay stable' })
  const delivery = await publish(h, work, { kind: 'delivery', endSeq: 4, sourceId: 'baseline-delivery', text: 'Complete' })
  await h.store().acknowledge(work.work, 4)
  assert.equal((await h.act(work, delivery.id, 'accept')).status, 200)
  h.restart()
  await h.restartGateway()
  const page = await read(h)
  assert.doesNotMatch(JSON.stringify(page), /sensitive provider failure|dsh-auth=secret/)
  const success = page.tasks.find(({ id }) => id === work.taskId)
  assert.equal(success.status, 'done')
  assert.deepEqual(success.diagnostics.counts, { success: 1, error: 1, cancelled: 1, timeout: 1 })
  assert.equal(success.diagnostics.successRate, 0.25)
  assert.equal(success.diagnostics.meanTurnDurationMs, 500)
  assert.ok(success.diagnostics.taskDurationMs >= 0)
  assert.equal(success.diagnostics.pollIssue.code, 'timeout')
  assert.deepEqual(success.diagnostics.usage, { status: 'partial', steps: 2, meteredSteps: 1, tokens: { inputTokens: 11, outputTokens: 4 } })
  const failed = page.tasks.find(({ id }) => id === empty.taskId)
  assert.equal(failed.status, 'cancelled')
  assert.equal(failed.diagnostics.finishedAt, cancelled)
  assert.equal(failed.diagnostics.successRate, 0)
  assert.deepEqual(failed.diagnostics.usage, { status: 'unavailable', steps: 1 })
})

test('Gateway replaces Worker claims with measured results, including after Task and Gateway restart', async (t) => {
  const h = await fixture(t)
  const root = join(h.home, 'workspace', 'artifacts')
  await mkdir(root, { recursive: true })
  const tap = 'artifacts/run.tap'
  await writeFile(join(root, 'run.tap'), 'TAP version 13\nok 1 - passing\nnot ok 2 - failing\nok 3 - skipped # SKIP later\n1..3\n')
  const work = await dispatch(h, 'Verify stats')
  await h.store().observe(work.work, { turns: [{ endSeq: 10, final: true, text: 'Report ready' }] })
  const claim = { kind: 'test', passed: 99, failed: 0, skipped: 0 }
  const card = await publish(h, work, { endSeq: 10, text: 'See report', artifactRefs: [
    { path: tap, evidence: claim }, { path: 'private.tap', evidence: claim },
    { path: 'https://example.invalid/video.mp4', evidence: { ...claim, kind: 'recording' } },
  ] })
  const expectedRefs = [
    { path: tap, evidence: { kind: 'test', passed: 1, failed: 1, skipped: 1 }, reportedEvidence: claim, verification: { status: 'mismatch' } },
    { path: 'private.tap', verification: { status: 'unverified', reason: 'no_snapshot' } },
    { path: 'https://example.invalid/video.mp4', verification: { status: 'unverified', reason: 'unsupported' } },
  ]
  const initial = await read(h)
  assert.deepEqual(initial.events[0].artifactRefs, expectedRefs)
  assert.deepEqual(initial.tasks[0].artifactRefs, expectedRefs)
  assert.equal((await fetch(`${h.hostUrl}/whale/work/evidence?taskId=${work.taskId}&cardId=${card.id}&index=0`)).status, 403)
  await rm(join(root, 'run.tap'))
  h.restart()
  await h.restartGateway()
  const after = await read(h, initial.after)
  assert.deepEqual(after.events, [])
  assert.deepEqual(after.tasks[0].artifactRefs, expectedRefs)
  assert.deepEqual((await read(h)).events[0].artifactRefs, expectedRefs)
})

test('Web blocks unauthorized actions, durably forwards feedback, and accepts only the current result', async (t) => {
  const h = await fixture(t)
  const [a, b] = await Promise.all([dispatch(h, 'Draft A'), dispatch(h, 'Draft B')])
  await h.store().observe(a.work, { turns: [{ endSeq: 10, final: true, text: 'The first result' }] })
  assert.equal((await h.tasks().get(a.taskId)).status, 'in_progress')
  await assert.rejects(publish(h, a, { endSeq: 9, text: 'Unobserved result' }), /final Worker result/)
  const first = await publish(h, a, { endSeq: 10, text: 'First delivery', artifactRefs: [{ path: 'draft.md', version: '1' }] })
  await h.workers().update({ work: a.work, handledThrough: 10, status: 'delivered' })
  assert.equal((await publish(h, a, { endSeq: 10, text: 'Same final result' })).id, first.id)
  const initial = await read(h)
  assert.deepEqual(initial.events.map((card) => card.id), [first.id])
  assert.deepEqual(initial.events[0].artifactRefs, [{ path: 'draft.md', version: '1' }])
  assert.equal(initial.tasks.find((task) => task.id === a.taskId).status, 'in_review')
  assert.equal(initial.tasks.find((task) => task.id === b.taskId).status, 'in_progress')
  assert.equal((await h.get(0, false)).status, 403)
  assert.equal((await h.get(-1)).status, 400)
  assert.equal((await h.act(a, first.id, 'accept', undefined, false)).status, 403)
  assert.equal((await h.act(b, first.id, 'accept')).status, 409)
  assert.equal((await h.act(a, first.id, 'approve')).status, 400)
  assert.equal((await h.act(a, first.id, 'request_changes')).status, 400)
  await assert.rejects(h.tasks().update(a.taskId, { status: 'done' }), /versioned work card/)
  assert.equal((await h.act(a, first.id, 'request_changes', 'Add a reference')).status, 200)
  assert.equal((await h.act(a, first.id, 'accept')).status, 409)
  const action = (await (await h.act(a, first.id, 'request_changes', 'Add a reference')).json()).decision
  assert.equal(action.replyStatus, 'pending')

  h.simulated.loseNextReceipt = true
  await h.workers().flushWorkReplies()
  assert.equal((await h.tasks().pendingWorkReplies()).length, 1)
  h.restart()
  await h.workers().flushWorkReplies()
  assert.equal((await h.tasks().pendingWorkReplies()).length, 0)
  assert.equal(h.sent.length, 2)
  assert.deepEqual(h.sent[0], h.sent[1])
  assert.deepEqual(h.sent.map((send) => send.session), [a.session, a.session])
  assert.match(h.sent[0].text, /Add a reference/)
  assert.equal(h.received.size, 1)
  assert.equal(h.simulated.creates, 2)
  await h.store().observe(a.work, { turns: [{ endSeq: 20, final: true, text: 'Revised' }] })
  const revised = await publish(h, a, { endSeq: 20, text: 'New delivery' })

  h.setHostOnline(false)
  assert.equal((await h.get(initial.after)).status, 502)
  h.setHostOnline(true)
  await h.restartGateway()
  const replay = await read(h, initial.after)
  assert.deepEqual(replay.events.map((card) => card.id), [first.id, revised.id])
  assert.equal(replay.events[0].decision.replyStatus, 'sent')
  assert.equal('requestId' in replay.events[0].decision, false)
  assert.deepEqual((await read(h, replay.after)).events, [])
  assert.equal((await h.act(a, first.id, 'request_changes', 'Add a reference')).status, 409)
  const accepted = await Promise.all([h.act(a, revised.id, 'accept'), h.act(a, revised.id, 'accept')])
  assert.ok(accepted.every(({ status }) => status === 200))
  assert.deepEqual(await accepted[0].json(), await accepted[1].json())
  assert.equal((await h.tasks().get(a.taskId)).status, 'done')
  assert.equal((await h.tasks().get(b.taskId)).status, 'in_progress')
  assert.equal(h.sent.length, 2)
})

test('a second correction on a different card opens one linked root task without another Worker message', async (t) => {
  const h = await fixture(t)
  const work = await dispatch(h, 'Add a reference')
  await h.store().observe(work.work, { turns: [{ endSeq: 10, final: true, text: 'Draft' }] })
  const first = await publish(h, work, { endSeq: 10, text: 'Draft' })
  assert.equal((await h.act(work, first.id, 'request_changes', 'Add a reference.')).status, 200)
  await h.workers().flushWorkReplies()
  assert.equal(h.sent.length, 1)
  await h.store().observe(work.work, { turns: [{ endSeq: 20, final: true, text: 'Revised' }] })
  const second = await publish(h, work, { endSeq: 20, text: 'Revised' })
  const reject = () => h.act(work, second.id, 'request_changes', 'ADD A REFERENCE!')
  const replies = await Promise.all([reject(), reject()]).then((results) => Promise.all(results.map((res) => res.json())))
  assert.deepEqual(replies[0], replies[1])
  const { rootCauseTaskId } = replies[0].decision
  assert.ok(rootCauseTaskId)
  h.restart()
  await h.workers().flushWorkReplies()
  assert.equal(h.sent.length, 1)
  const roots = (await h.tasks().list()).filter(({ parentTaskId }) => parentTaskId === work.taskId)
  assert.deepEqual(roots.map(({ id }) => id), [rootCauseTaskId])
  const task = await h.tasks().get(work.taskId)
  assert.equal(task.status, 'blocked')
  assert.equal(task.cards.at(-1).quality.rootCauseTaskId, rootCauseTaskId)
  await assert.rejects(h.workers().send({ work: work.work, text: 'try again' }), /根因任务/)
  await assert.rejects(h.workers().dispatch({ taskId: work.taskId, goal: 'retry', text: 'retry' }), /根因任务/)
})

test('business questions allow a known option or a written answer, never a permission action', async (t) => {
  const h = await fixture(t)
  const work = await dispatch(h, 'Choose an outline')
  const options = await publish(h, work, { requestId: 'question-1', text: 'Which outline?', options: ['Short', 'Long'] })
  assert.equal((await h.tasks().get(work.taskId)).status, 'blocked')
  assert.equal((await h.act(work, options.id, 'allow')).status, 400)
  assert.equal((await h.act(work, options.id, 'opt-3')).status, 400)
  assert.equal((await h.act(work, options.id, 'opt-2')).status, 200)
  await assert.rejects(publish(h, work, { requestId: 'question-2', text: 'Too early' }), /status changed/)
  await h.workers().flushWorkReplies()
  assert.match(h.sent[0].text, /Long/)
  const freeform = await publish(h, work, { requestId: 'question-2', text: 'Which section should go first?' })
  assert.equal((await h.act(work, freeform.id, 'answer', 'Methods')).status, 200)
  await h.workers().flushWorkReplies()
  assert.match(h.sent[1].text, /Methods/)
  assert.equal(h.sent[0].session, h.sent[1].session)
})

test('a stale publisher or a cancelled Task cannot create an actionable card', async (t) => {
  const h = await fixture(t)
  const work = await dispatch(h, 'Review before cancellation')
  const expectedRevision = (await h.tasks().get(work.taskId)).revision
  await h.tasks().update(work.taskId, { title: 'New title' })
  await h.store().observe(work.work, { turns: [{ endSeq: 10, final: false }] })
  await assert.rejects(publish(h, work, { endSeq: 10, text: 'Still running' }), /final Worker result/)
  await h.store().observe(work.work, { turns: [{ endSeq: 20, final: true }] })
  await assert.rejects(publish(h, work, { endSeq: 20, text: 'Stale delivery', expectedRevision }), /revision/)
  const card = await publish(h, work, { endSeq: 20, text: 'Current delivery' })
  await h.tasks().update(work.taskId, { status: 'cancelled' })
  assert.equal((await h.act(work, card.id, 'accept')).status, 409)
  await assert.rejects(publish(h, work, { requestId: 'cancelled-question', text: 'Do you still need this?' }), /status changed/)
  assert.equal(h.sent.length, 0)
})

test('only a receipt for the promised current Web delivery fulfills a promise, independent of review', async (t) => {
  const h = await fixture(t)
  const work = await dispatch(h, 'Produce the reviewed draft')
  const { taskId } = work
  const promise = await h.tasks().setPromise({
    taskId, outcome: 'Reviewed draft', dueAt: '2026-11-19T12:00:00Z', messageRef: 'I will send the reviewed draft',
    requestId: 'promise-reviewed-draft',
  })
  await h.store().observe(work.work, { turns: [{ endSeq: 10, final: true, text: 'Unreviewed' }] })
  const draft = await publish(h, work, { endSeq: 10, text: 'Working draft' })
  assert.equal((await read(h)).tasks[0].deliveryReceipt, undefined)
  assert.equal((await (await h.acknowledge([{ taskId, cardId: draft.id }])).json()).fulfilled, 0)
  assert.equal((await h.act(work, draft.id, 'request_changes', 'Please review the result')).status, 200)
  await h.workers().flushWorkReplies()
  await h.store().observe(work.work, { turns: [{ endSeq: 20, final: true, text: 'Reviewed' }] })
  await assert.rejects(publish(h, work, { endSeq: 20, text: 'Reviewed draft', promiseId: 'obsolete' }), /current open promise/)
  const delivery = await publish(h, work, { endSeq: 20, text: 'Reviewed draft', promiseId: promise.id })
  h.restart()
  const workPage = await read(h)
  assert.equal(workPage.tasks[0].deliveryReceipt, delivery.id)
  assert.equal(workPage.tasks[0].promise.status, 'open')
  const receipt = [{ taskId, cardId: delivery.id }]
  assert.equal((await h.acknowledge(receipt, false)).status, 403)
  assert.equal((await h.acknowledge(null)).status, 400)
  const acknowledged = await (await h.acknowledge(receipt)).json()
  assert.equal(acknowledged.fulfilled, 1)
  assert.equal((await (await h.acknowledge(receipt)).json()).fulfilled, 0)
  assert.equal(await h.tasks().nextPromiseWakeAt(), null)
  const task = await h.tasks().get(taskId)
  assert.equal(task.status, 'in_review')
  assert.equal(task.promises[0].status, 'delivered')
  assert.equal(task.promises[0].deliveryId, delivery.id)
  assert.equal((await h.act(work, delivery.id, 'accept')).status, 200)
  assert.equal((await h.tasks().get(taskId)).status, 'done')
})

test('a native DSH business question persists before waiting and sends its answer only to the original run', async (t) => {
  const h = await fixture(t)
  const work = await dispatch(h, 'Write the announcement after asking for its title')
  const task = await h.tasks().get(work.taskId)
  const { sessionId, promptRequestId } = task.dispatch
  const question = { id: 'title', question: 'What should the announcement be called?' }
  const callId = 'native-tool-call'
  const events = [
    { type: 'user/message', data: { source: { kind: 'user', rpcId: promptRequestId } } },
    { type: 'tool/call', data: { name: 'ask_user_question', callId, arguments: JSON.stringify({ questions: [question] }) } },
  ]
  const abort = new AbortController()
  const request = {
    agent: { session: { header: { id: sessionId }, snapshotEvents: () => events } },
    questions: [question], signal: abort.signal,
  }
  const questions = nativeQuestionBridge(h.workers())
  assert.equal(await questions.ask({
    ...request, questions: [{ ...question, intent: { kind: 'approval' } }],
  }, () => 'native approval'), 'native approval')
  assert.equal(await questions.ask({
    ...request, agent: { session: { header: { id: 'another-session' }, snapshotEvents: () => events } },
  }, () => 'untracked'), 'untracked')
  assert.equal((await read(h)).events.length, 0)

  const stored = Promise.withResolvers()
  const publishCard = h.tasks().publishWorkCard.bind(h.tasks())
  h.tasks().publishWorkCard = async (...args) => {
    const card = await publishCard(...args)
    stored.resolve(card)
    return card
  }
  const waiting = questions.ask(request, () => assert.fail('Native business question should be bridged'))
  const card = await Promise.race([waiting, stored.promise])
  const page = await read(h)
  assert.equal(page.tasks[0].status, 'blocked')
  assert.equal(page.events[0].id, card.id)
  assert.equal(page.events[0].nativeQuestion, undefined)
  const text = 'Harbor launch; make it two lines'
  assert.equal((await h.act(work, card.id, 'answer', text, false)).status, 403)
  assert.equal((await h.act(work, card.id, 'answer', text)).status, 200)
  const pending = (await h.tasks().pendingWorkReplies())[0]
  let running = true
  const remote = {
    fetchHistory: async (id) => { assert.equal(id, sessionId); return { running, events } },
    send: async () => assert.fail('Do not send a follow-up while the native tool is waiting'),
  }
  assert.deepEqual(await questions.reply(remote, sessionId, pending), { accepted: false })
  const answer = { answers: [{ id: 'title', selected: [], custom: text }] }
  assert.deepEqual(await waiting, answer)
  assert.deepEqual(await questions.reply(remote, sessionId, pending), { accepted: false })

  // Check the native tool's durable result before marking the Web reply sent.
  events.push({ type: 'tool/result', data: { message: {
    toolCallId: callId, content: [{ type: 'text', text: JSON.stringify(answer) }],
  } } })
  assert.deepEqual(await questions.reply(remote, sessionId, pending), { accepted: true })

  // A cold session can no longer return an open blocking call. Recover using
  // only the original session and idempotent card request, after reloading disk.
  h.restart()
  running = false
  events.pop()
  const recovered = nativeQuestionBridge(h.workers())
  const deliveries = []
  remote.send = async (...args) => { deliveries.push(args); return { accepted: true } }
  const retry = (await h.tasks().pendingWorkReplies())[0]
  assert.deepEqual(await recovered.reply(remote, sessionId, retry), { accepted: true })
  assert.equal(deliveries[0][0], sessionId)
  assert.match(deliveries[0][1], /Harbor launch; make it two lines/)
  assert.deepEqual(deliveries[0][2], { requestId: pending.decision.requestId, mode: 'queue' })
  await h.tasks().markWorkReplySent(retry)
  assert.deepEqual(await h.tasks().pendingWorkReplies(), [])
  abort.abort()
})

test('remote native questions replay by paired origin and settle only on the original tool call', async (t) => {
  const h = await fixture(t)
  const work = await dispatch(h, 'Ask the remote question')
  const { sessionId, promptRequestId, target } = (await h.tasks().get(work.taskId)).dispatch
  const question = { id: 'color', question: 'Which color?', options: [{ label: 'Blue' }, { label: 'Red' }] }
  const callId = 'remote-tool-call'
  const answer = { answers: [{ id: question.id, selected: ['Blue'] }] }
  const events = [
    { type: 'user/message', data: { source: { kind: 'user', rpcId: promptRequestId } } },
    { type: 'tool/call', data: { name: 'ask_user_question', callId, arguments: JSON.stringify({ questions: [question] }) } },
  ]
  const receipts = []
  let sessionScope = {}
  const remote = {
    origin: target,
    connections: 0,
    async fetchHistory(id) { assert.equal(id, sessionId); return { events, running: false, ...sessionScope } },
    async answerContinuedQuestion(...args) { receipts.push(args); return true },
    async send() { assert.fail('Do not fall back to a text prompt for a remote call') },
    openQuestionEvents(accept) {
      this.connections++
      this.abort = new AbortController()
      const controller = this.abort
      this.emit = (id, request) => accept(id, request, controller.signal)
      return { ready: Promise.resolve(true), stop: () => controller.abort(), get stopped() { return controller.signal.aborted } }
    },
  }
  const wrongHost = { ...remote, origin: 'http://other.invalid' }
  let bridge = nativeQuestionBridge(h.workers())
  t.after(() => bridge.stop())
  const request = { questions: [question], wait: { callId, timed: true } }
  await bridge.watch(wrongHost)
  assert.equal(await wrongHost.emit(sessionId, request), undefined)
  await bridge.watch(remote)
  assert.equal(await remote.emit('whale-work-unrelated', request), undefined)
  assert.equal(await remote.emit(sessionId, { questions: [{ ...question, intent: { kind: 'approval' } }] }), undefined)
  assert.equal(await remote.emit(sessionId, { ...request, wait: { ...request.wait, callId: 'wrong-call' } }), undefined)
  sessionScope = { origin: 'subagent', parentSessionId: 'another-session' }
  assert.equal(await remote.emit(sessionId, request), undefined)
  sessionScope = {}
  events.reverse()
  assert.equal(await remote.emit(sessionId, request), undefined)
  events.reverse()
  events.push({ ...events[1], data: { ...events[1].data, callId: 'ambiguous-call' } })
  assert.equal(await remote.emit(sessionId, { questions: [question] }), undefined)
  events.pop()
  assert.equal((await read(h)).events.length, 0)

  const published = Promise.withResolvers()
  const publish = h.tasks().publishWorkCard.bind(h.tasks())
  h.tasks().publishWorkCard = async (...args) => {
    const card = await publish(...args)
    published.resolve(card)
    return card
  }
  const originalDelivery = remote.emit(sessionId, request)
  const card = await published.promise
  assert.deepEqual(card.nativeQuestion, { callId, questionId: question.id, targetOrigin: target, timed: true })
  const [publicCard] = (await read(h)).events
  assert.equal(publicCard.id, card.id)
  assert.equal(publicCard.text, question.question)
  assert.match(publicCard.answerHint, /补充消息发回原 Worker 会话/)
  assert.equal(publicCard.nativeQuestion, undefined)
  bridge.stop()
  assert.equal(await originalDelivery, undefined)
  h.restart()
  assert.equal((await h.act(work, card.id, 'opt-1')).status, 200)
  const pending = (await h.tasks().pendingWorkReplies())[0]
  bridge = nativeQuestionBridge(h.workers())
  bridge.sync(new Map([[target, remote]]), new Set([target]))
  assert.equal(remote.connections, 2)
  assert.deepEqual(await bridge.reply(wrongHost, sessionId, pending), { accepted: false })
  sessionScope = { parentSessionId: 'another-session' }
  assert.deepEqual(await bridge.reply(remote, sessionId, pending), { accepted: false })
  sessionScope = {}
  assert.deepEqual(await remote.emit(sessionId, request), answer)
  assert.deepEqual((await read(h)).events.map(({ id }) => id), [card.id])

  events.push({ type: 'tool/result', data: { message: {
    toolCallId: callId, content: [{ type: 'text', text: JSON.stringify({ pending: true, callId }) }],
  } } })
  assert.equal(await remote.emit(sessionId, request), undefined)
  assert.deepEqual(await bridge.reply(remote, sessionId, pending), { accepted: false })
  assert.deepEqual(receipts, [[sessionId, callId, answer]])
  events.push({ type: 'user/message', data: {
    source: { kind: 'user-question-reply', callId },
    content: [{ type: 'text', text: JSON.stringify(answer) }],
  } })
  assert.deepEqual(await bridge.reply(remote, sessionId, pending), { accepted: true })
  assert.deepEqual(await bridge.reply(remote, sessionId, { ...pending,
    decision: { nativeAnswer: { id: question.id, selected: ['Red'] } } }), { accepted: false })
  assert.equal(receipts.length, 1)
  await h.tasks().markWorkReplySent(pending)
  assert.deepEqual(await h.tasks().pendingWorkReplies(), [])
  assert.equal(h.simulated.creates, 1)
})

test('only a confirmed abort falls back to an idempotent prompt in the original remote session', async (t) => {
  const h = await fixture(t)
  const work = await dispatch(h, 'Ask before proceeding')
  const { dispatch: { sessionId, target }, revision } = await h.tasks().get(work.taskId)
  const callId = 'aborted-call'
  const card = await h.tasks().publishWorkCard({
    taskId: work.taskId, runId: work.work, expectedRevision: revision, kind: 'question',
    sourceId: callId, text: 'Which color?', options: ['Blue'], nativeQuestion: { callId, questionId: 'color', targetOrigin: target, timed: true },
  })
  assert.equal((await h.act(work, card.id, 'opt-1', 'Use navy')).status, 200)
  assert.equal((await h.act(work, card.id, 'answer', 'Use red')).status, 409)
  const call = { type: 'tool/call', data: { callId, name: 'ask_user_question', arguments: '{"questions":[{"id":"color"}]}' } }
  const result = { type: 'tool/result', data: { message: { toolCallId: callId, isError: true }, error: { code: 'TOOL_OUTCOME_UNKNOWN' } } }
  let nativeAttempts = 0
  const remote = {
    origin: target,
    async fetchHistory(id) { assert.equal(id, sessionId); return { running: true, events: [call, result] } },
    async answerContinuedQuestion() { nativeAttempts++; return false },
    send: (id, ...args) => h.driver.send({ sessionId: id }, ...args),
  }
  h.driver.replyNativeQuestion = (handle, pending) => nativeQuestionBridge(h.workers()).reply(remote, handle.sessionId, pending)
  h.restart()
  await h.workers().flushWorkReplies()
  assert.equal(h.sent.length, 0)
  assert.equal(nativeAttempts, 1)

  result.data.error.code = 'ASK_ABORTED'
  h.simulated.loseNextReceipt = true
  await h.workers().flushWorkReplies()
  assert.equal((await read(h)).events[0].decision.replyStatus, 'pending')
  h.restart()
  await h.workers().flushWorkReplies()
  assert.equal((await h.act(work, card.id, 'opt-1', 'Use navy')).status, 200)
  await h.workers().flushWorkReplies()
  assert.equal((await read(h)).events[0].decision.replyStatus, 'sent')
  assert.deepEqual(h.sent, Array(2).fill({
    session: sessionId, text: '用户通过任务卡回答了「Which color?」：\nBlue：Use navy', requestId: `whale-card-${card.id}`, mode: 'queue',
  }))
  assert.equal(h.received.size, 1)
  assert.equal(h.simulated.creates, 1)
  assert.equal(nativeAttempts, 1)
})
