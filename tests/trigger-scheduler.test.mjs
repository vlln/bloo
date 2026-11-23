import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { TriggerScheduler, parseSchedule, nextRun, eventMatches } from '../host/protocol/triggers.mjs'
import { validateExtensionManifest } from '../host/protocol/extension.mjs'
import { ExtensionRegistry } from '../host/plugins/extensions/index.mjs'
import { createTriggerService, handleTriggerHttp, triggerWakeText } from '../host/plugins/triggers/index.mjs'
import { approveExtension } from './fixtures/approve-extension.mjs'

async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'whale-triggers-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

/** Manual clock: timers only run when the test advances time. */
function clock(start) {
  let now = start
  let timer = null
  return {
    now: () => now,
    setTimer: (fn, ms) => { timer = { fn, at: now + ms }; return timer },
    clearTimer: (handle) => { if (timer === handle) timer = null },
    pending: () => timer && timer.at - now,
    async advance(ms) {
      const end = now + ms
      while (timer && timer.at <= end) {
        const { fn, at } = timer
        timer = null
        now = at
        fn()
        await delay(15)
      }
      now = end
    },
  }
}

test('schedules parse to the next local run and bad ones are refused', () => {
  const at = new Date(2026, 10, 20, 10, 7, 30).getTime()
  const next = (text) => new Date(nextRun(parseSchedule(text), at))
  assert.deepEqual([next('*/15 * * * *').getHours(), next('*/15 * * * *').getMinutes()], [10, 15])
  assert.deepEqual([next('0 9 * * 1').getDay(), next('0 9 * * 1').getDate(), next('0 9 * * 1').getHours()], [1, 23, 9])
  assert.deepEqual([next('30 8 1 * *').getMonth(), next('30 8 1 * *').getDate()], [11, 1])
  assert.equal(next('@daily').getDate(), 21)
  assert.equal(nextRun(parseSchedule('@every 90s'), at), at + 90_000)
  assert.equal(nextRun(parseSchedule('@at 2026-11-21T00:00:00Z'), at), Date.parse('2026-11-21T00:00:00Z'))
  assert.equal(nextRun(parseSchedule('@at 2020-01-01T00:00:00Z'), at), null)
  for (const bad of ['', 'every day', '61 * * * *', '* * *', '*/0 * * * *', '@every 5x', '5-1 * * * *']) assert.throws(() => parseSchedule(bad), bad)
  assert.ok(eventMatches('ci.failed', 'ci.failed') && eventMatches('ci.*', 'ci.failed') && !eventMatches('ci.*', 'email.received') && !eventMatches('', 'x'))
  assert.throws(() => validateExtensionManifest({ id: 't', kind: 'trigger', schedule: 'soon' }), /Schedule/)
  assert.throws(() => validateExtensionManifest({ id: 't', kind: 'trigger', eventType: '*' }), /eventType/)
  assert.throws(() => validateExtensionManifest({ id: 't', kind: 'trigger', schedule: '@daily', maxPerDay: 0 }), /maxPerDay/)
  assert.deepEqual((({ skill, prompt, maxPerDay }) => ({ skill, prompt, maxPerDay }))(validateExtensionManifest(
    { id: 't', kind: 'trigger', schedule: '@daily', skill: 'weekly-digest', prompt: '整理', maxPerDay: 2 })), { skill: 'weekly-digest', prompt: '整理', maxPerDay: 2 })
})

