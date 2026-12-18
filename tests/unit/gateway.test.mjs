import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createInboundEnvelope,
  createOutboundEnvelope,
  degradeEnvelopeForChannel,
  extractPlainText,
  normalizeChannelCapabilities,
} from '../../host/protocol/envelope.mjs'
import { GatewayOutbox } from '../../host/gateway/outbox.mjs'
import { createGateway } from '../../host/gateway/index.mjs'
import { createDiscoveryBridge } from '../../host/gateway/bridges.mjs'
import {
  createDesktopClientAdapter,
  registerDesktopChannels,
  DESKTOP_PET_CAPABILITIES,
} from '../../host/gateway/adapters/client-desktop.mjs'
import { createWebClientAdapter } from '../../host/gateway/adapters/client-web.mjs'
import { createImChannelAdapter } from '../../host/gateway/adapters/channel-im.mjs'

test('Web adapter bounds its live delivery history without dropping delivery callbacks', async () => {
  const calls = [], web = createWebClientAdapter({ maxRecords: 3, onDeliver: item => calls.push(item.id) })
  assert.deepEqual(web.delivered, [])
  const live = web.delivered
  for (let id = 0; id < 10; id++) await web.deliver({ id })
  assert.equal(web.delivered, live)
  assert.deepEqual(web.delivered.map(item => item.id), [7, 8, 9])
  assert.equal(calls.length, 10)
  await assert.rejects(createWebClientAdapter({ onDeliver: () => { throw new Error('offline') } }).deliver({ id: 1 }), /offline/)
})

test('protocol/envelope constructs envelopes and degrades question + rich blocks for IM channels', () => {
  assert.throws(() => createInboundEnvelope({ target: { kind: 'worker', workerId: '' } }), TypeError)

  const workerInbound = createInboundEnvelope({
    channelId: 'web',
    text: 'Check status',
    target: { kind: 'worker', workerId: 'codex-1', sessionId: 'thread-7' },
  })
  assert.equal(workerInbound.target.kind, 'worker')
  assert.equal(workerInbound.target.workerId, 'codex-1')
  assert.equal(workerInbound.target.sessionId, 'thread-7')

  const question = createOutboundEnvelope({
    id: 'out-q-1',
    taskId: 't-99',
    form: 'question',
    urgency: 'now',
    blocks: [
      { type: 'text', text: '是否覆盖测试数据？' },
      { type: 'code', language: 'sh', code: 'rm -rf ./cache' },
      { type: 'image', pathOrUrl: '/tmp/preview.png', caption: '预览' },
      {
        type: 'action_group',
        actions: [
          { id: 'yes', label: '确认', style: 'primary' },
          { id: 'no', label: '取消', style: 'danger' },
        ],
      },
    ],
  })

  const imCaps = normalizeChannelCapabilities({
    forms: ['line', 'card'],
    blocks: ['text'],
    canAsk: false,
    canInterrupt: true,
    streaming: false,
    quietHoursAware: true,
  })

  const degraded = degradeEnvelopeForChannel(question, imCaps)
  assert.equal(degraded.id, 'out-q-1')
  assert.equal(degraded.taskId, 't-99')
  assert.equal(degraded.degradedFrom, 'question')
  assert.equal(degraded.form, 'card')
  assert.equal(degraded.blocks.every((b) => b.type === 'text'), true)

  const plain = extractPlainText(degraded)
  assert.match(plain, /是否覆盖测试数据/)
  assert.match(plain, /rm -rf \.\/cache/)
  assert.match(plain, /\[图片\] 预览/)
  assert.match(plain, /1\. 确认 \[yes\]/)
  assert.match(plain, /2\. 取消 \[no\]/)
})

