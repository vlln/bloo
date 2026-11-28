import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, rm, writeFile, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { EventDispatcher } from '@larksuiteoapi/node-sdk'
import { createFeishuChannelAdapter } from '../../host/gateway/adapters/channel-feishu.mjs'
import { createFeishuHttp, createFeishuTransport } from '../../host/gateway/adapters/feishu-transport.mjs'
import { createDiscoveryBridge } from '../../host/gateway/bridges.mjs'
import { createEvidenceProjector } from '../../host/gateway/evidence.mjs'
import { createGateway } from '../../host/gateway/index.mjs'
import { createFeishuSetup } from '../../host/gateway/feishu-setup.mjs'
import { handleWorkHttp } from '../../host/lib/work-http.mjs'
import { TaskStore } from '../../host/plugins/task/index.mjs'
import { WorkerRegistry } from '../../host/plugins/worker/registry.mjs'
import { WorkStore } from '../../host/plugins/worker/store.mjs'

const appId = 'cli_0011223344556677'
const pairCode = 'test-only-pairing-code-123456789'
const owner = { appId, tenantKey: 'tenant_one', openId: 'ou_owner' }
const header = (type, id) => ({ schema: '2.0', header: { event_type: type, event_id: id, app_id: appId, tenant_key: owner.tenantKey } })

function feishuMock() {
  let events, lostType
  const requests = [], messages = [], attempts = new Map()
  const mock = createFeishuHttp({
    appId, appSecret: 'not-a-real-secret',
    async fetchImpl(url, request) {
      const path = new URL(url).pathname
      const payload = request.body && JSON.parse(request.body)
      if (path.endsWith('/tenant_access_token/internal')) {
        assert.equal(payload.app_id, appId)
        return Response.json({ code: 0, tenant_access_token: 'mock-token', expire: 7_200 })
      }
      assert.equal(request.headers.authorization, 'Bearer mock-token')
      if (path === '/open-apis/bot/v3/info') {
        assert.equal(request.method, 'GET')
        return Response.json({ code: 0, bot: { open_id: 'ou_bot' } })
      }
      const [, parent, reply] = /\/im\/v1\/messages\/(om_[\w-]+)(\/reply)?$/.exec(path)
      const content = JSON.parse(payload.content)
      requests.push({ parent, payload, content, method: request.method })
      if (!reply) {
        assert.equal(request.method, 'PATCH')
        assert.equal(content.config.update_multi, true)
        const message = messages.find(({ id }) => id === parent)
        assert.ok(message)
        message.content = content
        return Response.json({ code: 0 })
      }
      assert.equal(request.method, 'POST')
      assert.match(payload.uuid, /^[0-9a-f]{48}$/)
      const prior = attempts.get(payload.uuid)
      if (prior) {
        assert.deepEqual(prior.payload, payload)
        return Response.json({ code: 0, data: { message_id: prior.id } })
      }
      const message = { id: `om_bot_${messages.length + 1}`, parent, payload, content }
      messages.push(message)
      attempts.set(payload.uuid, message)
      if (lostType === payload.msg_type) {
        lostType = undefined
        throw new Error('Response lost after Feishu accepted message')
      }
      return Response.json({ code: 0, data: { message_id: message.id } })
    },
  })
  return {
    ...mock, requests, messages,
    connectionState: () => events ? 'connected' : 'idle',
    loseNextReply(type) { lostType = type },
    start({ onMessage, onAction }) {
      events = new EventDispatcher({ logger: { debug() {}, info() {}, warn() {}, error() {} } }).register({
        'im.message.receive_v1': onMessage, 'card.action.trigger': onAction,
      })
    },
    stop() { events = undefined },
    event(text, id, { openId = owner.openId, tenantKey = owner.tenantKey, group = false, chat = 'oc_dm',
      root, parent, mention = 'ou_bot', senderType = 'user' } = {}) {
      return events.invoke({ ...header('im.message.receive_v1', id), event: {
        sender: { sender_id: { open_id: openId }, sender_type: senderType, tenant_key: tenantKey },
        message: { message_id: `om_${id}`, chat_id: chat, chat_type: group ? 'group' : 'p2p', message_type: 'text',
          content: JSON.stringify({ text }), root_id: root, parent_id: parent,
          ...(group ? { mentions: [{ key: '@_user_1', id: { open_id: mention } }, { key: '@_user_2', id: { open_id: 'ou_bot' } }] } : {}) },
      } }, { needCheck: false })
    },
    action(message, value, id, { comment, openId = owner.openId, tenantKey = owner.tenantKey,
      chat = 'oc_dm', messageId = message.id } = {}) {
      return events.invoke({ ...header('card.action.trigger', id), event: {
        host: 'im_message', operator: { open_id: openId, tenant_key: tenantKey },
        context: { open_message_id: messageId, open_chat_id: chat },
        action: { tag: 'button', value, form_value: { comment } },
      } }, { needCheck: false })
    },
  }
}

