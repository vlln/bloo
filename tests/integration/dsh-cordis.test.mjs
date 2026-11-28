// L2 Real DSH Integration Test (real @deepseek-ai/cordis + real dsh-system-prompt + real dsh-tools).
// Zero mocked dsh SDKs: catches strict Cordis inject violations, dsh-tools output schema errors,
// sp.context numeric order requirements, persona/memory rendering, and cross-plugin event wiring.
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

test('real Cordis container mounts all M2 host & agent plugins cleanly with exact 16-tool surface and live prompt/context rendering', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-int-cordis-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  // Seed user-overridden IDENTITY.md, SOUL.md, and MEMORY.md under isolated DSH_HOME.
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

  // Real dsh-schedule contract stub (validates timing.kind === 'rrule' and patch shape).
  const schedules = new Map()
  let seq = 0
  root.provide('schedule', {
    async create(req) {
      assert.equal(req.timing?.kind, 'rrule', 'dsh-schedule.create requires timing.kind === "rrule"')
      assert.ok(req.timing?.rrule, 'dsh-schedule.create requires timing.rrule')
      const id = `sch_${++seq}`
      const rec = {
        id,
        title: req.title,
        prompt: req.prompt,
        rrule: req.timing.rrule,
        active: true,
        target: req.target,
        next_run_at: '2026-11-28T09:00:00Z',
        updatedAt: '2026-11-28T00:00:00Z',
      }
      schedules.set(id, rec)
      return rec
    },
    catalog: () => [...schedules.values()],
    list: () => [...schedules.values()],
    view: ({ id }) => schedules.get(id) ?? null,
    async edit(req) {
      if (req.action === 'delete') {
        schedules.delete(req.id)
        return { id: req.id, action: 'delete', deleted: true }
      }
      assert.ok(req.patch && typeof req.patch === 'object', 'dsh-schedule.edit update requires patch object')
      const rec = schedules.get(req.id)
      if (!rec) throw new Error(`Missing schedule ${req.id}`)
      if (req.patch.target) rec.target = req.patch.target
      if (req.patch.title) rec.title = req.patch.title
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

  // 1. Inspect via Cordis-bound scoped context (mirrors real Agent execution).
  let toolNames = []
  let assembled = null
  await new Promise((resolve, reject) => {
    agentScope.inject(['tools', 'systemPrompt'], async (scoped) => {
      try {
        toolNames = scoped.tools.definitions(scopeKey).map((spec) => spec.name).sort()
        assembled = await scoped.systemPrompt.assemble({ scope: scopeKey })
        resolve()
      } catch (err) {
        reject(err)
      }
    })
  })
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

  // 2. Verify user-overridden IDENTITY.md + SOUL.md + MEMORY.md actually render in real dsh-system-prompt.
  const serialized = JSON.stringify(assembled)
  assert.match(serialized, /WHALE-ID-99/, 'assembled systemPrompt must include user-overridden IDENTITY.md')
  assert.match(serialized, /WHALE-SOUL-88/, 'assembled systemPrompt must include user-overridden SOUL.md')
  assert.match(serialized, /WHALE-MEM-77/, 'assembled systemPrompt context must include MEMORY.md hot cache')

  // 3. Verify cross-plugin event wiring: goal + schedule -> head/rotated rebind -> goal done cascade cleanup.
  let idx = 0
  await root.head.ensureReady({ createSession: async () => `whale-head-${++idx}` })
  assert.equal(root.head.currentSessionId, 'whale-head-1')

  const createdGoal = await root.whaleGoals.create({ title: 'Integration Goal', description: 'Verify schedule rebind' })
  const createdSch = await root.whaleGoals.scheduleCreate({
    goal_id: createdGoal.goal_id,
    title: 'Check progress',
    rrule: 'FREQ=DAILY;BYHOUR=9',
    prompt: 'Check status',
  })
  assert.equal(schedules.get(createdSch.id).target.sessionId, 'whale-head-1')

  await root.head.rotate({ createSession: async () => `whale-head-${++idx}`, reason: 'idle' })
  assert.equal(root.head.currentSessionId, 'whale-head-2')
  assert.equal(schedules.get(createdSch.id).target.sessionId, 'whale-head-2')

  await root.whaleGoals.update({ goal_id: createdGoal.goal_id, status: 'done' })
  assert.equal(schedules.size, 0, 'closing Goal must cascade-delete its dsh-schedule entries')
})
