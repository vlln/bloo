import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkStore, pollWork, startWorkPolling, STALL_POLLS, isStalled, needsAttention, readWorkSync } from '../host/lib/work.mjs'

const fixture = async () => new WorkStore(await mkdtemp(join(tmpdir(), 'wg-work-test-')))
test('index survives restart; observation and acknowledgement are distinct', async () => {
  const store = await fixture()
  const work = await store.track({ target: 'http://worker', session: 's1', goal: 'A', afterSeq: 10 })
  await store.observe(work.id, { running: false, turns: [{ turn: 2, endSeq: 20, text: 'result' }] })
  const restored = new WorkStore(join(store.path, '..'))
  assert.equal((await restored.list())[0].pending.length, 1)
  await restored.acknowledge(work.id, 20, 'waiting for user')
  assert.equal((await restored.list())[0].pending.length, 0)
  assert.match(await restored.context(), /waiting for user/)
})
test('repeated pulls deduplicate; all completed turns remain until handled', async () => {
  const store = await fixture()
  const work = await store.track({ target: 'http://worker', session: 's1', goal: 'A' })
  const turns = [{ turn: 1, endSeq: 5, text: 'one' }, { turn: 2, endSeq: 10, text: 'two' }]
  let cursor
  const remote = { readTurns: async (_, args) => { cursor = args.afterSeq; return { turns, running: false } } }
  await pollWork(store, async () => remote)
  await pollWork(store, async () => remote)
  assert.equal(cursor, 10)
  assert.equal((await store.list())[0].pending.length, 2)
  await store.acknowledge(work.id, 5)
  assert.deepEqual((await store.list())[0].pending.map(t => t.endSeq), [10])
  await assert.rejects(store.acknowledge(work.id, 11), /Invalid/)
})
test('writes serialize; inactive work is not polled; failures preserve pending', async () => {
  const store = await fixture()
  const [a, b] = await Promise.all(['a', 'b'].map(session => store.track({ target: 'http://worker', session, goal: session })))
  await store.update(b.id, { active: false })
  let count = 0
  await pollWork(store, async () => { count++; throw Object.assign(new Error('offline'), { kind: 'unreachable' }) })
  assert.equal(count, 1)
  assert.equal((await store.list()).find(i => i.id === a.id).pollIssue.code, 'unreachable')
  await assert.rejects(store.update('missing', { note: 'x' }), /Unknown/)
  await store.update(a.id, { note: 'still usable' })
})
test('corruption fails closed without replacing index', async () => {
  const store = await fixture()
  await writeFile(store.path, '{bad')
  await assert.rejects(store.track({ target: 'x', session: 's', goal: 'g' }))
  assert.equal(await readFile(store.path, 'utf8'), '{bad')
})

test('a timed-out poll preserves the cursor, backs off after restart and then records real progress once', async (t) => {
  const store = await fixture()
  const work = await store.track({ target: 'http://worker', session: 's', goal: 'Retry poll', afterSeq: 10 })
  let attempts = 0
  const targetResolver = {
    dispatchTimeoutMs: 15,
    async readForWork(item, { afterSeq, signal }) {
      assert.equal(item.id, work.id)
      assert.equal(afterSeq, 10)
      if (++attempts === 1) {
        await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
      }
      return { turns: [{ endSeq: 15, final: true, outcome: 'completed', durationMs: 10 }] }
    },
  }
  await pollWork(store, targetResolver)
  const restarted = new WorkStore(join(store.path, '..'))
  const [failed] = await restarted.list()
  assert.equal(failed.observedSeq, 10)
  assert.equal(failed.pollIssue.code, 'timeout')
  await pollWork(restarted, targetResolver)
  assert.equal(attempts, 1)
  const clock = t.mock.method(Date, 'now', () => failed.pollIssue.retryAt + 1)
  await pollWork(restarted, targetResolver)
  clock.mock.restore()
  const [recovered] = await restarted.list()
  assert.equal(recovered.pollTimeouts, 1)
  assert.equal(recovered.pollIssue, undefined)
  assert.equal(recovered.observedSeq, 15)
  assert.deepEqual(recovered.baseline.counts, { success: 1 })
})
test('an idle open turn that does not move becomes interrupted; movement or running resets it', async () => {
  const store = await fixture()
  const work = await store.track({ target: 'http://worker', session: 's1', goal: 'A' })
  const stuck = { turns: [], running: false, open: { turn: 1, startSeq: 4, lastSeq: 9 } }
  for (let i = 1; i < STALL_POLLS; i++) await store.observe(work.id, stuck)
  assert.equal(needsAttention((await store.list())[0]), false)
  await store.observe(work.id, stuck)
  assert.equal(isStalled((await store.list())[0]), true)
  assert.match(await store.context(), /中断/)
  await store.observe(work.id, { ...stuck, running: true })
  assert.equal(isStalled((await store.list())[0]), false)
  for (let i = 0; i < STALL_POLLS; i++) await store.observe(work.id, { ...stuck, open: { ...stuck.open, lastSeq: 9 + i } })
  assert.equal(isStalled((await store.list())[0]), false, 'a moving turn is not stalled')
})

test('sync snapshot for bootstrap/compaction recovery reflects the index and fails visibly', async () => {
  const store = await fixture()
  const home = join(store.path, '..')
  assert.match(readWorkSync(home), /没有正在跟进/)
  await store.track({ target: 'http://worker', session: 's9', goal: '整理报告', note: '等用户确认' })
  const text = readWorkSync(home)
  assert.match(text, /整理报告/); assert.match(text, /host-[a-f0-9]+/); assert.match(text, /等用户确认/)
  assert.doesNotMatch(text, /http:\/\/worker|"session"|s9/)
  assert.equal((await store.list())[0].session, 's9')
  await writeFile(store.path, '{bad')
  assert.match(readWorkSync(home), /读不到/)
})

test('empty polling does not notify or call a remote', async () => {
  const store = await fixture()
  let calls = 0
  const poller = startWorkPolling({ store, resolveRemote: async () => { calls++ }, notify: async () => { calls++ }, intervalMs: 100000 })
  await poller.tick()
  await poller.stop()
  assert.equal(calls, 0)
})