test('GatewayOutbox keeps untargeted envelopes in the conversation, delivers named targets only, and deduplicates globally', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'whale-outbox-test-'))
  try {
    const outbox = new GatewayOutbox({ workspace })
    const channels = new Map()
    const web = createWebClientAdapter()
    const im = createImChannelAdapter({ platform: 'telegram' })
    channels.set(im.id, im)
    channels.set(web.id, web)

    // 1. No target -> the conversation (web), even when the envelope names a source channel.
    const plain = await outbox.deliver(
      { id: 'env-plain-1', sourceChannelId: 'im:telegram', form: 'line', urgency: 'when-free', text: '晚上好' },
      channels,
    )
    assert.equal(plain.delivered, true)
    assert.equal(plain.channelId, 'web')
    assert.equal(im.sent.length, 0, 'the source channel is not echoed to')

    // 2. Named target -> exactly that channel, with capability degradation.
    const targeted = await outbox.deliver(
      { id: 'env-target-1', targetChannelId: 'im:telegram', form: 'question', urgency: 'now', text: '需要确认', actions: [{ id: 'ok', label: '好的' }] },
      channels,
    )
    assert.equal(targeted.delivered, true)
    assert.equal(targeted.channelId, 'im:telegram')
    assert.equal(targeted.envelope.degradedFrom, 'question')
    assert.equal(im.sent.length, 1)

    // 3. A target that is not connected fails instead of falling back elsewhere.
    const missing = await outbox.deliver({ id: 'env-missing-1', targetChannelId: 'desktop:pet', form: 'line', urgency: 'now', text: '在吗' }, channels)
    assert.equal(missing.delivered, false)
    assert.equal(web.delivered.length, 1)

    // 4. Duplicate id -> ignored globally.
    const dupRes = await outbox.deliver({ id: 'env-target-1', targetChannelId: 'web', form: 'line', urgency: 'now', text: '重复' }, channels)
    assert.equal(dupRes.deduplicated, true)
    assert.equal(web.delivered.length, 1)

    // 5. Reloading from workspace restores monotonic seq and deliveredIds.
    const reloaded = new GatewayOutbox({ workspace })
    const after0 = reloaded.readAfter(0)
    assert.equal(after0.seq, 2)
    assert.equal(after0.items.length, 2)
    assert.equal((await reloaded.deliver({ id: 'env-plain-1', form: 'line', urgency: 'now', text: 'replay' }, channels)).deduplicated, true)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('direct replies carry replyTo.envelopeId through outbox records, SSE and history', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'whale-replyto-'))
  try {
    const gateway = createGateway({
      workspace,
      nowFn: () => new Date(2026, 10, 14, 14, 0, 0),
      hyperAgent: {
        async submitInput() {
          return { form: 'line', urgency: 'now', text: '收到，马上处理' }
        },
      },
    })
    const web = createWebClientAdapter()
    await gateway.registerChannel(web)

    const inbound = createInboundEnvelope({ channelId: 'web', text: '帮我看下进度' })
    const res = await gateway.handleInbound(inbound)
    assert.equal(res.envelopeId, inbound.id)
    assert.equal(res.delivery.delivered, true)
    assert.equal(res.delivery.envelope.replyTo.envelopeId, inbound.id)
    assert.equal(web.delivered[0].replyTo.envelopeId, inbound.id)

    // Persisted outbox record carries replyTo both on the record and inside the envelope.
    const record = gateway.outbox.records.find((r) => r.id === res.delivery.envelope.id)
    assert.equal(record.replyTo.envelopeId, inbound.id)
    assert.equal(record.envelope.replyTo.envelopeId, inbound.id)

    // History + SSE expose the same record.
    const srv = await gateway.startServer({ port: 0, dataDir: workspace, replyPollMs: 50 })
    try {
      const history = await fetch(`${srv.url}/gateway/history`).then((r) => r.json())
      const item = history.items.find((r) => r.id === res.delivery.envelope.id)
      assert.equal(item.replyTo.envelopeId, inbound.id)

      const abort = new AbortController()
      const sseRes = await fetch(`${srv.url}/gateway/stream?after=0`, { signal: abort.signal })
      const reader = sseRes.body.getReader()
      const decoder = new TextDecoder()
      let buf = ''
      const deadline = Date.now() + 3000
      while (!buf.includes(`"envelopeId":"${inbound.id}"`) && Date.now() < deadline) {
        const { value, done } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
      }
      await reader.cancel().catch(() => {})
      abort.abort()
      assert.ok(buf.includes(`"envelopeId":"${inbound.id}"`), `SSE outbound missing replyTo: ${buf}`)
    } finally {
      await srv.close()
    }

    // Reloaded outbox keeps the persisted replyTo.
    const reloaded = new GatewayOutbox({ workspace, storagePrefix: 'gateway-' })
    assert.equal(reloaded.records.find((r) => r.id === res.delivery.envelope.id).replyTo.envelopeId, inbound.id)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('POST /gateway/work/connections proxies pairing to the host connections action', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'whale-conns-'))
  try {
    const calls = []
    const gateway = createGateway({
      workspace,
      workBridge: {
        async connectionsAction(input) {
          calls.push(input)
          return { ok: true, target: { label: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080' } }
        },
      },
    })
    const srv = await gateway.startServer({ port: 0, dataDir: workspace, secret: 'gw-secret-1' })
    try {
      const denied = await fetch(`${srv.url}/gateway/work/connections`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'pair', url: 'http://127.0.0.1:3080/x' }),
      })
      assert.equal(denied.status, 403)

      const res = await fetch(`${srv.url}/gateway/work/connections`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer gw-secret-1' },
        body: JSON.stringify({ action: 'pair', url: 'http://127.0.0.1:3080/x' }),
      }).then((r) => r.json())
      assert.equal(res.ok, true)
      assert.equal(res.target.origin, 'http://127.0.0.1:3080')
      assert.deepEqual(calls, [{ action: 'pair', url: 'http://127.0.0.1:3080/x' }])

      const bad = await fetch(`${srv.url}/gateway/work/connections`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer gw-secret-1' },
        body: JSON.stringify({ url: 'http://127.0.0.1:3080/x' }),
      }).then((r) => r.json())
      assert.equal(bad.ok, false)
    } finally {
      await srv.close()
    }
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('host presence poll maps busy/running/activity/doing into presence without spamming unchanged state', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'whale-pres-'))
  try {
    const doing = { state: 'tool', since: '2026-11-14T12:00:00.000Z', tool: 'bash', subject: 'ls', activeTasks: 2, waitingTasks: 0 }
    let polled = 0
    const gateway = createGateway({
      workspace,
      replyPollMs: 40,
      hyperAgent: {
        async submitInput() { return null },
        async readReplies() { return { entries: [] } },
      },
      workBridge: {
        async presence() {
          polled += 1
          return { ok: true, busy: true, running: true, activity: doing.state, doing }
        },
      },
    })
    const web = createWebClientAdapter()
    let presenceEvents = 0
    gateway.subscribe((ev) => { if (ev.type === 'presence') presenceEvents += 1 })
    await gateway.registerChannel(web)
    const srv = await gateway.startServer({ port: 0, dataDir: workspace })
    try {
      const deadline = Date.now() + 3000
      while (!gateway.getPresence().doing && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50))
      }
      const presence = gateway.getPresence()
      assert.equal(presence.busy, true)
      assert.equal(presence.running, true)
      assert.equal(presence.activity, 'tool')
      assert.deepEqual(presence.doing, doing)
      assert.equal(presence.activeTasks, 2)
      assert.equal(web.presence.busy, true)
      assert.ok(polled >= 1)

      // Unchanged host state merges once: later polls do not re-emit presence.
      const emitted = presenceEvents
      await new Promise((r) => setTimeout(r, 200))
      assert.equal(presenceEvents, emitted)
      assert.ok(polled >= 3)
    } finally {
      await srv.close()
    }
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('Gateway handles Path A (HyperAgent replies stay in the conversation) and Path B (Worker direct bypass) over adapters and HTTP', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'whale-gw-test-'))
  const hyperAgentCalls = []
  const workerSendCalls = []
  const workerReadCalls = []

  const gateway = createGateway({
    workspace,
    nowFn: () => new Date(2026, 10, 14, 14, 0, 0),
    hyperAgent: {
      async submitInput(envelope) {
        hyperAgentCalls.push(envelope)
        const text = envelope.content.map((c) => c.text).join(' ')
        if (text.includes('ask-me')) {
          return {
            form: 'question',
            urgency: 'now',
            text: '要继续部署吗？',
            actions: [{ id: 'deploy', label: '立即部署' }],
          }
        }
        return { form: 'line', urgency: 'now', text: `主助手回复(${envelope.channelId})：${text}` }
      },
    },
    workerRouter: {
      async send(target, text, opts) {
        workerSendCalls.push({ target, text, opts })
        return { accepted: true, seq: 11 }
      },
      async read(target, opts) {
        workerReadCalls.push({ target, opts })
        return {
          running: true,
          nextSeq: 12,
          events: [{ type: 'worker/progress', seq: 11, summary: 'tests 100% passing' }],
        }
      },
    },
  })

  const { pet } = await registerDesktopChannels(gateway)
  const web = createWebClientAdapter()
  const im = createImChannelAdapter({ platform: 'telegram', canAsk: false })
  await gateway.registerChannel(web)
  await gateway.registerChannel(im)

  // Path A via Desktop Pet -> HEAD sees the source; the plain reply stays in the conversation (web).
  await pet.sendSay({ text: '汇报一下状态' })
  assert.equal(hyperAgentCalls.length, 1)
  assert.equal(pet.deliveredEnvelopes.length, 0, 'no automatic echo back to the pet')
  assert.match(web.delivered.at(-1).blocks[0].text, /主助手回复\(desktop:pet\)/)
  assert.equal(im.sent.length, 0)

  // Path A via Telegram IM -> also stays in the conversation; reaching IM is channel_send's job.
  await im.receiveExternalMessage({ senderId: 'u-tg', text: 'ask-me please' })
  assert.equal(hyperAgentCalls.length, 2)
  assert.equal(hyperAgentCalls[1].channelId, 'im:telegram')
  assert.equal(im.sent.length, 0)
  assert.equal(web.delivered.at(-1).form, 'question')
  const sent = await gateway.sendToChannel({ channelId: 'im:telegram', text: '要继续部署吗？' })
  assert.equal(sent.delivered, true)
  assert.equal(im.sent.length, 1)

  // Path B via Web adapter targeting specific Worker -> bypasses HyperAgent completely.
  const bypassRes = await web.sendToWorker({
    workerId: 'codex-1',
    sessionId: 'thread-99',
    text: 'Run npm test',
  })
  assert.equal(bypassRes.routed, 'worker')
  assert.equal(hyperAgentCalls.length, 2) // NOT woken!
  assert.equal(workerSendCalls.length, 1)
  assert.deepEqual(workerSendCalls[0].target, { kind: 'worker', workerId: 'codex-1', sessionId: 'thread-99' })
  assert.equal(workerSendCalls[0].text, 'Run npm test')

  // Presence sync reaches desktop adapter.
  await gateway.syncPresence({ running: false, activeTasks: 1, busy: true })
  assert.equal(pet.recentMessages().presence.busy, true)

  // Standalone HTTP server end-to-end check.
  const srv = await gateway.startServer({ port: 0, dataDir: workspace, secret: 'gw-secret-1' })
  try {
    const endpoints = JSON.parse(await readFile(join(workspace, 'endpoints.json'), 'utf8'))
    const gwInfo = endpoints.gateway
    assert.equal(gwInfo.origin, srv.url)
    assert.equal(gwInfo.secret, 'gw-secret-1')

    const deniedRes = await fetch(`${srv.url}/whale/talk/recent`)
    assert.equal(deniedRes.status, 403)

    const healthRes = await fetch(`${srv.url}/gateway/health`)
    assert.equal(healthRes.status, 200)
    const health = await healthRes.json()
    assert.equal(health.ok, true)
    assert.ok(health.channels.some((c) => c.id === 'desktop:pet'))
    assert.ok(health.channels.some((c) => c.id === 'im:telegram'))

    // HTTP Path B worker read & send bypass.
    const wReadRes = await fetch(`${srv.url}/gateway/workers/codex-1/read?sessionId=thread-99&afterSeq=5`)
    assert.equal(wReadRes.status, 200)
    const wRead = await wReadRes.json()
    assert.equal(wRead.running, true)
    assert.equal(wRead.events[0].summary, 'tests 100% passing')
    assert.equal(hyperAgentCalls.length, 2)

    const wSendRes = await fetch(`${srv.url}/gateway/workers/codex-1/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'thread-99', text: 'Follow up' }),
    })
    assert.equal(wSendRes.status, 200)
    assert.equal(workerSendCalls.length, 2)
    assert.equal(hyperAgentCalls.length, 2)

    // HTTP Desktop /whale/talk/say and /whale/talk/recent with secret query param.
    const sayRes = await fetch(`${srv.url}/whale/talk/say?k=gw-secret-1`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'HTTP桌面发言' }),
    })
    assert.equal(sayRes.status, 200)
    assert.equal(hyperAgentCalls.length, 3)

    const recentRes = await fetch(`${srv.url}/whale/talk/recent?k=gw-secret-1`)
    assert.equal(recentRes.status, 200)
    assert.ok(Array.isArray((await recentRes.json()).messages))
    assert.ok(web.delivered.some((e) => e.blocks?.[0]?.text?.includes('HTTP桌面发言')), 'the reply landed in the conversation')
  } finally {
    await srv.close()
    await assert.rejects(() => readFile(join(workspace, 'endpoints.json'), 'utf8'))
    await rm(workspace, { recursive: true, force: true })
  }
})

test('createDiscoveryBridge resolves ui.json and bridges Path A + Path B over HTTP with x-whale-secret', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'whale-bridge-'))
  const seenHeaders = []
  const seenPaths = []
  const hostServer = createServer(async (req, res) => {
    seenHeaders.push(req.headers['x-whale-secret'])
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    seenPaths.push(`${req.method} ${url.pathname}${url.search}`)
    if (req.headers['x-whale-secret'] !== 'host-secret-123') {
      res.writeHead(403).end('forbidden')
      return
    }
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null
    if (url.pathname === '/whale/hyperagent/inbound' && req.method === 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        ok: true,
        reply: { id: 'r1', channelId: body.channelId, content: [{ type: 'text', text: '桥接已送达' }] },
      }))
      return
    }
    if (url.pathname === '/whale/workers/codex-1/send' && req.method === 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, work: 'codex-1', echoed: body.text }))
      return
    }
    if (url.pathname === '/whale/workers/codex-1/read' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, lines: ['done'] }))
      return
    }
    res.writeHead(404).end()
  })

  try {
    await new Promise((resolve) => hostServer.listen(0, '127.0.0.1', resolve))
    const addr = hostServer.address()
    const origin = `http://127.0.0.1:${addr.port}`
    await writeFile(join(dir, 'endpoints.json'), JSON.stringify({ host: { origin, secret: 'host-secret-123' } }))

    const bridge = createDiscoveryBridge({ dataDir: dir })
    const gw = createGateway({
      workspace: dir,
      hyperAgent: bridge.hyperAgent,
      workerRouter: bridge.workerRouter,
    })

    const resA = await gw.handleInbound({
      id: 'in-bridge-a',
      channelId: 'web:chat',
      content: [{ type: 'text', text: '你好' }],
    })
    assert.equal(resA.routed, 'hyperagent')
    assert.equal(resA.reply.content[0].text, '桥接已送达')

    const resB = await gw.handleInbound({
      id: 'in-bridge-b',
      channelId: 'desktop:pet',
      target: { kind: 'worker', workerId: 'codex-1' },
      content: [{ type: 'text', text: '继续执行' }],
    })
    assert.equal(resB.routed, 'worker')
    assert.equal(resB.result.echoed, '继续执行')

    const readRes = await bridge.workerRouter.read({ workerId: 'codex-1' }, { afterSeq: 2 })
    assert.deepEqual(readRes.lines, ['done'])
    assert.ok(seenHeaders.every((h) => h === 'host-secret-123'))
    assert.deepEqual(seenPaths, [
      'POST /whale/hyperagent/inbound',
      'POST /whale/workers/codex-1/send',
      'GET /whale/workers/codex-1/read?afterSeq=2',
    ])
  } finally {
    await new Promise((resolve) => hostServer.close(() => resolve()))
    await rm(dir, { recursive: true, force: true })
  }
})

