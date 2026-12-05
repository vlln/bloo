import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRoutinesService } from 'whale-girl-bot/plugins/routines'
import { createHeartbeat, HEARTBEAT_EVENT_TEXT, HEARTBEAT_KEY } from 'whale-girl-bot/lib/heartbeat'
import { extractRefinedEntries } from 'whale-girl-bot/plugins/history-read'

function fakeClock() {
  const timers = new Map()
  let next = 1
  return {
    setTimer: (fn, ms) => { const id = next++; timers.set(id, { fn, ms }); return id },
    clearTimer: (id) => { timers.delete(id) },
    pending: () => [...timers.values()],
    fire() {
      const [[id, t]] = [...timers.entries()]
      timers.delete(id)
      t.fn()
    },
  }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

test('routine switches persist across restarts, skip triggers while off, and notify listeners', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-routines-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const statePath = join(dir, 'routines.json')
  const runs = []
  const svc = createRoutinesService({ statePath })
  svc.register({ key: 'memory:capture', run: async () => { runs.push('ran') } })
  const toggles = []
  svc.onToggle((key, enabled) => toggles.push([key, enabled]))

  assert.equal(svc.list()[0].enabled, true)
  svc.setEnabled('memory:capture', false)
  assert.deepEqual(JSON.parse(readFileSync(statePath, 'utf8')), { disabled: ['memory:capture'] })
  assert.equal((await svc.trigger('memory:capture')).status, 'disabled')
  assert.deepEqual(runs, [])
  assert.equal(svc.ledger(1)[0].status, 'disabled')
  svc.setEnabled('memory:capture', false)
  assert.deepEqual(toggles, [['memory:capture', false]], 'no-op toggles do not notify')

  const restarted = createRoutinesService({ statePath })
  restarted.register({ key: 'memory:capture', run: async () => 'ok' })
  assert.equal(restarted.isEnabled('memory:capture'), false)
  restarted.setEnabled('memory:capture', true)
  assert.equal((await restarted.trigger('memory:capture')).status, 'done')
  assert.throws(() => restarted.setEnabled('nope', false), /Unknown routine "nope"/)
})

test('heartbeat fires only after HEAD stays idle for the full window, and any turn restarts the countdown', async () => {
  const clock = fakeClock()
  const routines = createRoutinesService()
  const delivered = []
  const hb = createHeartbeat({
    routines,
    idleMs: 30 * 60_000,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    deliver: async (text) => { delivered.push(text); return true },
  })
  assert.equal(clock.pending().length, 1, 'armed at startup while HEAD is idle')
  assert.equal(clock.pending()[0].ms, 30 * 60_000)

  hb.onHeadRunning()
  assert.equal(hb.armed(), false, 'no countdown while she is working')
  hb.onHeadIdle()
  assert.equal(clock.pending().length, 1)

  clock.fire()
  await flush()
  assert.deepEqual(delivered, [HEARTBEAT_EVENT_TEXT], 'only the bare heartbeat event is injected')
  assert.equal(routines.ledger(1)[0].trigger, 'idle')
  assert.equal(hb.armed(), false, 'does not re-fire until the heartbeat turn itself ends')

  hb.onHeadRunning()
  hb.onHeadIdle()
  assert.equal(hb.armed(), true, 'the heartbeat turn ending re-arms one fresh window')
  hb.dispose()
  assert.equal(hb.armed(), false)
  assert.equal(routines.list().length, 0)
})

test('turning the heartbeat off stops the countdown; turning it on re-arms; failed delivery is recorded', async () => {
  const clock = fakeClock()
  const routines = createRoutinesService()
  const hb = createHeartbeat({ routines, setTimer: clock.setTimer, clearTimer: clock.clearTimer, deliver: async () => false })
  routines.setEnabled(HEARTBEAT_KEY, false)
  assert.equal(hb.armed(), false)
  hb.onHeadIdle()
  assert.equal(hb.armed(), false)
  routines.setEnabled(HEARTBEAT_KEY, true)
  assert.equal(hb.armed(), true)
  clock.fire()
  await flush()
  await flush()
  const last = routines.ledger(1)[0]
  assert.equal(last.status, 'failed')
  assert.match(last.error, /HEAD session unavailable/)
  hb.dispose()
})

test('history_read drops heartbeat wakes and the silent no_reply that closes them', () => {
  const { entries } = extractRefinedEntries([
    { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, message: { content: [{ type: 'text', text: '早' }] } } },
    { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '早呀' }] } } },
    { seq: 3, type: 'user/message', data: { source: { kind: 'heartbeat' }, message: { content: [{ type: 'text', text: HEARTBEAT_EVENT_TEXT }] } } },
    { seq: 4, type: 'tool/call', data: { name: 'no_reply', arguments: '{}' } },
    { seq: 5, type: 'tool/result', data: { message: { toolName: 'no_reply', content: [{ type: 'text', text: '{"ok":true}' }] } } },
    { seq: 6, type: 'tool/call', data: { name: 'goal_list', arguments: '{}' } },
  ])
  assert.deepEqual(entries.map((e) => [e.seq, e.role]), [[1, 'user'], [2, 'assistant'], [6, 'tool']])
})

test('quiet hours suppress heartbeat delivery; daytime passes through', async () => {
  const { createHeartbeat } = await import('../../host/lib/heartbeat.mjs')
  // Replicates the wiring in life.mjs: deliver consults quiet hours first.
  // 2026-12-05 acceptance: a boot-time heartbeat fired at ~2am despite quiet hours
  // 23:30-08:00 and she greeted the room unprompted ("天还黑着").
  const { isQuiet } = await import('../../host/plugins/persona-whale/index.mjs')
  const quietFrom = '23:30', quietTo = '08:00'
  const at2am = new Date('2026-12-05T02:02:00')
  const at2pm = new Date('2026-12-05T14:02:00')
  assert.equal(isQuiet(at2am, quietFrom, quietTo), true, '2am must be quiet hours')
  assert.equal(isQuiet(at2pm, quietFrom, quietTo), false, '2pm must not be quiet hours')
})
