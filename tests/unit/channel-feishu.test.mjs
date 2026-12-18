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
  const messages = [], attempts = new Map(), patches = [], reactions = [], uploads = []
  const mock = createFeishuHttp({
    appId, appSecret: 'not-a-real-secret',
    async fetchImpl(url, request) {
      const { pathname, searchParams } = new URL(url)
      // Multipart uploads land before any JSON parsing: image/file resources mint keys.
      if (pathname === '/open-apis/im/v1/images') {
        assert.ok(request.body instanceof FormData, 'image upload must be multipart')
        uploads.push({ kind: 'image', filename: request.body.get('image')?.name ?? '' })
        return Response.json({ code: 0, data: { image_key: `img_key_${uploads.length}` } })
      }
      if (pathname === '/open-apis/im/v1/files') {
        assert.ok(request.body instanceof FormData, 'file upload must be multipart')
        uploads.push({ kind: 'file', filename: request.body.get('file')?.name ?? '', type: request.body.get('file_type') })
        return Response.json({ code: 0, data: { file_key: `file_key_${uploads.length}` } })
      }
      const payload = request.body && typeof request.body === 'string' ? JSON.parse(request.body) : undefined
      if (pathname.endsWith('/tenant_access_token/internal')) return Response.json({ code: 0, tenant_access_token: 'mock-token', expire: 7_200 })
      assert.equal(request.headers.authorization, 'Bearer mock-token')
      if (pathname === '/open-apis/bot/v3/info') return Response.json({ code: 0, bot: { open_id: 'ou_bot' } })
      const patched = /^\/open-apis\/im\/v1\/messages\/(om_[\w-]+)$/.exec(pathname)
      if (patched) {
        assert.equal(request.method, 'PATCH')
        patches.push({ id: patched[1], card: JSON.parse(payload.content) })
        return Response.json({ code: 0 })
      }
      const reacted = /^\/open-apis\/im\/v1\/messages\/(om_[\w-]+)\/reactions$/.exec(pathname)
      if (reacted) {
        reactions.push({ id: reacted[1], emoji: payload.reaction_type.emoji_type })
        return Response.json({ code: 0, data: { reaction_id: `r_${reactions.length}` } })
      }
      assert.equal(request.method, 'POST')
      assert.match(payload.uuid, /^[0-9a-f]{48}$/)
      assert.ok(['text', 'interactive', 'image', 'file'].includes(payload.msg_type))
      const prior = attempts.get(payload.uuid)
      if (prior) return Response.json({ code: 0, data: { message_id: prior.id } })
      const reply = /\/im\/v1\/messages\/(om_[\w-]+)\/reply$/.exec(pathname)
      const body = JSON.parse(payload.content)
      const content = payload.msg_type === 'interactive' ? { card: body }
        : payload.msg_type === 'image' ? { image: body.image_key }
        : payload.msg_type === 'file' ? { file: body.file_key }
        : { text: body.text }
      const message = reply
        ? { id: `om_bot_${messages.length + 1}`, parent: reply[1], ...content }
        : { id: `om_bot_${messages.length + 1}`, to: payload.receive_id, ...content }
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
    ...mock, messages, patches, reactions, uploads,
    connectionState: () => events ? 'connected' : 'idle',
    start({ onMessage, onAction, onReaction }) {
      events = new EventDispatcher({ logger: { debug() {}, info() {}, warn() {}, error() {} } })
        .register({ 'im.message.receive_v1': onMessage, ...(onAction ? { 'card.action.trigger': onAction } : {}), ...(onReaction ? { 'im.message.reaction.created_v1': onReaction, 'im.message.reaction.deleted_v1': onReaction } : {}) })
    },
    action(messageId, value, id, { formValue, openId = owner.openId, tenantKey = owner.tenantKey } = {}) {
      return events.invoke({ ...header('card.action.trigger', id), event: {
        operator: { open_id: openId, tenant_key: tenantKey },
        context: { open_message_id: messageId, open_chat_id: 'oc_dm' },
        action: { tag: 'button', value, ...(formValue ? { form_value: formValue } : {}) },
      } }, { needCheck: false })
    },
    reaction(messageId, emoji, id, { openId = owner.openId, tenantKey = owner.tenantKey, removed = false } = {}) {
      return events.invoke({ ...header(removed ? 'im.message.reaction.deleted_v1' : 'im.message.reaction.created_v1', id), event: {
        message_id: messageId,
        reaction_type: { emoji_type: emoji },
        operator: { open_id: openId, tenant_key: tenantKey },
      } }, { needCheck: false })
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

test('Feishu long connection bounds a stalled handshake, reconnects, and subscribes to messages and card callbacks', async () => {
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
  assert.deepEqual(listed.capabilities, ['reply_to', 'react', 'card:structured', 'card:interactive', 'card:update'])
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
    preset: false, scopes: { tenant: ['im:message:send_as_bot', 'im:message.p2p_msg:readonly', 'im:message.reactions:write_only', 'im:resource', 'im:message.reactions:read'] },
    events: { items: { tenant: ['im.message.receive_v1', 'im.message.reaction.created_v1', 'im.message.reaction.deleted_v1'] } }, callbacks: { items: ['card.action.trigger'] },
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

test('Feishu cards render natively, settle through the shared card action, re-render in place, and reactions land on quoted messages', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'wg-feishu-cards-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const wire = feishuMock()
  // The stream-write leg of the unified react path needs a host; the fake answers the
  // toggle contract (first write reports added) so the native mirror is exercised.
  const gateway = createGateway({ hyperAgent: { async submitInput() { return { accepted: true } } } })
  const adapter = createFeishuChannelAdapter({ appId, dataDir, transport: wire, authorizedOpenId: owner.openId, retryMs: 0, warn() {} })
  await gateway.registerChannel(adapter)
  t.after(() => adapter.stop())
  await wire.event('周末去哪', 'ask')
  const tools = Object.fromEntries(channelToolSpecs(gateway).map((tool) => [tool.name, tool]))

  // Interactive card: native buttons that call back with the card and action ids.
  const sent = await tools.card_send.execute({
    channel: 'feishu', title: '周末行程', summary: '选一个 whale://goal/g_1',
    items: [{ title: '攻略', url: 'https://example.com/guide' }, { title: '应用内', url: 'whale://goal/g_1' }],
    actions: [{ id: 'hike', label: '去爬山', kind: 'submit' }, { id: 'stay', label: '在家', kind: 'submit', style: 'secondary' }, { id: 'doc', label: '打开', kind: 'open', target: '/tmp/a.md' }],
  })
  assert.equal(sent.delivered, true)
  assert.equal(sent.degraded, undefined, 'Feishu renders structured cards natively')
  const posted = wire.messages.at(-1)
  assert.equal(posted.to, owner.openId)
  assert.equal(posted.card.schema, '2.0')
  assert.equal(posted.card.config.update_multi, true)
  assert.equal(posted.card.header.title.content, '周末行程')
  const text = JSON.stringify(posted.card)
  assert.doesNotMatch(text, /whale:\/\/|\/tmp\/a\.md/, 'in-app targets are left out')
  assert.match(text, /\[攻略\]\(https:\/\/example\.com\/guide\)/)
  const buttons = posted.card.body.elements.filter((e) => e.tag === 'button')
  assert.deepEqual(buttons.map((b) => [b.text.content, b.behaviors[0].value.action_id]), [['去爬山', 'hike'], ['在家', 'stay']])

  // Only the owner, on that very message, may act.
  assert.equal((await wire.action(posted.id, buttons[0].behaviors[0].value, 'intruder', { openId: 'ou_other' })).toast.type, 'error')
  assert.equal((await wire.action('om_elsewhere', buttons[0].behaviors[0].value, 'wrong-msg')).toast.type, 'error')
  const ok = await wire.action(posted.id, buttons[0].behaviors[0].value, 'click')
  assert.equal(ok.toast.type, 'success')
  for (let i = 0; i < 50 && !wire.patches.length; i += 1) await new Promise((r) => setTimeout(r, 10))
  const settled = wire.patches.at(-1)
  assert.equal(settled.id, posted.id, 'the same Feishu message is re-rendered in place')
  assert.equal(settled.card.header.template, 'grey')
  assert.match(JSON.stringify(settled.card), /去爬山/)
  assert.equal(settled.card.body.elements.some((e) => e.tag === 'button'), false, 'no more buttons once settled')
  assert.equal((await wire.action(posted.id, buttons[1].behaviors[0].value, 'again')).toast.content, '这张卡片已经处理过了')

  // Form card: inputs become a native form, values flow back.
  await tools.card_send.execute({ channel: 'feishu', title: '记一下', summary: '要记什么', inputs: [{ name: 'note', label: '内容', kind: 'text' }, { name: 'when', label: '时间', options: ['今天', '明天'] }], actions: [{ id: 'save', label: '记下', kind: 'submit' }] })
  const form = wire.messages.at(-1).card.body.elements.find((e) => e.tag === 'form')
  assert.deepEqual(form.elements.map((e) => e.tag), ['input', 'select_static', 'button'])
  assert.equal(form.elements[2].form_action_type, 'submit')
  const formReply = await wire.action(wire.messages.at(-1).id, form.elements[2].behaviors[0].value, 'form', { formValue: { note: '买牛奶', when: '明天', submit_save: '' } })
  assert.equal(formReply.toast.type, 'success')
  for (let i = 0; i < 50 && wire.patches.length < 2; i += 1) await new Promise((r) => setTimeout(r, 10))
  assert.match(JSON.stringify(wire.patches.at(-1).card), /买牛奶/)

  // Settling from the desktop re-renders the Feishu copy too.
  const third = await tools.card_send.execute({ channel: 'feishu', title: '确认', summary: '要继续吗', actions: [{ id: 'yes', label: '继续', kind: 'submit' }] })
  const before = wire.patches.length
  await gateway.handleCardAction({ card_id: third.card_id, action_id: 'yes', label: '继续' })
  for (let i = 0; i < 50 && wire.patches.length === before; i += 1) await new Promise((r) => setTimeout(r, 10))
  assert.equal(wire.patches.length, before + 1)
  assert.equal(wire.patches.at(-1).card.header.template, 'grey')
})

test('feishu adapter react action: emoji mapping and target requirement', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'feishu-react-action-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const wire = feishuMock()
  const adapter = createFeishuChannelAdapter({ appId, dataDir, transport: wire, authorizedOpenId: owner.openId, retryMs: 0, warn() {} })
  await adapter.start({ onInbound: async () => {} })
  t.after(() => adapter.stop())
  // common emoji map to feishu emoji_type; emoji_type names pass through
  assert.equal((await adapter.performAction('react', { message_id: 'feishu:om_x', emoji: '👍' })).ok, true)
  assert.equal((await adapter.performAction('react', { message_id: 'om_y', emoji: 'LAUGH' })).ok, true)
  assert.deepEqual(wire.reactions, [{ id: 'om_x', emoji: 'THUMBSUP' }, { id: 'om_y', emoji: 'LAUGH' }])
  assert.equal((await adapter.performAction('react', { emoji: '👍' })).ok, false, 'a reaction needs a target')
  assert.equal((await adapter.performAction('react', { message_id: 'om_z', emoji: '🦄' })).ok, false, 'unknown emoji rejected')
})

test("owner reactions reach HEAD as channel events; strangers' reactions do not", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'wg-feishu-reactions-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const wire = feishuMock()
  const inbound = []
  const gateway = createGateway({ hyperAgent: { async submitInput(envelope) {
    inbound.push(envelope)
    return { accepted: true }
  } } })
  const pairCode = 'test-only-pairing-code-123456789'
  const adapter = createFeishuChannelAdapter({ appId, dataDir, transport: wire, pairCode, retryMs: 0, warn() {} })
  await gateway.registerChannel(adapter)
  t.after(() => adapter.stop())

  await wire.event(`/bind ${pairCode}`, 'bind')
  assert.equal(adapter.setupStatus().messageReceived, true)

  // owner adds a reaction → channel-event envelope with the system-reminder payload
  await wire.reaction('om_bot_1', 'THUMBSUP', 'r1')
  const reactionEvent = inbound.find((e) => e.triggerType === 'event')
  assert.ok(reactionEvent, 'owner reaction must arrive as a channel event')
  const text = reactionEvent.content?.[0]?.text ?? ''
  assert.equal(text, '<system-reminder from="channel/feishu" type="reaction" target="feishu:om_bot_1" emoji="THUMBSUP" action="added" actor="user" />')

  // removal events say removed
  const before = inbound.length
  await wire.reaction('om_bot_1', 'THUMBSUP', 'r2', { removed: true })
  const removal = inbound.slice(before).find((e) => e.triggerType === 'event')
  assert.ok(removal)
  assert.match(removal.content[0].text, /action="removed"/)

  // a stranger's reaction is dropped silently
  const strangerBefore = inbound.length
  await wire.reaction('om_bot_1', 'THUMBSUP', 'r3', { openId: 'ou_stranger', tenantKey: 'tenant_other' })
  assert.equal(inbound.length, strangerBefore, 'stranger reactions must not reach the agent')
})

test('channel_send attachments reach Feishu as native file messages; stickers as image messages', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'wg-feishu-files-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const wire = feishuMock()
  const inbound = []
  const gateway = createGateway({ hyperAgent: { async submitInput(envelope) {
    inbound.push(envelope)
    return { accepted: true }
  } } })
  const pairCode = 'test-only-pairing-code-123456789'
  const adapter = createFeishuChannelAdapter({ appId, dataDir, transport: wire, pairCode, retryMs: 0, warn() {} })
  await gateway.registerChannel(adapter)
  t.after(() => adapter.stop())
  await wire.event(`/bind ${pairCode}`, 'bind')

  // a sticker: uploads once, arrives as an image message — never degraded text
  const stickered = await gateway.sendToChannel({ channelId: 'feishu', text: '', sticker: 'laugh' })
  assert.equal(stickered.delivered, true)
  const imageMsg = wire.messages.find((m) => m.image)
  assert.ok(imageMsg, 'sticker must arrive as a native image message')
  assert.equal(imageMsg.image, 'img_key_1')
  assert.equal(wire.uploads[0].kind, 'image')
  assert.ok(!wire.messages.some((m) => typeof m.text === 'string' && m.text.startsWith('[贴纸]')), 'no degraded text mirror on an image-capable channel')

  // a file attachment: uploads with the right file_type, arrives as a file message
  const docPath = join(dataDir, '报告.pdf')
  const { writeFile } = await import('node:fs/promises')
  await writeFile(docPath, Buffer.from('%PDF-fake'))
  const filed = await gateway.sendToChannel({ channelId: 'feishu', text: '这是报告', attachments: [docPath] })
  assert.equal(filed.delivered, true)
  const fileUpload = wire.uploads.find((u) => u.kind === 'file')
  assert.ok(fileUpload, 'attachment must upload as a file resource')
  assert.equal(fileUpload.type, 'pdf', 'pdf extension must map to the pdf file_type')
  const fileMsg = wire.messages.find((m) => m.file)
  assert.ok(fileMsg, 'attachment must arrive as a native file message')
  assert.ok(String(fileMsg.file).startsWith('file_key_'))
})

test('Feishu adapter is online and delivers proactively right after OAuth authorization before the first inbound message', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'wg-feishu-proactive-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const wire = feishuMock()
  const adapter = createFeishuChannelAdapter({ appId, dataDir, transport: wire, authorizedOpenId: owner.openId, retryMs: 0, warn() {} })
  await adapter.start({ onInbound: async () => {} })
  t.after(() => adapter.stop())

  assert.equal(adapter.getState().status, 'online', 'authorizedOpenId + connected transport must report online immediately')
  const res = await adapter.deliver({ id: 'out_first', blocks: [{ type: 'text', text: '第一次主动问候' }] })
  assert.equal(res.delivered, true)
  assert.equal(wire.messages.length, 1)
  assert.equal(wire.messages[0].to, owner.openId)
  assert.equal(wire.messages[0].text, '第一次主动问候')
})
