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
import { createGateway } from '../../host/gateway/index.mjs'
import { createFeishuSetup } from '../../host/gateway/feishu-setup.mjs'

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
