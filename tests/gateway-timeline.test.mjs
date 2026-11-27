import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createGateway } from 'whale-girl-bot/gateway/index'

test('gateway persists user inbound messages in timeline across restart and emits inbound events', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-timeline-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const outboxPath = join(dir, 'outbox.jsonl')
  const inboundEvents = []

  const first = createGateway({
    workspace: dir,
    outboxPath,
    hyperAgent: {
      async submitInput(envelope) {
        const text = envelope.content?.[0]?.text || ''
        return `回复：${text}`
      },
    },
  })
  first.registerChannel({
    id: 'web',
    kind: 'web',
    name: 'Web',
    capabilities: { supportsText: true },
    async deliver() { return { delivered: true } },
  })
  first.subscribe((ev) => {
    if (ev.type === 'inbound' && ev.item) inboundEvents.push(ev.item)
  })

  await first.handleInbound({
    channelId: 'desktop:pet',
    content: [{ type: 'text', text: '帮我记一下明天开会' }],
  })

  assert.equal(inboundEvents.length, 1)
  assert.equal(inboundEvents[0].kind, 'inbound')
  assert.equal(inboundEvents[0].text, '帮我记一下明天开会')

  // Simulate full gateway restart pointing at the same workspace/outbox.
  const second = createGateway({ workspace: dir, outboxPath })
  const started = await second.startServer({ port: 0, host: '127.0.0.1' })
  t.after(() => started.close())

  const res = await fetch(`${started.url}/gateway/history`)
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.ok, true)
  const inbound = body.items.find((item) => item.kind === 'inbound')
  const outbound = body.items.find((item) => item.kind === 'outbound')
  assert.ok(inbound, 'user inbound message must survive gateway restart')
  assert.equal(inbound.text, '帮我记一下明天开会')
  assert.ok(outbound, 'assistant outbound message must survive gateway restart')
  assert.match(outbound.text, /帮我记一下明天开会/)
})

test('SSE stream filters outbound events by targetChannel so desktop:pet never echoes web replies', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-sse-filter-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const gw = createGateway({
    workspace: dir,
    outboxPath: join(dir, 'outbox.jsonl'),
    hyperAgent: {
      async submitInput(envelope) {
        return `回：${envelope.content?.[0]?.text || ''}`
      },
    },
  })
  gw.registerChannel({
    id: 'web',
    kind: 'web',
    name: 'Web',
    capabilities: { supportsText: true },
    async deliver() { return { delivered: true } },
  })
  gw.registerChannel({
    id: 'desktop:pet',
    kind: 'desktop',
    name: 'Pet',
    capabilities: { supportsText: true },
    async deliver() { return { delivered: true } },
  })

  const started = await gw.startServer({ port: 0, host: '127.0.0.1' })
  t.after(() => started.close())

  const ac = new AbortController()
  t.after(() => ac.abort())
  const petRes = await fetch(`${started.url}/gateway/stream?channelId=desktop:pet`, { signal: ac.signal })
  assert.equal(petRes.status, 200)
  const reader = petRes.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  const receivedOutbound = []

  const pump = (async () => {
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        let idx
        while ((idx = buf.indexOf('\n\n')) !== -1) {
          const frame = buf.slice(0, idx)
          buf = buf.slice(idx + 2)
          const evLine = frame.split('\n').find((l) => l.startsWith('event:'))
          const dataLine = frame.split('\n').find((l) => l.startsWith('data:'))
          if (evLine?.slice(6).trim() === 'outbound' && dataLine) {
            receivedOutbound.push(JSON.parse(dataLine.slice(5).trim()))
          }
        }
      }
    } catch {
      // Aborted on teardown.
    }
  })()

  // Wait briefly for SSE subscription registration, then send one web message and one pet message.
  await new Promise((r) => setTimeout(r, 40))
  await gw.handleInbound({ channelId: 'web', content: [{ type: 'text', text: '主窗口消息' }] })
  await gw.handleInbound({ channelId: 'desktop:pet', content: [{ type: 'text', text: '桌宠消息' }] })
  await new Promise((r) => setTimeout(r, 80))
  ac.abort()
  await pump

  assert.equal(receivedOutbound.length, 1, 'pet stream must only receive outbound targeted at desktop:pet')
  assert.equal(receivedOutbound[0].targetChannel, 'desktop:pet')
  assert.match(receivedOutbound[0].text, /桌宠消息/)
})