test('default Feishu callback audit rotates at 1 MiB with two backups', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'wg-feishu-audit-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const path = join(dataDir, 'feishu-callbacks.jsonl')
  await writeFile(path, 'x'.repeat(1024 * 1024))
  await writeFile(`${path}.1`, 'older')
  await writeFile(`${path}.2`, 'oldest')
  const transport = feishuMock()
  const adapter = createFeishuChannelAdapter({ appId, dataDir, transport, workBridge: { feishu: {} }, pollMs: 0 })
  await adapter.start()
  t.after(() => adapter.stop())
  const response = await transport.action({ id: 'om_unknown' }, { card_id: 'private-input', op: 'private-input' }, 'untrusted')
  assert.equal(response.toast.type, 'error')
  let row
  for (let attempt = 0; attempt < 100; attempt++) {
    row = await readFile(path, 'utf8').then(text => {
      try { return JSON.parse(text) } catch { return undefined }
    }).catch(error => { if (error.code !== 'ENOENT') throw error })
    if (row) break
    await delay(10)
  }
  assert.equal(row?.event, 'feishu.card_callback')
  assert.equal(row.action, 'unknown')
  assert.equal(row.outcome, 'unauthorized')
  assert.doesNotMatch(JSON.stringify(row), /private-input|ou_owner|tenant_one/)
  assert.ok((await stat(path)).size < 1024 * 1024)
  assert.equal((await stat(`${path}.1`)).size, 1024 * 1024)
  assert.equal(await readFile(`${path}.2`, 'utf8'), 'older')
  await assert.rejects(stat(`${path}.3`), { code: 'ENOENT' })
})

test('callback responses survive asynchronous audit failure without exposing the error', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'wg-feishu-audit-error-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const transport = feishuMock(), warnings = []
  const adapter = createFeishuChannelAdapter({ appId, dataDir, transport, workBridge: { feishu: {} }, pollMs: 0,
    audit: async () => { throw Error('private-audit-failure') }, warn: message => warnings.push(message) })
  await adapter.start()
  t.after(() => adapter.stop())
  const response = await transport.action({ id: 'om_unknown' }, {}, 'empty-action')
  assert.equal(response.toast.type, 'error')
  await delay(0)
  assert.deepEqual(warnings, ['Feishu callback audit failed'])
})

test('Feishu long connection bounds a stalled handshake and reconnects when heartbeats go unanswered', async () => {
  let options, handlers, socketState = 'idle'
  const observed = []
  const transport = await createFeishuTransport({
    appId, appSecret: 'must-not-log', warn: (line) => observed.push(line), info: (line) => observed.push(line),
    loadSdk: async () => ({
      Domain: { Feishu: 'feishu' },
      EventDispatcher: class { register(value) { return value } },
      WSClient: class {
        constructor(value) { options = value }
        start({ eventDispatcher }) { handlers = eventDispatcher; socketState = 'connected' }
        getConnectionStatus() { return { state: socketState } }
        close() { socketState = 'idle' }
      },
    }),
  })
  const onMessage = () => 'dm'
  const onAction = () => 'callback'
  await transport.start({ onMessage, onAction })
  assert.equal(options.handshakeTimeoutMs, 8_000)
  assert.equal(options.wsConfig.pingTimeout, 10)
  assert.deepEqual(handlers, { 'im.message.receive_v1': onMessage, 'card.action.trigger': onAction })
  assert.equal(transport.connectionState(), 'connected')
  socketState = 'reconnecting'
  options.onReconnecting()
  assert.equal(transport.connectionState(), 'reconnecting')
  options.onReconnected()
  options.onError(new Error('must-not-log'))
  assert.deepEqual(observed, [
    'Feishu long connection reconnecting', 'Feishu long connection reconnected', 'Feishu long connection could not reconnect',
  ])
  transport.stop()
  assert.equal(transport.connectionState(), 'idle')
})