test('time triggers fire on the timer, once per slot, with one catch-up after downtime', async (t) => {
  const dir = await temp(t)
  const time = clock(Date.parse('2026-11-20T10:00:00Z'))
  const fired = []
  let triggers = [{ id: 'tick', schedule: '@every 10m', maxPerDay: 100 }]
  const make = () => new TriggerScheduler({ dir, list: async () => triggers, fire: async (trigger, context) => { fired.push([trigger.id, context.kind, context.runId]); return true }, ...time })
  let scheduler = make()
  assert.deepEqual(await scheduler.start(), [])
  assert.equal(time.pending(), 600_000)
  await time.advance(600_000)
  await scheduler.tail
  assert.deepEqual(fired.map(([id, kind]) => [id, kind]), [['tick', 'time']])
  await time.advance(25 * 60_000)
  await scheduler.tail
  assert.equal(fired.length, 3)
  assert.equal(new Set(fired.map(([, , runId]) => runId)).size, 3)
  scheduler.stop()
  // Host down for a day: exactly one catch-up run, then the normal cadence resumes.
  await time.advance(24 * 60 * 60_000)
  scheduler = make()
  const caught = await scheduler.start()
  assert.deepEqual(caught.map(({ fired: ok }) => ok), [true])
  assert.equal(fired.length, 4)
  assert.equal(time.pending(), 600_000)
  // A revoked trigger stops firing and loses its state on the next refresh.
  triggers = []
  await scheduler.refresh()
  assert.equal(time.pending(), null)
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'state.json'), 'utf8')).triggers, {})
  assert.equal((await readFile(join(dir, 'runs.jsonl'), 'utf8')).trim().split('\n').length, 4)
})

test('event triggers run on matching events within their frequency limits', async (t) => {
  const dir = await temp(t)
  const time = clock(Date.parse('2026-11-20T10:00:00Z'))
  const fired = []
  const scheduler = new TriggerScheduler({ dir, ...time,
    list: async () => [{ id: 'ci', eventType: 'ci.*', maxPerDay: 3, minIntervalMinutes: 5 }, { id: 'mail', eventType: 'email.received' }],
    fire: async (trigger, context) => { fired.push([trigger.id, context.eventType, context.payload]); return true } })
  await scheduler.start()
  assert.deepEqual((await scheduler.emit('ci.failed', { job: 'test' })).map(({ id, fired: ok }) => [id, ok]), [['ci', true]])
  assert.deepEqual(fired, [['ci', 'ci.failed', { job: 'test' }]])
  assert.deepEqual((await scheduler.emit('ci.failed')).map(({ skipped }) => skipped), ['min-interval'])
  assert.deepEqual(await scheduler.emit('deploy.done'), [])
  for (let i = 0; i < 3; i += 1) { await time.advance(6 * 60_000); await scheduler.emit('ci.passed') }
  assert.equal(fired.length, 3)
  assert.equal((await scheduler.states()).find(({ id }) => id === 'ci').lastRun.skipped, 'daily-limit')
  await time.advance(24 * 60 * 60_000)
  assert.equal((await scheduler.emit('ci.failed'))[0].fired, true)
})

test('pause stops runs, three straight failures switch a trigger off, resume re-arms it', async (t) => {
  const dir = await temp(t)
  const time = clock(Date.parse('2026-11-20T10:00:00Z'))
  let ok = true
  const invalid = []
  const scheduler = new TriggerScheduler({ dir, ...time, list: async () => [{ id: 'tick', schedule: '@every 1m', maxPerDay: 1000 }],
    fire: async () => { if (!ok) throw new Error('room unavailable'); return true }, onInvalid: (trigger, reason) => invalid.push([trigger.id, reason]) })
  await scheduler.start()
  assert.deepEqual(await scheduler.pause('tick'), { id: 'tick', state: 'paused' })
  assert.equal(time.pending(), null)
  await assert.rejects(scheduler.pause('missing'), /Unknown or inactive trigger/)
  await scheduler.resume('tick')
  assert.equal(time.pending(), 60_000)
  ok = false
  await time.advance(3 * 60_000)
  await scheduler.tail
  const [state] = await scheduler.states()
  assert.deepEqual([state.state, state.failures, state.lastRun.error], ['invalid', 3, 'room unavailable'])
  assert.match(invalid[0][1], /连续 3 次失败/)
  assert.equal(time.pending(), null)
  ok = true
  await scheduler.resume('tick')
  await time.advance(60_000)
  await scheduler.tail
  assert.deepEqual((({ state: s, failures }) => [s, failures])((await scheduler.states())[0]), ['enabled', 0])
})

