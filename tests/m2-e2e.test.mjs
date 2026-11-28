import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createGateway } from 'whale-girl-bot/gateway/index'
import { createHeadService } from 'whale-girl-bot/plugins/head'
import { createRoutinesService } from 'whale-girl-bot/plugins/routines'
import { createGoalService } from 'whale-girl-bot/plugins/goal'
import { createMemoryCqrsService, registerMemoryRoutines } from 'whale-girl-bot/plugins/memory'
import { createHyperAgentRuntime } from 'whale-girl-bot/hyperagent'
import { emitWorkerCompleted } from 'whale-girl-bot/plugins/worker/v2-tools'

function createMockScheduleService() {
  let seq = 0
  const tasks = new Map()
  return {
    tasks,
    async create({ title, rrule, prompt, target }) {
      const id = `sch_${++seq}`
      const task = { id, title, rrule, prompt, target, active: true, nextRunAt: '2026-11-28T09:00:00Z', updatedAt: '2026-11-27T09:00:00Z', deliveries: [] }
      tasks.set(id, task)
      return task
    },
    async catalog() { return [...tasks.values()] },
    async view({ id }) { return tasks.get(id) },
    async edit({ id, action, title, prompt, rrule, active, target }) {
      const task = tasks.get(id)
      if (!task) throw new Error(`Missing schedule: ${id}`)
      if (action === 'delete') {
        tasks.delete(id)
        return { id, deleted: true }
      }
      if (title !== undefined) task.title = title
      if (prompt !== undefined) task.prompt = prompt
      if (rrule !== undefined) task.rrule = rrule
      if (active !== undefined) task.active = active
      if (target !== undefined) task.target = target
      task.updatedAt = '2026-11-27T10:00:00Z'
      return task
    },
  }
}

function createMockWorkerRuntime() {
  let seq = 0
  const workers = new Map()
  return {
    workers,
    async spawn({ prompt, driver = 'dsh', workspace }) {
      const id = `wrk_${++seq}`
      const rec = { id, driver, workspace, prompt, status: 'running', running: true, createdAt: '2026-11-27T08:00:00Z' }
      workers.set(id, rec)
      return rec
    },
    async send({ worker_id, message, interrupt }) {
      const rec = workers.get(worker_id)
      rec.lastMessage = message
      rec.interrupted = interrupt
      rec.status = 'running'
      rec.running = true
    },
    async resume({ worker_id }) {
      const rec = workers.get(worker_id)
      rec.resumed = true
      rec.status = 'running'
      rec.running = true
    },
    async list() { return [...workers.values()] },
    async stop({ worker_id }) {
      const rec = workers.get(worker_id)
      rec.status = 'interrupted'
      rec.running = false
    },
  }
}