test('Feishu setup proves message and callback separately, stores only credentials and resumes after restart', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'wg-feishu-setup-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const wire = feishuMock()
  const key = 'mock-gateway-key'
  const appSecret = 'fake-test-only-secret'
  const credentials = join(dataDir, 'feishu-credentials.json')
  const dispatched = []
  let adapter, setup, http
  async function start() {
    const workBridge = { feishu: {
      async dispatch(job) { dispatched.push(job); return { taskId: 'test-task' } },
      async cards() { return { events: [] } },
    } }
    const gateway = createGateway({ workBridge })
    setup = createFeishuSetup({
      dataDir, workBridge, adapterOptions: { pollMs: 0 },
      registerChannel(channel) { adapter = channel; return gateway.registerChannel(channel) },
      createTransport: async (input) => {
        assert.equal(input.appId, appId)
        assert.ok(input.appSecret)
        return input.appSecret === appSecret ? wire : { getBotOpenId: async () => { throw new Error(input.appSecret) } }
      },
    })
    await setup.restore()
    http = await gateway.startServer({ secret: key, feishuSetup: setup })
  }
  async function request(body, authorized = true) {
    const res = await fetch(http.url + '/gateway/channels/feishu/setup', {
      method: body ? 'POST' : 'GET',
      headers: { ...(authorized ? { authorization: `Bearer ${key}` } : {}), 'content-type': 'application/json' },
      ...(body && { body: JSON.stringify(body) }),
    })
    assert.equal(res.headers.get('cache-control'), 'no-store')
    const text = await res.text()
    assert.equal(text.includes(appSecret), false)
    if (!authorized) assert.equal(text.includes(appId), false)
    return { status: res.status, ...JSON.parse(text) }
  }
  await start()
  t.after(async () => { await setup.stop(); await http.close() })
  assert.equal((await request()).configured, false)
  for (const body of [undefined, { op: 'connect', appId, appSecret }, { op: 'pair' }, { op: 'reconnect' },
    { op: 'scan', mode: 'existing', appId }, { op: 'cancel_scan' }]) {
    assert.equal((await request(body, false)).status, 403)
  }
  assert.equal((await request({ op: 'pair' })).status, 409)
  const bad = await request({ op: 'connect', appId, appSecret: 'invalid-secret-must-not-echo' })
  assert.equal(bad.status, 400)
  assert.doesNotMatch(bad.error, /invalid-secret-must-not-echo/)
  await assert.rejects(stat(credentials), { code: 'ENOENT' })
  const ready = await request({ op: 'connect', appId, appSecret })
  assert.equal(ready.connection, 'connected')
  assert.equal(ready.messageReceived, false)
  assert.equal(ready.callbackReceived, false)
  assert.equal((await stat(credentials)).mode & 0o777, 0o600)
  const first = await request({ op: 'pair' })
  assert.match(first.code, /^[\w-]{32}$/)
  assert.ok(first.expiresAt > Date.now())
  const clock = t.mock.method(Date, 'now', () => first.expiresAt + 1)
  try {
    await wire.event(`/bind ${first.code}`, 'expired')
    assert.equal((await request()).messageReceived, false)
  } finally { clock.mock.restore() }
  const replacement = await request({ op: 'pair' })
  assert.notEqual(replacement.code, first.code)
  await wire.event(`/bind ${first.code}`, 'old')
  await wire.event(`/bind ${replacement.code}`, 'group', { group: true, chat: 'oc_group' })
  assert.equal((await request()).messageReceived, false)
  await setup.stop()
  await http.close()
  await start()
  assert.equal((await request()).pairExpiresAt, null)
  await wire.event(`/bind ${replacement.code}`, 'pre-restart')
  assert.equal((await request()).messageReceived, false)
  const { code } = await request({ op: 'pair' })
  await wire.event(`/bind ${code}`, 'real-bind')
  await wire.event(`/bind ${code}`, 'reuse', { openId: 'ou_other' })
  assert.equal((await request()).messageReceived, true)
  assert.equal((await request()).callbackReceived, false)
  assert.equal((await request({ op: 'pair' })).status, 409)
  await wire.event('/task not ready', 'before-callback')
  await adapter.sync()
  assert.deepEqual(dispatched, [])
  assert.equal(wire.messages.length, 1)
  await setup.stop()
  await http.close()
  await start()
  assert.equal((await request()).callbackReceived, false)
  await wire.event('/verify', 'retry-verification')
  await adapter.sync()
  const verification = wire.messages.at(-1)
  assert.equal(verification.parent, 'om_retry-verification')
  const value = verification.content.body.elements[0].behaviors[0].value
  for (const overrides of [{ openId: 'ou_other' }, { tenantKey: 'tenant_bad' }, { chat: 'oc_bad' }, { messageId: 'om_bad' }]) {
    assert.equal((await wire.action(verification, value, 'bad-action', overrides)).toast.type, 'error')
  }
  assert.equal((await request()).callbackReceived, false)
  for (const id of ['setup-confirm', 'setup-replay']) {
    assert.equal((await wire.action(verification, value, id)).toast.type, 'success')
  }
  const verified = await request()
  assert.equal(verified.callbackReceived, true)
  assert.equal(verified.code, undefined)
  assert.equal(verified.pairExpiresAt, null)
  assert.equal((await readFile(join(dataDir, 'feishu.json'), 'utf8')).includes(code), false)
  assert.equal((await readFile(credentials, 'utf8')).includes(code), false)
  await setup.stop()
  await http.close()
  await start()
  assert.equal((await request()).callbackReceived, true)
  assert.equal((await request({ op: 'connect', appId: 'cli_ffeeddccbbaa9988', appSecret })).status, 409)
  assert.equal((await request({ op: 'connect', appId, appSecret })).callbackReceived, true)
  assert.equal(wire.messages.length, 2)
  await wire.event('/task deliver the sample', 'first-task')
  await adapter.sync()
  assert.equal(dispatched.length, 1)
  assert.equal(dispatched[0].text, 'deliver the sample')
  assert.equal(dispatched[0].channel.openId, owner.openId)
  assert.equal(wire.messages.at(-1).parent, 'om_first-task')
})

