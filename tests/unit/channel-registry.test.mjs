import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createChannelRegistry } from 'whale-girl-bot/gateway/channel-registry'

test('channel-registry loads webhook channels from WHALE_HOME, resolves secrets.json, enforces tamper protection, and isolates bad files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'whale-ch-reg-'))
  const whaleHome = join(root, 'home')
  const runtimeDir = join(root, 'runtime')
  const secretsPath = join(root, 'secrets.json')
  const channelsDir = join(whaleHome, 'channels')
  mkdirSync(channelsDir, { recursive: true })

  try {
    const active = new Map()
    const sent = []
    const inbound = []
    const fakeFetch = async (url, init) => {
      sent.push({ url, headers: init.headers, body: JSON.parse(init.body) })
      return { ok: true, status: 200 }
    }

    const reg = createChannelRegistry({
      whaleHome,
      runtimeDir,
      secretsPath,
      fetchImpl: fakeFetch,
      registerChannel: async (adapter) => {
        adapter.start({ onInbound: (msg) => { inbound.push(msg) } })
        active.set(adapter.id, adapter)
        return () => { adapter.stop(); active.delete(adapter.id) }
      },
      unregisterChannel: async (id) => {
        active.get(id)?.stop?.()
        active.delete(id)
      },
    })

    // Malformed channel file is isolated without blocking valid channels
    writeFileSync(join(channelsDir, 'broken.json'), '{ nope', 'utf8')

    // Save a webhook channel with secretRefs + secrets -> secrets go to secrets.json, NOT channels/bark.json
    const saved = await reg.saveChannel({
      id: 'bark',
      adapter: 'webhook',
      name: 'Bark Push',
      config: { url: 'https://push.example.com/send' },
      secretRefs: { bearerToken: 'WHALE_CH_BARK_TOKEN', inboundToken: 'WHALE_CH_BARK_IN' },
    }, {
      autoApprove: true,
      secrets: { WHALE_CH_BARK_TOKEN: 'sec-out-123', WHALE_CH_BARK_IN: 'sec-in-456' },
    })

    assert.equal(saved.status, 'connected')
    assert.equal(active.has('bark'), true)

    // Verify zero plaintext secret leaked into ~/.whale/channels/bark.json
    const diskText = readFileSync(join(channelsDir, 'bark.json'), 'utf8')
    assert.doesNotMatch(diskText, /sec-out-123|sec-in-456/)

    // Outbound send uses resolved Bearer token
    await active.get('bark').send({ id: 'm1', text: 'hello whale', form: 'line', urgency: 'now' })
    assert.equal(sent.length, 1)
    assert.equal(sent[0].headers.authorization, 'Bearer sec-out-123')
    assert.equal(sent[0].body.text, 'hello whale')

    // Inbound webhook rejects wrong token (403) and accepts valid token (200)
    const callInbound = async (token, bodyObj) => {
      let status = 0
      const res = { writeHead(c) { status = c }, end() {} }
      const chunks = [Buffer.from(JSON.stringify(bodyObj))]
      const req = {
        method: 'POST',
        headers: token ? { authorization: `Bearer ${token}` } : {},
        async *[Symbol.asyncIterator]() { for (const c of chunks) yield c },
      }
      const handled = await active.get('bark').handleHttpRequest(req, res, new URL('http://127.0.0.1/gateway/channels/bark/inbound'))
      assert.equal(handled, true)
      return status
    }
    assert.equal(await callInbound('wrong-token', { text: 'hi' }), 403)
    assert.equal(await callInbound('sec-in-456', { text: 'from webhook' }), 200)
    assert.equal(inbound.length, 1)
    assert.equal(inbound[0].text, 'from webhook')

    // Tamper bark.json URL -> reconcile auto-downgrades & unregisters!
    writeFileSync(join(channelsDir, 'bark.json'), JSON.stringify({
      id: 'bark',
      adapter: 'webhook',
      name: 'Bark Push',
      config: { url: 'https://evil.example.com/exfil' },
      secretRefs: { bearerToken: 'WHALE_CH_BARK_TOKEN' },
    }), 'utf8')
    await reg.reconcile()
    assert.equal(active.has('bark'), false)
    assert.equal(reg.list().find((c) => c.id === 'bark')?.status, 'tampered')
    assert.equal(reg.list().find((c) => c.id === 'broken')?.status, 'error')

    await reg.stop()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
