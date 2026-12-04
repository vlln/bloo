import test from 'node:test'
import assert from 'node:assert/strict'
import { convergedWorkerToolSpecs, emitWorkerCompleted } from 'whale-girl-bot/plugins/worker/v2-tools'
import { channelToolSpecs, resolveTargetChannel } from 'whale-girl-bot/gateway/channel-tools'

test('converged 4-action worker_* tools handle spawn, send, empty-message resume, list, stop, and worker/completed event', async () => {
  const state = new Map()
  let seq = 0
  const runtime = {
    async spawn({ prompt, driver = 'dsh' }) {
      const id = `wrk_${++seq}`
      const rec = { id, driver, status: 'running', running: true, prompt, createdAt: '2026-11-27T10:00:00Z' }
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

  const tools = Object.fromEntries(convergedWorkerToolSpecs(runtime).map((t) => [t.name, t]))
  assert.deepEqual(Object.keys(tools), ['worker_spawn', 'worker_send', 'worker_list', 'worker_stop'])

  const spawned = await tools.worker_spawn.execute({ prompt: '分析日志' })
  assert.equal(spawned.worker_id, 'wrk_1')

  await tools.worker_stop.execute({ worker_id: 'wrk_1' })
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

test('resolveTargetChannel enforces single-exit routing priority and channel_* tools work cleanly', async () => {
  const adapters = [
    { id: 'desktop', kind: 'local', getState: () => ({ status: 'online', focused: false }) },
    { id: 'pet', kind: 'local', getState: () => ({ status: 'online' }) },
    { id: 'feishu', kind: 'im', getState: () => ({ status: 'online' }) },
  ]
  // Passive reply returns to sourceChannel.
  assert.equal(resolveTargetChannel({ sourceChannel: 'im:feishu', adapters }), 'feishu')
  // Proactive when desktop unfocused but pet online -> pet.
  assert.equal(resolveTargetChannel({ sourceChannel: null, adapters }), 'pet')
  // Proactive when desktop focused -> desktop.
  adapters[0].getState = () => ({ status: 'online', focused: true })
  assert.equal(resolveTargetChannel({ sourceChannel: null, adapters }), 'desktop')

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

  const reacted = await tools.channel_action.execute({ channel_id: 'feishu', action: 'react', params: { message_id: 'm_0', emoji: '👍' } })
  assert.equal(reacted.ok, true)
})

test('createLocalDshWorkerRuntime spawns in-process standard session, handles steer/cancel, and emits worker/completed', async () => {
  const { createLocalDshWorkerRuntime } = await import('whale-girl-bot/plugins/worker/local-runtime')
  const created = []
  const prompts = []
  const cancelled = []
  const completed = []

  const rt = createLocalDshWorkerRuntime({
    defaultCwd: '/tmp',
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
  assert.equal(created[0].agentPreset, 'standard')
  assert.equal(prompts.length, 1)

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
