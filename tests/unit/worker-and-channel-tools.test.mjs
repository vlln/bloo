import test from 'node:test'
import assert from 'node:assert/strict'
import { convergedWorkerToolSpecs, emitWorkerCompleted } from 'whale-girl-bot/plugins/worker/v2-tools'
import { channelToolSpecs } from 'whale-girl-bot/gateway/channel-tools'

test('converged 4-action worker_* tools handle spawn, send, empty-message resume, list, stop, and worker/completed event', async () => {
  const state = new Map()
  let seq = 0
  const runtime = {
    async spawn({ prompt, type }) {
      const id = `wrk_${++seq}`
      const rec = { id, type: type || 'worker-general', status: 'running', running: true, prompt, createdAt: '2026-11-27T10:00:00Z' }
      state.set(id, rec)
      return rec
    },
    async send({ worker_id, message, interrupt }) {
      const rec = state.get(worker_id)
      rec.lastMessage = message
      rec.interrupted = interrupt
      rec.status = 'running'
      rec.running = true
    },
    async resume({ worker_id }) {
      const rec = state.get(worker_id)
      rec.resumed = true
      rec.status = 'running'
      rec.running = true
    },
    async list() {
      return [...state.values()]
    },
    async stop({ worker_id }) {
      const rec = state.get(worker_id)
      rec.status = 'interrupted'
      rec.running = false
    },
  }

  let installed = []
  const tools = Object.fromEntries(convergedWorkerToolSpecs(runtime, { types: () => installed }).map((t) => [t.name, t]))
  assert.deepEqual(Object.keys(tools), ['worker_spawn', 'worker_send', 'worker_list', 'worker_stop', 'worker_inspect'])
  assert.equal('driver' in tools.worker_spawn.parameters.properties, false)
  const typeText = () => JSON.parse(JSON.stringify(tools.worker_spawn.parameters)).properties.type.description
  assert.equal(typeText(), 'Worker type id.')
  installed = [{ id: 'worker-general', name: '通用', description: '通用后台任务' }, { id: 'worker-code', name: '写代码', description: '改代码' }]
  assert.match(typeText(), /default worker-general/)
  assert.match(typeText(), /worker-code — 写代码: 改代码/, 'the tool text follows the installed types when projected')

  const spawned = await tools.worker_spawn.execute({ prompt: '分析日志' })
  assert.equal(spawned.worker_id, 'wrk_1')
  assert.equal((await tools.worker_spawn.execute({ prompt: '改个 bug', type: 'worker-code' })).type, 'worker-code')

  await tools.worker_stop.execute({ worker_id: 'wrk_1' })
  await tools.worker_stop.execute({ worker_id: 'wrk_2' })
  assert.equal((await tools.worker_list.execute()).active.length, 0)

  // Empty message on worker_send resumes interrupted worker.
  await tools.worker_send.execute({ worker_id: 'wrk_1' })
  assert.equal(state.get('wrk_1').resumed, true)
  assert.equal((await tools.worker_list.execute()).active.length, 1)

  const emitted = []
  emitWorkerCompleted({ emit: (ev, data) => emitted.push({ ev, data }) }, {
    id: 'wrk_1',
    status: 'done',
    running: false,
    summary: '已完成分析',
    completedAt: '2026-11-27T10:05:00Z',
  })
  assert.equal(emitted.length, 1)
  assert.equal(emitted[0].ev, 'worker/completed')
  assert.equal(emitted[0].data.summary, '已完成分析')
})

test('channel_* tools leave the target to the agent: channel_send needs an explicit channel', async () => {
  const calls = []
  const tools = Object.fromEntries(channelToolSpecs({
    async listChannelStates() {
      return [{ id: 'feishu', kind: 'im', status: 'online', capabilities: ['react', 'reply_to'] }]
    },
    async sendToChannel(req) {
      calls.push({ kind: 'send', req })
      return { delivered: true, channel_id: req.channelId, message_id: 'm_1' }
    },
    async performChannelAction(req) {
      calls.push({ kind: 'action', req })
      return { ok: true }
    },
  }).map((t) => [t.name, t]))

  assert.deepEqual(Object.keys(tools), ['channel_list', 'channel_send', 'channel_action', 'card_send', 'card_update'])
  const sent = await tools.channel_send.execute({ channel_id: 'im:feishu', text: '早报已整理', reply_to: 'm_0', attachments: ['/tmp/a.png'] })
  assert.equal(sent.channel_id, 'feishu')
  assert.equal(calls[0].req.replyTo, 'm_0')

  await assert.rejects(tools.channel_send.execute({ text: '没写发到哪' }), /requires a channel/)
  assert.equal(calls.length, 1, 'no default target is guessed')

  const reacted = await tools.channel_action.execute({ channel_id: 'feishu', action: 'react', params: { message_id: 'm_0', emoji: '👍' } })
  assert.equal(reacted.ok, true)
})