test('an approved trigger registration is armed at once and wakes the room with its usage', async (t) => {
  const home = await temp(t)
  const time = clock(Date.parse('2026-11-20T10:00:00Z'))
  const extensions = new ExtensionRegistry(home)
  const delivered = []
  const service = createTriggerService({ home, extensions, ...time, deliver: async (requestId, text) => { delivered.push({ requestId, text }); return true } })
  t.after(() => service.stop())
  await service.start()
  await extensions.register({ id: 'weekly-digest', kind: 'trigger', name: '每周资讯', schedule: '@every 1h', skill: 'weekly-digest', prompt: '整理本周新东西' })
  await delay(30)
  assert.equal(time.pending(), null, 'a proposed trigger must not be scheduled')
  await approveExtension(extensions, 'weekly-digest')
  await delay(30)
  await service.scheduler.tail
  assert.equal(time.pending(), 3_600_000)
  await time.advance(3_600_000)
  await service.scheduler.tail
  assert.equal(delivered.length, 1)
  assert.match(delivered[0].requestId, /^trigger:weekly-digest:\d+$/)
  assert.match(delivered[0].text, /^\u200b\u200b\[wg\] 以下是你登记的触发器到点了，由宿主发出，不是用户发言。\n触发器 weekly-digest（每周资讯）：定时 @every 1h/)
  assert.match(delivered[0].text, /按用法「weekly-digest」处理。\n要做的事：整理本周新东西/)
  await extensions.revoke('weekly-digest', { actor: 'user' })
  await delay(30)
  await service.scheduler.tail
  assert.equal(time.pending(), null)
  assert.match(triggerWakeText({ id: 'ci', eventType: 'ci.*' }, { kind: 'event', eventType: 'ci.failed', at: 'now', payload: { job: 'x'.repeat(5000) } }), /事件 ci\.failed[\s\S]*事件内容：.{4000}…/)
})

test('trigger HTTP entry lists state, emits events and pauses', async (t) => {
  const home = await temp(t)
  const extensions = new ExtensionRegistry(home)
  const delivered = []
  const service = createTriggerService({ home, extensions, deliver: async (requestId, text) => { delivered.push(text); return true } })
  t.after(() => service.stop())
  await extensions.change((state) => { state.items.push(validateExtensionManifest({ id: 'ci', kind: 'trigger', eventType: 'ci.failed', status: 'active' })) })
  await service.start()
  const call = async (method, body) => {
    const res = { writeHead(status) { this.status = status }, end(text) { this.body = JSON.parse(text) } }
    const handled = await handleTriggerHttp({ method }, res, new URL('http://x/whale/work/triggers'), { triggers: service, readBody: async () => body })
    return { handled, ...res }
  }
  assert.equal(await handleTriggerHttp({ method: 'GET' }, {}, new URL('http://x/whale/work'), { triggers: service }), false)
  assert.equal((await call('POST', { action: 'emit', eventType: 'ci.failed', payload: { job: 'unit' } })).body.runs[0].fired, true)
  assert.match(delivered[0], /事件内容：{"job":"unit"}/)
  assert.equal((await call('POST', { action: 'pause', id: 'ci' })).body.trigger.state, 'paused')
  assert.equal((await call('POST', { action: 'emit', eventType: 'ci.failed' })).body.runs[0].skipped, 'paused')
  assert.deepEqual((({ id, state }) => [id, state])((await call('GET')).body.triggers[0]), ['ci', 'paused'])
  assert.equal((await call('POST', { action: 'nope' })).status, 400)
  assert.equal((await call('POST', { action: 'pause', id: 'missing' })).status, 400)
})
