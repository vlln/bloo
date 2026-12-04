import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { EventDispatcher } from '@larksuiteoapi/node-sdk'
import { createFeishuChannelAdapter } from '../../host/gateway/adapters/channel-feishu.mjs'
import { createFeishuHttp, createFeishuTransport } from '../../host/gateway/adapters/feishu-transport.mjs'
import { createGateway } from '../../host/gateway/index.mjs'
import { channelToolSpecs } from '../../host/gateway/channel-tools.mjs'
import { createFeishuSetup } from '../../host/gateway/feishu-setup.mjs'

const appId = 'cli_0011223344556677'
const owner = { appId, tenantKey: 'tenant_one', openId: 'ou_owner' }
const header = (type, id) => ({ schema: '2.0', header: { event_type: type, event_id: id, app_id: appId, tenant_key: owner.tenantKey } })

/** Feishu Open API stand-in at the HTTP level: token, bot info, reply and new-message endpoints. */
function feishuMock() {
  let events
  const messages = [], attempts = new Map()
  const mock = createFeishuHttp({
    appId, appSecret: 'not-a-real-secret',
    async fetchImpl(url, request) {
      const { pathname, searchParams } = new URL(url)
      const payload = request.body && JSON.parse(request.body)
      if (pathname.endsWith('/tenant_access_token/internal')) return Response.json({ code: 0, tenant_access_token: 'mock-token', expire: 7_200 })
      assert.equal(request.headers.authorization, 'Bearer mock-token')
      if (pathname === '/open-apis/bot/v3/info') return Response.json({ code: 0, bot: { open_id: 'ou_bot' } })
      assert.equal(request.method, 'POST')
      assert.match(payload.uuid, /^[0-9a-f]{48}$/)
      assert.equal(payload.msg_type, 'text')
      const prior = attempts.get(payload.uuid)
      if (prior) return Response.json({ code: 0, data: { message_id: prior.id } })
      const reply = /\/im\/v1\/messages\/(om_[\w-]+)\/reply$/.exec(pathname)
      const message = reply
        ? { id: `om_bot_${messages.length + 1}`, parent: reply[1], text: JSON.parse(payload.content).text }
        : { id: `om_bot_${messages.length + 1}`, to: payload.receive_id, text: JSON.parse(payload.content).text }
      if (!reply) {
        assert.equal(pathname, '/open-apis/im/v1/messages')
        assert.equal(searchParams.get('receive_id_type'), 'open_id')
      }
      messages.push(message)
      attempts.set(payload.uuid, message)
      return Response.json({ code: 0, data: { message_id: message.id } })
    },
  })
  return {
    ...mock, messages,
    connectionState: () => events ? 'connected' : 'idle',
    start({ onMessage }) {
      events = new EventDispatcher({ logger: { debug() {}, info() {}, warn() {}, error() {} } }).register({ 'im.message.receive_v1': onMessage })
    },
    stop() { events = undefined },
    event(text, id, { openId = owner.openId, tenantKey = owner.tenantKey, group = false, chat = 'oc_dm', senderType = 'user' } = {}) {
      return events.invoke({ ...header('im.message.receive_v1', id), event: {
        sender: { sender_id: { open_id: openId }, sender_type: senderType, tenant_key: tenantKey },
        message: { message_id: `om_${id}`, chat_id: chat, chat_type: group ? 'group' : 'p2p', message_type: 'text', content: JSON.stringify({ text }) },
      } }, { needCheck: false })
    },
  }
}

