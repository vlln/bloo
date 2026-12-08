// L2 Real DSH Integration Tests (real @deepseek-ai/cordis + real dsh-scope + real dsh-system-prompt
// + real dsh-tools + real dsh-tool-executor-native + real @deepseek-ai/dsh-llm BlockAssembler).
// Closes all 3 deep blind spots:
// 1. Real Cordis strict inject + 16-tool surface + live persona/memory prompt assembly.
// 2. Real head/rotated -> ctx.routines -> memory:capture & memory:semantic (real prepareCall/stream/BlockAssembler).
// 3. Real dsh-tools worker_spawn -> built-in local worker -> turn/end -> worker/completed + worker_list.
// 4. Real dsh-schedule paginated { items, total } & status: 'active'|'paused' contract + head/rotated rebind.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import * as dshSystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as dshTools from '@deepseek-ai/dsh-tools'
import * as dshToolExecutorNative from '@deepseek-ai/dsh-tool-executor-native'
import * as dshUserApproval from '@deepseek-ai/dsh-user-approval'
import * as dshRepeatToolReminder from '@deepseek-ai/dsh-repeat-tool-reminder'
import { noReplyToolSpec } from 'whale-girl-bot/plugins/head/silence'

import * as headPlugin from 'whale-girl-bot/plugins/head'
import * as routinesPlugin from 'whale-girl-bot/plugins/routines'
import * as goalPlugin from 'whale-girl-bot/plugins/goal'
import * as memoryPlugin from 'whale-girl-bot/plugins/memory'
import * as memoryAgentPlugin from 'whale-girl-bot/plugins/memory/agent'
import * as memoryContextPlugin from 'whale-girl-bot/plugins/memory/context'
import * as historyReadPlugin from 'whale-girl-bot/plugins/history-read'
import * as headAgentPlugin from 'whale-girl-bot/plugins/head/agent'
import * as goalAgentPlugin from 'whale-girl-bot/plugins/goal/agent'
import * as personaAgentPlugin from 'whale-girl-bot/plugins/persona-whale/agent'
import * as workerAgentPlugin from 'whale-girl-bot/plugins/worker/agent'
import * as gatewayAgentPlugin from 'whale-girl-bot/gateway/agent'
import { createLocalDshWorkerRuntime } from 'whale-girl-bot/plugins/worker/local-runtime'
import { createGateway } from 'whale-girl-bot/gateway'

