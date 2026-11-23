import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TaskStore } from '../host/plugins/task/index.mjs'
import { workReviewFeedback } from '../host/protocol/task.mjs'
import { WorkStore, pollWork } from '../host/plugins/worker/store.mjs'
import { WorkerRegistry } from '../host/plugins/worker/registry.mjs'
import { registerMainTools } from '../host/plugins/worker/tools.mjs'

async function fixture(t, maxConcurrent = 6) {
  const home = await mkdtemp(join(tmpdir(), 'wg-review-cycle-'))
  const tasks = new TaskStore(home), store = new WorkStore(home)
  const registry = new WorkerRegistry(store, { maxConcurrent })
  registry.setTasks(tasks)
  const histories = new Map(), sent = [], reviews = [], tools = new Map()
  const driver = {
    kind: 'dsh',
    async resolveDispatchTarget() { return 'http://worker.invalid' },
    async createDispatchSession({ sessionId }) { histories.set(sessionId, []); return sessionId },
    async sendDispatch() { return { accepted: true } },
    async spawn() { throw new Error('Unexpected legacy dispatch') },
    async abort() {},
    async send(handle, text, { requestId }) { sent.push({ sessionId: handle.sessionId, text, requestId }); return { accepted: true } },
    async read(handle, { afterSeq = -1 }) {
      const turns = histories.get(handle.sessionId)
      return { turns: turns.filter(({ endSeq }) => endSeq > afterSeq), throughSeq: turns.at(-1)?.endSeq ?? 0 }
    },
  }
  registry.registerDriver(driver)
  registry.setDeliveryReviewer(async (input) => { reviews.push(input); return { findings: [] } })
  const dispose = registerMainTools({ tasks, tools: { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name) } } }, registry)
  t.after(async () => { dispose(); registry.dispose(); await store.tail; await rm(home, { recursive: true, force: true }) })
  const start = (requestId) => registry.dispatch({ goal: requestId, text: 'Compute 7 + 8 in one line', requestId })
  const result = (work, endSeq, text = '15') => histories.get(work.session).push({ turn: endSeq / 10, endSeq, text, final: true })
  const read = (work) => tools.get('work_read').execute({ work: work.taskId })
  const deliver = (work) => tools.get('deliver').execute({ work: work.taskId, text: '15' })
  const publish = async (work) => {
    await read(work)
    assert.equal((await deliver(work)).status, 'checking')
    await registry.flushDeliveryGate()
    const task = await tasks.get(work.taskId)
    return task.cards.find(({ id }) => id === task.currentCardId)
  }
  const reject = async (work, card, comment) => {
    await tasks.actOnWorkCard({ taskId: work.taskId, cardId: card.id, actionId: 'request_changes', comment })
    await registry.flushWorkReplies()
  }
  return { tasks, store, registry, histories, sent, reviews, start, result, read, deliver, publish, reject }
}

test('a recovered review parse failure persists diagnostics without a repair round or Worker message', async t => {
  const h = await fixture(t)
  let calls = 0
  h.registry.setDeliveryReviewer(async () => { if (++calls === 1) throw new SyntaxError('private response'); return { findings: [] } })
  const work = await h.start('review-retry')
  h.result(work, 10)
  const card = await h.publish(work)
  assert.equal(card.quality.status, 'passed')
  assert.equal(card.quality.rounds, 0)
  assert.equal(card.quality.reviewDiagnostics[0].stage, 'parse')
  assert.equal(card.quality.reviewDiagnostics[1].status, 'ok')
  assert.equal(h.sent.length, 0)
  const reopened = new TaskStore(h.tasks.home)
  assert.equal((await reopened.get(work.taskId)).cards[0].quality.reviewDiagnostics.length, 2)
})

