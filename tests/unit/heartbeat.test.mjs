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

test('heartbeat carries no quiet gate in code; night judgment lives in the persona', async () => {
  // docs/3-architecture/hyperagent-runtime.md: what to do with a heartbeat, including
  // whether to speak at night, is persona judgment written in VALUES.md — the code
  // sets no quiet hours, caps, or cooldowns. A 2026-12-05 acceptance defect (she
  // greeted at 2am) was first "fixed" by adding a quiet gate here, contradicting the
  // architecture; this test pins the correct shape instead.
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const valuesPath = fileURLToPath(new URL('../../host/personas/VALUES.md', import.meta.url))
  const values = readFileSync(valuesPath, 'utf8')
  assert.match(values, /深夜不扰/, 'persona must carry explicit night-silence judgment')
  assert.match(values, /23:30/, 'the quiet window must be visible to her in prose')

  // And the machine itself delivers regardless of hour — judgment is hers, not the gate's.
  const injected = []
  const routinesHarness = createRoutinesService({ statePath: join(mkdtempSync(join(tmpdir(), 'whale-hb-nogate-')), 'r.json') })
  const clock = fakeClock()
  const hb = createHeartbeat({ routines: routinesHarness, deliver: (t) => { injected.push(t); return true }, setTimer: clock.setTimer, clearTimer: clock.clearTimer })
  hb.onHeadIdle()
  clock.fire()
  await flush()
  assert.deepEqual(injected, [HEARTBEAT_EVENT_TEXT], 'heartbeat must deliver unconditionally — the persona decides')
  hb.dispose()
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
  // 2026-12-05 acceptance: a boot-time heartbeat fired at ~2am despite quiet hours
  // 23:30-08:00 and she greeted the room unprompted ("天还黑着"). This exercises the
  // exact wiring shape life.mjs uses: the deliver callback consults isQuiet first and
  // a false return must abort the routine run instead of injecting the event.
  const { isQuiet } = await import('../../host/plugins/persona-whale/index.mjs')
  const quietFrom = '23:30', quietTo = '08:00'
  const at2am = new Date('2026-12-05T02:02:00')
  const at2pm = new Date('2026-12-05T14:02:00')
  assert.equal(isQuiet(at2am, quietFrom, quietTo), true, '2am must be quiet hours')
  assert.equal(isQuiet(at2pm, quietFrom, quietTo), false, '2pm must not be quiet hours')

  // End-to-end through the heartbeat machine: injects must NOT happen when the guard
  // vetoes, and the run must fail loudly (routines semantics) rather than half-deliver.
  const injected = []
  let quiet = true
  const deliver = (text) => {
    if (quiet) return false
    injected.push(text)
    return true
  }
  const routinesHarness = createRoutinesService({ statePath: join(mkdtempSync(join(tmpdir(), 'whale-hbq-')), 'r.json') })
  const clock = fakeClock()
  const hb = createHeartbeat({ routines: routinesHarness, deliver, setTimer: clock.setTimer, clearTimer: clock.clearTimer })
  hb.onHeadIdle()
  clock.fire()
  await flush()
  assert.equal(injected.length, 0, 'quiet hours must suppress injection')
  quiet = false
  hb.onHeadIdle()
  clock.fire()
  await flush()
  assert.deepEqual(injected, [HEARTBEAT_EVENT_TEXT], 'daytime must inject the heartbeat event')
  hb.dispose()
})

test('failed heartbeat delivery re-arms the idle timer instead of dying permanently', async () => {
  const clock = fakeClock()
  const routines = createRoutinesService()
  let shouldSucceed = false
  const delivered = []
  const hb = createHeartbeat({
    routines,
    idleMs: 30 * 60_000,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    deliver: async (text) => {
      if (!shouldSucceed) return false
      delivered.push(text)
      return true
    },
  })

  clock.fire()
  await flush()
  await flush()
  assert.equal(routines.ledger(1)[0].status, 'failed')
  assert.equal(hb.armed(), true, 'failed delivery must re-arm the next idle countdown')

  shouldSucceed = true
  clock.fire()
  await flush()
  await flush()
  assert.deepEqual(delivered, [HEARTBEAT_EVENT_TEXT], 'subsequent tick recovers and delivers')
  assert.equal(routines.ledger(1)[0].status, 'done')
  hb.dispose()
})

