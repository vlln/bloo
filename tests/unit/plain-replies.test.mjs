import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, readFile, writeFile, appendFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as life from '../../host/life.mjs'
import { createDiscoveryBridge } from '../../host/gateway/bridges.mjs'
import { createGateway } from '../../host/gateway/index.mjs'
import { GatewayOutbox } from '../../host/gateway/outbox.mjs'
import { IpcStore } from '../../host/gateway/ipc-store.mjs'
import { createWebClientAdapter } from '../../host/gateway/adapters/client-web.mjs'

async function homeFor(t) {
  const home = await mkdtemp(join(tmpdir(), 'whale-plain-replies-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  return home
}

async function until(check, message) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.fail(message)
}

async function webStream(t, origin, after = 0) {
  const controller = new AbortController()
  const response = await fetch(`${origin}/gateway/stream?after=${after}`, { signal: controller.signal })
  assert.equal(response.status, 200)
  const events = []
  const reader = response.body.getReader()
  const task = (async () => {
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
  })().catch((error) => { if (!controller.signal.aborted) throw error })
  t.after(async () => { controller.abort(); await task })
  return events
}

const line = (seq, text, extra = {}) => ({ id: `utterance-${seq}`, seq, at: '2026-11-19T12:00:00.000Z', kind: 'say', audience: 'owner', text, ...extra })

test('plain host replies reach Web SSE and history after asynchronous acceptance, retry and Gateway restart', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'whale-plain-replies-'))
  const servers = []
  const hostOutbox = join(home, 'outbox.jsonl')
  await writeFile(hostOutbox, '')
  let unavailable = false, failures = 0, accepted = 0, authorizedReads = 0
  const host = createServer((req, res) => {
    void (async () => {
      if (req.headers['x-whale-secret'] !== 'isolated-host-secret') return res.writeHead(403).end()
      const url = new URL(req.url, 'http://localhost')
      if (req.method === 'POST' && url.pathname === '/whale/hyperagent/inbound') {
        for await (const _ of req) {}
        accepted++
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ ok: true, accepted: true, reply: { accepted: true, sessionId: 'whale-room' } }))
      }
      if (req.method === 'GET' && url.pathname === '/whale/outbox') {
        authorizedReads++
        if (unavailable) { failures++; return res.writeHead(503).end() }
        const page = await life.readOwnerOutbox(hostOutbox, Number(url.searchParams.get('after')))
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify(page))
      }
      res.writeHead(404).end()
    })().catch(() => res.writeHead(500).end())
  })
  host.listen(0, '127.0.0.1')
  await once(host, 'listening')
  t.after(async () => {
    for (const server of servers.toReversed()) await server.close()
    await new Promise((resolve) => { host.closeAllConnections(); host.close(resolve) })
    await rm(home, { recursive: true, force: true })
  })
  const origin = `http://127.0.0.1:${host.address().port}`
  const bridge = createDiscoveryBridge({ baseUrl: origin, secret: 'isolated-host-secret' })
  const start = async () => {
    const gateway = createGateway({ workspace: home, hyperAgent: bridge.hyperAgent, replyPollMs: 10 })
    await gateway.registerChannel(createWebClientAdapter())
    const server = await gateway.startServer({ port: 0, host: '127.0.0.1' })
    servers.push(server)
    return { gateway, server }
  }
  let { gateway, server } = await start()
  const events = await webStream(t, server.url)
  const response = await fetch(`${server.url}/gateway/inbound`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ channelId: 'web', text: 'List your connected Worker' }) })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).delivery, null)
  assert.equal(accepted, 1)
  assert.equal(gateway.outbox.records.length, 0)
  const first = line(1, '已连接一个 DSH Worker。')
  await appendFile(hostOutbox, JSON.stringify(first) + '\n')
  await until(() => events.some((event) => event.type === 'outbound' && event.data.text === first.text),
    'The completed plain host reply never reached the Web outbound stream')
  const outbound = events.filter((event) => event.type === 'outbound')
  assert.equal(outbound.length, 1)
  assert.equal(outbound[0].data.channelId, 'web')
  assert.equal(outbound[0].data.form, 'line')
  // Identity is minted at the source and carried verbatim (2026-12-05 ruling): the
  // envelope id on the stream must BE the outbox entry id — no re-minting, no
  // namespacing. Reactions, quotes and anchors all key on this identity.
  assert.equal(outbound[0].data.id, first.id, 'transport must carry the source-minted identity verbatim')
  assert.ok(authorizedReads > 0)
  const history = await (await fetch(`${server.url}/gateway/history`)).json()
  assert.ok(history.items.some((item) => item.kind === 'outbound' && item.text === first.text))
  const bytes = await readFile(hostOutbox, 'utf8')
  assert.equal(bytes, JSON.stringify(first) + '\n')
  await server.close()
  ;({ gateway, server } = await start())
  const replay = await webStream(t, server.url)
  await until(() => replay.some((event) => event.type === 'outbound'), 'Persisted reply missing on Web reconnect')
  unavailable = true
  const second = line(2, '这个 Worker 当前空闲。')
  await appendFile(hostOutbox, JSON.stringify(second) + '\n')
  await until(() => failures >= 2, 'Host failure was not exercised')
  assert.equal(gateway.outbox.records.length, 1)
  assert.equal(replay.filter((event) => event.type === 'outbound' && event.data.text === first.text).length, 1)
  unavailable = false
  await until(() => replay.some((event) => event.type === 'outbound' && event.data.text === second.text), 'Reply was lost after host recovery')
  assert.equal(replay.filter((event) => event.type === 'outbound' && event.data.text === first.text).length, 1)
  assert.equal(gateway.outbox.records.length, 2)
  assert.equal((await readFile(hostOutbox, 'utf8')).split('\n').filter(Boolean).length, 2)
  assert.equal((await fetch(`${origin}/whale/outbox?after=0`)).status, 403)
})

