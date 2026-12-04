import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHeadService } from 'whale-girl-bot/plugins/head'
import { noReplyToolSpec } from 'whale-girl-bot/plugins/head/silence'
import { createRoutinesService } from 'whale-girl-bot/plugins/routines'

test('ctx.head initializes, persists head.json, and lazily rotates after idle when no jobs are active', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-head-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  let clock = Date.parse('2026-11-27T08:00:00Z')
  let seq = 0
  const rotatedEvents = []
  const headPath = join(dir, 'head.json')

  const head = createHeadService({
    headPath,
    idleRotateMs: 6 * 60 * 60 * 1000,
    now: () => clock,
    onRotated: async (ev) => { rotatedEvents.push(ev) },
  })
  const createSession = async () => `ses_${++seq}`

  // Initial creation.
  const first = await head.ensureReady({ createSession })
  assert.equal(first.nextSessionId, 'ses_1')
  assert.equal(first.rotated, false)
  assert.equal(head.currentSessionId, 'ses_1')

  // Within idle threshold -> reuse ses_1.
  clock += 2 * 60 * 60 * 1000
  const second = await head.ensureReady({ createSession })
  assert.equal(second.nextSessionId, 'ses_1')
  assert.equal(second.rotated, false)

  // Past idle threshold, but active background job exists -> defer rotation.
  clock += 7 * 60 * 60 * 1000
  const deferred = await head.ensureReady({ createSession, hasActiveJobs: async () => true })
  assert.equal(deferred.nextSessionId, 'ses_1')
  assert.equal(deferred.rotated, false)

  // Past idle threshold and no active background jobs -> lazy rotate to ses_2.
  clock += 7 * 60 * 60 * 1000
  const rotated = await head.ensureReady({ createSession, hasActiveJobs: async () => false })
  assert.equal(rotated.prevSessionId, 'ses_1')
  assert.equal(rotated.nextSessionId, 'ses_2')
  assert.equal(rotated.rotated, true)
  assert.equal(rotatedEvents.length, 1)
  assert.equal(rotatedEvents[0].nextSessionId, 'ses_2')

  // Reloading from head.json restores ses_2 and chain history.
  const reloaded = createHeadService({ headPath, now: () => clock })
  assert.equal(reloaded.currentSessionId, 'ses_2')
  assert.deepEqual(reloaded.snapshot().chain.map((c) => c.sessionId), ['ses_2', 'ses_1'])
})

test('ctx.routines enforces single-flight coalescing, concurrency cap, and records run ledger', async () => {
  const routines = createRoutinesService({ maxConcurrency: 1 })
  let active = 0
  let maxActive = 0
  const calls = []

  routines.register({
    key: 'memory:capture',
    async run({ payload }) {
      active += 1
      maxActive = Math.max(maxActive, active)
      calls.push(payload.seq)
      await new Promise((r) => setTimeout(r, 25))
      active -= 1
      return { captured: payload.seq }
    },
  })

  // Trigger 3 times concurrently: first runs immediately, 2nd & 3rd coalesce into a single rerun with seq=3.
  const [r1, r2, r3] = await Promise.all([
    routines.trigger('memory:capture', { seq: 1 }, 'head/rotated'),
    routines.trigger('memory:capture', { seq: 2 }, 'head/rotated'),
    routines.trigger('memory:capture', { seq: 3 }, 'head/rotated'),
  ])

  assert.equal(maxActive, 1)
  assert.deepEqual(calls, [1, 3])
  assert.equal(r1.ok, true)
  assert.equal(r2.ok, true)
  assert.equal(r3.ok, true)
  assert.equal(routines.ledger().length, 2)
  assert.equal(routines.ledger()[0].key, 'memory:capture')
  assert.equal(routines.ledger()[0].status, 'done')
})

test('no_reply() concludes the turn through the runtime control-flow API', async () => {
  const tool = noReplyToolSpec()
  assert.equal(tool.name, 'no_reply')
  // 2026-12-04 重写：结束本轮靠 exec.concludeTurn()（runtime 一等公民控制流），
  // 不再靠 tracker 标记或返回文案里的自然语言指令——后者没有读者，
  // 因为 concludeTurn 之后本轮不会再有 completion。
  let concluded = false
  const out = await tool.execute({}, { concludeTurn() { concluded = true } })
  assert.equal(concluded, true, 'execute must invoke exec.concludeTurn()')
  assert.equal(out.ok, true)
  assert.equal(out.silent, true)
  assert.equal(out.instruction, undefined, 'no natural-language instruction: it has no reader')
  // 无 exec（或旧 runtime 缺少该 API）时不得抛错——退化为纯记录。
  const degraded = await tool.execute({}, undefined)
  assert.equal(degraded.ok, true)
})