test('exhausted review retries persist the reason before entering one repair round', async t => {
  const h = await fixture(t)
  let calls = 0
  h.registry.setDeliveryReviewer(async () => { calls++; throw new SyntaxError('private response') })
  const work = await h.start('review-exhausted')
  h.result(work, 10)
  await h.read(work)
  await h.deliver(work)
  await h.registry.flushDeliveryGate()
  const task = await new TaskStore(h.tasks.home).get(work.taskId)
  assert.equal(task.deliveryGate.phase, 'repair')
  assert.equal(task.deliveryGate.round, 1)
  assert.equal(calls, 2)
  assert.equal(task.deliveryGate.reviewDiagnostics.length, 2)
  assert.equal(task.deliveryGate.reviewDiagnostics[1].reason, 'invalid_json')
})

test('browser failure diagnostics survive reopening a private repair gate', async t => {
  const h = await fixture(t)
  h.registry.setDeliveryReviewer(async () => ({ findings: [], ui: 'app' }))
  const work = await h.start('browser-diagnostics')
  h.result(work, 10)
  await h.read(work)
  await h.deliver(work)
  await h.registry.flushDeliveryGate()
  const task = await new TaskStore(h.tasks.home).get(work.taskId)
  assert.equal(task.deliveryGate.phase, 'repair')
  assert.equal(task.deliveryGate.round, 1)
  assert.equal(task.deliveryGate.uiTesting.diagnostics.length, 5)
  assert.ok(task.deliveryGate.uiTesting.diagnostics.every(({ stage }) => stage === 'validation'))
})

test('reject -> revised result exposes the decision and publishes a fresh independently checked delivery', async (t) => {
  const h = await fixture(t)
  const work = await h.start('first')
  h.result(work, 10)
  const first = await h.publish(work)
  assert.equal(first.quality.status, 'passed')
  assert.equal((await h.read(work)).reviewFeedback, undefined)
  await h.reject(work, first, 'Keep the answer on one short line')
  const rejected = await h.tasks.get(work.taskId)
  assert.equal(workReviewFeedback(rejected).actionId, 'request_changes')
  assert.match(await h.tasks.formatSnapshot(), /Keep the answer on one short line/)
  assert.equal(h.sent[0].sessionId, work.session)
  assert.match(h.sent[0].text, /Keep the answer on one short line/)
  h.result(work, 20)
  const read = await h.read(work)
  assert.equal(read.reviewFeedback.text, 'Keep the answer on one short line')
  assert.equal(read.reviewFeedback.replyStatus, 'sent')
  assert.match(read.reviewFeedback.nextStep, /即使结果内容相同/)
  assert.equal((await h.deliver(work)).status, 'checking')
  assert.equal((await h.tasks.get(work.taskId)).cards.length, 1)
  await h.registry.flushDeliveryGate()
  const task = await h.tasks.get(work.taskId), second = task.cards.at(-1)
  assert.equal(task.status, 'in_review')
  assert.notEqual(second.id, first.id)
  assert.equal(second.endSeq, 20)
  assert.equal(second.quality.status, 'passed')
  assert.equal(h.reviews.length, 2)
  assert.equal(h.reviews[1].cardReplies[0].user, 'Keep the answer on one short line')
  assert.equal(workReviewFeedback(task), undefined)
  assert.doesNotMatch(await h.tasks.formatSnapshot(), /reviewFeedback/)
})