test('routines declarative daily schedule fires once per local day, persists across restarts, and skips retries in-process on failure', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-routines-sched-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const statePath = join(dir, 'routines.json')

  let nowMs = new Date(2026, 11, 21, 2, 59, 0).getTime()
  const runs = []
  const svc = createRoutinesService({ statePath, now: () => nowMs, schedulePollMs: 0 })
  svc.register({
    key: 'dream:reflect',
    schedule: { kind: 'daily', hour: 3, minute: 0 },
    timeoutMs: 300_000,
    run: async ({ trigger }) => { runs.push({ trigger, at: nowMs }); return { ok: true } },
  })

  // Before 03:00 -> does not fire
  await svc.tickSchedules()
  assert.equal(runs.length, 0)

  // At 03:05 -> fires once and persists lastRunDates
  nowMs = new Date(2026, 11, 21, 3, 5, 0).getTime()
  await svc.tickSchedules()
  await flush()
  assert.equal(runs.length, 1)
  assert.equal(runs[0].trigger, 'schedule:daily')
  assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).lastRunDates['dream:reflect'], '2026-12-21')

  // Same day later -> does not re-fire
  nowMs = new Date(2026, 11, 21, 10, 0, 0).getTime()
  await svc.tickSchedules()
  await flush()
  assert.equal(runs.length, 1)
  svc.dispose()

  // Restart on same day -> still does not re-fire
  const restarted = createRoutinesService({ statePath, now: () => nowMs, schedulePollMs: 0 })
  restarted.register({
    key: 'dream:reflect',
    schedule: { kind: 'daily', hour: 3, minute: 0 },
    run: async ({ trigger }) => { runs.push({ trigger, at: nowMs }); return { ok: true } },
  })
  await restarted.tickSchedules()
  await flush()
  assert.equal(runs.length, 1, 'persisted lastRunDate prevents duplicate run after restart')

  // Next day at 03:01 -> fires again
  nowMs = new Date(2026, 11, 22, 3, 1, 0).getTime()
  await restarted.tickSchedules()
  await flush()
  assert.equal(runs.length, 2)
  assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).lastRunDates['dream:reflect'], '2026-12-22')

  // Failure on a new routine does not loop in-process and does not mark lastRunDates done
  let failCalls = 0
  restarted.register({
    key: 'learning:review',
    schedule: { kind: 'daily', hour: 4 },
    run: async () => { failCalls += 1; throw new Error('boom') },
  })
  nowMs = new Date(2026, 11, 22, 4, 10, 0).getTime()
  await restarted.tickSchedules()
  await flush()
  await restarted.tickSchedules()
  await flush()
  assert.equal(failCalls, 1, 'failed daily run does not spin-loop on the same day')
  assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).lastRunDates['learning:review'], undefined)
  restarted.dispose()
})

