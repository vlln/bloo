import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { act, createElement, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createServer } from 'vite'

let vite, hooks
before(async () => {
  vite = await createServer({ server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' })
  const load = name => vite.ssrLoadModule('/src/components/pet/use-pet-' + name + '.ts')
  const modules = await Promise.all(['gateway', 'presence', 'outbox', 'whisper'].map(load))
  hooks = Object.assign({}, ...modules)
})
after(() => vite.close())

// Render only the hooks. No elements, canvas or native window are mounted.
async function mount(t) {
  const streams = []
  class Stream extends EventTarget {
    constructor(url) {
      super()
      this.url = url
      streams.push(this)
    }
    send(type, data) {
      this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }))
    }
    close() { this.closed = true }
  }
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const saved = new Map()
  const storage = {
    getItem: key => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
    removeItem: key => saved.delete(key),
  }
  globalThis.document = new EventTarget()
  globalThis.window = {
    document, HTMLIFrameElement: class {}, localStorage: storage, sessionStorage: { getItem: () => null, length: 0 },
    location: { search: '' }, setTimeout, clearTimeout,
  }
  globalThis.EventSource = Stream
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const requests = []
  t.mock.method(globalThis, 'fetch', (url, init) => new Promise(resolve => {
    requests.push({ url, body: JSON.parse(init.body), reply: data => resolve(Response.json(data)) })
  }))
  const actions = []
  const petRef = { current: {
    request: (action, time, id, params) => actions.push({ action, params }),
    setQuiet(quiet) { this.quiet = quiet },
    speak: text => actions.push({ action: 'speak', text }),
    stopSpeaking: () => actions.push({ action: 'stop' }),
  } }
  let id = 0
  const nextId = () => ++id
  const state = {}
  function Session() {
    const bubble = hooks.usePetWhisper()
    const presence = hooks.usePetPresence(petRef, nextId, 'Pet', bubble.clearWhisper)
    const report = hooks.usePetGateway({ petRef, nextId, ...presence, ...bubble })
    const queue = hooks.usePetOutbox(petRef, nextId)
    hooks.usePetSpeech(petRef, queue.delivery || queue.received ? null : bubble.whisper)
    Object.assign(state, presence, bubble, queue, { report })
    return null
  }
  const container = Object.assign(new EventTarget(), { nodeType: 1, tagName: 'DIV', ownerDocument: document })
  const root = createRoot(container)
  const unmount = () => act(async () => root.unmount())
  t.after(async () => {
    await unmount()
    delete globalThis.IS_REACT_ACT_ENVIRONMENT
    delete globalThis.EventSource
    delete globalThis.window
    delete globalThis.document
  })
  await act(async () => root.render(createElement(StrictMode, null, createElement(Session))))
  assert.equal(streams.length, 1)
  const restart = async () => {
    await act(async () => root.render(null))
    await act(async () => root.render(createElement(StrictMode, null, createElement(Session))))
  }
  const tick = ms => act(async () => t.mock.timers.tick(ms))
  return { state, pet: petRef.current, actions, streams, stream: streams[0], requests, tick, unmount, restart, saved }
}

test('a restart restores unconfirmed batches and text in order, waiting for an explicit retry', async t => {
  const { state, requests, restart, saved } = await mount(t)
  const receipt = { ok: true, handled: 'agent_inbound' }
  await act(async () => {
    state.enqueueFiles(['/tmp/a', '/tmp/b'])
    state.setQuickText('  question  ')
  })
  await act(async () => {
    state.enqueueText()
    state.enqueueFiles(['/tmp/c'])
  })
  await restart()
  assert.equal(state.restored, true)
  assert.equal(state.quickText, 'question')
  assert.equal(state.textPending, true)
  assert.equal(state.queued, 2)
  await act(async () => requests[0].reply(receipt))
  assert.equal(requests.length, 1)
  await act(async () => state.retryDelivery())
  assert.deepEqual(requests[1].body, requests[0].body)
  await act(async () => requests[1].reply(receipt))
  assert.equal(state.delivery.kind, 'utterance')
  assert.equal(state.restored, true)
  assert.equal(requests.length, 2)
  await act(async () => state.retryDelivery())
  await act(async () => requests[2].reply({ ok: false }))
  assert.ok(state.failed)
  await restart()
  assert.equal(state.delivery.operationId, requests[2].body.operationId)
  await act(async () => state.retryDelivery())
  assert.deepEqual(requests[3].body, requests[2].body)
  await act(async () => requests[3].reply(receipt))
  assert.deepEqual(state.delivery.payload.files, ['/tmp/c'])
  await act(async () => state.cancelDelivery())
  assert.equal(saved.size, 0)
  await restart()
  assert.equal(state.delivery, undefined)
  assert.equal(state.quickText, '')
  assert.equal(requests.length, 4)
})