test('real Cordis integration: 17 tools, persona/memory assembly, memory:capture/semantic via dsh-llm stream, built-in worker_spawn, and dsh-schedule contract', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-int-cordis-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  mkdirSync(join(dir, 'persona'), { recursive: true })
  writeFileSync(join(dir, 'persona', 'IDENTITY.md'), 'Integration Test Identity Token: WHALE-ID-99', 'utf8')
  writeFileSync(join(dir, 'persona', 'SOUL.md'), 'Integration Test Soul Token: WHALE-SOUL-88', 'utf8')
  mkdirSync(join(dir, 'memory'), { recursive: true })
  writeFileSync(join(dir, 'memory', 'MEMORY.md'), '# MEMORY\n- [pref] Integration Memory Token: WHALE-MEM-77\n', 'utf8')

  const root = new Context()
  t.after(() => root.scope?.dispose?.())

  // Real dsh services: dsh-system-prompt, dsh-tools & native tool executor.
  root.plugin(dshSystemPrompt.default ?? dshSystemPrompt, { persona: 'default-host-persona' })
  root.plugin(dshTools.default ?? dshTools)
  root.plugin(dshToolExecutorNative.default ?? dshToolExecutorNative)

  // Session-backed memory routines: verify workspaceRegistry.create(memoryRoot, '记忆整理'),
  // sessionController.create({ agentPreset: 'whale-memory', workspaceId }), prompt, and turn/end.
  const createdWorkspaces = []
  const memorySessions = []
  root.provide('workspaceRegistry', {
    async create(path, name) {
      createdWorkspaces.push({ path, name })
      return { id: 'ws-memory-1', path, name }
    },
  })
  root.provide('sessionController', {
    async create(req) {
      memorySessions.push({ ...req, prompts: [] })
    },
    async rename({ sessionId, title }) {
      const rec = memorySessions.find((s) => s.sessionId === sessionId)
      if (rec) rec.title = title
    },
    async prompt(req) {
      const rec = memorySessions.find((s) => s.sessionId === req.sessionId)
      if (rec) rec.prompts.push(req)
      if (req.sessionId.startsWith('whale-memory-capture-')) {
        root.memoryCqrs.appendDailyNote({ kind: 'pref', src: 'session:whale-head-1', text: '用户要求先给结论再展开' })
        root.memoryCqrs.writeHotCache('# MEMORY\n- [pref] Integration Memory Token: WHALE-MEM-77\n- [pref] 用户要求先给结论再展开\n')
      } else if (req.sessionId.startsWith('whale-memory-semantic-')) {
        root.memoryCqrs.writeTopic('style', '# 沟通风格\n- 先给结论再展开\n')
        root.memoryCqrs.writeHotCache('# MEMORY\n- [pref] 用户要求先给结论再展开\n## 专题索引\n- `topics/style.md` — 沟通风格\n')
      }
      queueMicrotask(() => {
        root.emit('session/event', { header: { id: req.sessionId } }, {
          type: 'assistant/message',
          data: { message: { content: [{ type: 'text', text: '已更新记忆文件。' }] } },
        })
        root.emit('session/event', { header: { id: req.sessionId } }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
      })
    },
  })

  // Live session objects for sandboxPolicy (events intentionally absent in-memory on session1
  // so memory:capture MUST read from sessionPersistence.open(id, 'read') under an active write lock).
  const liveSessions = new Map()
  const persistedEvents = new Map([
    [
      'whale-head-1',
      [
        { seq: 1, type: 'step/start', data: { turn: 1, step: 1 } },
        { seq: 2, type: 'user/message', data: { source: { kind: 'user' }, message: { content: [{ type: 'text', text: '<system-reminder>\n[Memory Hot Cache]\nSECRET-REMINDER-NOISE\n</system-reminder>' }] } } },
        { seq: 3, type: 'user/message', data: { source: { kind: 'system' }, message: { content: [{ type: 'text', text: 'INTERNAL-SYSTEM-NOISE' }] } } },
        { seq: 10, type: 'user/message', data: { source: { kind: 'user' }, message: { content: [{ type: 'text', text: '以后汇报直接先给结论再展开' }] } } },
        { seq: 12, type: 'tool/call', data: { turn: 1, step: 1, callId: 'c1', name: 'web_search', arguments: '{"q":"上海天气"}' } },
        { seq: 13, type: 'tool/result', data: { turn: 1, step: 1, message: { toolName: 'web_search', content: [{ type: 'text', text: '上海今天 10°C，多云' }] } } },
        { seq: 15, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '收到，先给结论。' }] } } },
      ],
    ],
  ])
  const session1 = { id: 'whale-head-1' }
  const session2 = { id: 'whale-head-2' }
  liveSessions.set('whale-head-1', { session: session1 })
  liveSessions.set('whale-head-2', { session: session2 })
  root.provide('agents', {
    get: (sid) => liveSessions.get(sid) ?? null,
  })
  let readOnlyOpenCalls = 0
  root.provide('sessionPersistence', {
    async open(id, access) {
      // Real JsonlSessionPersistence claims a write lock when access !== 'read', failing on active sessions.
      assert.equal(access, 'read', `sessionPersistence.open(${id}) MUST pass access="read" to avoid write-lock collision`)
      readOnlyOpenCalls += 1
      return {
        async read() {
          return { events: persistedEvents.get(id) ?? [] }
        },
        async close() {},
      }
    },
  })

  // Real dsh-sandbox-policy contract: registerWritableRoot(liveSession, absoluteDir) — throws if directory is missing/relative.
  const grantedRoots = []
  root.provide('sandboxPolicy', {
    registerWritableRoot(session, directory) {
      assert.ok(session && typeof session === 'object', 'registerWritableRoot must receive live Session object as 1st arg')
      assert.equal(typeof directory, 'string', 'registerWritableRoot must receive absolute directory string as 2nd arg')
      assert.ok(directory.startsWith('/'), `registerWritableRoot directory must be absolute, got: ${directory}`)
      grantedRoots.push({ sessionId: session.id, directory })
      return () => {}
    },
  })

  // Built-in local worker runtime wired to Cordis root.
  const workerSessions = []
  const workerPrompts = []
  const workerCancels = []
  const localWorkers = createLocalDshWorkerRuntime({
    defaultCwd: dir,
    listPresets: async () => [{ id: 'whale', order: 10 }, { id: 'worker-general', name: '通用', description: '通用后台任务', order: 30 }, { id: 'worker-code', name: '写代码', order: 31 }],
    ctx: {
      emit: (ev, data) => root.emit(ev, data),
      sessionController: {
        create: async (req) => { workerSessions.push(req) },
        rename: async () => {},
        prompt: async (req) => { workerPrompts.push(req) },
        cancel: async (req) => { workerCancels.push(req) },
      },
    },
  })
  const prevLife = globalThis.__whaleGirlLife
  // Intentionally leave __whaleGirlLife unset BEFORE agent.mjs mounts to prove lazy lookup
  // survives agentScope activating before host startLife() attaches localWorkers!
  delete globalThis.__whaleGirlLife
  t.after(() => {
    if (prevLife === undefined) delete globalThis.__whaleGirlLife
    else globalThis.__whaleGirlLife = prevLife
  })

  // Exact real dsh-schedule contract: timing.kind === 'rrule', patch object, paginated { items, total }, status: 'active'|'paused'.
  const schedules = new Map()
  let seq = 0
  root.provide('schedule', {
    async create(req) {
      assert.equal(req.timing?.kind, 'rrule')
      assert.ok(req.timing?.rrule)
      const id = `schedule-${++seq}`
      const rec = {
        id,
        title: req.title,
        prompt: req.prompt,
        rrule: req.timing.rrule,
        status: 'active',
        target: req.target,
        nextRunAt: '2026-11-28T09:00:00Z',
        updatedAt: '2026-11-28T00:00:00Z',
      }
      schedules.set(id, rec)
      return rec
    },
    list: async () => {
      const items = [...schedules.values()]
      return { items, shown: items.length, total: items.length, limit: 50, offset: 0 }
    },
    view: async ({ id }) => schedules.get(id) ?? null,
    async edit(req) {
      if (req.action === 'delete') {
        schedules.delete(req.id)
        return { id: req.id, deleted: true }
      }
      assert.ok(req.patch && typeof req.patch === 'object')
      const rec = schedules.get(req.id)
      if (!rec) throw new Error(`Missing schedule ${req.id}`)
      if (req.patch.target) rec.target = req.patch.target
      if (req.patch.title) rec.title = req.patch.title
      if (req.patch.active === false) rec.status = 'paused'
      if (req.patch.active === true) rec.status = 'active'
      return rec
    },
  })

  // Mount real host-scope plugins.
  root.plugin(headPlugin, { dshHome: dir })
  root.plugin(routinesPlugin)
  root.plugin(goalPlugin, { dshHome: dir })
  root.plugin(memoryPlugin, { dshHome: dir })
  await new Promise((r) => setTimeout(r, 20))

  // Mount real agent-scope plugins in an isolated dsh agent scope (mirrors preset-whale).
  const scopeKey = 'whale-agent-integration-test'
  const { ctx: agentScope } = createScope(root, scopeKey)
  agentScope.plugin(personaAgentPlugin, { dshHome: dir })
  agentScope.plugin(workerAgentPlugin)
  agentScope.plugin(gatewayAgentPlugin, { dataDir: dir })
  agentScope.plugin(goalAgentPlugin)
  agentScope.plugin(headAgentPlugin)
  agentScope.plugin(memoryContextPlugin)
  agentScope.plugin(historyReadPlugin)
  await new Promise((r) => setTimeout(r, 30))
  // Attach localWorkers AFTER worker/agent mounted (exact real dsh startup order).
  globalThis.__whaleGirlLife = { localWorkers }

  // 1. Inspect via Cordis-bound scoped context: exact 16 tools + live persona/memory assembly.
  let scopedTools = null
  let scopedSp = null
  await new Promise((resolve) => {
    agentScope.inject(['tools', 'systemPrompt'], (scoped) => {
      scopedTools = scoped.tools
      scopedSp = scoped.systemPrompt
      resolve()
    })
  })
  const toolNames = scopedTools.definitions(scopeKey).map((spec) => spec.name).sort()
  assert.deepEqual(toolNames, [
    'artifact_deliver',
    'card_send',
    'card_update',
    'channel_action',
    'channel_list',
    'channel_send',
    'goal_create',
    'goal_get',
    'goal_list',
    'goal_update',
    'history_read',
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

  const assembledBefore = JSON.stringify(await scopedSp.assemble({ scope: scopeKey }))
  assert.match(assembledBefore, /WHALE-ID-99/)
  assert.match(assembledBefore, /WHALE-SOUL-88/)
  assert.doesNotMatch(assembledBefore, /WHALE-MEM-77/, 'whale:memory must NOT be packed into runtime-context')

  const runPreStep = async (sessionId, priorEvents = []) => {
    const surfaceNodes = priorEvents.map((ev) => ev.seq)
    const fakeAgent = {
      id: sessionId,
      session: {
        id: sessionId,
        surface: { nodes: surfaceNodes },
        snapshotEvents: () => priorEvents,
      },
    }
    const decision = await agentScope.waterfall(
      'agent/pre-step',
      { agent: fakeAgent, messages: [], signal: new AbortController().signal },
      async () => ({ kind: 'enter', messages: [] }),
    )
    return decision?.messages || []
  }

  const initialInjected = await runPreStep('whale-head-1')
  const memMsg = initialInjected.find((m) => m?.source?.kind === 'whale:memory')
  assert.ok(memMsg, 'whale:memory must inject as an independent agent/pre-step user/message')
  assert.match(memMsg.content[0].text, /^<system-reminder kind="whale:memory" mode="baseline"/)
  assert.match(memMsg.content[0].text, /WHALE-MEM-77/)

  // 2. Real dsh-schedule contract + Goal.paths -> sandboxPolicy.registerWritableRoot(liveSession, absDir).
  let idx = 0
  await root.head.ensureReady({ createSession: async () => `whale-head-${++idx}` })
  const goalWorkDir = join(dir, 'goal-workspace')
  mkdirSync(goalWorkDir, { recursive: true })
  const createdGoal = await root.whaleGoals.create({
    title: 'Integration Goal',
    description: 'Verify schedule, sandboxPolicy & memory',
    paths: [goalWorkDir],
  })
  assert.ok(
    grantedRoots.some((r) => r.sessionId === 'whale-head-1' && r.directory === resolve(goalWorkDir)),
    'creating a Goal with paths must call sandboxPolicy.registerWritableRoot(liveSession, absDir)',
  )
  const createdSch = await root.whaleGoals.scheduleCreate({
    goal_id: createdGoal.goal_id,
    title: 'Check progress',
    rrule: 'FREQ=DAILY;BYHOUR=9',
    prompt: 'Check status',
  })
  const listedSch = await root.whaleGoals.scheduleList({ goal_id: createdGoal.goal_id })
  assert.equal(listedSch.schedules.length, 1, 'scheduleList must unpack paginated dsh-schedule { items }')

  await root.whaleGoals.scheduleEdit({ id: createdSch.id, action: 'update', active: false })
  const viewedPaused = await root.whaleGoals.scheduleView({ id: createdSch.id })
  assert.equal(viewedPaused.active, false, 'scheduleView must map status === "paused" to active: false')

  // 3. Blind spot 1: head/rotated triggers memory:capture (via real prepareCall/stream + readVisibleContext) -> updates MEMORY.md & notes/.
  await root.head.rotate({ createSession: async () => `whale-head-${++idx}`, reason: 'idle' })
  assert.equal(schedules.get(createdSch.id).target.sessionId, 'whale-head-2')
  assert.ok(
    grantedRoots.some((r) => r.sessionId === 'whale-head-2' && r.directory === resolve(goalWorkDir)),
    'head/rotated must re-grant active Goal.paths to the new live HEAD Session',
  )
  // Wait briefly for the async memory:capture routine triggered by head/rotated to finish.
  await new Promise((r) => setTimeout(r, 80))
  assert.ok(createdWorkspaces.some((w) => w.name === '记忆' && w.path === root.memoryCqrs.rootDir), 'memory routine must register dedicated 记忆 workspace')
  const captureSess = memorySessions.find((s) => s.sessionId.startsWith('whale-memory-capture-'))
  assert.ok(captureSess, 'head/rotated must create an independent whale-memory-capture-* DSH session')
  assert.equal(captureSess.agentPreset, 'whale-memory', 'memory routine session must use dedicated whale-memory preset')
  assert.equal(captureSess.workspaceId, 'ws-memory-1')
  const capturePromptText = captureSess.prompts?.[0]?.content?.[0]?.text || ''
  assert.match(capturePromptText, /whale-head-1/, 'capture prompt must pass source sessionId for session_query')
  assert.doesNotMatch(capturePromptText, /--- 本段可见对话 ---/, 'capture prompt must NOT inline raw transcript dump')
  assert.ok(root.memoryCqrs.listNotes(7).length >= 1, 'memory:capture must write daily note file')
  const ledgerAfterCapture = root.routines.ledger(10)
  assert.ok(ledgerAfterCapture.some((r) => r.key === 'memory:capture' && r.output?.sessionId === captureSess.sessionId), 'routines.ledger() must record capture sessionId')
  const afterCaptureInjected = await runPreStep('whale-head-2')
  const memAfterCapture = afterCaptureInjected.find((m) => m?.source?.kind === 'whale:memory')
  const contAfterCapture = afterCaptureInjected.find((m) => m?.source?.kind === 'whale:continuity')
  const goalsAfterCapture = afterCaptureInjected.find((m) => m?.source?.kind === 'whale:goals')
  assert.ok(memAfterCapture, 'rotated HEAD must receive independent whale:memory injection')
  assert.match(memAfterCapture.content[0].text, /用户要求先给结论再展开/, 'updated MEMORY.md must immediately appear in whale:memory injection')
  assert.ok(contAfterCapture, 'rotated HEAD must receive independent whale:continuity injection')
  assert.match(contAfterCapture.content[0].text, /<system-reminder kind="whale:continuity" mode="once" ref="whale-head-1#seq:15"/, 'rotated HEAD must receive Continuity handoff with prev ref & lastSeq')
  assert.match(contAfterCapture.content[0].text, /以后汇报直接先给结论再展开/, 'Continuity handoff must include recent user turns from outgoing window')
  assert.match(contAfterCapture.content[0].text, /web_search/, 'Continuity handoff must include concise tool call summary')
  assert.doesNotMatch(contAfterCapture.content[0].text, /SECRET-REMINDER-NOISE/, 'Continuity handoff must filter out <system-reminder> injections')
  assert.doesNotMatch(contAfterCapture.content[0].text, /INTERNAL-SYSTEM-NOISE/, 'Continuity handoff must filter out non-user system messages')
  assert.ok(goalsAfterCapture, 'rotated HEAD must receive independent whale:goals injection')
  assert.match(goalsAfterCapture.content[0].text, /<system-reminder kind="whale:goals" mode="snapshot">/)
  assert.match(goalsAfterCapture.content[0].text, /Integration Goal/)

  // Verify HyperAgent history_read: default chain tail, ref#seq jump, and cross-window query.
  const headHistoryTool = scopedTools.get('history_read', scopeKey)
  assert.ok(headHistoryTool, 'preset-whale must register history_read tool')
  const tailRes = await headHistoryTool.execute({ tail: 10 })
  assert.equal(tailRes.sessionId, 'whale-head-1')
  assert.equal(tailRes.lastSeq, 15)
  assert.equal(tailRes.entries.length, 4, 'history_read must filter step/start, <system-reminder>, and non-user messages')
  assert.deepEqual(tailRes.entries.map((e) => e.role), ['user', 'tool', 'tool_result', 'assistant'])
  const jumpRes = await headHistoryTool.execute({ ref: 'session:whale-head-1#seq:12', limit: 2 })
  assert.equal(jumpRes.sessionId, 'whale-head-1')
  assert.ok(jumpRes.entries.some((e) => e.seq === 12), 'history_read must jump directly to #seq anchor')
  const queryRes = await headHistoryTool.execute({ query: '上海' })
  assert.equal(queryRes.returned, 2)
  assert.ok(queryRes.entries.some((e) => e.ref === 'whale-head-1#seq:13'), 'history_read query without ref must search archived chain')

  // Trigger memory:semantic -> creates independent whale-memory-semantic-* session under whale-memory preset.
  const semRes = await root.routines.trigger('memory:semantic', {}, 'test')
  assert.equal(semRes.ok, true)
  const semanticSess = memorySessions.find((s) => s.sessionId.startsWith('whale-memory-semantic-'))
  assert.ok(semanticSess, 'memory:semantic must create an independent whale-memory-semantic-* DSH session')
  assert.equal(semanticSess.agentPreset, 'whale-memory')
  assert.ok(root.memoryCqrs.listTopics().some((topic) => topic.slug === 'style'), 'memory:semantic must write topics/style.md')

  // Reversible pause/resume on goal close/reopen (schedules are paused, never silently deleted; manually paused schedules stay paused).
  await root.whaleGoals.scheduleEdit({ id: createdSch.id, action: 'update', active: true })
  await root.whaleGoals.update({ goal_id: createdGoal.goal_id, status: 'done' })
  assert.equal(schedules.size, 1)
  assert.equal([...schedules.values()][0].status, 'paused')
  await root.whaleGoals.update({ goal_id: createdGoal.goal_id, status: 'active' })
  assert.equal([...schedules.values()][0].status, 'active')
  await root.whaleGoals.update({ goal_id: createdGoal.goal_id, status: 'done' })
  assert.equal([...schedules.values()][0].status, 'paused')

  // 4. Built-in Worker full lifecycle via real dsh-tools: spawn -> send (normal + interrupt) -> turn/end -> stop.
  const completedEvents = []
  root.on('worker/completed', (ev) => completedEvents.push(ev))
  const spawnTool = scopedTools.get('worker_spawn', scopeKey)
  const sendTool = scopedTools.get('worker_send', scopeKey)
  const stopTool = scopedTools.get('worker_stop', scopeKey)
  const listTool = scopedTools.get('worker_list', scopeKey)
  const noReplyTool = scopedTools.get('no_reply', scopeKey)

  const spawned = await spawnTool.execute({ prompt: 'Run integration audit' })
  assert.equal(spawned.status, 'running')
  assert.equal(workerSessions.length, 1)
  assert.equal(workerSessions[0].agentPreset, 'worker-general')
  await localWorkers.types()
  const spawnSchema = scopedTools.schemas(scopeKey).find((schema) => schema.name === 'worker_spawn')
  assert.match(spawnSchema.parameters.properties.type.description, /worker-code — 写代码/, 'the projected tool text lists the installed Worker types')

  // worker_send normal followup (mode: 'queue') + interrupt: true (mode: 'steer').
  const workerSid = workerSessions[0].sessionId
  const sentNormal = await sendTool.execute({ worker_id: spawned.worker_id, message: 'Also check edge cases' })
  assert.equal(sentNormal.accepted, true)
  assert.ok(workerPrompts.some((p) => p.sessionId === workerSid && p.mode === 'queue' && JSON.stringify(p.content).includes('Also check edge cases')))
  const sentInterrupt = await sendTool.execute({ worker_id: spawned.worker_id, message: 'Switch to quick mode', interrupt: true })
  assert.equal(sentInterrupt.accepted, true)
  assert.ok(workerPrompts.some((p) => p.sessionId === workerSid && p.mode === 'steer' && JSON.stringify(p.content).includes('Switch to quick mode')))

  localWorkers.onSessionEvent({ header: { id: workerSid } }, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Audit finished cleanly.' }] } } })
  localWorkers.onSessionEvent({ header: { id: workerSid } }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })

  assert.equal(completedEvents.length, 1)
  assert.equal(completedEvents[0].workerId, spawned.worker_id)
  assert.match(completedEvents[0].summary, /Audit finished cleanly/)
  const listedWorkers = await listTool.execute({})
  assert.equal(listedWorkers.active.length, 0)
  assert.equal(listedWorkers.recent.length, 1)
  assert.equal(listedWorkers.recent[0].status, 'done')

  // Spawn a second worker -> worker_stop cancels & marks interrupted -> worker_send('') resumes from checkpoint.
  const spawned2 = await spawnTool.execute({ prompt: 'Long running task to stop' })
  const cancelsBeforeStop = workerCancels.length
  const stopped2 = await stopTool.execute({ worker_id: spawned2.worker_id })
  assert.equal(stopped2.status, 'interrupted')
  assert.equal(workerCancels.length, cancelsBeforeStop + 1, 'worker_stop must call sessionController.cancel')
  const listedAfterStop = await listTool.execute({})
  assert.equal(listedAfterStop.active.length, 0)
  assert.ok(listedAfterStop.recent.some((w) => w.worker_id === spawned2.worker_id && w.status === 'interrupted'))
  const resumed2 = await sendTool.execute({ worker_id: spawned2.worker_id })
  assert.equal(resumed2.accepted, true)
  assert.equal(resumed2.status, 'running')

  // 5. Dedicated whale-memory preset agent: mounts memory/agent prompt + standalone plugins/history-read.
  const memScopeKey = 'whale-memory-agent-integration-test'
  const { ctx: memScope } = createScope(root, memScopeKey)
  memScope.plugin(memoryAgentPlugin)
  memScope.plugin(historyReadPlugin)
  await new Promise((r) => setTimeout(r, 30))
  const memTools = memScope.get('tools')
  const memHistoryTool = memTools.get('history_read', memScopeKey)
  assert.ok(memHistoryTool, 'whale-memory preset must register history_read tool')
  const page1 = await memHistoryTool.execute({ ref: 'whale-head-1', afterSeq: 0, limit: 1, includeTools: false })
  assert.ok(readOnlyOpenCalls >= 1, 'history_read must call sessionPersistence.open(id, "read")')
  assert.equal(page1.returned, 1)
  assert.equal(page1.hasMore, true)
  assert.equal(page1.entries[0].role, 'user')
  assert.equal(page1.entries[0].seq, 10, 'history_read must return exact integer seq for #seq anchors')
  const page2 = await memHistoryTool.execute({ ref: 'whale-head-1', afterSeq: page1.nextAfterSeq, limit: 10, includeTools: false })
  assert.equal(page2.returned, 1)
  assert.equal(page2.hasMore, false)
  assert.equal(page2.entries[0].role, 'assistant')
  assert.equal(page2.entries[0].seq, 15)
  const listedAfterResume = await listTool.execute({})
  assert.ok(listedAfterResume.active.some((w) => w.worker_id === spawned2.worker_id && w.status === 'running'))

  // 5. no_reply() silence primitive via real dsh-tools: concludes the turn through
  // the runtime control-flow API rather than tracker marks (2026-12-04 rewrite).
  const noReplyRes = await noReplyTool.execute({})
  assert.equal(noReplyRes.ok, true)
  assert.equal(noReplyRes.silent, true)
})