test('rejected delivery replay requires a fresh revision read, including after a memory-only preview', async t => {
  const h = await fixture(t)
  const work = await h.start('code-177-replay')
  h.result(work, 10)
  const first = await h.publish(work)
  await h.reject(work, first, 'Put the result first, then one reason')
  for (const revised of [false, true]) {
    if (revised) {
      h.result(work, 20)
      h.result(work, 30, 'Memory updated; the conclusion remains 15.')
      await pollWork(h.store, h.registry)
    }
    const replay = await h.deliver(work)
    assert.equal(replay.ok, false)
    assert.match(replay.error, /rejected.*work_read.*deliver/)
    const task = await h.tasks.get(work.taskId)
    assert.equal(task.cards.length, 1)
    assert.equal(task.currentCardId, first.id)
    assert.equal(task.deliveryGate, undefined)
  }
  await h.read(work)
  assert.equal((await h.deliver(work)).status, 'checking')
  await h.registry.flushDeliveryGate()
  const task = await h.tasks.get(work.taskId), second = task.cards.at(-1)
  assert.notEqual(second.id, first.id)
  assert.equal(second.endSeq, 30)
  assert.equal(second.text, first.text)
  assert.equal(second.quality.status, 'passed')
  assert.equal(h.reviews.length, 2)
  await h.tasks.actOnWorkCard({ taskId: work.taskId, cardId: second.id, actionId: 'accept' })
  assert.equal((await h.tasks.get(work.taskId)).status, 'done')
})

test('identical retries retain an in-flight gate and an undecided published delivery', async t => {
  const h = await fixture(t)
  const work = await h.start('pending-idempotency')
  h.result(work, 10)
  await h.read(work)
  for (let i = 0; i < 2; i++) assert.equal((await h.deliver(work)).status, 'checking')
  assert.equal(h.reviews.length, 0)
  await h.registry.flushDeliveryGate()
  const first = (await h.tasks.get(work.taskId)).cards.at(-1)
  for (let i = 0; i < 2; i++) {
    const replay = await h.deliver(work)
    assert.equal(replay.status, 'published')
    assert.equal(replay.card.id, first.id)
  }
  assert.equal((await h.tasks.get(work.taskId)).cards.length, 1)
  assert.equal(h.reviews.length, 1)
})

test('Worker wake context exposes pending user rejection ahead of an unrelated memory acknowledgement', async t => {
  const h = await fixture(t, 1)
  const work = await h.start('rejected-wake')
  h.result(work, 10)
  const card = await h.publish(work)
  await h.reject(work, card, 'Put the result first; check http://127.0.0.1:3000/private')
  h.result(work, 20, '已记录新的茶偏好；没有新的执行动作。')
  await pollWork(h.store, h.registry)
  const queued = await h.start('waiting-for-revision')
  assert.equal(queued.queued, true)
  const notice = await h.store.context({ tasks: h.tasks })
  const focus = JSON.parse(notice.split('\n')[0])
  assert.equal(focus.work, work.taskId)
  assert.equal(focus.reviewFeedback.actionId, 'request_changes')
  assert.equal(focus.reviewFeedback.replyStatus, 'sent')
  assert.match(focus.reviewFeedback.text, /\[内部地址\]/)
  assert.doesNotMatch(notice, /127\.0\.0\.1/)
  assert.match(focus.reviewFeedback.nextStep, /work_read.*deliver/)
  assert.match(notice, /已记录新的茶偏好/)
  assert.doesNotMatch(await h.store.context(), /reviewFeedback/)
  await assert.rejects(h.store.context({ tasks: { get: async () => { throw Error('unavailable') } } }), /unavailable/)
  await h.publish(work)
  await h.registry.recoverDispatches()
  assert.equal((await h.tasks.get(queued.taskId)).dispatch.phase, 'indexed')
  assert.doesNotMatch(await h.store.context({ tasks: h.tasks }), /reviewFeedback/)
})

test('two user rejection cycles retain the original run and each re-enter the quality gate', async (t) => {
  const h = await fixture(t)
  const work = await h.start('repeat')
  h.result(work, 10)
  let card = await h.publish(work)
  for (let round = 1; round <= 2; round++) {
    await h.reject(work, card, `Revision ${round}`)
    assert.equal((await h.read(work)).reviewFeedback.text, `Revision ${round}`)
    h.result(work, (round + 1) * 10)
    card = await h.publish(work)
  }
  await h.tasks.actOnWorkCard({ taskId: work.taskId, cardId: card.id, actionId: 'accept' })
  const task = await h.tasks.get(work.taskId)
  assert.equal(task.status, 'done')
  assert.equal(task.cards.length, 3)
  assert.equal(new Set(task.cards.map(({ id }) => id)).size, 3)
  assert.deepEqual(task.runIds, [work.work])
  assert.equal(h.histories.size, 1)
  assert.equal(h.sent.length, 2)
  assert.equal(h.reviews.length, 3)
  assert.deepEqual(h.reviews[2].cardReplies.map(({ user }) => user), ['Revision 1', 'Revision 2'])
  assert.equal((await h.read(work)).reviewFeedback, undefined)
})