test('drafts stay local to the session and cancelling a restored message removes it from storage', async t => {
  const { state, saved, requests, restart } = await mount(t)
  await act(async () => state.setQuickText('draft'))
  assert.equal(saved.size, 0)
  await act(async () => state.enqueueText())
  await restart()
  assert.equal(state.quickText, 'draft')
  await act(async () => state.cancelDelivery())
  assert.equal(state.textPending, false)
  assert.equal(saved.size, 0)
  await restart()
  assert.equal(state.quickText, '')
  assert.equal(requests.length, 1)
})

test('invalid stored items never reach the Agent and a full store still permits live delivery', async t => {
  const { state, requests, saved, restart } = await mount(t)
  await act(async () => state.enqueueFiles(['a']))
  const [key] = saved.keys()
  assert.ok(key)
  saved.set(key, '{broken')
  await restart()
  assert.equal(state.delivery, undefined)
  saved.set(key, JSON.stringify([{ kind: 'file_drop', operationId: 'bad', payload: { files: [null] } }]))
  await restart()
  assert.equal(state.delivery, undefined)
  assert.equal(requests.length, 1)
  window.localStorage.setItem = () => { throw new Error('quota') }
  await act(async () => state.enqueueFiles(['b']))
  assert.ok(state.storageError)
  assert.deepEqual(requests[1].body.payload.files, ['b'])
  await act(async () => requests[1].reply({ ok: true, handled: 'agent_inbound' }))
  assert.equal(state.delivery, undefined)
  assert.equal(state.storageError, false)
})

test('a quota error while appending cannot resurrect a cancelled file after restart', async t => {
  const { state, requests, restart } = await mount(t)
  await act(async () => state.enqueueFiles(['first']))
  await act(async () => requests[0].reply({ ok: false }))
  window.localStorage.setItem = () => { throw new Error('quota') }
  await act(async () => state.enqueueFiles(['second']))
  assert.ok(state.storageError)
  await act(async () => state.cancelDelivery())
  assert.deepEqual(requests[1].body.payload.files, ['second'])
  await restart()
  assert.equal(state.delivery, undefined)
})