test('M2 E2E: full HyperAgent + Head + Routines + Goal/Schedule + CQRS Memory + Worker + Gateway flow', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-m2-e2e-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  let clock = Date.parse('2026-11-27T08:00:00Z')
  let sessionSeq = 0
  let desktopFocused = true
  const deliveredByChannel = { web: [], 'desktop:pet': [], 'im:feishu': [] }
  const actionsByChannel = []
  const modelTurns = []
  const busListeners = new Map()
  const bus = {
    on(ev, fn) {
      if (!busListeners.has(ev)) busListeners.set(ev, [])
      busListeners.get(ev).push(fn)
    },
    async parallel(ev, payload) {
      for (const fn of busListeners.get(ev) || []) await fn(payload)
    },
    emit(ev, payload) {
      for (const fn of busListeners.get(ev) || []) void fn(payload)
    },
  }

  const routines = createRoutinesService({ maxConcurrency: 1, now: () => clock })
  const memory = createMemoryCqrsService({ rootDir: join(dir, 'dsh', 'memory'), now: () => clock })
  const schedule = createMockScheduleService()
  const workerRuntime = createMockWorkerRuntime()

  const head = createHeadService({
    headPath: join(dir, 'dsh', 'head.json'),
    idleRotateMs: 6 * 60 * 60 * 1000,
    now: () => clock,
    onRotated: (payload) => bus.parallel('head/rotated', payload),
  })

  const goals = createGoalService({
    storePath: join(dir, 'dsh', 'goals', 'goals.json'),
    schedule,
    head,
    now: () => clock,
  })

  const gateway = createGateway({
    workspace: join(dir, 'whale'),
    outboxPath: join(dir, 'whale', 'outbox.jsonl'),
  })

  await gateway.registerChannel({
    id: 'web',
    kind: 'local',
    actionCapabilities: ['reply_to', 'attachments'],
    getState: () => ({ status: 'online', focused: desktopFocused }),
    async deliver(env) { deliveredByChannel.web.push(env); return { delivered: true, messageId: `w_${deliveredByChannel.web.length}` } },
  })
  await gateway.registerChannel({
    id: 'desktop:pet',
    kind: 'local',
    actionCapabilities: ['cue'],
    getState: () => ({ status: 'online' }),
    async deliver(env) { deliveredByChannel['desktop:pet'].push(env); return { delivered: true, messageId: `p_${deliveredByChannel['desktop:pet'].length}` } },
    async performAction(action, params) { actionsByChannel.push({ channel: 'pet', action, params }); return { ok: true } },
  })
  await gateway.registerChannel({
    id: 'im:feishu',
    kind: 'im',
    actionCapabilities: ['react', 'reply_to', 'attachments'],
    getState: () => ({ status: 'online' }),
    async deliver(env) { deliveredByChannel['im:feishu'].push(env); return { delivered: true, messageId: `f_${deliveredByChannel['im:feishu'].length}` } },
    async performAction(action, params) { actionsByChannel.push({ channel: 'feishu', action, params }); return { ok: true } },
  })

  // Scripted model turn handler exercising every tool & flow end-to-end.
  let scriptedGoalId = null
  let scriptedScheduleId = null
  const hyperAgent = createHyperAgentRuntime({
    head,
    routines,
    goals,
    memory,
    workerRuntime,
    gateway,
    now: () => clock,
    createSession: async () => `ses_${++sessionSeq}`,
    async runModelTurn(turn) {
      modelTurns.push(turn)
      if (turn.userMessage === '建一个长期目标并定闹钟') {
        const g = await turn.callTool('goal_create', { title: '日报跟踪', description: '每天整理行业动态', paths: ['~/Notes/daily'] })
        scriptedGoalId = g.goal_id
        const s = await turn.callTool('schedule_create', { goal_id: g.goal_id, title: '每日早报', rrule: 'FREQ=DAILY;BYHOUR=9', prompt: '整理今日动态' })
        scriptedScheduleId = s.id
        return '已建立目标并设好每天 9 点提醒。'
      }
      if (turn.userMessage === '收到，辛苦了') {
        await turn.callTool('channel_action', { channel_id: 'feishu', action: 'react', params: { message_id: 'm_1', emoji: '👍' } })
        await turn.callTool('no_reply')
        return '不应该发出去的文字'
      }
      if (turn.userMessage === '把摘要发到飞书并派个后台任务') {
        const channels = await turn.callTool('channel_list')
        assert.equal(channels.channels.length, 3)
        await turn.callTool('channel_send', { channel_id: 'feishu', text: '这是跨通道转发的摘要', reply_to: 'm_1', attachments: ['/tmp/summary.md'] })
        const w = await turn.callTool('worker_spawn', { prompt: '深挖架构日志' })
        await turn.callTool('worker_stop', { worker_id: w.worker_id })
        await turn.callTool('worker_send', { worker_id: w.worker_id }) // empty -> resume
        return '已发到飞书，后台任务也在跑了。'
      }
      if (turn.userMessage === '第二天早安，结案吧') {
        await turn.callTool('goal_update', { goal_id: scriptedGoalId, status: 'done', entry: '全部完成' })
        return '早安，目标已结案并清掉名下定时。'
      }
      if (turn.contextBlocks.some((b) => b.kind === 'event' && b.text.includes('worker_done'))) {
        return '后台架构日志已经分析完了，结论已就绪。'
      }
      return '明白。'
    },
  })

  // Wire Cordis events: head/rotated -> goal schedule rebind + memory:capture; worker/completed -> HEAD.
  let lastCapturePromise = null
  registerMemoryRoutines(routines, memory, {
    async runCapture({ memory: mem, payload }) {
      mem.appendDailyNote({
        date: '2026-11-27',
        time: '15:00',
        kind: 'fact',
        src: `session:${payload.sessionId}`,
        text: `捕获 ${payload.visibleContext.length} 条上下文`,
      })
      mem.writeHotCache('# MEMORY\n\n- [fact] 正在推进日报跟踪目标 (src: notes/2026-11-27.md)\n')
      return { ok: true }
    },
    async runSemantic({ memory: mem }) {
      mem.writeTopic('daily-brief', '# 日报跟踪\n- 每日早报流程已沉淀')
      return { ok: true }
    },
  })

  bus.on('head/rotated', async ({ prevSessionId, nextSessionId }) => {
    await goals.rebindSession(nextSessionId)
    lastCapturePromise = routines.trigger(
      'memory:capture',
      { sessionId: prevSessionId, visibleContext: hyperAgent.getVisibleContext(prevSessionId) },
      'head/rotated',
    )
  })
  bus.on('worker/completed', async ({ summary }) => {
    await hyperAgent.handleInternalEvent({ kind: 'worker_done', text: summary })
  })

  gateway.setHyperAgent(hyperAgent)

  // 1. Verify exact 16 HyperAgent-owned tools (0 memory write tools).
  assert.equal(hyperAgent.tools.length, 16)
  assert.equal(hyperAgent.tools.some((tool) => tool.name.startsWith('memory_')), false)

  // 2. Turn 1 (desktop): create Goal + Schedule; verify pure user message & initial MEMORY.md injection.
  await gateway.handleInbound({ channelId: 'web', content: [{ type: 'text', text: '建一个长期目标并定闹钟' }] })
  assert.equal(head.currentSessionId, 'ses_1')
  assert.equal(modelTurns[0].userMessage, '建一个长期目标并定闹钟')
  assert.equal(modelTurns[0].contextBlocks.some((b) => b.kind === 'memory'), true)
  assert.equal(deliveredByChannel.web.length, 1)
  assert.equal(deliveredByChannel['desktop:pet'].length, 0)
  assert.equal(schedule.tasks.get(scriptedScheduleId).target.sessionId, 'ses_1')

  // 3. Turn 2 (feishu): channel_action react + no_reply() -> zero text outbound; KV cache skips unchanged MEMORY.md.
  clock += 5 * 60 * 1000
  const silentRes = await gateway.handleInbound({ channelId: 'im:feishu', content: [{ type: 'text', text: '收到，辛苦了' }] })
  assert.equal(silentRes.delivery, null)
  assert.equal(deliveredByChannel['im:feishu'].length, 0)
  assert.equal(actionsByChannel.length, 1)
  assert.equal(actionsByChannel[0].action, 'react')
  assert.equal(modelTurns[1].systemPrompt, modelTurns[0].systemPrompt) // 100% stable KV-cache prefix
  assert.equal(modelTurns[1].contextBlocks.some((b) => b.kind === 'memory'), false) // unchanged MEMORY.md not re-injected

  // 4. Turn 3 (desktop): explicit cross-channel send + worker_spawn/stop/resume.
  clock += 5 * 60 * 1000
  await gateway.handleInbound({ channelId: 'web', content: [{ type: 'text', text: '把摘要发到飞书并派个后台任务' }] })
  assert.equal(deliveredByChannel['im:feishu'].length, 1)
  assert.equal(deliveredByChannel['im:feishu'][0].replyTo.envelopeId, 'm_1')
  assert.equal(workerRuntime.workers.get('wrk_1').resumed, true)

  // 5. Idle 7 hours -> lazy HEAD rotation on next turn -> rebind schedule to ses_2 + async memory:capture + Goal close cleanup.
  clock += 7 * 60 * 60 * 1000
  await gateway.handleInbound({ channelId: 'web', content: [{ type: 'text', text: '第二天早安，结案吧' }] })
  assert.equal(head.currentSessionId, 'ses_2')
  assert.ok(lastCapturePromise)
  await lastCapturePromise
  assert.equal(schedule.tasks.size, 0, 'closing Goal must clean up owned schedules even after HEAD rotation')
  assert.match(readFileSync(join(dir, 'dsh', 'memory', 'notes', '2026-11-27.md'), 'utf8'), /session:ses_1/)

  // 6. Worker completion internal event -> routes to latest HEAD (ses_2) & delivers to pet when desktop unfocused.
  desktopFocused = false
  let workerHandled = null
  busListeners.set('worker/completed', [(ev) => {
    workerHandled = hyperAgent.handleInternalEvent({ kind: 'worker_done', text: ev.summary })
  }])
  emitWorkerCompleted(bus, {
    id: 'wrk_1',
    status: 'done',
    running: false,
    summary: '日志分析完成',
  })
  await workerHandled
  assert.equal(deliveredByChannel['desktop:pet'].length, 1)
  const petEnv = deliveredByChannel['desktop:pet'][0]
  const petText = petEnv.text || petEnv.blocks?.find((b) => b.type === 'text')?.text || ''
  assert.match(petText, /分析完了/)

  // 7. Daily semantic routine writes topic file cleanly.
  const semRes = await routines.trigger('memory:semantic', {}, 'cron:daily')
  assert.equal(semRes.ok, true)
  assert.equal(memory.listTopics().length, 1)
  assert.equal(memory.listTopics()[0].slug, 'daily-brief')
})