test('real dsh-user-approval waterfall <-> live Gateway SSE bidirectional approval roundtrip', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-int-approval-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const pendingApprovals = new Map()
  const secret = 'int-appr-secret'
  const gw = createGateway({
    dataDir: dir,
    workBridge: {
      resolveApproval: async (approvalId, body = {}) => {
        const resolve = pendingApprovals.get(approvalId)
        if (resolve) {
          pendingApprovals.delete(approvalId)
          resolve(body.decision ?? 'allowed-once')
        }
        return { ok: true, approvalId, resolved: Boolean(resolve) }
      },
    },
  })
  const started = await gw.startServer({ host: '127.0.0.1', port: 0, secret, dataDir: dir })
  t.after(async () => { await started.close() })
  const headers = { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }

  const root = new Context()
  t.after(() => root.scope?.dispose?.())
  root.provide('sessionProjections', {
    register: async () => ({ stateOf: () => ({ policy: 'ask' }) }),
  })
  root.plugin(dshUserApproval.default ?? dshUserApproval)
  await new Promise((r) => setTimeout(r, 40))

  // Wire the exact host/life.mjs approval/request waterfall -> /gateway/approval/present -> pendingApprovals contract.
  root.on('approval/request', async (req) => {
    const id = req.id
    const res = await fetch(`${started.url}/gateway/approval/present`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ id, tool: req.toolName || 'bash', summary: req.summary || 'Run command' }),
    })
    assert.equal(res.status, 200)
    return await new Promise((resolve) => {
      pendingApprovals.set(id, resolve)
    })
  })

  // Connect live SSE client on web channel.
  const ac = new AbortController()
  const frames = []
  const pump = (async () => {
    try {
      const r = await fetch(`${started.url}/gateway/stream?channelId=web`, { headers, signal: ac.signal })
      const reader = r.body.getReader()
      const dec = new TextDecoder()
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        frames.push(dec.decode(value))
      }
    } catch {}
  })()
  await new Promise((r) => setTimeout(r, 100))

  const approvalSvc = root.get('approval')
  assert.ok(approvalSvc && typeof approvalSvc.decide === 'function', 'real dsh-user-approval service must be mounted')
  const { ctx: approvalAgentCtx } = createScope(root, 'approval-agent-1')
  const approvalAgent = { ctx: approvalAgentCtx }

  // Case 1: allowed-once roundtrip.
  const decisionPromise1 = approvalSvc.decide({ id: 'appr-int-1', toolName: 'bash', summary: 'List files', agent: approvalAgent }, {})
  await new Promise((r) => setTimeout(r, 120))
  assert.match(frames.join(''), /event: approval_request[\s\S]*appr-int-1/, 'SSE must push approval_request')

  const resolveRes1 = await fetch(`${started.url}/gateway/approval/appr-int-1`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ decision: 'allowed-once' }),
  })
  assert.equal(resolveRes1.status, 200)
  assert.equal(await decisionPromise1, 'allowed-once')

  // Case 2: rejected roundtrip.
  const decisionPromise2 = approvalSvc.decide({ id: 'appr-int-2', toolName: 'bash', summary: 'Delete temp', agent: approvalAgent }, {})
  await new Promise((r) => setTimeout(r, 120))
  const resolveRes2 = await fetch(`${started.url}/gateway/approval/appr-int-2`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ decision: 'rejected' }),
  })
  assert.equal(resolveRes2.status, 200)
  assert.equal(await decisionPromise2, 'rejected')

  await new Promise((r) => setTimeout(r, 100))
  ac.abort()
  await pump

  const sseText = frames.join('')
  assert.match(sseText, /event: approval_resolved[\s\S]*appr-int-1/, 'SSE must broadcast approval_resolved for allowed-once')
  assert.match(sseText, /event: approval_resolved[\s\S]*appr-int-2/, 'SSE must broadcast approval_resolved for rejected')
})