test('official Feishu authorization links target the right app and bind only the authorizing user', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'wg-feishu-device-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const wire = feishuMock()
  const appSecret = 'device-test-secret'
  const credentials = join(dataDir, 'feishu-credentials.json')
  let pending, adapter, setup
  const jobs = []
  const workBridge = { feishu: {
    async cards() { return { events: [] } },
    async dispatch(job) { jobs.push(job); return { accepted: true, taskId: 'test-task' } },
  } }
  function manager() {
    const gateway = createGateway({ workBridge })
    return createFeishuSetup({
      dataDir, workBridge, createTransport: async () => wire, adapterOptions: { pollMs: 0 },
      registerChannel(channel) { adapter = channel; return gateway.registerChannel(channel) },
      registerApp(options) {
        return new Promise((resolve, reject) => {
          pending = { options, resolve, reject }
          options.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { code: 'abort' })), { once: true })
        })
      },
    })
  }
  const next = async (phase) => {
    for (let i = 0; i < 100; i += 1) {
      const view = setup.status()
      if (view.scan.phase === phase) return view
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    assert.equal(setup.status().scan.phase, phase)
  }
  const link = (query) => 'https://open.feishu.cn/page/launcher?tp=sdk&addons=manifest&' + query
  const identity = { user_info: { open_id: owner.openId } }
  setup = manager()
  t.after(() => setup.stop())
  assert.equal(setup.startScan({ mode: 'create' }).scan.phase, 'starting')
  assert.equal(pending.options.createOnly, true)
  assert.deepEqual(pending.options.addons, {
    preset: false, scopes: { tenant: ['im:message:send_as_bot', 'im:message.p2p_msg:readonly'] },
    events: { items: { tenant: ['im.message.receive_v1'] } }, callbacks: { items: ['card.action.trigger'] },
  })
  pending.options.onQRCodeReady({ url: link('createOnly=true'), expireIn: 60 })
  assert.ok(setup.status().scan.url)
  assert.throws(() => setup.startScan({ mode: 'existing', appId }), { statusCode: 409 })
  const old = pending
  assert.equal(setup.cancelScan().scan.phase, 'cancelled')
  assert.equal(setup.status().scan.url, undefined)
  assert.equal(old.options.signal.aborted, true)
  old.resolve({ client_id: appId, client_secret: appSecret, ...identity })
  await assert.rejects(stat(credentials), { code: 'ENOENT' })

  setup.startScan({ mode: 'create' })
  pending.options.onQRCodeReady({ url: link('createOnly=true'), expireIn: 0.03 })
  assert.ok(setup.status().scan.expiresAt)
  assert.equal((await next('expired')).scan.url, undefined)
  assert.equal(pending.options.signal.aborted, true)

  setup.startScan({ mode: 'existing', appId })
  assert.equal(pending.options.appId, appId)
  assert.equal(pending.options.createOnly, undefined)
  assert.throws(() => pending.options.onQRCodeReady({ url: link('clientID=' + appId + '&createOnly=true'), expireIn: 60 }))
  assert.throws(() => pending.options.onQRCodeReady({ url: link('clientID=' + appId).replace('open.feishu.cn', 'bad.invalid'), expireIn: 60 }))
  pending.options.onQRCodeReady({ url: link('clientID=' + appId), expireIn: 60 })
  pending.resolve({ client_id: 'cli_ffeeddccbbaa9988', client_secret: appSecret, ...identity })
  const failed = await next('failed')
  assert.equal(failed.scan.url, undefined)
  assert.ok(typeof failed.scan.error === 'string' && failed.scan.error.length > 0)
  assert.doesNotMatch(failed.scan.error, new RegExp(appSecret))
  await assert.rejects(stat(credentials), { code: 'ENOENT' })

  setup.startScan({ mode: 'existing', appId })
  pending.options.onQRCodeReady({ url: link('clientID=' + appId), expireIn: 60 })
  pending.reject(Object.assign(new Error('do not echo ' + appSecret), { code: 'access_denied' }))
  assert.equal((await next('denied')).configured, false)

  setup.startScan({ mode: 'existing', appId })
  pending.options.onQRCodeReady({ url: link('clientID=' + appId), expireIn: 60 })
  pending.resolve({ client_id: appId, client_secret: appSecret, ...identity })
  const complete = await next('authorized')
  assert.equal(complete.botUrl, 'https://applink.feishu.cn/client/bot/open?appId=' + appId)
  assert.equal(complete.identityAuthorized, true)
  assert.equal(complete.messageReceived, false)
  assert.equal(complete.callbackReceived, false)
  assert.equal(complete.scan.url, undefined)
  assert.doesNotMatch(JSON.stringify(complete), new RegExp(appSecret))
  assert.throws(() => setup.pair(), { statusCode: 409 })
  await setup.stop()
  setup = manager()
  await setup.restore()
  assert.equal(setup.status().identityAuthorized, true)
  await wire.event('/task do not dispatch', 'impostor', { openId: 'ou_other' })
  await wire.event('/task do not dispatch', 'group-before-bind', { group: true })
  assert.equal(setup.status().messageReceived, false)
  await wire.event('/task authorized first message', 'authorized')
  await adapter.sync()
  assert.equal(setup.status().messageReceived, true)
  assert.equal(setup.status().callbackReceived, false)
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0].channel.openId, owner.openId)
  assert.equal(jobs[0].channel.tenantKey, owner.tenantKey)
  await wire.event('/verify', 'verify-after-scan')
  await adapter.sync()
  const verification = wire.messages.at(-1)
  const value = verification.content.body.elements[0].behaviors[0].value
  assert.equal((await wire.action(verification, value, 'verify-after-scan-action')).toast.type, 'success')
  assert.equal(setup.status().callbackReceived, true)
})