test('owner outbox pages validate cursors, ignore empty/private/transport records and retry an incomplete append', async (t) => {
  const home = await homeFor(t)
  const path = join(home, 'outbox.jsonl')
  assert.deepEqual(await life.readOwnerOutbox(path), { after: 0, maxSeq: 0, entries: [] })
  for (const cursor of [-1, 0.5, NaN, Number.MAX_SAFE_INTEGER + 1]) await assert.rejects(life.readOwnerOutbox(path, cursor), /cursor/)
  await writeFile(path, [line(1, ' '), line(2, 'private', { audience: 'other' }), line(3, 'transport', { kind: undefined }), line(4, 'visible')].map((entry) => JSON.stringify(entry) + '\n').join(''))
  await appendFile(path, JSON.stringify(line(5, 'pending')))
  assert.deepEqual((await life.readOwnerOutbox(path)).entries.map((entry) => entry.text), ['visible'])
  await appendFile(path, '\n')
  assert.equal((await life.readOwnerOutbox(path, 4)).entries[0].text, 'pending')
  assert.deepEqual(await life.readOwnerOutbox(path, 5), { after: 5, maxSeq: 5, entries: [] })
  await writeFile(path, Array.from({ length: 201 }, (_, i) => JSON.stringify(line(i + 1, `reply-${i}`)) + '\n').join(''))
  assert.equal((await life.readOwnerOutbox(path)).after, 200)
  assert.equal((await life.readOwnerOutbox(path, 200)).entries.length, 1)
  await writeFile(path, 'corrupt\n')
  await assert.rejects(life.readOwnerOutbox(path))
})

test('Gateway migrates legacy transport history without treating the host owner outbox as delivered Web replies', async (t) => {
  const home = await homeFor(t)
  const old = new GatewayOutbox({ workspace: home })
  const web = createWebClientAdapter()
  await old.deliver({ id: 'legacy-gateway', sourceChannelId: 'web', text: 'old transport reply' }, new Map([['web', web]]))
  await appendFile(join(home, 'outbox.jsonl'), JSON.stringify(line(2, 'not yet transported')) + '\n')
  const gateway = createGateway({ workspace: home })
  assert.equal(gateway.outbox.records.length, 1)
  assert.equal(gateway.outbox.records[0].id, 'legacy-gateway')
  assert.ok(!gateway.outbox.deliveredIds.has('utterance-2'))
  const migrated = new GatewayOutbox({ workspace: home, storagePrefix: 'gateway-' })
  assert.equal(migrated.records.length, 1)
  assert.equal(migrated.records[0].text, 'old transport reply')
})