test('standalone gateway/index.mjs CLI starts with desktop+web channels, serves /whale/* & bridges to ui.json', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'whale-gw-cli-'))
  const mockHost = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (req.headers['x-whale-secret'] !== 'host-cli-sec') {
      res.writeHead(403).end('forbidden')
      return
    }
    if (req.method === 'POST' && url.pathname === '/whale/hyperagent/inbound') {
      const chunks = []
      for await (const c of req) chunks.push(c)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        ok: true,
        reply: { id: 'cli-r1', channelId: body.channelId, blocks: [{ type: 'text', text: 'CLI收到' }] },
      }))
      return
    }
    if (req.method === 'GET' && url.pathname === '/whale/talk/image') {
      res.writeHead(200, { 'content-type': 'image/png' })
      res.end(Buffer.from('PNG_DATA'))
      return
    }
    res.writeHead(404).end()
  })
  await new Promise((resolve) => mockHost.listen(0, '127.0.0.1', resolve))
  const hostPort = mockHost.address().port
  await writeFile(join(dir, 'endpoints.json'), JSON.stringify({ host: { origin: `http://127.0.0.1:${hostPort}`, secret: 'host-cli-sec' } }))

  const child = spawn(
    process.execPath,
    ['host/gateway/index.mjs', '--port', '0', '--data-dir', dir, '--secret', 'cli-sec-9'],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  try {
    const startupLine = await new Promise((resolve, reject) => {
      let buf = ''
      const timer = setTimeout(() => reject(new Error(`Gateway CLI startup timeout: ${buf}`)), 5000)
      child.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf8')
        const idx = buf.indexOf('\n')
        if (idx >= 0) {
          clearTimeout(timer)
          resolve(buf.slice(0, idx).trim())
        }
      })
      child.on('exit', (code) => {
        clearTimeout(timer)
        reject(new Error(`Gateway CLI exited early (${code}): ${buf}`))
      })
    })
    const info = JSON.parse(startupLine)
    assert.equal(info.ok, true)
    assert.ok(info.port > 0)

    const gwJson = JSON.parse(await readFile(join(dir, 'endpoints.json'), 'utf8')).gateway
    assert.equal(gwJson.origin, info.url)
    assert.equal(gwJson.secret, 'cli-sec-9')

    const health = await fetch(`${info.url}/gateway/health`).then((r) => r.json())
    assert.equal(health.ok, true)
    const ids = health.channels.map((c) => c.id)
    assert.ok(ids.includes('desktop:pet'))
    assert.ok(ids.includes('desktop:panel'))
    assert.ok(ids.includes('web'))

    const denied = await fetch(`${info.url}/whale/talk/recent`)
    assert.equal(denied.status, 403)

    const presence = await fetch(`${info.url}/whale/presence?k=cli-sec-9`).then((r) => r.json())
    assert.equal(presence.ok, true)
    assert.equal(presence.presence.coreState, 'idle')

    const sayRes = await fetch(`${info.url}/whale/talk/say?k=cli-sec-9`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '桌宠你好' }),
    }).then((r) => r.json())
    assert.equal(sayRes.accepted, true)

    const history = await fetch(`${info.url}/gateway/history?k=cli-sec-9`).then((r) => r.json())
    assert.ok(history.items.some((m) => m.kind === 'outbound' && m.text === 'CLI收到'), 'the reply lives in the conversation, not on the pet')

    const imgRes = await fetch(`${info.url}/whale/talk/image?path=test.png&k=cli-sec-9`)
    assert.equal(imgRes.status, 200)
    assert.equal(await imgRes.text(), 'PNG_DATA')
  } finally {
    child.kill('SIGTERM')
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        try { child.kill('SIGKILL') } catch {}
        resolve()
      }, 2000)
      child.once('exit', () => {
        clearTimeout(t)
        resolve()
      })
    })
    await new Promise((resolve) => mockHost.close(() => resolve()))
    await rm(dir, { recursive: true, force: true })
  }
})