test('M2 E2E: real preset-whale agent plugins mount the exact 16-tool M2 surface with zero legacy memory/work tools', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-preset-mount-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const [mainAgent, goalAgent, headAgent, personaAgent] = await Promise.all([
    import('whale-girl-bot/agent'),
    import('whale-girl-bot/plugins/goal/agent'),
    import('whale-girl-bot/plugins/head/agent'),
    import('whale-girl-bot/plugins/persona-whale/agent'),
  ])

  const registered = []
  const sections = []
  const contexts = []
  const goals = createGoalService({ storePath: join(dir, 'goals.json'), schedule: createMockScheduleService() })
  const head = createHeadService({ headPath: join(dir, 'head.json') })
  const mockCtx = {
    whaleGoals: goals,
    head,
    systemPrompt: {
      getSectionOrder: () => 10,
      section: (s) => { sections.push(s); return () => {} },
      context: (c) => { contexts.push(c); return () => {} },
    },
    workers: {
      store: { list: async () => [] },
      dispatch: async () => ({ id: 'wrk_1' }),
      send: async () => ({ ok: true }),
      stop: async () => ({ ok: true }),
    },
    tools: {
      register(spec) {
        registered.push(spec.name)
        return () => {}
      },
    },
  }

  mainAgent.apply(mockCtx, { dataDir: dir })
  goalAgent.apply(mockCtx)
  headAgent.apply(mockCtx)
  personaAgent.apply(mockCtx, { whaleHome: dir })

  assert.equal(sections.length, 1)
  assert.match(sections[0].text, /## IDENTITY/)
  assert.match(sections[0].text, /## SOUL/)
  assert.match(sections[0].text, /## 顶层原则/)
  assert.deepEqual(contexts.map((c) => c.name).sort(), ['whale:goals', 'whale:memory'])

  const fs = await import('node:fs')
  fs.mkdirSync(join(dir, 'persona'), { recursive: true })
  fs.writeFileSync(join(dir, 'persona', 'IDENTITY.md'), 'Custom Identity Override', 'utf8')
  fs.writeFileSync(join(dir, 'persona', 'SOUL.md'), 'Custom Soul Override', 'utf8')
  const overridden = personaAgent.loadPersonaText({ whaleHome: dir })
  assert.match(overridden, /Custom Identity Override/)
  assert.match(overridden, /Custom Soul Override/)

  assert.deepEqual(registered.sort(), [
    'channel_action',
    'channel_list',
    'channel_send',
    'goal_create',
    'goal_get',
    'goal_list',
    'goal_update',
    'no_reply',
    'schedule_create',
    'schedule_edit',
    'schedule_list',
    'schedule_view',
    'worker_list',
    'worker_send',
    'worker_spawn',
    'worker_stop',
  ])
  assert.equal(registered.length, 16)
})
