import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  applyAgentModelSelection,
  getAgentModel,
  readAgentModels,
  setAgentModel,
} from '../../host/lib/agent-models.mjs'
import { handleModelAuthHttp } from '../../host/lib/model-auth.mjs'
import { runRoutineSession } from '../../host/lib/routine-session.mjs'

test('agent-models: persists 0600 overrides, updates, clears back to follow-head, and rejects invalid ids', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-agent-models-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.deepEqual(readAgentModels(dir), {})
  assert.equal(getAgentModel('worker-general', dir), null)

  setAgentModel('worker-general', { provider: 'openai', model: 'gpt-5-mini' }, dir)
  setAgentModel('custom:news-watch', { provider: 'whale-custom', model: 'deepseek-chat' }, dir)

  const mode = statSync(join(dir, 'agent-models.json')).mode & 0o777
  assert.equal(mode, 0o600)
  assert.deepEqual(getAgentModel('worker-general', dir), { provider: 'openai', model: 'gpt-5-mini' })
  assert.deepEqual(getAgentModel('custom:news-watch', dir), { provider: 'whale-custom', model: 'deepseek-chat' })

  // Update existing
  setAgentModel('worker-general', { provider: 'anthropic', model: 'claude-sonnet-4' }, dir)
  assert.deepEqual(getAgentModel('worker-general', dir), { provider: 'anthropic', model: 'claude-sonnet-4' })

  // Clear restores default (follow HEAD)
  setAgentModel('worker-general', { provider: '', model: '' }, dir)
  assert.equal(getAgentModel('worker-general', dir), null)
  assert.deepEqual(Object.keys(readAgentModels(dir)), ['custom:news-watch'])

  // Invalid ids rejected
  assert.throws(() => setAgentModel('../escape', { provider: 'p', model: 'm' }, dir))
  assert.throws(() => setAgentModel('', { provider: 'p', model: 'm' }, dir))
})

test('applyAgentModelSelection: applies override when configured, skips when unset, and swallows errors', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-agent-apply-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const calls = []
  const okController = {
    async selectModel(args) {
      calls.push(args)
    },
  }

  // Unset -> does not call selectModel
  assert.equal(await applyAgentModelSelection(okController, 's-1', 'memory', { runtimeDir: dir }), false)
  assert.equal(calls.length, 0)

  // Configured -> calls selectModel
  setAgentModel('memory', { provider: 'whale-custom', model: 'fast-model' }, dir)
  assert.equal(await applyAgentModelSelection(okController, 's-2', 'memory', { runtimeDir: dir }), true)
  assert.deepEqual(calls, [{ sessionId: 's-2', provider: 'whale-custom', model: 'fast-model' }])

  // Failing selectModel -> logs warning and returns false without throwing
  const warnings = []
  const failingController = {
    async selectModel() {
      throw new Error('provider offline')
    },
  }
  const applied = await applyAgentModelSelection(failingController, 's-3', 'memory', {
    runtimeDir: dir,
    logger: { warn: (msg) => warnings.push(msg) },
  })
  assert.equal(applied, false)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /provider offline/)
})

test('handleModelAuthHttp: GET exposes agentModels and POST select_agent_model sets, clears, and validates', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-model-auth-agent-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const call = async (method, body = {}) => {
    let out = null
    await handleModelAuthHttp(
      { method },
      {},
      {
        modelAuth: { runtimeDir: dir },
        readBody: async () => body,
        reply: (status, payload) => { out = { status, payload } },
      },
    )
    return out
  }

  const initial = await call('GET')
  assert.equal(initial.status, 200)
  assert.deepEqual(initial.payload.agentModels, {})

  const setRes = await call('POST', {
    action: 'select_agent_model',
    agentId: 'dream',
    provider: 'whale-custom',
    model: 'reasoner-v2',
  })
  assert.equal(setRes.status, 200)
  assert.deepEqual(setRes.payload.agentModels.dream, { provider: 'whale-custom', model: 'reasoner-v2' })

  const clearRes = await call('POST', {
    action: 'select_agent_model',
    agentId: 'dream',
    provider: '',
    model: '',
  })
  assert.equal(clearRes.status, 200)
  assert.equal(clearRes.payload.agentModels.dream, undefined)

  const badRes = await call('POST', {
    action: 'select_agent_model',
    agentId: 'bad id with spaces!',
    provider: 'whale-custom',
    model: 'm1',
  })
  assert.equal(badRes.status, 400)
})

test('runRoutineSession: applies configured agentId model override after session creation', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-routine-model-'))
  const wsDir = join(dir, 'ws')
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  setAgentModel('learning', { provider: 'whale-custom', model: 'learning-lite' }, dir)

  const events = []
  const controller = {
    async create({ sessionId, agentPreset }) {
      events.push(['create', sessionId, agentPreset])
    },
    async rename({ sessionId, title }) {
      events.push(['rename', sessionId, title])
    },
    async selectModel(args) {
      events.push(['selectModel', args.sessionId, args.provider, args.model])
    },
    async prompt({ sessionId }) {
      events.push(['prompt', sessionId])
    },
  }

  const res = await runRoutineSession({
    ctx: null,
    getSessionController: () => controller,
    getWorkspaceRegistry: () => null,
    workspaceDir: wsDir,
    workspaceName: '持续学习',
    agentPreset: 'whale-learning',
    agentId: 'learning',
    runtimeDir: dir,
    sessionPrefix: 'whale-learning-review',
    title: '复盘测试',
    prompt: 'hello',
    timeoutMs: 1_000,
  })
  assert.equal(res.ok, true)
  const order = events.map((e) => e[0])
  assert.deepEqual(order, ['create', 'selectModel', 'rename', 'prompt'])
  assert.equal(events[1][2], 'whale-custom')
  assert.equal(events[1][3], 'learning-lite')
})