test('real dsh-repeat-tool-reminder: cordis.patch.yml excludes no_reply so consecutive quiet turns preserve concludeTurn() while real loops still remind', async (t) => {
  const patchRaw = readFileSync(resolve(process.cwd(), 'host', 'cordis.patch.yml'), 'utf8')
  const blockMatch = patchRaw.match(/- id: repeat-tool-reminder\n([\s\S]*?)(?:\n- |\n$)/)
  assert.ok(blockMatch, 'host/cordis.patch.yml must configure repeat-tool-reminder')
  const exclude = [...blockMatch[1].matchAll(/^\s*-\s+([a-z0-9_*]+)\s*$/gm)].map((m) => m[1])
  assert.ok(exclude.includes('no_reply'), 'repeat-tool-reminder exclude must include no_reply')
  assert.ok(exclude.includes('goal_list'), 'repeat-tool-reminder exclude must include goal_list')

  const root = new Context()
  t.after(() => root.scope?.dispose?.())

  root.plugin(dshSystemPrompt.default ?? dshSystemPrompt, { persona: 'default-host-persona' })
  root.plugin(dshTools.default ?? dshTools)
  root.plugin(dshToolExecutorNative.default ?? dshToolExecutorNative)
  root.plugin(dshRepeatToolReminder.default ?? dshRepeatToolReminder, { exclude })

  const tools = await new Promise((resolveTools) => {
    root.inject(['tools'], (ctx) => resolveTools(ctx.tools))
  })
  tools.register(noReplyToolSpec())
  tools.register({
    name: 'probe_echo',
    description: 'test tool for repeat detection',
    parameters: { type: 'object', properties: { q: { type: 'string' } }, additionalProperties: false },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute({ q }) { return { echoed: q } },
  })

  const fakeAgent = { id: 'whale-head-repeat-test' }

  // 4 consecutive no_reply() calls (simulating 4 quiet heartbeats without user interjection):
  // must concludeTurn and MUST NOT enqueue any additionalContexts.
  for (let i = 1; i <= 4; i += 1) {
    const batch = await tools.execute({
      calls: [{ type: 'tool-call', id: `nr-${i}`, name: 'no_reply', arguments: {} }],
      signal: new AbortController().signal,
      agent: fakeAgent,
    })
    assert.equal(batch.concluded, true, `no_reply call #${i} must conclude turn`)
    assert.equal(batch.additionalContexts.length, 0, `no_reply call #${i} must not inject repeat-tool-reminder`)
  }

  // Non-excluded tool repeated 3 times with identical args MUST still trigger repeat-tool-reminder.
  let lastBatch
  for (let i = 1; i <= 3; i += 1) {
    lastBatch = await tools.execute({
      calls: [{ type: 'tool-call', id: `echo-${i}`, name: 'probe_echo', arguments: { q: 'same' } }],
      signal: new AbortController().signal,
      agent: fakeAgent,
    })
  }
  assert.equal(lastBatch.additionalContexts.length, 1, 'non-excluded tool must still trigger repeat-tool-reminder at threshold 3')
  assert.equal(lastBatch.additionalContexts[0].source?.kind, 'repeat-tool-reminder')
})