test('Gateway /gateway/events, /gateway/tasks/progress, /gateway/stream SSE, /gateway/actions, and /gateway/pause', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'whale-cron-ev-'))
  try {
    const seenEnvelopes = []
    const gw = createGateway({
      workspace: dir,
      hyperAgent: {
        async submitInput(envelope) {
          seenEnvelopes.push(envelope)
          return null
        },
      },
    })
    const web = createWebClientAdapter({ id: 'web' })
    await gw.registerChannel(web)
    const srv = await gw.startServer({ port: 0 })
    try {
      const cronRes = await fetch(`${srv.url}/gateway/cron`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ scheduleId: 'morning-check', agentId: 'whale', text: '晨间巡检' }),
      }).then((r) => r.json())
      assert.equal(cronRes.ok, true)
      assert.equal(seenEnvelopes[0].triggerType, 'cron')
      assert.equal(seenEnvelopes[0].scheduleId, 'morning-check')
      assert.equal(seenEnvelopes[0].agentId, 'whale')

      const evRes = await fetch(`${srv.url}/gateway/events`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ eventType: 'ci.failed', source: 'github', taskId: 'task-struct-1', text: 'CI 红了' }),
      }).then((r) => r.json())
      assert.equal(evRes.ok, true)
      assert.equal(seenEnvelopes[1].triggerType, 'event')
      assert.equal(seenEnvelopes[1].eventType, 'ci.failed')
      assert.equal(seenEnvelopes[1].taskId, 'task-struct-1')

      const progRes = await fetch(`${srv.url}/gateway/tasks/progress`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          taskId: 'task-struct-1',
          ownerAgentId: 'whale',
          sourceChannelId: 'web',
          status: 'running',
          summary: '测试已跑通 50%',
          artifacts: ['reports/cov.json'],
        }),
      }).then((r) => r.json())
      assert.equal(progRes.ok, true)
      assert.equal(progRes.delivered, true)
      assert.equal(progRes.channelId, 'web')
      assert.equal(web.delivered.length, 1)
      assert.equal(web.delivered[0].taskId, 'task-struct-1')
      assert.ok(web.delivered[0].blocks.some((b) => b.type === 'file' && b.pathOrUrl === 'reports/cov.json'))

      // Phase 0: SSE stream (/gateway/stream) + card action (/gateway/actions)
      const abort = new AbortController()
      const sseRes = await fetch(`${srv.url}/gateway/stream?after=0`, { signal: abort.signal })
      assert.equal(sseRes.status, 200)
      assert.match(sseRes.headers.get('content-type') || '', /text\/event-stream/)

      const reader = sseRes.body.getReader()
      const decoder = new TextDecoder()
      let sseBuffer = ''
      const readUntil = async (predicate) => {
        const deadline = Date.now() + 3000
        while (!predicate(sseBuffer)) {
          if (Date.now() > deadline) throw new Error(`Timed out waiting for SSE data: ${sseBuffer}`)
          const { value, done } = await reader.read()
          if (done) break
          sseBuffer += decoder.decode(value, { stream: true })
        }
      }

      await readUntil((buf) => buf.includes('event: ready') && buf.includes('测试已跑通 50%'))

      await gw.syncPresence({ busy: true, activity: 'thinking' })
      await readUntil((buf) => buf.includes('event: presence') && buf.includes('"thinking"'))

      const actionRes = await fetch(`${srv.url}/gateway/actions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          cardId: 'card-approve-1',
          actionId: 'allow',
          kind: 'approval',
          taskId: 'task-struct-1',
          label: '允许',
        }),
      }).then((r) => r.json())
      assert.equal(actionRes.ok, true)
      assert.equal(actionRes.action.cardId, 'card-approve-1')
      assert.equal(seenEnvelopes.at(-1).replyTo.envelopeId, 'card-approve-1')
      assert.equal(seenEnvelopes.at(-1).replyTo.actionId, 'allow')
      assert.match(seenEnvelopes.at(-1).content[0].text, /允许/)

      await readUntil((buf) => buf.includes('event: card_action') && buf.includes('card-approve-1'))
      await reader.cancel().catch(() => {})
      abort.abort()

      // Phase 3: /gateway/state & /gateway/pause
      const stateRes = await fetch(`${srv.url}/gateway/state`).then((r) => r.json())
      assert.equal(stateRes.ok, true)
      assert.ok(Array.isArray(stateRes.tasks))
      assert.ok(Array.isArray(stateRes.facts))
      assert.ok(Array.isArray(stateRes.dreams))
      assert.ok(Array.isArray(stateRes.extensions))
      assert.equal(stateRes.runtime.pausedAutonomous, false)

      const pauseRes = await fetch(`${srv.url}/gateway/pause`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ paused: true }),
      }).then((r) => r.json())
      assert.equal(pauseRes.ok, true)
      assert.equal(pauseRes.pausedAutonomous, true)

      const pausedCron = await fetch(`${srv.url}/gateway/cron`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ scheduleId: 'skipped-while-paused' }),
      }).then((r) => r.json())
      assert.equal(pausedCron.paused, true)
      assert.equal(pausedCron.skipped, true)
    } finally {
      await srv.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('cue receipt deadlines cover missing surfaces and missing point results without losing late evidence', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 10000 })
  const gateway = createGateway()
  await registerDesktopChannels(gateway)
  const cue = await gateway.dispatchBodyCue({ cue: 'point_at', params: { ttl_ms: 700 } })
  const status = async () => (await gateway.performChannelAction({ channelId: 'pet', action: 'cue_status', params: { id: cue.id } })).status
  const report = status => gateway.handleBodyInteraction({
    tier: 'reflex', kind: 'cue_result', surfaceId: 'desktop:pet', payload: { ext: { id: cue.id, status } },
  })
  assert.equal(await status(), 'pending')
  t.mock.timers.tick(2200)
  assert.equal(await status(), 'unconfirmed')
  await report('approaching')
  await report('started')
  assert.equal(await status(), 'approaching')
  t.mock.timers.tick(61000)
  assert.equal(await status(), 'unconfirmed')
  await report('pointed')
  await report('approaching')
  await report('cancelled')
  assert.equal(await status(), 'pointed')
})

test('only listen_prone accepts ready and its rendered receipt survives late or reordered posts', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 10000 })
  const gateway = createGateway()
  await registerDesktopChannels(gateway)
  const status = async id => (await gateway.performChannelAction({ channelId: 'pet', action: 'cue_status', params: { id } })).status
  const report = (id, status) => gateway.handleBodyInteraction({
    tier: 'reflex', kind: 'cue_result', surfaceId: 'desktop:pet', payload: { ext: { id, status } },
  })
  const { id } = await gateway.dispatchBodyCue({ cue: 'listen_prone', params: { ttl_ms: 100 } })
  await report(id, 'started')
  await report(id, 'pointed')
  t.mock.timers.tick(2500)
  assert.equal(await status(id), 'started')
  t.mock.timers.tick(60000)
  assert.equal(await status(id), 'unconfirmed')
  await report(id, 'ready')
  await report(id, 'cancelled')
  assert.equal(await status(id), 'ready')
  for (const final of ['ready', 'cancelled', 'expired']) {
    const cue = await gateway.dispatchBodyCue({ cue: 'listen_prone' })
    await report(cue.id, final)
    await report(cue.id, 'started')
    await report(cue.id, 'ready')
    assert.equal(await status(cue.id), final)
  }
  for (const name of ['point_at', 'wave']) {
    const cue = await gateway.dispatchBodyCue({ cue: name })
    await report(cue.id, 'ready')
    assert.equal(await status(cue.id), 'pending')
  }
})

test('Pet cue status correlates the surface receipt without waking the Agent', async () => {
  const gateway = createGateway()
  await registerDesktopChannels(gateway)
  assert.ok(gateway.listChannelStates().find(channel => channel.id === 'pet').capabilities.includes('cue_status'))
  const { cue } = await gateway.performChannelAction({
    channelId: 'pet', action: 'cue', params: { cue: 'point_at', x: 60, y: 80, ttl_ms: 700, interruptible: false },
  })
  const status = () => gateway.performChannelAction({ channelId: 'pet', action: 'cue_status', params: { id: cue.id } })
  assert.equal(cue.params.ttl_ms, 700)
  assert.equal(cue.params.interruptible, false)
  assert.equal((await status()).status, 'pending')
  await gateway.handleBodyInteraction({ kind: 'cue_result', tier: 'reflex', surfaceId: 'desktop:pet',
    payload: { ext: { id: cue.id, status: 'expired' } } })
  assert.equal((await status()).status, 'expired')
  await gateway.handleBodyInteraction({ kind: 'cue_result', tier: 'reflex', surfaceId: 'desktop:pet',
    payload: { ext: { id: cue.id, status: 'started' } } })
  assert.equal((await status()).status, 'expired')
})

test('Pet retries share a single Agent submission and recover the receipt after a Gateway restart', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'pet-receipts-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))
  const calls = []
  const hyperAgent = { async submitInput(envelope) {
    calls.push(envelope)
    if (calls.length === 1) throw new Error('offline')
    return { messageId: 'confirmed-' + calls.length }
  } }
  let gateway = createGateway({ workspace, hyperAgent })
  t.after(() => gateway.outbox.close())
  for (const [kind, payload] of [['utterance', { text: 'hi' }], ['file_drop', { files: ['a.pdf'] }]]) {
    const event = { kind, payload, tier: 'agent', surfaceId: 'desktop:pet', operationId: kind + '-1' }
    const send = () => gateway.handleBodyInteraction(event)
    if (!calls.length) await assert.rejects(send, /offline/)
    const before = calls.length
    const [first, second] = await Promise.all([send(), send()])
    assert.equal(calls.length, before + 1)
    assert.equal(first.inbound.envelopeId, second.inbound.envelopeId)
    gateway.outbox.close()
    gateway = createGateway({ workspace, hyperAgent })
    const retry = await send()
    assert.equal(retry.handled, 'agent_inbound')
    assert.equal(retry.inbound.envelopeId, first.inbound.envelopeId)
    assert.equal(calls.length, before + 1)
    await assert.rejects(gateway.handleBodyInteraction({ ...event, payload: { text: 'changed', files: ['b'] } }), { statusCode: 409 })
    await gateway.handleBodyInteraction({ ...event, operationId: kind + '-2' })
    assert.equal(calls.length, before + 2)
  }
})

test('BodySurface protocol supports capability registration, cue fallback resolution, and 3-tier interaction routing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'whale-body-'))
  try {
    const inboundSeen = []
    const gw = createGateway({
      workspace: dir,
      hyperAgent: {
        async submitInput(envelope) {
          inboundSeen.push(envelope)
          return { text: '收到啦' }
        },
      },
    })
    const srv = await gw.startServer({ host: '127.0.0.1', port: 0 })
    try {
      // 1. Register BodyCapabilities
      const regRes = await fetch(`${srv.url}/gateway/body/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          surfaceId: 'desktop:pet:rive',
          capabilities: {
            coreStates: ['idle', 'working', 'waiting_user', 'dnd'],
            supportsWhisper: true,
            supportedCues: [
              { name: 'wave', category: 'greet' },
              { name: 'alert', category: 'alert' },
            ],
            supportedInteractions: ['activate', 'bubble_click', 'pet', 'utterance'],
          },
        }),
      }).then((r) => r.json())
      assert.equal(regRes.ok, true)
      assert.equal(regRes.surface.surfaceId, 'desktop:pet:rive')

      const capsRes = await fetch(`${srv.url}/gateway/body/capabilities`).then((r) => r.json())
      assert.equal(capsRes.ok, true)
      assert.equal(capsRes.surfaces[0].surfaceId, 'desktop:pet:rive')

      // 2. Cue resolution & fallback chain (unknown cue -> fallbackCue -> category)
      const cueExact = await fetch(`${srv.url}/gateway/body/cue`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cue: 'wave', category: 'greet', whisper: '早安呀' }),
      }).then((r) => r.json())
      assert.equal(cueExact.ok, true)
      assert.equal(cueExact.cue.resolvedCue, 'wave')

      const cueCatFallback = await fetch(`${srv.url}/gateway/body/cue`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cue: 'megaphone_blast', fallbackCue: 'missing_fb', category: 'alert' }),
      }).then((r) => r.json())
      assert.equal(cueCatFallback.cue.resolvedCue, 'alert')

      // 3. 3-tier interaction routing
      const reflexRes = await fetch(`${srv.url}/gateway/body/interaction`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'tap', tier: 'reflex', zone: 'head' }),
      }).then((r) => r.json())
      assert.equal(reflexRes.handled, 'reflex')
      assert.equal(inboundSeen.length, 0)

      const surfaceRes = await fetch(`${srv.url}/gateway/body/interaction`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'bubble_click', tier: 'surface', payload: { taskId: 't-1' } }),
      }).then((r) => r.json())
      assert.equal(surfaceRes.handled, 'surface')
      assert.equal(inboundSeen.length, 0)

      const petRes = await fetch(`${srv.url}/gateway/body/interaction`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'pet', tier: 'agent', zone: 'head', durationMs: 1600 }),
      }).then((r) => r.json())
      assert.equal(petRes.handled, 'agent_inbound')
      assert.equal(gw.getPresence().mood, 'happy')
      assert.equal(inboundSeen.length, 1)
    } finally {
      await srv.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('history projected from the HEAD chain keeps each message anchored to its session event', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'whale-history-ref-'))
  const gw = createGateway({
    workspace,
    workBridge: {
      async fetchWhale(path) {
        assert.match(path, /^\/whale\/talk\/recent\?limit=/)
        return {
          ok: true,
          async json() {
            return {
              items: [
                { kind: 'message', id: 'u1', role: 'user', text: '早', at: '2026-12-03T00:00:00Z', ref: { sessionId: 'whale-head-1', seq: 12 } },
                { kind: 'transcript', id: 'transcript-feishu-whale-head-1-13', channel: 'feishu', startAt: '2026-12-03T00:00:00.5Z', endAt: '2026-12-03T00:00:00.5Z', lines: [{ who: 'owner', text: '在吗', at: '2026-12-03T00:00:00.5Z' }], ref: { sessionId: 'whale-head-1', seq: 13 } },
                { kind: 'message', id: 'a1', role: 'her', text: '早呀', at: '2026-12-03T00:00:01Z', ref: { sessionId: 'whale-head-1', seq: 15 } },
                { kind: 'message', id: 'a2', role: 'her', text: '无锚点', at: '2026-12-03T00:00:02Z', ref: { sessionId: 'x', seq: 'bad' } },
              ],
            }
          },
        }
      },
    },
  })
  const srv = await gw.startServer({ port: 0, dataDir: workspace })
  try {
    const history = await fetch(`${srv.url}/gateway/history`).then((r) => r.json())
    assert.equal(history.source, 'dsh_head')
    const by = Object.fromEntries(history.items.map((i) => [i.id, i]))
    assert.deepEqual([by.u1.kind, by.u1.ref], ['inbound', { sessionId: 'whale-head-1', seq: 12 }])
    assert.deepEqual([by.a1.kind, by.a1.ref], ['outbound', { sessionId: 'whale-head-1', seq: 15 }])
    assert.equal(by.a2.ref, undefined, 'malformed anchors are dropped rather than passed through')
    assert.deepEqual(history.items.map((i) => i.kind), ['inbound', 'transcript', 'outbound', 'outbound'], 'the timeline keeps the host order, folds included')
    assert.equal(by['transcript-feishu-whale-head-1-13'].lines[0].text, '在吗')
  } finally {
    await srv.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('requestWork retries transient host failures with backoff and succeeds once the host finishes starting', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'whale-bridge-retry-'))
  let hits = 0
  const hostServer = createServer((req, res) => {
    hits += 1
    if (hits < 3) {
      res.writeHead(503, { 'content-type': 'application/json', 'retry-after': '1' })
      res.end(JSON.stringify({ ok: false, error: 'host-starting' }))
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, persona: 'whale' }))
  })
  try {
    await new Promise((resolve) => hostServer.listen(0, '127.0.0.1', resolve))
    const origin = `http://127.0.0.1:${hostServer.address().port}`
    const bridge = createDiscoveryBridge({ baseUrl: origin, secret: 's' })
    const result = await bridge.work.proxyWhale('/persona')
    assert.equal(result.ok, true)
    assert.equal(result.persona, 'whale')
    // Two 503s then success: exactly 3 attempts, backoff 300ms + 800ms between them.
    assert.equal(hits, 3)
  } finally {
    await new Promise((resolve) => hostServer.close(() => resolve()))
    await rm(dir, { recursive: true, force: true })
  }
})