test('custom declarative routines save to WHALE_HOME/routines/*.md, reload across restarts, run on schedule, and delete cleanly', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-custom-routines-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const routinesDir = join(dir, 'routines')
  const statePath = join(dir, 'routines.json')

  let nowMs = new Date(2026, 11, 21, 9, 5, 0).getTime()
  const executed = []
  const svc = createRoutinesService({
    statePath,
    routinesDir,
    now: () => nowMs,
    schedulePollMs: 0,
    runCustom: async (spec) => {
      executed.push({ key: spec.key, prompt: spec.prompt, deliver: spec.deliver })
      return { ok: true, summary: 'checked 3 items' }
    },
  })

  const saved = svc.saveCustomRoutine({
    id: 'morning-check',
    title: '晨间巡检',
    description: '每天早上检查今日到期事项',
    schedule: 'daily 09:00',
    deliver: 'head',
    prompt: '检查今天到期的事项并汇总。',
  })
  assert.equal(saved.key, 'custom:morning-check')
  assert.equal(svc.list().some((r) => r.key === 'custom:morning-check' && r.title === '晨间巡检'), true)

  await svc.tickSchedules()
  await flush()
  assert.equal(executed.length, 1)
  assert.equal(executed[0].key, 'custom:morning-check')
  assert.match(executed[0].prompt, /检查今天到期的事项/)
  assert.equal(executed[0].deliver, 'head')
  svc.dispose()

  // Restart loads the markdown file from routinesDir automatically
  const restarted = createRoutinesService({
    statePath,
    routinesDir,
    now: () => nowMs,
    schedulePollMs: 0,
    runCustom: async (spec) => { executed.push({ key: spec.key, prompt: spec.prompt }); return { ok: true } },
  })
  assert.equal(restarted.list().some((r) => r.key === 'custom:morning-check'), true)

  // Invalid ids rejected
  assert.throws(() => restarted.saveCustomRoutine({ id: '../evil', title: 'x', schedule: 'daily 09:00', prompt: 'x' }), /Invalid routine id/i)

  // Delete removes file and unregisters
  const removed = restarted.deleteCustomRoutine('morning-check')
  assert.equal(removed.deleted, true)
  assert.equal(restarted.list().some((r) => r.key === 'custom:morning-check'), false)
  restarted.dispose()
})

test('routines agent plugin registers routine_save and routine_delete tools with safe boundaries', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-routines-agent-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const routines = createRoutinesService({
    statePath: join(dir, 'routines.json'),
    routinesDir: join(dir, 'routines'),
    schedulePollMs: 0,
    runCustom: async () => ({ ok: true }),
  })
  const registered = new Map()
  const { apply } = await import('whale-girl-bot/plugins/routines/agent')
  const dispose = apply({
    routines,
    tools: {
      register(def) {
        registered.set(def.name, def)
        return () => registered.delete(def.name)
      },
    },
  })

  assert.equal(registered.has('routine_save'), true)
  assert.equal(registered.has('routine_delete'), true)

  const saveRes = await registered.get('routine_save').execute({
    id: 'weekly-note',
    title: '每日笔记摘要',
    schedule: 'daily 21:30',
    prompt: '整理今日笔记要点。',
  })
  assert.equal(saveRes.ok, true)
  assert.equal(saveRes.key, 'custom:weekly-note')
  assert.equal(routines.list().some((r) => r.key === 'custom:weekly-note'), true)

  const delBuiltin = await registered.get('routine_delete').execute({ id: 'memory:semantic' })
  assert.equal(delBuiltin.ok, false)

  const delCustom = await registered.get('routine_delete').execute({ id: 'weekly-note' })
  assert.equal(delCustom.ok, true)
  assert.equal(routines.list().some((r) => r.key === 'custom:weekly-note'), false)
  dispose()
  routines.dispose()
})