test('Worker turn verdicts reach the fact sink verbatim; stops we asked for are not reported', async () => {
  const { createLocalDshWorkerRuntime } = await import('whale-girl-bot/plugins/worker/local-runtime')
  const facts = []
  let refuse = false
  const created = []
  const rt = createLocalDshWorkerRuntime({
    defaultCwd: '/tmp',
    listPresets: async () => [{ id: 'worker-general', name: '通用' }],
    onFact: (fact) => facts.push(fact),
    ctx: {
      emit: () => {},
      sessionController: {
        create: async (req) => { created.push(req) },
        rename: async () => {},
        prompt: async () => { if (refuse) throw Object.assign(new Error('Select an available model'), { code: 'session/model-unavailable' }) },
        cancel: async () => {},
      },
    },
  })
  const a = await rt.spawn({ prompt: 'Summarize the logs' })
  const sid = created[0].sessionId
  const error = { code: 'PI_AI_ERROR', message: 'llm-deepseek: no API key', status: 401 }
  rt.onSessionEvent({ header: { id: sid } }, { type: 'turn/end', time: 1, data: { reason: { kind: 'error', error } } })
  assert.equal(facts.length, 1)
  assert.equal(facts[0].source, 'worker')
  assert.equal(facts[0].workerId, a.worker_id)
  assert.equal(facts[0].title, 'Summarize the logs')
  assert.deepEqual(facts[0].reason, { kind: 'error', error }, 'DSH\u2019s reason passes through untouched')

  refuse = true
  await rt.spawn({ prompt: 'Another one' })
  await new Promise((r) => setImmediate(r))
  assert.equal(facts.length, 2)
  assert.equal(facts[1].error.code, 'session/model-unavailable', 'a refused Worker prompt is a fact too')

  refuse = false
  const c = await rt.spawn({ prompt: 'Third' })
  await rt.stop({ id: c.worker_id })
  rt.onSessionEvent({ header: { id: created[2].sessionId } }, { type: 'turn/end', data: { reason: { kind: 'aborted' } } })
  assert.equal(facts.length, 2, 'a stop the user asked for is not reported back as a problem')
})

test('createLocalDshWorkerRuntime spawns in-process standard session, handles steer/cancel, and emits worker/completed', async () => {
  const { createLocalDshWorkerRuntime } = await import('whale-girl-bot/plugins/worker/local-runtime')
  const created = []
  const prompts = []
  const cancelled = []
  const completed = []

  const presets = [
    { id: 'whale', name: '鲸鱼娘', order: 10 },
    { id: 'standard', order: 1 },
    { id: 'worker-code', name: '写代码', description: '改代码', order: 31 },
    { id: 'worker-general', name: '通用', description: '通用后台任务', order: 30 },
    { id: 'worker-broken', name: '坏的', order: 40, broken: 'module not found' },
  ]
  const rt = createLocalDshWorkerRuntime({
    defaultCwd: '/tmp',
    listPresets: async () => presets,
    ctx: {
      emit: (ev, data) => { if (ev === 'worker/completed') completed.push(data) },
      sessionController: {
        create: async (req) => { created.push(req) },
        rename: async () => {},
        prompt: async (req) => { prompts.push(req) },
        cancel: async (req) => { cancelled.push(req) },
      },
    },
  })

  const spawned = await rt.spawn({ prompt: 'Run full test suite and report summary' })
  assert.equal(spawned.status, 'running')
  assert.equal(created.length, 1)
  assert.equal(created[0].agentPreset, 'worker-general', 'the default type is ours, not DSH standard')
  assert.equal(prompts.length, 1)
  assert.deepEqual((await rt.types()).map((t) => t.id), ['worker-general', 'worker-code'], 'only worker-* presets that mounted, in declared order')
  assert.deepEqual(rt.knownTypes().map((t) => t.name), ['通用', '写代码'])
  const coder = await rt.spawn({ prompt: 'Fix the flaky test', type: 'code' })
  assert.equal(created[1].agentPreset, 'worker-code', 'the type may be named without its worker- prefix')
  assert.equal(rt.list().find((w) => w.worker_id === coder.worker_id).type_name, '写代码')
  await assert.rejects(rt.spawn({ prompt: 'x', type: 'whale' }), /Unknown Worker type "whale"\. Available: worker-general \(通用\), worker-code \(写代码\)/)
  await assert.rejects(rt.spawn({ prompt: 'x', type: 'broken' }), /Unknown Worker type/, 'a preset that failed to mount is not offered')
  assert.equal(created.length, 2, 'a refused type opens no session')

  const sid = created[0].sessionId
  rt.onSessionEvent({ header: { id: sid } }, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'All 42 tests passed.' }] } } })
  rt.onSessionEvent({ header: { id: sid } }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })

  assert.equal(completed.length, 1)
  assert.equal(completed[0].workerId, spawned.worker_id)
  assert.equal(completed[0].status, 'done')
  assert.match(completed[0].summary, /All 42 tests passed/)

  const stopped = await rt.stop({ worker_id: spawned.worker_id })
  assert.equal(stopped.status, 'interrupted')
  assert.equal(cancelled.length, 1)
})

