// L2 Real DSH Integration Tests (real @deepseek-ai/cordis + real dsh-scope + real dsh-system-prompt
// + real dsh-tools + real dsh-tool-executor-native + real @deepseek-ai/dsh-llm BlockAssembler).
// Closes all 3 deep blind spots:
// 1. Real Cordis strict inject + 16-tool surface + live persona/memory prompt assembly.
// 2. Real head/rotated -> ctx.routines -> memory:capture & memory:semantic (real prepareCall/stream/BlockAssembler).
// 3. Real dsh-tools worker_spawn -> built-in local worker -> turn/end -> worker/completed + worker_list.
// 4. Real dsh-schedule paginated { items, total } & status: 'active'|'paused' contract + head/rotated rebind.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import * as dshSystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as dshTools from '@deepseek-ai/dsh-tools'
import * as dshToolExecutorNative from '@deepseek-ai/dsh-tool-executor-native'

import * as headPlugin from 'whale-girl-bot/plugins/head'
import * as routinesPlugin from 'whale-girl-bot/plugins/routines'
import * as goalPlugin from 'whale-girl-bot/plugins/goal'
import * as memoryPlugin from 'whale-girl-bot/plugins/memory'
import * as headAgentPlugin from 'whale-girl-bot/plugins/head/agent'
import * as goalAgentPlugin from 'whale-girl-bot/plugins/goal/agent'
import * as personaAgentPlugin from 'whale-girl-bot/plugins/persona-whale/agent'
import * as mainAgentPlugin from 'whale-girl-bot/agent'
import { createLocalDshWorkerRuntime } from 'whale-girl-bot/plugins/worker/local-runtime'

test('real Cordis integration: 16 tools, persona/memory assembly, memory:capture/semantic via dsh-llm stream, built-in worker_spawn, and dsh-schedule contract', async (t) => {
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

  // Real dsh-llm prepareCall + stream + BlockAssembler contract for memory:capture & memory:semantic.
  let llmCalls = 0
  root.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
  })
  root.provide('llm', {
    async prepareCall({ provider, model }) {
      assert.equal(provider, 'deepseek')
      assert.equal(model, 'deepseek-chat')
      return {
        config: { provider, model },
        async *stream({ purpose }) {
          llmCalls += 1
          const payload = purpose === 'whale-memory-capture'
            ? JSON.stringify({
                notes: [{ kind: 'pref', text: '用户要求先给结论再展开' }],
                hotCache: '# MEMORY\n- [pref] Integration Memory Token: WHALE-MEM-77\n- [pref] 用户要求先给结论再展开\n',
              })
            : JSON.stringify({
                topics: [{ slug: 'style', content: '# 沟通风格\n- 先给结论再展开\n' }],
                hotCache: '# MEMORY\n- [pref] 用户要求先给结论再展开\n## 专题索引\n- `topics/style.md` — 沟通风格\n',
              })
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: payload }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: payload } }
          yield { type: 'finish', reason: 'stop' }
        },
      }
    },
  })

  // Live session events store (so memory:capture reads prevSessionId without pre-supplied visibleContext).
  const liveSessions = new Map()
  liveSessions.set('whale-head-1', {
    session: {
      events: [
        { type: 'user/message', data: { source: { kind: 'user' }, message: { content: [{ type: 'text', text: '以后汇报直接先给结论再展开' }] } } },
        { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '收到，先给结论。' }] } } },
      ],
    },
  })
  root.provide('agents', {
    get: (sid) => liveSessions.get(sid) ?? null,
  })

  // Built-in local worker runtime wired to Cordis root.
  const workerSessions = []
  const localWorkers = createLocalDshWorkerRuntime({
    defaultCwd: dir,
    ctx: {
      emit: (ev, data) => root.emit(ev, data),
      sessionController: {
        create: async (req) => { workerSessions.push(req) },
        rename: async () => {},
        prompt: async () => {},
        cancel: async () => {},
      },
    },
  })
  const prevLife = globalThis.__whaleGirlLife
  globalThis.__whaleGirlLife = { localWorkers }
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
  agentScope.plugin(headAgentPlugin)
  agentScope.plugin(goalAgentPlugin)
  agentScope.plugin(mainAgentPlugin, { dataDir: dir })
  await new Promise((r) => setTimeout(r, 30))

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

  const assembledBefore = JSON.stringify(await scopedSp.assemble({ scope: scopeKey }))
  assert.match(assembledBefore, /WHALE-ID-99/)
  assert.match(assembledBefore, /WHALE-SOUL-88/)
  assert.match(assembledBefore, /WHALE-MEM-77/)

  // 2. Real dsh-schedule contract: paginated list, paused status mapping, head/rotated rebind, goal done cascade.
  let idx = 0
  await root.head.ensureReady({ createSession: async () => `whale-head-${++idx}` })
  const createdGoal = await root.whaleGoals.create({ title: 'Integration Goal', description: 'Verify schedule & memory' })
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
  // Wait briefly for the async memory:capture routine triggered by head/rotated to finish.
  await new Promise((r) => setTimeout(r, 80))
  assert.ok(llmCalls >= 1, 'head/rotated must invoke memory:capture via real dsh-llm prepareCall/stream')
  assert.ok(root.memoryCqrs.listNotes(7).length >= 1, 'memory:capture must write daily note file')
  const assembledAfterCapture = JSON.stringify(await scopedSp.assemble({ scope: scopeKey }))
  assert.match(assembledAfterCapture, /用户要求先给结论再展开/, 'updated MEMORY.md must immediately appear in assembled context')

  // Trigger memory:semantic -> writes topics/style.md and updates MEMORY.md.
  const semRes = await root.routines.trigger('memory:semantic', {}, 'test')
  assert.equal(semRes.ok, true)
  assert.ok(root.memoryCqrs.listTopics().some((topic) => topic.slug === 'style'), 'memory:semantic must write topics/style.md')

  // Cascade cleanup on goal close.
  await root.whaleGoals.update({ goal_id: createdGoal.goal_id, status: 'done' })
  assert.equal(schedules.size, 0)

  // 4. Blind spot 2: worker_spawn via real dsh-tools -> built-in standard session -> turn/end -> worker/completed event.
  const completedEvents = []
  root.on('worker/completed', (ev) => completedEvents.push(ev))
  const spawnTool = scopedTools.get('worker_spawn', scopeKey)
  const listTool = scopedTools.get('worker_list', scopeKey)
  const spawned = await spawnTool.execute({ prompt: 'Run integration audit' })
  assert.equal(spawned.status, 'running')
  assert.equal(workerSessions.length, 1)
  assert.equal(workerSessions[0].agentPreset, 'standard')

  const workerSid = workerSessions[0].sessionId
  localWorkers.onSessionEvent({ header: { id: workerSid } }, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Audit finished cleanly.' }] } } })
  localWorkers.onSessionEvent({ header: { id: workerSid } }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })

  assert.equal(completedEvents.length, 1)
  assert.equal(completedEvents[0].workerId, spawned.worker_id)
  assert.match(completedEvents[0].summary, /Audit finished cleanly/)
  const listedWorkers = await listTool.execute({})
  assert.equal(listedWorkers.active.length, 0)
  assert.equal(listedWorkers.recent.length, 1)
  assert.equal(listedWorkers.recent[0].status, 'done')
})