test('routines interval schedule (every 2h / every 30m) fires on cadence and persists lastRunAtMs across restarts', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-routines-interval-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const statePath = join(dir, 'routines.json')
  const routinesDir = join(dir, 'routines')

  let nowMs = Date.parse('2026-12-21T08:00:00Z')
  const runs = []
  const svc = createRoutinesService({
    statePath,
    routinesDir,
    now: () => nowMs,
    schedulePollMs: 0,
    runCustom: async (spec, { trigger }) => {
      runs.push({ key: spec.key, trigger, at: nowMs })
      return { ok: true }
    },
  })

  const saved = svc.saveCustomRoutine({
    id: 'feed-scout',
    title: '每2小时搜集兴趣内容',
    schedule: 'every 2h',
    deliver: 'head',
    prompt: '搜索近期感兴趣的话题并整理要点。',
  })
  assert.deepEqual(saved.schedule, { kind: 'interval', intervalMs: 2 * 60 * 60 * 1000 })

  // First tick -> never ran before, fires immediately
  await svc.tickSchedules()
  await flush()
  assert.equal(runs.length, 1)
  assert.equal(runs[0].trigger, 'schedule:interval')

  // 1 hour later -> not due yet
  nowMs += 60 * 60 * 1000
  await svc.tickSchedules()
  await flush()
  assert.equal(runs.length, 1)
  svc.dispose()

  // Restart at +1h30m -> still not due because lastRunAtMs persisted
  nowMs += 30 * 60 * 1000
  const restarted = createRoutinesService({
    statePath,
    routinesDir,
    now: () => nowMs,
    schedulePollMs: 0,
    runCustom: async (spec, { trigger }) => {
      runs.push({ key: spec.key, trigger, at: nowMs })
      return { ok: true }
    },
  })
  await restarted.tickSchedules()
  await flush()
  assert.equal(runs.length, 1, 'persisted lastRunAtMs prevents early firing after restart')

  // At +2h01m -> fires second time
  nowMs += 31 * 60 * 1000
  await restarted.tickSchedules()
  await flush()
  assert.equal(runs.length, 2)
  restarted.dispose()
})

test('runRoutineSession extracts assistant text from data.message.content and routine_report uses system-reminder envelope', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-routine-session-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { runRoutineSession } = await import('../../host/lib/routine-session.mjs')
  const { formatInternalEvent } = await import('../../host/protocol/context-injection.mjs')

  const listeners = []
  const ctx = {
    on(evt, fn) {
      if (evt === 'session/event') listeners.push(fn)
      return () => {
        const idx = listeners.indexOf(fn)
        if (idx >= 0) listeners.splice(idx, 1)
      }
    },
  }
  const emit = (sessionId, event) => {
    for (const fn of [...listeners]) fn({ header: { id: sessionId } }, event)
  }

  let createdSessionId = ''
  const controller = {
    async create({ sessionId }) { createdSessionId = sessionId },
    async prompt({ sessionId }) {
      emit(sessionId, {
        type: 'assistant/message',
        data: { message: { content: [{ type: 'text', text: '找到一条关于 agent 记忆的新进展' }] } },
      })
      emit(sessionId, { type: 'turn/end', data: {} })
    },
  }

  const res = await runRoutineSession({
    ctx,
    getSessionController: () => controller,
    getWorkspaceRegistry: () => null,
    workspaceDir: dir,
    workspaceName: '例行',
    agentPreset: 'worker-general',
    sessionPrefix: 'whale-routine-test',
    title: '例行：测试',
    prompt: 'test',
  })
  assert.equal(res.sessionId, createdSessionId)
  assert.equal(res.output, '找到一条关于 agent 记忆的新进展')
  assert.equal(res.summary, '找到一条关于 agent 记忆的新进展')

  // Silent turn with no assistant text leaves output empty (never fabricates "completed" as output)
  const silentController = {
    async create({ sessionId }) { createdSessionId = sessionId },
    async prompt({ sessionId }) {
      emit(sessionId, { type: 'turn/end', data: {} })
    },
  }
  const silentRes = await runRoutineSession({
    ctx,
    getSessionController: () => silentController,
    getWorkspaceRegistry: () => null,
    workspaceDir: dir,
    workspaceName: '例行',
    agentPreset: 'worker-general',
    sessionPrefix: 'whale-routine-silent',
    title: '例行：静默',
    prompt: 'test',
  })
  assert.equal(silentRes.output, '')
  assert.equal(silentRes.summary, 'completed')

  const envelope = formatInternalEvent('routine_report', res.output, { key: 'custom:feed-scout', title: 'feed 兴趣巡检' })
  assert.match(envelope, /^<system-reminder from="runtime\/routine" type="report" key="custom:feed-scout" title="feed 兴趣巡检">/)
  assert.match(envelope, /找到一条关于 agent 记忆的新进展/)
  assert.match(envelope, /<\/system-reminder>$/)
})