test('Gateway automatically rewinds stale host_reply_cursor in ipc.sqlite when host outbox is reset', async (t) => {
  const home = await homeFor(t)
  const outboxPath = join(home, 'outbox.jsonl')
  // Simulate stale cursor (seq=50) left behind after outbox.jsonl was cleared and restarted at seq=1.
  const seed = new IpcStore(join(home, 'ipc.sqlite'))
  seed.setCursor('host_reply_cursor', 50)
  seed.close()
  await writeFile(outboxPath, JSON.stringify(line(1, 'reset-recovery-reply')) + '\n')

  const web = createWebClientAdapter()
  const gateway = createGateway({
    workspace: home,
    hyperAgent: {
      readReplies: (after) => life.readOwnerOutbox(outboxPath, after),
    },
  })
  await gateway.registerChannel(web)
  const server = await gateway.startServer({ port: 0, host: '127.0.0.1', secret: 's' })
  t.after(() => server.close())

  for (let i = 0; i < 40 && web.delivered.length === 0; i++) {
    await new Promise((r) => setTimeout(r, 25))
  }
  assert.equal(web.delivered.length, 1)
  assert.match(JSON.stringify(web.delivered[0]), /reset-recovery-reply/)
})

test('live host replies keep their session anchor through the Gateway outbox so whale://chat can find them', async (t) => {
  const home = await homeFor(t)
  const outboxPath = join(home, 'outbox.jsonl')
  await writeFile(outboxPath, [
    JSON.stringify(line(1, '早呀', { ref: { sessionId: 'whale-head-1', seq: 15 } })),
    JSON.stringify(line(2, '坏锚点', { ref: { sessionId: 'whale-head-1', seq: 'x' } })),
  ].join('\n') + '\n')
  const web = createWebClientAdapter()
  const gateway = createGateway({ workspace: home, hyperAgent: { readReplies: (after) => life.readOwnerOutbox(outboxPath, after) } })
  await gateway.registerChannel(web)
  const server = await gateway.startServer({ port: 0, host: '127.0.0.1', secret: 's' })
  t.after(() => server.close())
  for (let i = 0; i < 40 && gateway.outbox.records.length < 2; i++) await new Promise((r) => setTimeout(r, 25))
  const [good, bad] = gateway.outbox.records
  assert.deepEqual(good.ref, { sessionId: 'whale-head-1', seq: 15 })
  assert.equal(bad.ref, undefined, 'malformed anchors are dropped, not forwarded')
})

test('owner outbox pages keep the reply display fields the Gateway delivers: quote, blocks, card and anchor', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'whale-outbox-fields-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'outbox.jsonl')
  const full = {
    id: 'ut_1', seq: 1, at: '2026-12-04T00:00:00Z', session: 'whale-head-1', kind: 'say', audience: 'owner',
    text: '做好了', source: 'turn', sourceChannel: 'feishu', refs: [],
    replyTo: { envelopeId: 'in_9', excerpt: '帮我看下' },
    blocks: [{ type: 'markdown', text: '**结论**' }],
    card: { id: 'card_1', kind: 'artifact', title: '报告', summary: '一页' },
    ref: { sessionId: 'whale-head-1', seq: 40 },
    internal: 'not for the gateway',
  }
  await writeFile(path, `${JSON.stringify(full)}\n${JSON.stringify({ id: 'ut_2', seq: 2, kind: 'say', audience: 'owner', text: '只有字' })}\n`)
  const [rich, plain] = (await life.readOwnerOutbox(path)).entries
  assert.equal(rich.sourceChannel, undefined, 'replies carry no routing hint; where they go is the agent\'s call')
  assert.deepEqual(rich.replyTo, full.replyTo)
  assert.deepEqual(rich.blocks, full.blocks)
  assert.deepEqual(rich.card, full.card)
  assert.deepEqual(rich.ref, full.ref)
  assert.equal(rich.internal, undefined, 'only delivery fields leave the host')
  assert.deepEqual(Object.keys(plain).sort(), ['at', 'id', 'seq', 'text'], 'absent fields stay absent')
})