test('Feishu setup retains newly authorized credentials when the app is not ready for messages', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'wg-feishu-new-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const workBridge = { feishu: { async cards() { return { events: [] } } } }
  const wire = feishuMock()
  wire.getBotOpenId = async () => { throw new Error('not published') }
  wire.connectionState = () => 'connecting'
  const gateway = createGateway({ workBridge })
  const setup = createFeishuSetup({
    dataDir, workBridge, createTransport: () => wire, adapterOptions: { pollMs: 0 },
    registerChannel: (channel) => gateway.registerChannel(channel),
    registerApp({ onQRCodeReady }) {
      onQRCodeReady({ url: 'https://open.feishu.cn/page/launcher?tp=sdk&addons=manifest&createOnly=true', expireIn: 60 })
      return { client_id: appId, client_secret: 'confirmed-by-feishu' }
    },
  })
  t.after(() => setup.stop())
  setup.startScan({ mode: 'create' })
  for (let i = 0; i < 100 && setup.status().scan.phase !== 'authorized'; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  const { configured, identityAuthorized, connection, messageReceived, callbackReceived, scan } = setup.status()
  assert.deepEqual({ configured, identityAuthorized, connection, messageReceived, callbackReceived, scan }, {
    configured: true, identityAuthorized: false, connection: 'waiting', messageReceived: false, callbackReceived: false, scan: { phase: 'authorized' },
  })
  assert.equal((await stat(join(dataDir, 'feishu-credentials.json'))).mode & 0o777, 0o600)
})

