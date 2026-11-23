import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkStore } from '../lib/work.mjs'
import { registerWorkerTools } from '../lib/worker-tools.mjs'

test('all orchestration tools register without host-scope lifecycle dependency', async () => {
  const tools = new Map()
  const ctx = { tools: { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name) } } }
  const store = new WorkStore(await mkdtemp(join(tmpdir(), 'wg-tools-')))
  const dispose = registerWorkerTools(ctx, store)
  assert.deepEqual([...tools.keys()], ['worker_hosts','worker_start','worker_send','worker_read','worker_track','worker_update','worker_stop'])
  const work = await store.track({ target: 'http://unused', session: 's', goal: 'A' })
  const read = await tools.get('worker_read').execute({})
  assert.equal(read.works[0].goal, 'A')
  await store.observe(work.id, { turns: [{ turn: 1, endSeq: 5, text: 'result' }], running: false })
  const ack = await tools.get('worker_update').execute({ work: work.id, handledThrough: 5, note: 'delivered', active: false })
  assert.equal(ack.ok, true)
  assert.equal(ack.work.pending.length, 0)
  assert.equal(ack.work.active, false)
  dispose()
  assert.equal(tools.size, 0)
})