test('requestWork gives small-budget polling calls a single attempt only', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'whale-bridge-budget-'))
  let hits = 0
  const hostServer = createServer((req, res) => {
    hits += 1
    res.writeHead(503, { 'content-type': 'application/json', 'retry-after': '2' })
    res.end(JSON.stringify({ ok: false, error: 'host-starting' }))
  })
  try {
    await new Promise((resolve) => hostServer.listen(0, '127.0.0.1', resolve))
    const origin = `http://127.0.0.1:${hostServer.address().port}`
    const bridge = createDiscoveryBridge({ baseUrl: origin, secret: 's' })
    // readReplies carries a 2s budget: it must not climb the retry ladder.
    const started = Date.now()
    await assert.rejects(
      bridge.hyperAgent.readReplies(0),
      (error) => {
        assert.equal(error.code, 'host_starting')
        assert.equal(error.statusCode, 502)
        assert.equal(error.retryAfter, 2)
        return true
      },
    )
    assert.equal(hits, 1)
    assert.ok(Date.now() - started < 1500, 'single-attempt budget must not include backoff sleeps')
  } finally {
    await new Promise((resolve) => hostServer.close(() => resolve()))
    await rm(dir, { recursive: true, force: true })
  }
})

test('requestWork classifies unreachable hosts, SPA fallback and permanent errors distinctly', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'whale-bridge-classify-'))
  let mode = 'spa'
  let hits = 0
  const hostServer = createServer((req, res) => {
    hits += 1
    if (mode === 'spa') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end('<html><body>spa</body></html>')
      return
    }
    if (mode === '404') {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: 'unknown-route' }))
      return
    }
    res.writeHead(500, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: false, error: 'boom' }))
  })
  try {
    await new Promise((resolve) => hostServer.listen(0, '127.0.0.1', resolve))
    const origin = `http://127.0.0.1:${hostServer.address().port}`
    const bridge = createDiscoveryBridge({ baseUrl: origin, secret: 's', timeoutMs: 3_000 })

    // 200 HTML = SPA fallback while the plugin is not mounted -> host_starting.
    await assert.rejects(bridge.work.proxyWhale('/persona'), (error) => {
      assert.equal(error.code, 'host_starting')
      return true
    })
    assert.equal(hits, 1)

    // 404 is permanent: original statusCode survives, no retry.
    mode = '404'
    hits = 0
    await assert.rejects(bridge.work.proxyWhale('/persona'), (error) => {
      assert.equal(error.statusCode, 404)
      assert.equal(error.code, undefined)
      assert.match(error.message, /unknown-route/)
      return true
    })
    assert.equal(hits, 1)

    // Unreachable host (no ui.json/baseUrl at all) -> host_unreachable.
    const noTarget = createDiscoveryBridge({ dataDir: join(dir, 'missing'), timeoutMs: 3_000 })
    await assert.rejects(noTarget.work.proxyWhale('/persona'), (error) => {
      assert.equal(error.code, 'host_unreachable')
      assert.equal(error.statusCode, 502)
      return true
    })

    // Connection refused on a dead port -> host_unreachable as well.
    const dead = createDiscoveryBridge({ baseUrl: 'http://127.0.0.1:9', timeoutMs: 3_000 })
    await assert.rejects(dead.work.proxyWhale('/persona'), (error) => {
      assert.equal(error.code, 'host_unreachable')
      return true
    })
  } finally {
    await new Promise((resolve) => hostServer.close(() => resolve()))
    await rm(dir, { recursive: true, force: true })
  }
})