test('Feishu long connection bounds a stalled handshake, reconnects, and only subscribes to messages', async () => {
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
  await transport.start({ onMessage })
  assert.equal(options.handshakeTimeoutMs, 8_000)
  assert.equal(options.wsConfig.pingTimeout, 10)
  assert.deepEqual(handlers, { 'im.message.receive_v1': onMessage })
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

test('owner Feishu messages reach HEAD as ordinary inbound with their source; others, groups, commands and repeats do not', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'wg-feishu-inbound-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const wire = feishuMock()
  const inbound = []
  let hostDown = false
  const gateway = createGateway({ hyperAgent: { async submitInput(envelope) {
    if (hostDown) throw Object.assign(new Error('host starting'), { statusCode: 502 })
    inbound.push(envelope)
    return { accepted: true }
  } } })
  const pairCode = 'test-only-pairing-code-123456789'
  const adapter = createFeishuChannelAdapter({ appId, dataDir, transport: wire, pairCode, retryMs: 0, warn() {} })
  await gateway.registerChannel(adapter)
  t.after(() => adapter.stop())

  await wire.event('还没绑定', 'early')
  assert.equal(inbound.length, 0)
  await wire.event(`/bind ${pairCode}`, 'bind')
  assert.equal(adapter.setupStatus().messageReceived, true)
  assert.equal(wire.messages.at(-1).parent, 'om_bind', 'binding is confirmed in the same thread')
  assert.match(wire.messages.at(-1).text, /绑定成功/)
  assert.equal(inbound.length, 0, 'the bind command itself is not a message for her')

  await wire.event('明早提醒我开会', 'm1')
  await wire.event('明早提醒我开会', 'm1')
  await wire.event('我是别人', 'intruder', { openId: 'ou_other' })
  await wire.event('群消息', 'g1', { group: true, chat: 'oc_group' })
  await wire.event('/help', 'cmd')
  assert.deepEqual(inbound.map((e) => [e.channelId, e.id, e.content[0].text]), [['im:feishu', 'feishu:om_m1', '明早提醒我开会']])
  assert.equal(wire.messages.length, 1, 'nothing is auto-replied in Feishu')

  hostDown = true
  await wire.event('宿主没起来时发的', 'm2')
  assert.equal(inbound.length, 1)
  assert.ok(JSON.parse(await readFile(join(dataDir, 'feishu.json'), 'utf8')).pending, 'kept for retry')
  hostDown = false
  await adapter.stop()
  const restarted = createFeishuChannelAdapter({ appId, dataDir, transport: wire, retryMs: 0, warn() {} })
  await gateway.registerChannel(restarted)
  t.after(() => restarted.stop())
  assert.deepEqual(inbound.map((e) => e.id), ['feishu:om_m1', 'feishu:om_m2'], 'the queued message is delivered after restart')
  assert.equal(restarted.setupStatus().messageReceived, true, 'the owner binding survives restart')
  const state = await readFile(join(dataDir, 'feishu.json'), 'utf8')
  assert.equal(state.includes(pairCode), false)
  assert.equal((await stat(join(dataDir, 'feishu.json'))).mode & 0o777, 0o600)
})

test('only channel_send reaches Feishu: a new message in the owner chat, or a threaded reply to a quoted Feishu message', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'wg-feishu-send-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const wire = feishuMock()
  const gateway = createGateway({ hyperAgent: { async submitInput() { return { text: '这句只在对话里' } } } })
  const adapter = createFeishuChannelAdapter({ appId, dataDir, transport: wire, authorizedOpenId: owner.openId, retryMs: 0, warn() {} })
  await gateway.registerChannel(adapter)
  t.after(() => adapter.stop())
  await wire.event('帮我查下周五的日程', 'ask')
  assert.equal(wire.messages.length, 0, 'her plain reply stays in the conversation')

  const tools = Object.fromEntries(channelToolSpecs(gateway).map((tool) => [tool.name, tool]))
  const listed = (await tools.channel_list.execute()).channels.find((c) => c.id === 'feishu')
  assert.deepEqual(listed.capabilities, ['reply_to'], 'she is not told Feishu can react or render cards')
  assert.equal((await tools.channel_action.execute({ channel: 'feishu', action: 'react', params: { emoji: '👍' } })).ok, false)
  const fresh = await tools.channel_send.execute({ channel: 'feishu', text: '周五下午三点有评审 whale://goal/g_1' })
  assert.equal(fresh.delivered, true)
  assert.deepEqual(wire.messages.at(-1), { id: 'om_bot_1', to: owner.openId, text: '周五下午三点有评审' }, 'new message to the owner, internal links stripped')
  const threaded = await tools.channel_send.execute({ channel: 'feishu', text: '已经查好了', quote: '周五的日程', quote_role: 'user' })
  assert.equal(threaded.delivered, true)
  assert.equal(wire.messages.at(-1).parent, 'om_ask')
  assert.equal(wire.messages.at(-1).text, '已经查好了')
})

test('official Feishu authorization links target the right app and bind only the authorizing user', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'wg-feishu-device-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const wire = feishuMock()
  const appSecret = 'device-test-secret'
  const credentials = join(dataDir, 'feishu-credentials.json')
  let pending, setup
  const inbound = []
  function manager() {
    const gateway = createGateway({ hyperAgent: { async submitInput(envelope) { inbound.push(envelope); return { accepted: true } } } })
    return createFeishuSetup({
      dataDir, createTransport: async () => wire, adapterOptions: { retryMs: 0 },
      registerChannel: (channel) => gateway.registerChannel(channel),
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
    events: { items: { tenant: ['im.message.receive_v1'] } },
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
  assert.equal(complete.scan.url, undefined)
  assert.doesNotMatch(JSON.stringify(complete), new RegExp(appSecret))
  assert.throws(() => setup.pair(), { statusCode: 409 })
  await setup.stop()
  setup = manager()
  await setup.restore()
  assert.equal(setup.status().identityAuthorized, true)
  await wire.event('别理我', 'impostor', { openId: 'ou_other' })
  await wire.event('群里的', 'group-before-bind', { group: true })
  assert.equal(setup.status().messageReceived, false)
  assert.equal(inbound.length, 0)
  await wire.event('授权后的第一句', 'authorized')
  assert.equal(setup.status().messageReceived, true)
  assert.deepEqual(inbound.map((e) => [e.channelId, e.id, e.content[0].text]), [['im:feishu', 'feishu:om_authorized', '授权后的第一句']])
})

test('Feishu setup retains newly authorized credentials when the app is not ready for messages', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'wg-feishu-new-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const wire = feishuMock()
  wire.getBotOpenId = async () => { throw new Error('not published') }
  wire.connectionState = () => 'connecting'
  const gateway = createGateway()
  const setup = createFeishuSetup({
    dataDir, createTransport: () => wire, adapterOptions: { retryMs: 0 },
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
  const { configured, identityAuthorized, connection, messageReceived, scan } = setup.status()
  assert.deepEqual({ configured, identityAuthorized, connection, messageReceived, scan }, {
    configured: true, identityAuthorized: false, connection: 'waiting', messageReceived: false, scan: { phase: 'authorized' },
  })
  assert.equal((await stat(join(dataDir, 'feishu-credentials.json'))).mode & 0o777, 0o600)
})