test('Worker records come back from their DSH sessions after a host restart', async () => {
  const { createLocalDshWorkerRuntime } = await import('whale-girl-bot/plugins/worker/local-runtime')
  const { workerRecordFromSession, workerTranscript } = await import('whale-girl-bot/plugins/worker/session-projection')
  const text = (t) => ({ message: { content: [{ type: 'text', text: t }] } })
  // DSH's shapes: a user message carries `data.content`, an assistant message `data.message.content`.
  const said = (t) => ({ content: [{ type: 'text', text: t }], source: { kind: 'user' } })
  const done = [
    { seq: 1, time: 1_000, type: 'user/message', data: said('Summarize the logs') },
    { seq: 2, time: 1_050, type: 'user/message', data: { content: [{ type: 'text', text: '<system-reminder>time</system-reminder>' }], source: { kind: 'context' } } },
    { seq: 2.5, time: 1_100, type: 'turn/start', data: {} },
    { seq: 3, time: 1_200, type: 'tool/call', data: { name: 'bash' } },
    { seq: 4, time: 1_300, type: 'assistant/message', data: text('3 errors, all timeouts.') },
    { seq: 5, time: 1_400, type: 'turn/end', data: { reason: { kind: 'completed' } } },
  ]
  const cutOff = [
    { seq: 1, time: 2_000, type: 'user/message', data: said('Long job') },
    { seq: 2, time: 2_100, type: 'turn/start', data: {} },
  ]
  const failed = [...cutOff.slice(0, 2), { seq: 3, time: 2_200, type: 'turn/end', data: { reason: { kind: 'error' } } }]

  const rec = workerRecordFromSession('whale-worker-20261206-010203-ab12cd', done)
  assert.deepEqual([rec.worker_id, rec.status, rec.prompt, rec.result_preview], ['wrk_ab12cd', 'done', 'Summarize the logs', '3 errors, all timeouts.'])
  assert.equal(rec.created_at, new Date(1_000).toISOString())
  assert.equal(rec.completed_at, new Date(1_400).toISOString())
  assert.equal(workerRecordFromSession('whale-worker-x-1', cutOff).status, 'interrupted', 'a turn the restart cut off is interrupted, not running')
  assert.equal(workerRecordFromSession('whale-worker-x-2', failed).status, 'failed')
  assert.equal(workerRecordFromSession('whale-worker-x-3', cutOff, { running: true }).status, 'running')
  assert.equal(workerRecordFromSession('whale-head-1', done), null, 'only Worker sessions')
  assert.deepEqual(workerTranscript(done).map((e) => e.kind), ['task', 'tool', 'assistant', 'end'])

  const logs = {
    'whale-worker-20261206-010203-ab12cd': done,
    'whale-worker-20261206-020304-ef34ab': cutOff,
  }
  const rows = [
    { sessionId: 'whale-worker-20261206-010203-ab12cd', updatedAt: 1, running: false, projections: { values: { agentPreset: 'worker-code', title: '对话 · 日志汇总' } } },
    { sessionId: 'whale-worker-20261206-020304-ef34ab', updatedAt: 2, running: false },
    { sessionId: 'whale-head-1', updatedAt: 3, running: false },
  ]
  const sessionController = {
    list: async () => ({ items: rows }),
    events: async ({ address }) => ({ records: logs[address.sessionId].map((event) => ({ event })), hasMore: false }),
  }
  const rt = createLocalDshWorkerRuntime({ ctx: { emit: () => {}, sessionController }, listPresets: async () => [{ id: 'worker-code', name: '写代码' }] })
  assert.deepEqual(rt.list(), [], 'a fresh process starts with an empty cache')
  assert.deepEqual(await rt.hydrate(), { added: 2 })
  assert.deepEqual(rt.list().map((w) => [w.worker_id, w.status]), [['wrk_ef34ab', 'interrupted'], ['wrk_ab12cd', 'done']])
  assert.deepEqual(rt.list().map((w) => [w.type, w.type_name]), [['', ''], ['worker-code', '写代码']], 'the type comes back from the session header')
  assert.deepEqual(rt.list().map((w) => w.prompt_preview), ['Long job', '日志汇总'], 'saved session title survives restart instead of falling back to raw prompt')
  assert.equal(rt.list()[1].title, '日志汇总')
  assert.deepEqual(await rt.hydrate(), { added: 0 }, 'hydrating twice adds nothing')
  const detail = await rt.detail('wrk_ab12cd')
  assert.equal(detail.transcript.at(-1).reason, 'completed')
})