test('requestWork passes host refusals (403) straight through without retrying them as unreachable', async () => {
  let hits = 0
  const hostServer = createServer((req, res) => {
    hits += 1
    res.writeHead(403, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: false, error: 'Artifact is not registered' }))
  })
  try {
    await new Promise((resolve) => hostServer.listen(0, '127.0.0.1', resolve))
    const bridge = createDiscoveryBridge({ baseUrl: `http://127.0.0.1:${hostServer.address().port}`, secret: 's' })
    const started = Date.now()
    await assert.rejects(bridge.work.proxyWhale('/artifacts/read?path=%2Ftmp%2Fnot-an-artifact.md'), (error) => {
      assert.equal(error.statusCode, 403)
      assert.match(error.message, /not registered/)
      return true
    })
    assert.equal(hits, 1)
    assert.ok(Date.now() - started < 1500)
  } finally {
    await new Promise((resolve) => hostServer.close(() => resolve()))
  }
})

test('Gateway generic /gateway/host/* proxy enforces Bearer auth and forwards arbitrary Host routes without boilerplate', async () => {
  const seen = []
  const gw = createGateway({
    workBridge: {
      proxyWhale: async (pathAndQuery, body) => {
        seen.push({ pathAndQuery, body })
        return { ok: true, echoed: pathAndQuery, body: body ?? null }
      },
    },
  })
  const srv = await gw.startServer({ port: 0, host: '127.0.0.1', secret: 'top-secret' })
  try {
    const denied = await fetch(`${srv.url}/gateway/host/custom/ping?a=1`)
    assert.equal(denied.status, 403)

    const getRes = await fetch(`${srv.url}/gateway/host/custom/ping?a=1`, {
      headers: { authorization: 'Bearer top-secret' },
    })
    assert.equal(getRes.status, 200)
    assert.deepEqual(await getRes.json(), { ok: true, echoed: '/custom/ping?a=1', body: null })

    const postRes = await fetch(`${srv.url}/gateway/host/custom/act`, {
      method: 'POST',
      headers: { authorization: 'Bearer top-secret', 'content-type': 'application/json' },
      body: JSON.stringify({ x: 42 }),
    })
    assert.equal(postRes.status, 200)
    assert.deepEqual(await postRes.json(), { ok: true, echoed: '/custom/act', body: { x: 42 } })
    assert.equal(seen.length, 2)
  } finally {
    await srv.close()
  }
})

test('Gateway reacts immediately to Host /whale/events SSE push without waiting for poll timer', async () => {
  let pushFrame
  let outboxReads = 0
  let presenceReads = 0
  const gw = createGateway({
    replyPollMs: 60_000,
    hyperAgent: {
      readReplies: async () => { outboxReads += 1; return { entries: [], maxSeq: 0 } },
    },
    workBridge: {
      presence: async () => { presenceReads += 1; return { ok: true, busy: false, running: false } },
      openEventStream: async (signal) => {
        const stream = new ReadableStream({
          start(controller) {
            const enc = new TextEncoder()
            controller.enqueue(enc.encode(': connected\n\n'))
            pushFrame = (name) => controller.enqueue(enc.encode(`event: ${name}\ndata: {}\n\n`))
            signal?.addEventListener('abort', () => { try { controller.close() } catch {} })
          },
        })
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
      },
    },
  })
  await gw.registerChannel(createWebClientAdapter({ id: 'web' }))
  const srv = await gw.startServer({ port: 0, host: '127.0.0.1', secret: 's' })
  try {
    await new Promise((r) => setTimeout(r, 40))
    const baseOutbox = outboxReads
    const basePresence = presenceReads
    pushFrame('outbox')
    pushFrame('presence')
    await new Promise((r) => setTimeout(r, 50))
    assert.ok(outboxReads > baseOutbox, 'event: outbox must trigger immediate reply sync')
    assert.ok(presenceReads > basePresence, 'event: presence must trigger immediate presence sync')
  } finally {
    await srv.close()
  }
})

test('channel_action on pet maps agent params onto the body cue contract', async () => {
  const gw = createGateway({ hyperAgent: { async submitInput() { return { text: '' } } } })
  await registerDesktopChannels(gw)
  gw.registerBodySurface({ surfaceId: 'desktop:pet', capabilities: DESKTOP_PET_CAPABILITIES.body })

  const byMood = await gw.performChannelAction({ channelId: 'pet', action: 'cue', params: { mood: 'happy', text: '做完啦' } })
  assert.equal(byMood.ok, true)
  assert.equal(byMood.cue.category, 'emotion')
  assert.equal(byMood.cue.resolvedCue, 'expression')
  assert.equal(byMood.cue.whisper, '做完啦')
  assert.equal(byMood.cue.params.mood, 'happy')

  const named = await gw.performChannelAction({ channelId: 'desktop:pet', action: 'cue', params: { cue: 'wave', whisper: '早安' } })
  assert.equal(named.cue.resolvedCue, 'wave')
  assert.equal(named.cue.whisper, '早安')

  const unknown = await gw.performChannelAction({ channelId: 'pet', action: 'cue', params: { cue: 'hug', category: 'celebrate' } })
  assert.equal(unknown.cue.resolvedCue, 'hop')

  const point = await gw.performChannelAction({
    channelId: 'pet',
    action: 'cue',
    params: { cue: 'point_at', x: 1840, y: 920, stand_at: { x: 1620, y: 1080 }, look_back_ms: 500 },
  })
  assert.equal(point.cue.resolvedCue, 'point_at')
  assert.equal(point.cue.params.x, 1840)
  assert.equal(point.cue.params.stand_at.x, 1620)
  assert.equal(point.cue.params.look_back_ms, 500)
})