test('v3 repeated rejection escalates once instead of retrying, and releases execution admission', async t => {
  const h = await fixture(t, 1)
  const work = await h.start('repeated-finding')
  h.result(work, 10)
  let card = await h.publish(work)
  await h.reject(work, card, 'The result still omits the requested units')
  h.result(work, 20)
  card = await h.publish(work)
  await h.reject(work, card, 'The result still omits the requested units')
  const task = await h.tasks.get(work.taskId)
  assert.equal(task.status, 'blocked')
  assert.ok(task.deliveryEscalation.taskId)
  assert.equal(h.sent.length, 1)
  assert.equal((await h.read(work)).reviewFeedback, undefined)
  h.result(work, 30)
  await h.read(work)
  assert.equal((await h.deliver(work)).ok, false)
  assert.equal((await h.start('after-escalation')).queued, undefined)
  await h.registry.recoverDispatches()
  assert.equal((await h.tasks.list()).filter(task => task.parentTaskId === work.taskId).length, 1)
})

test('awaiting user review does not starve direct dispatch or FIFO recovery, but running work still occupies a slot', async (t) => {
  const h = await fixture(t, 1)
  const first = await h.start('review-one')
  h.result(first, 10)
  const second = await h.start('review-two')
  assert.equal(second.queued, true)
  const third = await h.start('next')
  assert.equal(third.queued, true)
  await h.publish(first)
  await h.registry.recoverDispatches()
  const secondTask = await h.tasks.get(second.taskId)
  assert.equal(secondTask.dispatch.phase, 'indexed')
  assert.equal((await h.tasks.get(third.taskId)).dispatch.phase, 'planned')
  const secondRun = { ...second, work: secondTask.dispatch.runId, session: secondTask.dispatch.sessionId }
  h.result(secondRun, 10)
  await h.publish(secondRun)
  await h.registry.recoverDispatches()
  assert.equal((await h.tasks.get(third.taskId)).dispatch.phase, 'indexed')
  const thirdTask = await h.tasks.get(third.taskId)
  h.result({ session: thirdTask.dispatch.sessionId }, 10)
  await h.publish({ ...third, work: thirdTask.dispatch.runId, session: thirdTask.dispatch.sessionId })
  const direct = await h.start('direct-after-review')
  assert.equal(direct.accepted, true)
  assert.equal((await h.tasks.get(direct.taskId)).dispatch.phase, 'indexed')
})

test('rejection feedback does not bypass unread-result, pending-reply or stale-result guards', async (t) => {
  const h = await fixture(t)
  assert.equal(workReviewFeedback(undefined), undefined)
  const work = await h.start('guards')
  h.result(work, 10)
  assert.equal((await h.deliver(work)).ok, false)
  const card = await h.publish(work)
  await h.tasks.actOnWorkCard({ taskId: work.taskId, cardId: card.id, actionId: 'request_changes', comment: 'Revise' })
  h.result(work, 20)
  await h.read(work)
  assert.equal((await h.deliver(work)).ok, false)
  await h.registry.flushWorkReplies()
  assert.equal((await h.deliver(work)).status, 'checking')
  await h.registry.flushDeliveryGate()
  await assert.rejects(h.tasks.actOnWorkCard({ taskId: work.taskId, cardId: card.id, actionId: 'accept' }), /current|superseded/i)
})
