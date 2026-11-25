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