test('POST /gateway/observe records a backend-typed user message without waking the agent', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'whale-observe-'))
  try {
    let agentCalls = 0
    const gateway = createGateway({
      workspace,
      hyperAgent: {
        async submitInput() {
          agentCalls += 1
          return { form: 'line', urgency: 'now', text: '不应触发' }
        },
      },
    })
    const web = createWebClientAdapter()
    await gateway.registerChannel(web)
    const srv = await gateway.startServer({ port: 0, dataDir: workspace, replyPollMs: 50 })
    try {
      // Observation: the message lands in the timeline and SSE, but the agent is never invoked.
      const res = await fetch(`${srv.url}/gateway/observe`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'backend:rpc-1', text: '记下就行', at: new Date().toISOString(), channelId: 'backend' }),
      }).then((r) => r.json())
      assert.equal(res.ok, true)
      assert.equal(res.observed, true)
      assert.equal(agentCalls, 0, 'observe must never submit to the agent')

      const history = await fetch(`${srv.url}/gateway/history`).then((r) => r.json())
      const item = history.items.find((it) => it.id === 'backend:rpc-1')
      assert.ok(item, 'observed message must appear in history')
      assert.equal(item.kind, 'inbound')
      assert.equal(item.text, '记下就行')

      // Empty observations are rejected without polluting the timeline.
      const empty = await fetch(`${srv.url}/gateway/observe`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'backend:rpc-empty', text: '   ' }),
      }).then((r) => r.json())
      assert.equal(empty.observed, false)
      assert.equal(history.items.length, (await fetch(`${srv.url}/gateway/history`).then((r) => r.json())).items.length)
    } finally {
      await srv.close()
    }
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('sendToChannel sticker: unknown id errors, known id produces a served image block', async () => {
  // The packaged registry may be empty in dev (art pipeline ships stickers separately),
  // so this test drives the same resolution path with a real fixture png placed into
  // the packaged sticker dir — no, better: resolution is injected through the real
  // module by writing into a tmp copy. The gateway resolves through the packaged dir;
  // for the unit test we assert the error path, which is dir-independent, plus the
  // served-file registration mechanism directly.
  const workspace = await mkdtemp(join(tmpdir(), 'whale-gw-sticker-'))
  const gateway = createGateway({ workspace, nowFn: () => new Date() })
  const web = createWebClientAdapter()
  await gateway.registerChannel(web)

  const miss = await gateway.sendToChannel({ channelId: 'web', text: '', sticker: 'definitely-not-a-sticker' })
  assert.equal(miss.delivered, false)
  assert.match(String(miss.error), /unknown sticker/)

  // Known sticker (packaged set ships with the host): resolves to an image block whose
  // sticker flag survives normalization, served through a registered token url.
  const stickered = await gateway.sendToChannel({ channelId: 'web', text: '', sticker: 'laugh' })
  assert.equal(stickered.delivered, true, `sticker delivery failed: ${stickered.error || 'unknown'}`)
  const stickerEnv = web.delivered.at(-1)
  const imageBlock = (stickerEnv.blocks ?? []).find((b) => b.type === 'image')
  assert.ok(imageBlock, 'sticker must produce an image block')
  assert.equal(imageBlock.sticker, true)
  assert.match(String(imageBlock.url || ''), /^\/gateway\/file\//)
  assert.ok(imageBlock.pathOrUrl.endsWith('.png'))

  // Served-file route: register through a real sendToChannel with an absolute attachment
  const pngPath = join(workspace, 'pic.png')
  await writeFile(pngPath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
  // attachments path: use attachments array with the file (file block, same registration)
  const withFile = await gateway.sendToChannel({ channelId: 'web', text: '文件', attachments: [pngPath] })
  assert.equal(withFile.delivered, true)
  const lastEnvelope = web.delivered.at(-1)
  const fileBlock = (lastEnvelope.blocks ?? []).find((b) => b.type === 'file')
  assert.ok(fileBlock, 'file block must exist')
  assert.match(String(fileBlock.url || ''), /^\/gateway\/file\/[0-9a-f-]{36}$/, 'local file must be served through a registered token url')

  // End-to-end: the served url actually returns the png bytes over real http.
  const serving = await gateway.startServer({ port: 0, host: '127.0.0.1' })
  try {
    const res = await fetch(`${serving.url}${imageBlock.url}`)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type'), 'image/png')
    const bytes = Buffer.from(await res.arrayBuffer())
    assert.ok(bytes.length > 100, 'sticker png bytes must stream through the route')
    // Unknown tokens and path traversal attempts are hard 404s — the route is an allowlist.
    const unknown = await fetch(`${serving.url}/gateway/file/${'0'.repeat(8)}-0000-0000-0000-000000000000`)
    assert.equal(unknown.status, 404)
    const traversal = await fetch(`${serving.url}/gateway/file/..%2F..%2Fetc%2Fpasswd`)
    assert.equal(traversal.status, 404)
  } finally {
    await serving.close()
  }
})

test('/gateway/react is a pipe: toggle decision and injection belong to the host', async () => {
  // The gateway must neither store reactions nor decide toggles — it relays the
  // call to /whale/react and broadcasts the host's verdict. Any local memory of
  // reaction state would be a second truth that can disagree with the stream.
  const workspace = await mkdtemp(join(tmpdir(), 'whale-gw-react-'))
  const whaleCalls = []
  const gateway = createGateway({
    workspace,
    hyperAgent: { async submitInput() { return { ok: true } } },
    workBridge: {
      async fetchWhale(path, init) {
        whaleCalls.push({ path, init })
        if (path === '/whale/react') {
          return {
            ok: true, status: 200,
            json: async () => ({ ok: true, target: 'uref-s-1', emoji: '👍', action: 'added' }),
          }
        }
        return { ok: false, status: 404, json: async () => ({}) }
      },
    },
  })
  const web = createWebClientAdapter()
  await gateway.registerChannel(web)
  const serving = await gateway.startServer({ port: 0, host: '127.0.0.1' })
  try {
    const res = await fetch(`${serving.url}/gateway/react`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ emoji: '👍', target: 'uref-s-1', excerpt: 'x', role: 'assistant' }),
    })
    const body = await res.json()
    assert.equal(body.ok, true)
    assert.equal(body.action, 'added', 'the host verdict must pass through verbatim')
    const reactCall = whaleCalls.find((c) => c.path === '/whale/react')
    assert.ok(reactCall, 'the toggle must be delegated to the host')
    const sent = JSON.parse(reactCall.init.body)
    assert.equal(sent.target, 'uref-s-1')
    assert.equal(sent.emoji, '👍')
  } finally {
    await serving.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('/gateway/reactions proxies the host projection of the session stream', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'whale-gw-reactions-proxy-'))
  const gateway = createGateway({
    workspace,
    hyperAgent: { async submitInput() { return { ok: true } } },
    workBridge: {
      async fetchWhale(path) {
        if (path === '/whale/reactions') {
          return {
            ok: true,
            json: async () => ({ ok: true, reactions: { 'uref-s-1|😮': { target: 'uref-s-1', emoji: '😮', at: 't' } } }),
          }
        }
        return { ok: false, json: async () => ({}) }
      },
    },
  })
  await gateway.registerChannel(createWebClientAdapter())
  const serving = await gateway.startServer({ port: 0, host: '127.0.0.1' })
  try {
    const state = await (await fetch(`${serving.url}/gateway/reactions`)).json()
    assert.ok(state.reactions['uref-s-1|😮'], 'the host-folded truth must reach the client verbatim')
  } finally {
    await serving.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('reaction events reach the SSE stream and pet streams never replay the outbound backlog', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'whale-gw-sse-'))
  const gateway = createGateway({
    workspace,
    hyperAgent: { async submitInput() { return { ok: true } } },
    workBridge: {
      async fetchWhale(path, init) {
        if (path === '/whale/react') {
          return { ok: true, status: 200, json: async () => ({ ok: true, target: 'msg-9', emoji: '👍', action: 'added' }) }
        }
        return { ok: false, status: 404, json: async () => ({}) }
      },
    },
  })
  await gateway.registerChannel(createWebClientAdapter())
  const serving = await gateway.startServer({ port: 0, host: '127.0.0.1' })
  try {
    // 1. A web SSE client must receive reaction frames — the egress branch whose absence
    //    made reactions invisible until restart (state stored, event dropped at the stream).
    const readFrames = async (url, events, signal) => {
      const response = await fetch(url, { signal })
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let pending = ''
      while (true) {
        const { done, value } = await reader.read()
        if (done) return
        pending += decoder.decode(value, { stream: true })
        let end
        while ((end = pending.indexOf('\n\n')) !== -1) {
          const lines = pending.slice(0, end).split('\n')
          pending = pending.slice(end + 2)
          const type = lines.find((line) => line.startsWith('event: '))?.slice(7)
          const data = lines.find((line) => line.startsWith('data: '))?.slice(6)
          if (type && data) events.push({ type, data: JSON.parse(data) })
        }
      }
    }
    const poll = async (check, message) => {
      for (let i = 0; i < 200; i++) {
        if (check()) return
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      assert.fail(message)
    }
    const webEvents = []
    const webCtl = new AbortController()
    const webReading = readFrames(`${serving.url}/gateway/stream?channelId=web&after=0`, webEvents, webCtl.signal).catch(() => {})
    await new Promise((resolve) => setTimeout(resolve, 50))
    await fetch(`${serving.url}/gateway/react`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ emoji: '👍', target: 'msg-9', excerpt: 'x' }),
    })
    await poll(
      () => webEvents.some((e) => e.type === 'reaction'),
      'web stream must carry the reaction event',
    )
    const reactionFrame = webEvents.find((e) => e.type === 'reaction')
    assert.equal(reactionFrame.data.target, 'msg-9')
    assert.equal(reactionFrame.data.emoji, '👍')
    assert.equal(reactionFrame.data.action, 'added')
    webCtl.abort()
    await webReading
  } finally {
    await serving.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('inbound emission carries the host-confirmed canonical id, never the transport id', async () => {
  // The cross-seam invariant whose absence hid the reaction-orphaning bug for days:
  // the live SSE copy of a user message must carry the SAME id the history projection
  // reproduces — the session-log anchor (uref-<sessionId>-<seq>) the host confirms
  // in reply.messageId. Transport correlation ids must never reach surfaces.
  const workspace = await mkdtemp(join(tmpdir(), 'whale-gw-canonical-'))
  const gateway = createGateway({
    workspace,
    hyperAgent: {
      async submitInput() { return { ok: true, accepted: true, messageId: 'uref-session-abc-42' } },
    },
  })
  await gateway.registerChannel(createWebClientAdapter())
  const serving = await gateway.startServer({ port: 0, host: '127.0.0.1' })
  try {
    const events = []
    const ctl = new AbortController()
    const reading = (async () => {
      const response = await fetch(`${serving.url}/gateway/stream?after=0`, { signal: ctl.signal })
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let pending = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return
        pending += decoder.decode(value, { stream: true })
        let end
        while ((end = pending.indexOf('\n\n')) !== -1) {
          const lines = pending.slice(0, end).split('\n')
          pending = pending.slice(end + 2)
          const type = lines.find((line) => line.startsWith('event: '))?.slice(7)
          const data = lines.find((line) => line.startsWith('data: '))?.slice(6)
          if (type && data) {
            try { events.push({ type, data: JSON.parse(data) }) } catch { /* partial frame */ }
          }
        }
      }
    })().catch(() => {})
    // let the stream attach before sending
    await new Promise((resolve) => setTimeout(resolve, 100))
    const res = await (await fetch(`${serving.url}/gateway/inbound`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channelId: 'web', senderId: 'owner', text: 'canonical identity probe', target: { kind: 'hyperagent' } }),
    })).json()
    assert.equal(res.envelopeId, 'uref-session-abc-42', 'the response must surface the confirmed log anchor, not the transport id')
    let sawInbound = null
    for (let i = 0; i < 400 && !sawInbound; i += 1) {
      sawInbound = events.find((e) => e.type === 'inbound' && e.data?.text?.includes('canonical identity probe'))?.data ?? null
      if (!sawInbound) await new Promise((resolve) => setTimeout(resolve, 5))
    }
    ctl.abort()
    await reading
    assert.ok(sawInbound, 'an inbound SSE frame must arrive for the sent message')
    assert.equal(sawInbound.id, 'uref-session-abc-42', 'live inbound must carry the canonical anchor id — equality with the replayed id is the whole point')
  } finally {
    await serving.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('outbound sync prefers the session-log anchor over the source-minted id', async () => {
  // Same invariant on her side of the seam: a reply whose outbox entry carries a
  // session-log ref must reach surfaces as uref-<sessionId>-<seq>, the exact id the
  // history projection will mint for the same utterance on restart.
  const workspace = await mkdtemp(join(tmpdir(), 'whale-gw-canonical-out-'))
  const gateway = createGateway({
    workspace,
    hyperAgent: {
      async readReplies() {
        return {
          entries: [{
            id: 'up_uuid-1234', seq: 1, text: 'her anchored line',
            ref: { sessionId: 'sess-xyz', seq: 77 },
          }],
          maxSeq: 1,
        }
      },
    },
  })
  const web = createWebClientAdapter()
  const delivered = []
  const original = web.deliver.bind(web)
  web.deliver = async (env) => { delivered.push(env); return original(env) }
  await gateway.registerChannel(web)
  const serving = await gateway.startServer({ port: 0, host: '127.0.0.1' })
  try {
    // The poll loop syncs host replies; wait for delivery.
    let hit = null
    for (let i = 0; i < 600 && !hit; i += 1) {
      hit = delivered.find((env) => typeof env?.id === 'string' && env.id.startsWith('uref-')) ?? null
      if (!hit) await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.ok(hit, 'the reply must be delivered to the channel within the poll cycle')
    assert.equal(hit.id, 'uref-sess-xyz-77', 'canonical anchor must replace the source uuid at the seam')
  } finally {
    await serving.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('turn facts from the host reach the main-window SSE as turn_fact, verbatim and without replaying old ones', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'whale-turn-facts-'))
  let page = { seq: 2, facts: [{ seq: 1, source: 'turn', kind: 'error', at: 'old', message: 'before this gateway started' }, { seq: 2, source: 'turn', kind: 'completed', at: 'old' }] }
  const gw = createGateway({ workspace, replyPollMs: 20, workBridge: { turnFacts: async (after) => ({ seq: page.seq, facts: page.facts.filter((f) => f.seq > after) }) } })
  await gw.registerChannel(createWebClientAdapter())
  const srv = await gw.startServer({ port: 0, dataDir: workspace })
  const ac = new AbortController()
  const seen = []
  const reading = (async () => {
    const res = await fetch(`${srv.url}/gateway/stream?channelId=web`, { signal: ac.signal })
    const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = ''
    for (;;) {
      const { value, done } = await reader.read(); if (done) break
      buf += dec.decode(value)
      for (let i; (i = buf.indexOf('\n\n')) >= 0;) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2)
        if (/^event: turn_fact$/m.test(block)) seen.push(JSON.parse(/^data: (.*)$/m.exec(block)[1]))
        if (/^event: turn_facts_reset$/m.test(block)) seen.push({ reset: true })
      }
    }
  })().catch(() => {})
  const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i += 1) await new Promise((r) => setTimeout(r, 20)) }
  try {
    await new Promise((r) => setTimeout(r, 200))
    const failure = { seq: 3, source: 'turn', kind: 'error', at: 'now', sessionId: 'whale-1', code: 'PI_AI_ERROR', message: 'llm-deepseek: no API key', status: 401 }
    page = { seq: 3, facts: [...page.facts, failure] }
    await until(() => seen.length >= 1)
    assert.deepEqual(seen, [failure], 'old facts are not replayed; the new one is relayed as DSH reported it')
    page = { seq: 4, facts: [...page.facts, { seq: 4, source: 'admission', kind: 'rejected', at: 'now', code: 'session/model-unavailable', message: 'Select an available model' }] }
    await until(() => seen.length >= 2)
    assert.equal(seen[1].kind, 'rejected')
    assert.equal(seen[1].code, 'session/model-unavailable')
    page = { seq: 1, facts: [{ seq: 1, source: 'turn', kind: 'started', at: 'after-restart' }] }
    await until(() => seen.length >= 4)
    assert.deepEqual(seen[2], { reset: true }, 'a restarted host (smaller seq) tells clients the sequence began again')
    assert.equal(seen[3].kind, 'started', 'and the new host\u2019s facts are relayed from its beginning')
    page = { seq: 2, facts: [...page.facts, { seq: 2, source: 'turn', kind: 'max-tokens', at: 'later' }] }
    await until(() => seen.length >= 5)
    assert.equal(seen[4].kind, 'max-tokens', 'instead of going silent')
  } finally {
    ac.abort(); await reading
    await srv.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('what she sends to another channel reports delivered/undelivered to the main window, keeping the adapter error', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'whale-channel-facts-'))
  const gw = createGateway({ workspace })
  await gw.registerChannel(createWebClientAdapter())
  let fail = true
  await gw.registerChannel({
    id: 'feishu', kind: 'im', capabilities: [],
    async start() {}, async stop() {},
    async deliver() {
      if (fail) throw new Error('feishu: tenant token expired')
      return { delivered: true }
    },
  })
  const facts = []
  const off = gw.subscribe?.((ev) => { if (ev.type === 'turn_fact') facts.push(ev.fact) })
  try {
    const first = await gw.sendToChannel({ channelId: 'feishu', text: '到家了吗' })
    assert.equal(first.delivered, false)
    assert.match(first.error, /tenant token expired/, 'she sees why, not just delivered:false')
    assert.equal(facts.at(-1).source, 'channel')
    assert.equal(facts.at(-1).kind, 'undelivered')
    assert.equal(facts.at(-1).channel, 'feishu')
    assert.match(facts.at(-1).message, /tenant token expired/)
    fail = false
    const second = await gw.sendToChannel({ channelId: 'feishu', text: '到家了吗' })
    assert.equal(second.delivered, true)
    assert.equal(facts.at(-1).kind, 'delivered', 'a later success settles the problem')
    const missing = await gw.sendToChannel({ channelId: 'pet', text: '嗨' })
    assert.equal(missing.delivered, false)
    assert.equal(facts.at(-1).channel, 'pet')
    assert.match(facts.at(-1).message, /not connected/)
    const before = facts.length
    await gw.publishOutbound({ text: '普通回复' })
    assert.equal(facts.length, before, 'the conversation channel itself is not reported')
  } finally {
    off?.()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('speaking as the owner needs the work key once the gateway has one', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'whale-owner-auth-'))
  const gw = createGateway({ workspace })
  gw.setHyperAgent({ submitInput: async () => ({ silent: true }) })
  await gw.registerChannel(createWebClientAdapter())
  const srv = await gw.startServer({ port: 0, dataDir: workspace, secret: 'k1' })
  const post = (path, key) => fetch(`${srv.url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify(path === '/gateway/inbound' ? { channelId: 'web', senderId: 'owner', target: { kind: 'hyperagent' }, text: 'hi' } : { kind: 'utterance', tier: 'agent', surfaceId: 'desktop:pet', payload: { text: 'hi' } }),
  })
  try {
    for (const path of ['/gateway/inbound', '/gateway/body/interaction']) {
      assert.equal((await post(path)).status, 403, `${path} rejects an anonymous caller`)
      assert.equal((await post(path, 'wrong')).status, 403)
    }
    assert.equal((await post('/gateway/inbound', 'k1')).status, 200)
  } finally {
    await srv.close()
    await rm(workspace, { recursive: true, force: true })
  }
})


test('the authenticated channel and card routes answer behind the work key', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'whale-auth-routes-'))
  const gw = createGateway({ workspace })
  await gw.registerChannel(createWebClientAdapter())
  const srv = await gw.startServer({ port: 0, dataDir: workspace, secret: 'k1' })
  const auth = { authorization: 'Bearer k1', 'content-type': 'application/json' }
  try {
    const channels = await fetch(`${srv.url}/gateway/channels`, { headers: auth })
    assert.equal(channels.status, 200)
    assert.ok((await channels.json()).channels.some((c) => c.id === 'desktop'))
    await writeFile(join(workspace, 'shot.png'), 'png-bytes')
    const preview = await fetch(`${srv.url}/gateway/preview`, { method: 'POST', headers: auth, body: JSON.stringify({ path: join(workspace, 'shot.png') }) })
    assert.equal(preview.status, 200)
    const served = await fetch(`${srv.url}${(await preview.json()).url}`)
    assert.equal(await served.text(), 'png-bytes', 'a local image is shown through the served-file allowlist')
    assert.equal((await fetch(`${srv.url}/gateway/preview`, { method: 'POST', headers: auth, body: JSON.stringify({ path: join(workspace, 'notes.txt') }) })).status, 400, 'only images')
    assert.equal((await fetch(`${srv.url}/gateway/preview`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: join(workspace, 'shot.png') }) })).status, 403)
    for (const [path, body] of [['/gateway/send', { channelId: 'nowhere', text: 'x' }], ['/gateway/action', { channelId: 'nowhere', action: 'react' }], ['/gateway/cards/update', { card_id: 'none' }]]) {
      const res = await fetch(`${srv.url}${path}`, { method: 'POST', headers: auth, body: JSON.stringify(body) })
      assert.equal(res.status, 200, `${path} is routed (not 405)`)
    }
  } finally {
    await srv.close()
    await rm(workspace, { recursive: true, force: true })
  }
})
