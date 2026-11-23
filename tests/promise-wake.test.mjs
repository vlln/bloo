import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TaskStore } from '../host/plugins/task/index.mjs'
import { startPromiseWakes } from '../host/lib/promise-wake.mjs'

const base = Date.parse('2026-11-19T12:00:00Z')
const at = (offset) => new Date(base + offset).toISOString()

function clock() {
  let ms = base
  let id = 0
  const timers = new Map()
  return {
    now: () => ms,
    setTimer(fn, delay) {
      timers.set(++id, { fn, time: ms + delay })
      return id
    },
    clearTimer(timer) { timers.delete(timer) },
    due: () => timers.values().next().value?.time,
    async advance(offset) {
      ms = base + offset
      for (let i = 0; i < 20; i++) {
        const next = timers.entries().next().value
        if (!next || next[1].time > ms) return
        timers.delete(next[0])
        await next[1].fn()
      }
      assert.fail('Timer spun without advancing the clock')
    },
  }
}

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'wg-promise-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const tasks = new TaskStore(home)
  const create = async (goal, offset) => {
    const { id } = await tasks.prepareDispatch({ goal, text: goal, target: 'fixture' })
    const input = { taskId: id, dueAt: at(offset), outcome: goal, messageRef: `I promised: ${goal}`, requestId: goal }
    return { id, input, promise: await tasks.setPromise(input) }
  }
  return { home, tasks, create }
}

test('deadline schedules the earliest promise, defers quiet hours, batches overdue work, and retries after restart with the same ID', async (t) => {
  const { home, tasks, create } = await fixture(t)
  const timer = clock()
  const calls = []
  const admitted = new Set()
  const errors = []
  let quiet = true
  let lost = true
  const start = (store) => startPromiseWakes({
    tasks: store, ...timer, retryMs: 500, deferredMs: 2_000, cooldownMs: 5_000,
    canWake: () => !quiet,
    enqueue(batch) {
      calls.push(batch)
      admitted.add(batch.id)
      if (lost) { lost = false; throw new Error('Accepted but response lost') }
      return true
    },
    onError: (error) => errors.push(error),
  })
  let stop = start(tasks)
  t.after(() => stop())
  await timer.advance(0)
  assert.equal(timer.due(), undefined)
  const a = await create('First result', 1_000)
  const b = await create('Second result', 2_000)
  const c = await create('Third result', 4_000)
  await timer.advance(0)
  assert.equal(timer.due(), base + 1_000)
  await timer.advance(1_000)
  assert.equal(calls.length, 0)
  assert.equal(timer.due(), base + 3_000)
  assert.equal((await tasks.read()).promiseWake, undefined)
  quiet = false
  await timer.advance(3_000)
  assert.deepEqual(calls[0].entries.map(({ taskId }) => taskId), [a.id, b.id])
  assert.equal(errors.length, 1)
  assert.equal(timer.due(), base + 3_500)
  assert.equal((await tasks.read()).promiseWake.id, calls[0].id)
  stop()
  const reopened = new TaskStore(home)
  stop = start(reopened)
  await timer.advance(3_700)
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1], calls[0])
  assert.equal(admitted.size, 1)
  assert.equal((await reopened.get(a.id)).promises[0].status, 'open')
  assert.equal((await reopened.get(a.id)).promises[0].wakeAcceptedAt, at(3_700))
  assert.equal(timer.due(), base + 8_700)
  await timer.advance(8_700)
  assert.deepEqual(calls[2].entries.map(({ taskId }) => taskId), [c.id])
  assert.equal(timer.due(), undefined)
  await timer.advance(999_000)
  assert.equal(calls.length, 3)
})

test('replacing or withdrawing a promise preserves its history and a stale wake cannot suppress the new deadline', async (t) => {
  const { tasks, create } = await fixture(t)
  const { id, input, promise } = await create('One result', 1_000)
  assert.deepEqual(await tasks.setPromise(input), promise)
  assert.throws(() => tasks.setPromise({ ...input, dueAt: '2026-11-19T12:00' }), /timezone/)
  await assert.rejects(tasks.setPromise({ ...input, requestId: 'concurrent' }), /current open promise/)
  const staleWake = await tasks.beginPromiseWake(base + 1_000)
  const postponed = await tasks.setPromise({ ...input, requestId: 'reschedule', replaces: promise.id, dueAt: at(5_000) })
  assert.equal((await tasks.get(id)).promises[0].status, 'superseded')
  await assert.rejects(tasks.withdrawPromise({ taskId: id, promiseId: promise.id, reason: 'Stale' }), /no longer open/)
  assert.equal(await tasks.beginPromiseWake(base + 1_000), null)
  await tasks.finishPromiseWake(staleWake.id, base + 1_000, 60_000)
  assert.equal(await tasks.nextPromiseWakeAt(), base + 5_000)
  const removed = await tasks.withdrawPromise({ taskId: id, promiseId: postponed.id, reason: 'User cancelled the request' })
  assert.equal(removed.reason, 'User cancelled the request')
  assert.equal(removed.status, 'withdrawn')
  assert.equal(await tasks.nextPromiseWakeAt(), null)
})

test('independent reminders have no Task, persist history, wake once and record an actual reply receipt', async t => {
  const { home, tasks } = await fixture(t)
  const input = { dueAt: at(1000), outcome: 'water reminder-A', messageRef: 'user requested reminder-A', requestId: 'A' }
  const first = await tasks.setPromise(input)
  assert.deepEqual(await tasks.setPromise(input), first)
  const second = await tasks.setPromise({ ...input, requestId: 'B', outcome: 'reminder-B' })
  const postponed = await tasks.setPromise({ ...input, requestId: 'later', replaces: second.id, outcome: 'reminder-B', dueAt: at(5000) })
  await tasks.withdrawPromise({ promiseId: postponed.id, reason: 'User cancelled' })
  assert.deepEqual(await tasks.list(), [])
  assert.match(await tasks.formatSnapshot(), /reminder-A/)
  const reopened = new TaskStore(home)
  const batch = await reopened.beginPromiseWake(base + 1000)
  assert.equal(batch.entries.length, 1)
  assert.equal(batch.entries[0].taskId, undefined)
  assert.equal(batch.entries[0].outcome, 'water reminder-A')
  await reopened.finishPromiseWake(batch.id, base + 1000, 60000)
  assert.equal(await reopened.nextPromiseWakeAt(), null)
  assert.equal(await reopened.markReminderReply('other-batch', 'reply'), 0)
  assert.equal(await reopened.markReminderReply(batch.id, 'reply'), 1)
  assert.equal(await reopened.markReminderReply(batch.id, 'reply'), 0)
  assert.equal((await new TaskStore(home).listReminders()).find(p => p.id === first.id).status, 'delivered')
  await assert.rejects(reopened.setPromise({ ...input, requestId: 'bad', replaces: 'missing' }), /current open promise/)
})