test('Feishu contract: owner binding, one durable handoff, in-thread cards, restart recovery, stale cards and duplicate actions', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'wg-feishu-'))
  const dataDir = join(home, 'channels')
  const transport = feishuMock()
  const creates = [], initial = [], replies = []
  const audit = []
  let online = true, loseDispatchReceipt = false, loseActionReceipt = false, tasks, store, workers
  function restartHost() {
    tasks = new TaskStore(home)
    store = new WorkStore(home)
    workers = new WorkerRegistry(store)
    workers.setTasks(tasks)
    workers.registerDriver({
      kind: 'dsh',
      async resolveDispatchTarget() { return 'http://only-worker.invalid' },
      async createDispatchSession({ sessionId }) { creates.push(sessionId); return sessionId },
      async sendDispatch({ sessionId, text }) { initial.push({ sessionId, text }); return { accepted: true } },
      async spawn() { throw new Error('Legacy dispatch is not allowed') },
      async read() { return {} },
      async abort() {},
      async send(handle, text, { requestId }) {
        if (!replies.some((reply) => reply.requestId === requestId)) replies.push({ sessionId: handle.sessionId, text, requestId })
        return { accepted: true }
      },
    })
  }
  restartHost()
  const server = createServer((req, res) => {
    if (req.headers['x-whale-secret'] !== 'host-test-key') return res.writeHead(403).end()
    if (!online) return res.writeHead(503).end()
    const url = new URL(req.url, 'http://127.0.0.1')
    const lost = url.pathname.endsWith('/dispatch') && loseDispatchReceipt
      || url.pathname.endsWith('/actions') && loseActionReceipt
    const reply = lost ? { writeHead() {}, end() {
      if (url.pathname.endsWith('/dispatch')) loseDispatchReceipt = false
      else loseActionReceipt = false
      res.destroy()
    } } : res
    void handleWorkHttp(req, reply, url, {
      tasks, workers, readBody: async (incoming) => JSON.parse((await Array.fromAsync(incoming)).join('')),
    }).then((handled) => { if (!handled) res.writeHead(404).end() })
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const baseUrl = `http://127.0.0.1:${server.address().port}`
  const { work } = createDiscoveryBridge({ baseUrl, secret: 'host-test-key' })
  const readCards = work.feishu.cards
  let hintedCardId
  work.feishu.cards = async (...args) => {
    const page = await readCards(...args)
    return { ...page, events: page.events.map((card) => card.id === hintedCardId
      ? { ...card, answerHint: '停机后答复会作为补充消息发回原 Worker 会话' } : card) }
  }
  let adapter, disconnect, gateway
  t.after(async () => {
    await disconnect?.()
    await new Promise((resolve) => server.close(resolve))
    await rm(home, { recursive: true, force: true })
  })
  const restartGateway = async (code) => {
    await disconnect?.()
    gateway = createGateway({ workBridge: work })
    adapter = createFeishuChannelAdapter({
      appId, dataDir, transport, workBridge: work, projectEvidence: createEvidenceProjector(work),
      pollMs: 0, retryMs: 0, pairCode: code, groupIds: ['oc_group'], warn: () => {},
      audit: (entry) => audit.push(entry),
    })
    disconnect = await gateway.registerChannel(adapter)
  }
  await restartGateway(pairCode)
  assert.equal((await fetch(baseUrl + '/whale/work/feishu/cards', { method: 'POST' })).status, 403)
  await transport.event('/task unauthorized', 'before_binding')
  await transport.event('/bind wrong-pairing-code-0123456789', 'invalid_binding')
  await adapter.sync()
  assert.equal((await tasks.list()).length, 0)
  await transport.event('/bind ' + pairCode, 'binding')
  await adapter.sync()
  assert.equal(transport.messages[0].content.text.startsWith('绑定成功'), true)
  assert.equal((await readFile(join(dataDir, 'feishu.json'), 'utf8')).includes(pairCode), false)

  await restartGateway(pairCode)
  await transport.event('/bind ' + pairCode, 'rebind', { openId: 'ou_other' })
  await transport.event('/task unauthorized', 'cross_user', { openId: 'ou_other' })
  await transport.event('/task unauthorized', 'cross_tenant', { tenantKey: 'tenant_other' })
  await transport.event('/task unauthorized', 'bot_loop', { senderType: 'app' })
  await transport.event('@_user_1 /task hidden group', 'hidden_group', { group: true, chat: 'oc_hidden' })
  await transport.event('/task draft a summary', 'handoff', { root: 'om_previous_dm' })
  await transport.event('/task draft a summary', 'handoff')
  loseDispatchReceipt = true
  await adapter.sync()
  assert.equal((await tasks.list()).length, 1)
  await restartGateway()
  restartHost()
  await transport.event('/task draft a summary', 'handoff')
  await adapter.sync()
  const [task] = await tasks.list()
  assert.equal(task.sourceChannel.rootId, 'om_handoff')
  assert.equal(creates.length, 1)
  assert.deepEqual(initial, [{ sessionId: task.dispatch.sessionId, text: 'draft a summary' }])
  assert.match(transport.messages[1].content.text, /已交办/)
  const publish = async (input) => {
    const result = await workers.publishWorkCard({
      taskId: task.id, runId: task.dispatch.runId, expectedRevision: (await tasks.get(task.id)).revision, ...input,
    })
    if (result.status !== 'checking') return result.card ?? result
    // The transport contract starts after the quality verdict.
    return tasks.finishDeliveryGate(await tasks.get(task.id), { status: 'passed', findings: [], rounds: 0 })
  }

  const unrelated = await workers.dispatch({ goal: 'Web only', text: 'Web only', requestId: 'web-only' })
  await workers.publishWorkCard({ taskId: unrelated.taskId, runId: unrelated.work, expectedRevision: (await tasks.get(unrelated.taskId)).revision,
    requestId: 'web-card', text: 'do not send to Feishu' })
  const question = await publish({ requestId: 'question-1', text: 'Which audience?', options: ['Engineering'] })
  online = false
  await adapter.sync()
  assert.equal(transport.messages.length, 2)
  await restartGateway()
  online = true
  transport.loseNextReply('interactive')
  await adapter.sync()
  const questionMessage = transport.messages.at(-1)
  assert.equal(questionMessage.content.header.title.content, '后台任务补问')
  assert.equal(questionMessage.parent, 'om_handoff')
  assert.equal(questionMessage.payload.reply_in_thread, false)
  await restartGateway()
  await adapter.sync()
  assert.equal(transport.messages.length, 3)
  assert.equal(transport.requests.filter(({ payload }) => payload.uuid === questionMessage.payload.uuid).length, 2)
  hintedCardId = question.id
  await adapter.sync()
  await adapter.sync()
  assert.equal(transport.messages.length, 3)
  assert.equal(transport.requests.filter(({ method, parent }) => method === 'PATCH' && parent === questionMessage.id).length, 1)
  assert.match(JSON.stringify(questionMessage.content), /补充消息发回原 Worker 会话/)
  const form = questionMessage.content.body.elements.find(({ tag }) => tag === 'form')
  const answer = form.elements.find(({ tag }) => tag === 'button')
  assert.equal(answer.form_action_type, 'submit')
  const value = answer.behaviors[0].value
  assert.equal(value.card_id, question.id)
  for (const override of [{ openId: 'ou_other' }, { tenantKey: 'tenant_other' }, { chat: 'oc_group' }, { messageId: 'om_unrelated' }]) {
    assert.equal((await transport.action(questionMessage, value, 'denied', { comment: 'not permitted', ...override })).toast.type, 'error')
  }
  assert.equal((await transport.action(questionMessage, value, 'empty')).toast.type, 'error')
  assert.equal((await transport.action(questionMessage, value, 'answer', { comment: 'Engineering' })).toast.type, 'success')
  assert.match((await transport.action(questionMessage, value, 'answer', { comment: 'Engineering' })).toast.content, /已收到/)
  assert.match((await transport.action(questionMessage, value, 'new-click', { comment: 'Other' })).toast.content, /已收到/)
  online = false
  await adapter.sync()
  assert.equal((await tasks.get(task.id)).cards[0].decision, undefined)
  await restartGateway()
  online = true
  loseActionReceipt = true
  await adapter.sync()
  await workers.flushWorkReplies()
  assert.equal(replies.length, 1)
  await restartGateway()
  await adapter.sync()
  await workers.flushWorkReplies()
  assert.equal(replies.length, 1)
  assert.equal(replies[0].sessionId, task.dispatch.sessionId)
  assert.match(replies[0].text, /Engineering/)
  assert.match(questionMessage.content.body.elements.at(-1).text.content, /已答复/)

  const artifact = 'artifacts/feishu.tap'
  await mkdir(join(home, 'workspace/artifacts'), { recursive: true })
  await writeFile(join(home, 'workspace', artifact), 'TAP version 13\nok 1 - passed\n1..1\n')
  await store.observe(task.dispatch.runId, { turns: [{ endSeq: 10, final: true, text: 'First delivery' }] })
  const first = await publish({ endSeq: 10, text: 'First delivery', artifactRefs: [
    { path: artifact, evidence: { kind: 'test', passed: 9, failed: 0, skipped: 0 } },
  ] })
  await adapter.sync()
  const original = transport.messages.at(-1)
  assert.equal(original.parent, 'om_handoff')
  assert.match(JSON.stringify(original.content), /1 通过.*Worker 报告不符/)
  const reject = original.content.body.elements.find(({ tag }) => tag === 'form').elements.at(-1).behaviors[0].value
  assert.equal(reject.card_id, first.id)
  assert.equal((await work.feishu.cards({ ...owner, openId: 'ou_other' })).events.length, 0)
  await assert.rejects(work.feishu.act({ channel: { ...owner, chatId: 'oc_other' },
    taskId: task.id, cardId: first.id, actionId: 'accept' }), { statusCode: 404 })
  assert.equal((await transport.action(original, reject, 'reject', { comment: 'Shorten it' })).toast.type, 'success')
  await adapter.sync()
  await workers.flushWorkReplies()
  assert.equal(replies.length, 2)
  assert.match(replies[1].text, /Shorten it/)
  assert.equal(replies[1].sessionId, task.dispatch.sessionId)

  const promise = await tasks.setPromise({
    taskId: task.id, outcome: 'Revised delivery', dueAt: '2027-11-19T12:00:00Z',
    messageRef: 'I will send the revised delivery', requestId: 'feishu-delivery-promise',
  })
  await store.observe(task.dispatch.runId, { turns: [{ endSeq: 20, final: true, text: 'Revised delivery' }] })
  const revised = await publish({ endSeq: 20, text: 'Revised delivery', promiseId: promise.id })
  await restartGateway()
  transport.loseNextReply('interactive')
  await adapter.sync()
  assert.equal((await tasks.get(task.id)).promises.at(-1).status, 'open')
  await restartGateway()
  await adapter.sync()
  const afterReceipt = await tasks.get(task.id)
  assert.equal(afterReceipt.promises.at(-1).status, 'delivered')
  assert.notEqual(afterReceipt.status, 'done')
  const replacement = transport.messages.at(-1)
  assert.equal(replacement.parent, 'om_handoff')
  assert.match((await transport.action(original, { card_id: first.id, op: 'accept' }, 'stale')).toast.content, /过期/)
  const accept = replacement.content.body.elements.find(({ tag }) => tag === 'button').behaviors[0].value
  assert.equal(accept.card_id, revised.id)
  assert.equal((await transport.action(replacement, accept, 'accept')).toast.type, 'success')
  assert.match((await transport.action(replacement, accept, 'accept-twice')).toast.content, /已收到/)
  await adapter.sync()
  await restartGateway()
  await adapter.sync()
  const settledDuplicate = await transport.action(replacement, accept, 'accept-after-restart')
  assert.match(settledDuplicate.toast.content, /已处理/)
  const privateInput = 'private-audit-sample'
  const denied = await transport.action(replacement, { card_id: privateInput, op: privateInput },
    privateInput, { openId: 'ou_private-audit-sample', comment: privateInput })
  await t.test('audits every callback response and the host outcome without raw payloads', () => {
    const select = (id) => audit.filter(({ cardId, action }) => cardId === id && action === 'accept')
    const [stale] = select(first.id)
    assert.deepEqual([stale.stage, stale.deliveryVersion, stale.outcome, stale.response.content],
      ['response', 10, 'stale', '操作已处理或卡片已过期'])
    const latest = select(revised.id)
    assert.deepEqual(latest.map(({ stage, deliveryVersion, outcome, response }) =>
      [stage, deliveryVersion, outcome, response?.type]), [
      ['response', 20, 'queued', 'success'],
      ['response', 20, 'deduplicated', 'info'],
      ['host', 20, 'applied', undefined],
      ['response', 20, 'deduplicated', 'info'],
    ])
    assert.equal(latest[0].callbackId, latest[2].callbackId)
    assert.equal(new Set(latest.filter(({ stage }) => stage === 'response').map(({ callbackId }) => callbackId)).size, 3)
    assert.deepEqual(latest.at(-1).response, settledDuplicate.toast)
    assert.ok(audit.some(({ stage, cardId, outcome }) =>
      stage === 'host' && cardId === question.id && outcome === 'deduplicated'))
    assert.deepEqual(audit.at(-1).response, denied.toast)
    assert.equal(audit.at(-1).action, 'unknown')
    assert.equal(audit.at(-1).cardId, undefined)
    assert.doesNotMatch(JSON.stringify(audit), /private-audit-sample|ou_owner|tenant_one|oc_dm|host-test-key|Shorten it|First delivery/)
  })
  assert.equal((await tasks.get(task.id)).status, 'done')
  assert.equal((await tasks.get(task.id)).cards.filter((card) => card.decision?.actionId === 'accept').length, 1)
  assert.equal(transport.messages.length, 5)
  assert.match(replacement.content.body.elements.at(-1).text.content, /已验收/)
  assert.deepEqual(await gateway.channels.get('im:feishu').deliver({ id: 'unscoped' }), { delivered: false })

  await transport.event('@_user_1 /task not for this bot @_user_2', 'wrong_mention',
    { group: true, chat: 'oc_group', mention: 'ou_other' })
  await adapter.sync()
  assert.equal((await tasks.list()).length, 2)
  await transport.event('@_user_1 /task group handoff', 'group_handoff',
    { group: true, chat: 'oc_group', root: 'om_existing_topic', parent: 'om_topic_reply' })
  await adapter.sync()
  const groupTask = (await tasks.list()).find(({ goal }) => goal === 'group handoff')
  await workers.publishWorkCard({ taskId: groupTask.id, runId: groupTask.dispatch.runId, expectedRevision: groupTask.revision,
    requestId: 'group-question', text: 'Group question' })
  await adapter.sync()
  assert.ok(transport.messages.slice(-2).every((msg) => msg.parent === 'om_existing_topic' && msg.payload.reply_in_thread === true))

  await transport.event('/task unconfirmed reply', 'unconfirmed_reply')
  transport.loseNextReply('text')
  await adapter.sync()
  await disconnect()
  const statePath = join(dataDir, 'feishu.json')
  const state = JSON.parse(await readFile(statePath, 'utf8'))
  const unconfirmed = Object.values(state.messages).find(({ route }) => route.messageId === 'om_unconfirmed_reply')
  assert.equal(unconfirmed.externalId, undefined)
  unconfirmed.attemptedAt = Date.now() - 60 * 60_000
  await writeFile(statePath, JSON.stringify(state))
  const requestCount = transport.requests.length
  await restartGateway()
  await adapter.sync()
  assert.equal(transport.requests.length, requestCount)
  assert.equal(Object.values(JSON.parse(await readFile(statePath, 'utf8')).messages)
    .find(({ route }) => route.messageId === 'om_unconfirmed_reply').held, true)
})
