import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryService } from '../host/plugins/memory/index.mjs'
import { createWorkspaceMemoryProvider } from '../host/plugins/memory-workspace/index.mjs'
import { TaskStore } from '../host/plugins/task/index.mjs'
import { WorkStore } from '../host/plugins/worker/store.mjs'
import { WorkerRegistry } from '../host/plugins/worker/registry.mjs'
import { activityPage } from '../host/protocol/activity.mjs'
import { selectActivityTail } from '../app/src/components/work/activity-state.ts'

test('memory additions and revocations do not wake a stopped delivery or replace its retained result and tail', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'whale-memory-result-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const memory = new MemoryService()
  memory.registerProvider(createWorkspaceMemoryProvider({ workspace: home }))
  let tasks = new TaskStore(home)
  let task = await tasks.prepareDispatch({ goal: 'Sunday plan', text: 'Plan Sunday', target: 'worker', requestId: 'sunday' })
  for (const phase of ['reserved', 'creating', 'created', 'sending', 'accepted', 'indexed']) task = await tasks.advanceDispatch(task, phase)
  let store = new WorkStore(home)
  const run = await store.track({ id: task.dispatch.runId, taskId: task.id, target: 'worker', session: task.dispatch.sessionId, goal: task.goal, memorySeq: 0 })
  const sent = []
  let emit, seq = 0, workers, detachMemory
  const initialize = () => {
    workers = new WorkerRegistry(store)
    workers.setTasks(tasks)
    workers.registerDriver({
      kind: 'dsh', capabilities: { followup: true, steer: true, streamingEvents: true },
      async spawn() {}, async read() {}, async abort() {},
      subscribe(_handle, listener) { emit = listener; return () => {} },
      async send(_handle, text, options) {
        sent.push({ text, ...options })
        if (options.mode === 'followup') {
          emit({ type: 'worker/started', seq: ++seq, turn: 2 })
          emit({ type: 'worker/activity', seq: ++seq, turn: 2, activity: { kind: 'assistant', text: 'Memory update acknowledged.', key: 'ack', final: true } })
          emit({ type: 'worker/turn_completed', seq: ++seq, turn: 2, text: 'Memory update acknowledged.', final: true, outcome: 'completed' })
        }
        return { accepted: true }
      },
    })
    detachMemory = workers.setMemory(memory)
  }
  initialize()
  t.after(() => { detachMemory(); workers.dispose() })
  workers.watchActivity(run)
  const result = 'Sunday: morning walk, afternoon museum, evening dinner.'
  emit({ type: 'worker/started', seq: ++seq, turn: 1 })
  emit({ type: 'worker/progress', seq: ++seq, turn: 1, summary: 'Checked opening hours.' })
  emit({ type: 'worker/activity', seq: ++seq, turn: 1, activity: { kind: 'assistant', text: result, key: 'result', final: true } })
  emit({ type: 'worker/turn_completed', seq: ++seq, turn: 1, text: result, final: true, outcome: 'completed' })
  await store.tail
  await store.acknowledge(run.id, seq, undefined, { read: true })
  await tasks.stageDelivery({ taskId: task.id, runId: run.id, expectedRevision: task.revision,
    sourceId: 'sunday-result', text: result, endSeq: seq })
  const card = await tasks.finishDeliveryGate(await tasks.get(task.id), { status: 'passed', rounds: 0, findings: [] })
  const page = async () => activityPage((await store.list()).find(({ id }) => id === run.id), await tasks.get(task.id), 0, true)
  const retained = await page()
  assert.equal(retained.running, false)
  assert.equal(retained.fallback.text, result)
  assert.ok((await store.list())[0].active)
  assert.equal((await tasks.get(task.id)).status, 'in_review')
  await workers.flushMemory()
  assert.equal(sent.length, 0)

  const fact = await memory.facts.change({ op: 'create', name: 'Favorite cup', description: 'Green cup.' }, { kind: 'user_said', ref: 'web:memory' })
  await workers.memoryFlush
  await store.tail
  let after = await page()
  assert.equal(after.fallback.text, result, 'A memory acknowledgment replaced the retained Sunday plan')
  assert.deepEqual(selectActivityTail(after), selectActivityTail(retained))
  assert.equal(after.running, false)
  assert.equal(sent.length, 0)
  assert.equal((await store.list())[0].memorySeq, 0)

  detachMemory()
  workers.dispose()
  store = new WorkStore(home)
  tasks = new TaskStore(home)
  initialize()
  workers.watchActivity((await store.list())[0])
  const revoked = await memory.facts.change({ op: 'revoke', id: fact.id, revision: fact.revision }, { kind: 'user_said', ref: 'web:memory' })
  await workers.memoryFlush
  await store.tail
  after = await page()
  assert.equal(after.fallback.text, result)
  assert.deepEqual(selectActivityTail(after), selectActivityTail(retained))
  assert.equal(sent.length, 0)
  const unchanged = await tasks.get(task.id)
  assert.equal(unchanged.status, 'in_review')
  assert.deepEqual(unchanged.cards.find(({ id }) => id === card.id), card)

  emit({ type: 'worker/started', seq: ++seq, turn: 2 })
  await store.tail
  await workers.flushMemory()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].mode, 'steer')
  assert.match(sent[0].text, /已撤回/)
  assert.doesNotMatch(sent[0].text, /Green cup/)
  assert.equal((await store.list())[0].memorySeq, revoked.seq)
  const revision = 'Revised Sunday plan: outdoor picnic.'
  emit({ type: 'worker/turn_completed', seq: ++seq, turn: 2, text: revision, final: true, outcome: 'completed' })
  await store.tail
  assert.equal((await page()).fallback.text, revision)
})