test('automatic SSE recovery wins over rediscovery, a closed stream reconnects on the new port', async t => {
  const { stream, streams, requests, actions, tick, unmount } = await mount(t)
  assert.match(stream.url, /channelId=desktop%3Apet/)
  await act(async () => stream.send('ready', {}))
  assert.equal(requests[0].body.surfaceId, 'desktop:pet')
  await act(async () => requests[0].reply({ ok: true }))
  stream.onerror()
  await tick(3000)
  await act(async () => stream.send('ready', {}))
  await act(async () => requests[1].reply({ ok: true }))
  await tick(6000)
  assert.equal(streams.length, 1)
  window.__TAURI_INTERNALS__ = {
    invoke: async cmd => cmd === 'discover_gateway_url' ? 'http://localhost:1234' : null,
  }
  stream.onerror()
  stream.onerror()
  await tick(6000)
  assert.equal(streams.length, 2)
  assert.ok(stream.closed)
  assert.match(streams[1].url, /^http:\/\/localhost:1234\//)
  await act(async () => {
    streams[1].send('ready', { presence: { dnd: false } })
    streams[1].send('body_cue', { resolvedCue: 'wave' })
    stream.send('body_cue', { resolvedCue: 'nod' })
  })
  assert.deepEqual(actions.map(a => a.action), ['wave'])
  assert.equal(requests.length, 3)
  streams[1].onerror()
  await unmount()
  await act(async () => requests[2].reply({ ok: false }))
  await tick(12000)
  assert.ok(streams[1].closed)
  assert.equal(streams.length, 2)
  assert.equal(requests.length, 3)
})

test('registration coalesces movement while in flight and retries a failed write once', async t => {
  const { state, pet, stream, requests, tick } = await mount(t)
  pet.lane = { x: 1, y: 0, foot_x: 10, foot_y: 12, scale: 2 }
  await act(async () => stream.send('ready', {}))
  pet.lane.x = 30
  state.report()
  pet.lane.x = 40
  state.report()
  assert.equal(requests.length, 1)
  await act(async () => requests[0].reply({ ok: true }))
  assert.equal(requests[1].body.geometry.petFootPx.x, 100)
  await act(async () => requests[1].reply({ ok: false }))
  await tick(6000)
  assert.deepEqual(requests[2].body, requests[1].body)
  await act(async () => requests[2].reply({ ok: true }))
  await tick(12000)
  assert.equal(requests.length, 3)
})

test('rapid DND toggles serialize, ignore stale presence and roll back to the last acknowledgement', async t => {
  const { stream, state, requests, pet, tick } = await mount(t)
  await act(async () => {
    state.changeDnd(true)
    state.changeDnd(false)
    stream.send('presence', { dnd: true })
  })
  assert.equal(pet.quiet, false)
  assert.equal(requests.length, 1)
  await act(async () => requests[0].reply({ ok: true, presence: { dnd: true } }))
  assert.equal(state.dndNotice, 'pending')
  assert.equal(requests[1].body.dnd, false)
  await act(async () => requests[1].reply({ ok: false }))
  assert.ok(state.dndError)
  assert.equal(pet.quiet, true)
  await act(async () => state.retryDnd())
  assert.equal(requests[2].body.dnd, false)
  await act(async () => requests[2].reply({ ok: true, presence: { dnd: false } }))
  assert.equal(state.dndError, '')
  assert.equal(state.dndNotice, 'confirmed')
  assert.equal(pet.quiet, false)
  await tick(1400)
  assert.equal(state.dndNotice, null)
})

test('files retain retry identity and order across a disconnect, duplicate text and cancellation', async t => {
  const { state, requests, stream, actions, tick } = await mount(t)
  await act(async () => {
    state.enqueueFiles(['a', 'b'])
    state.setQuickText(' hello ')
  })
  stream.onerror()
  await act(async () => requests[0].reply({ ok: true, handled: 'recorded' }))
  await act(async () => {
    state.enqueueFiles(['c'])
    state.enqueueText()
    state.enqueueText()
  })
  assert.equal(state.queued, 2)
  assert.equal(state.failed, true)
  assert.equal(requests.length, 1)
  await act(async () => state.retryDelivery())
  assert.deepEqual(requests[1].body, requests[0].body)
  const receipt = { ok: true, handled: 'agent_inbound' }
  await act(async () => requests[1].reply(receipt))
  assert.deepEqual(requests[2].body.payload.files, ['c'])
  await act(async () => requests[2].reply({ ok: false }))
  await act(async () => state.cancelDelivery())
  assert.equal(requests[3].body.payload.text, 'hello')
  assert.ok(state.textPending)
  await act(async () => requests[3].reply(receipt))
  assert.equal(state.quickText, '')
  assert.equal(state.delivery, undefined)
  assert.equal(state.received, true)
  assert.deepEqual(actions.map(a => a.action), ['nod', 'nod'])
  await tick(1400)
  assert.equal(state.received, false)
})

test('only the latest visible whisper speaks, and DND suppresses delayed cue text', async t => {
  const { stream, state, actions, tick } = await mount(t)
  await act(async () => {
    stream.send('outbound', { text: 'first' })
    stream.send('outbound', { text: 'second', targetChannel: 'desktop:pet' })
    stream.send('outbound', { text: 'elsewhere', targetChannel: 'web' })
  })
  assert.equal(state.whisper.text, 'second')
  document.hidden = true
  document.dispatchEvent(new Event('visibilitychange'))
  document.hidden = false
  document.dispatchEvent(new Event('visibilitychange'))
  assert.deepEqual(actions.map(a => a.action), ['speak', 'stop'])
  await tick(4800)
  assert.equal(state.whisper, null)
  await act(async () => stream.send('body_cue', { resolvedCue: 'wave', whisper: 'later' }))
  const wave = actions.find(a => a.action === 'wave')
  await act(async () => {
    stream.send('outbound', { text: 'pending' })
    stream.send('presence', { dnd: true })
    wave.params.onResult('started')
  })
  assert.equal(state.whisper, null)
})

test('a reconnect preserves the failed item and the pending DND choice without replaying speech', async t => {
  const { stream, streams, state, actions, requests, tick } = await mount(t)
  await act(async () => stream.send('outbound', { text: 'hello' }))
  await act(async () => state.enqueueFiles(['first']))
  await act(async () => requests[0].reply({ ok: false }))
  await act(async () => state.enqueueFiles(['second']))
  stream.onerror()
  await tick(5000)
  await act(async () => {
    state.changeDnd(true)
    state.changeDnd(false)
  })
  await tick(1000)
  await act(async () => streams[1].send('ready', { presence: { dnd: true } }))
  assert.equal(state.presence.dnd, false)
  assert.equal(state.failed, true)
  assert.equal(state.queued, 1)
  await act(async () => requests[2].reply({ ok: true }))
  await act(async () => requests[1].reply({ ok: true, presence: { dnd: true } }))
  await act(async () => requests[3].reply({ ok: true, presence: { dnd: false } }))
  await act(async () => state.retryDelivery())
  assert.deepEqual(requests[4].body, requests[0].body)
  await act(async () => requests[4].reply({ ok: true, handled: 'agent_inbound' }))
  assert.deepEqual(requests[5].body.payload.files, ['second'])
  assert.deepEqual(actions.map(a => a.action), ['speak', 'stop', 'nod'])
})
