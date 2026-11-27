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

  assert.deepEqual(Object.keys(tools), ['channel_list', 'channel_send', 'channel_action'])
  const sent = await tools.channel_send.execute({ channel_id: 'im:feishu', text: '早报已整理', reply_to: 'm_0', attachments: ['/tmp/a.png'] })
  assert.equal(sent.channel_id, 'feishu')
  assert.equal(calls[0].req.replyTo, 'm_0')

  const reacted = await tools.channel_action.execute({ channel_id: 'feishu', action: 'react', params: { message_id: 'm_0', emoji: '👍' } })
  assert.equal(reacted.ok, true)
})
