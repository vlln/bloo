import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createDeviceRegistry } from 'whale-girl-bot/protocol/device-registry'
import { createIdempotencyCache } from 'whale-girl-bot/protocol/idempotency-cache'
import { createGateway } from 'whale-girl-bot/gateway'
import { createWebClientAdapter } from 'whale-girl-bot/gateway/adapters/client-web'
import { projectTalkHistory } from 'whale-girl-bot/lib/talk-history'

test('deviceRegistry isolates brute-force attempts per caller without wiping owner tickets', () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-devices-'))
  try {
    let clock = 1_000_000
    const reg1 = createDeviceRegistry({ runtimeDir: dir, nowFn: () => clock })
    const brainId = reg1.getBrainId()
    assert.ok(brainId)

    const ticket = reg1.issuePairingTicket({ ttlMs: 10_000 })
    assert.match(ticket.pairCode, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/)

    // Attacker IP gets rate-limited after 5 failed attempts, WITHOUT invalidating owner's valid ticket.
    for (let i = 0; i < 5; i += 1) {
      assert.throws(() => reg1.redeemPairingTicket({ pairCode: '0000-0000', callerKey: '10.0.0.99' }), { code: 'PAIR_CODE_INVALID' })
    }
    assert.throws(() => reg1.redeemPairingTicket({ pairCode: ticket.pairCode, callerKey: '10.0.0.99' }), { code: 'PAIR_RATE_LIMITED' })

    // Owner phone from another IP still redeems once; replay is rejected.
    const redeemed = reg1.redeemPairingTicket({
      pairCode: ticket.pairCode.toLowerCase().replace('-', ''),
      name: 'Pixel 9',
      platform: 'android',
      callerKey: '192.168.1.42',
    })
    assert.ok(redeemed.deviceToken.startsWith('wgd_'))
    assert.equal(redeemed.brainId, brainId)
    assert.throws(() => reg1.redeemPairingTicket({ pairCode: ticket.pairCode, callerKey: '192.168.1.42' }), { code: 'PAIR_CODE_INVALID' })

    // Expired ticket rejected.
    const t2 = reg1.issuePairingTicket({ ttlMs: 5_000 })
    clock += 6_000
    assert.throws(() => reg1.redeemPairingTicket({ pairCode: t2.pairCode, callerKey: '192.168.1.42' }), { code: 'PAIR_CODE_INVALID' })

    // Restart preserves brainId, device hash, and LAN config.
    reg1.setLanConfig({ enabled: true, port: 42111 })
    const reg2 = createDeviceRegistry({ runtimeDir: dir, nowFn: () => clock })
    assert.equal(reg2.getBrainId(), brainId)
    assert.deepEqual(reg2.getLanConfig(), { enabled: true, port: 42111 })
    const verified = reg2.verifyBearerHeader(`Bearer ${redeemed.deviceToken}`, 'master-secret')
    assert.equal(verified.ok, true)
    assert.equal(verified.kind, 'device')
    assert.equal(reg2.revokeDevice(redeemed.deviceId), true)
    assert.equal(reg2.verifyBearerHeader(`Bearer ${redeemed.deviceToken}`, 'master-secret').ok, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('createIdempotencyCache scopes by actorId, rejects payload mismatch (409), and skips caching failures', async () => {
  const cache = createIdempotencyCache({ maxEntries: 4, ttlMs: 1_000 })
  let calls = 0

  const a1 = await cache.run('k1', async () => { calls += 1; return { ok: true, who: 'a' } }, { actorId: 'devA', fingerprint: 'fp1' })
  assert.equal(a1.who, 'a')
  const a2 = await cache.run('k1', async () => { calls += 1; return { ok: true, who: 'a2' } }, { actorId: 'devA', fingerprint: 'fp1' })
  assert.equal(a2.who, 'a')
  assert.equal(a2.deduplicated, true)

  // Same key + same actor + different payload -> 409 conflict.
  await assert.rejects(
    () => cache.run('k1', async () => ({ ok: true }), { actorId: 'devA', fingerprint: 'fp2' }),
    { code: 'IDEMPOTENCY_CONFLICT', statusCode: 409 },
  )

  // Same key + different actor is completely isolated.
  const b1 = await cache.run('k1', async () => { calls += 1; return { ok: true, who: 'b' } }, { actorId: 'devB', fingerprint: 'fp2' })
  assert.equal(b1.who, 'b')
  assert.equal(calls, 2)

  // Returned failure object (`ok: false` or `status >= 400`) is NOT cached so retry runs fresh.
  const f1 = await cache.run('fail-k', async () => { calls += 1; return { ok: false, error: 'down' } }, { actorId: 'devA' })
  assert.equal(f1.ok, false)
  const f2 = await cache.run('fail-k', async () => { calls += 1; return { ok: true, recovered: true } }, { actorId: 'devA' })
  assert.equal(f2.ok, true)
  assert.equal(calls, 4)
})

test('Gateway enforces ownerOnly permissions, loopback write auth, mobile aliasing, static web hosting, and Range media', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-gw-mobile-'))
  const webDir = mkdtempSync(join(tmpdir(), 'whale-web-'))
  writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>Bloo Mobile</title>')
  const mediaFile = join(dir, 'sample.mp4')
  writeFileSync(mediaFile, Buffer.from('0123456789abcdef'))
  let inboundCalls = 0
  let reactCalls = 0
  let cardCalls = 0

  const gw = createGateway({
    runtimeDir: dir,
    webRoot: webDir,
    disableLanAutoStart: true,
    hyperAgent: {
      submitInput: async (env) => {
        inboundCalls += 1
        await new Promise((r) => setTimeout(r, 20))
        return { messageId: `uref-s1-${inboundCalls}`, text: `echo:${env.content?.[0]?.text || ''}` }
      },
    },
    workBridge: {
      fetchWhale: async (path) => {
        if (path === '/whale/react') {
          reactCalls += 1
          if (reactCalls === 1) return new Response(JSON.stringify({ ok: false, error: 'transient' }), { status: 503 })
          return new Response(JSON.stringify({ ok: true, target: 'm1', emoji: '👍', action: 'added' }), { status: 200 })
        }
        if (path === '/whale/card-action') {
          cardCalls += 1
          if (cardCalls === 1) return new Response(JSON.stringify({ ok: false, error: 'retry-me' }), { status: 500 })
          return new Response(JSON.stringify({ ok: true, card: { card_id: 'c1', status: 'done' } }), { status: 200 })
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      },
      proxyWhale: async () => ({ ok: true }),
    },
  })
  const web = createWebClientAdapter({ id: 'web' })
  await gw.registerChannel(web)
  const started = await gw.startServer({ host: '127.0.0.1', port: 0, runtimeDir: dir, webRoot: webDir, secret: 'owner-sec' })
  try {
    // Static web client hosting serves index.html for SPA routes.
    const htmlRes = await fetch(`${started.url}/?surface=mobile`)
    assert.equal(htmlRes.status, 200)
    assert.match(await htmlRes.text(), /Bloo Mobile/)

    // Loopback sensitive write routes require auth when secret is configured.
    for (const path of ['/gateway/approval/appr-1', '/gateway/card-action', '/gateway/react', '/gateway/actions', '/gateway/pause']) {
      const denied = await fetch(`${started.url}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })
      assert.equal(denied.status, 403, `expected 403 without auth on ${path}`)
    }

    // Issue + redeem ticket.
    const ticketRes = await fetch(`${started.url}/gateway/devices/pair-ticket`, {
      method: 'POST',
      headers: { authorization: 'Bearer owner-sec' },
    })
    assert.equal(ticketRes.status, 200)
    const ticket = await ticketRes.json()
    const pairRes = await fetch(`${started.url}/gateway/devices/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pairCode: ticket.pairCode, name: 'Test Android', platform: 'android' }),
    })
    assert.equal(pairRes.status, 200)
    const paired = await pairRes.json()

    // Strict ownerOnly boundaries reject deviceToken with 403 OWNER_ONLY.
    const deviceAuth = { authorization: `Bearer ${paired.deviceToken}`, 'content-type': 'application/json' }
    for (const [method, path, body] of [
      ['POST', '/gateway/mcps', {}],
      ['POST', '/gateway/worker-drivers', {}],
      ['POST', '/gateway/vault', {}],
      ['POST', '/gateway/preview', { path: mediaFile }],
      ['POST', '/gateway/model-auth', {}],
      ['GET', '/gateway/host/internal', undefined],
      ['POST', '/gateway/devices/revoke', { deviceId: paired.deviceId }],
      ['POST', '/gateway/devices/pair-ticket', {}],
    ]) {
      const res = await fetch(`${started.url}${path}`, {
        method,
        headers: deviceAuth,
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
      assert.equal(res.status, 403, `deviceToken must be denied on ${method} ${path}`)
    }

    // Mobile user-facing /gateway/host/* routes MUST be accessible to paired devices.
    for (const path of ['/gateway/host/feed', '/gateway/host/matters', '/gateway/host/self/index']) {
      const okRes = await fetch(`${started.url}${path}`, { headers: deviceAuth })
      assert.equal(okRes.status, 200, `deviceToken must be allowed on GET ${path}`)
    }

    // channel_list does NOT expose a fake `mobile` external channel; channel_send('mobile') aliases to `web`.
    assert.equal(gw.listChannelStates().some((c) => c.id === 'mobile'), false)
    const sentMobile = await gw.sendToChannel({ channelId: 'mobile', text: 'via alias' })
    assert.equal(sentMobile.delivered, true)
    assert.equal(web.delivered.some((m) => m.text === 'via alias' || m.blocks?.some((b) => b.text === 'via alias')), true)

    // Inbound idempotency: concurrent identical requests hit host once; different payload returns 409.
    const payload = JSON.stringify({ channelId: 'mobile', senderId: 'owner', clientMsgId: 'cm-1', text: 'hello' })
    const [r1, r2] = await Promise.all([
      fetch(`${started.url}/gateway/inbound`, { method: 'POST', headers: deviceAuth, body: payload }).then((r) => r.json()),
      fetch(`${started.url}/gateway/inbound`, { method: 'POST', headers: deviceAuth, body: payload }).then((r) => r.json()),
    ])
    assert.equal(inboundCalls, 1)
    assert.equal(r1.clientMsgId, 'cm-1')
    assert.equal(r2.clientMsgId, 'cm-1')
    assert.equal(Boolean(r1.deduplicated) !== Boolean(r2.deduplicated), true)

    const conflict = await fetch(`${started.url}/gateway/inbound`, {
      method: 'POST',
      headers: deviceAuth,
      body: JSON.stringify({ channelId: 'mobile', senderId: 'owner', clientMsgId: 'cm-1', text: 'different' }),
    })
    assert.equal(conflict.status, 409)

    // Failure on /gateway/react and /gateway/card-action is NOT cached; retry succeeds.
    const react1 = await fetch(`${started.url}/gateway/react`, {
      method: 'POST',
      headers: deviceAuth,
      body: JSON.stringify({ target: 'm1', emoji: '👍', clientMsgId: 'rc-1' }),
    })
    assert.equal(react1.status, 503)
    const react2 = await fetch(`${started.url}/gateway/react`, {
      method: 'POST',
      headers: deviceAuth,
      body: JSON.stringify({ target: 'm1', emoji: '👍', clientMsgId: 'rc-1' }),
    })
    assert.equal(react2.status, 200)
    assert.equal(reactCalls, 2)

    const card1 = await fetch(`${started.url}/gateway/card-action`, {
      method: 'POST',
      headers: deviceAuth,
      body: JSON.stringify({ card_id: 'c1', action_id: 'ok', clientMsgId: 'ca-1' }),
    })
    assert.equal(card1.status, 400)
    const card2 = await fetch(`${started.url}/gateway/card-action`, {
      method: 'POST',
      headers: deviceAuth,
      body: JSON.stringify({ card_id: 'c1', action_id: 'ok', clientMsgId: 'ca-1' }),
    })
    assert.equal(card2.status, 200)
    assert.equal(cardCalls, 2)

    // Serve video via HTTP Range (206 Partial Content).
    const preview = await fetch(`${started.url}/gateway/preview`, {
      method: 'POST',
      headers: { authorization: 'Bearer owner-sec', 'content-type': 'application/json' },
      body: JSON.stringify({ path: join(dir, 'img.png') }),
    })
    assert.equal(preview.status, 400) // not present yet
    writeFileSync(join(dir, 'img.png'), Buffer.from('0123456789abcdef'))
    const okPreview = await fetch(`${started.url}/gateway/preview`, {
      method: 'POST',
      headers: { authorization: 'Bearer owner-sec', 'content-type': 'application/json' },
      body: JSON.stringify({ path: join(dir, 'img.png') }),
    }).then((r) => r.json())
    const rangeRes = await fetch(`${started.url}${okPreview.url}`, { headers: { range: 'bytes=0-3' } })
    assert.equal(rangeRes.status, 206)
    assert.equal(rangeRes.headers.get('content-range'), 'bytes 0-3/16')
    assert.equal(await rangeRes.text(), '0123')

    // Revoke immediately blocks deviceToken.
    const rev = await fetch(`${started.url}/gateway/devices/revoke`, {
      method: 'POST',
      headers: { authorization: 'Bearer owner-sec', 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId: paired.deviceId }),
    })
    assert.equal(rev.status, 200)
    const blocked = await fetch(`${started.url}/gateway/history`, { headers: { authorization: `Bearer ${paired.deviceToken}` } })
    assert.equal(blocked.status, 403)
  } finally {
    await started.close()
    rmSync(dir, { recursive: true, force: true })
    rmSync(webDir, { recursive: true, force: true })
  }
})

test('projectTalkHistory keeps both inbound and outbound mobile messages on the primary timeline', () => {
  const events = [
    { type: 'turn/start', seq: 1, time: Date.parse('2026-12-24T10:00:00Z'), data: {} },
    { type: 'user/message', seq: 2, time: Date.parse('2026-12-24T10:00:01Z'), data: { source: { kind: 'whale:inbound', channel: 'mobile' } } },
    { type: 'user/message', seq: 3, time: Date.parse('2026-12-24T10:00:01Z'), data: { source: { kind: 'user' }, content: [{ type: 'text', text: '手机发的' }] } },
    { type: 'tool/call', seq: 4, time: Date.parse('2026-12-24T10:00:02Z'), data: { name: 'channel_send', arguments: JSON.stringify({ channel: 'mobile', text: '回手机的' }) } },
    { type: 'user/message', seq: 5, time: Date.parse('2026-12-24T10:00:05Z'), data: { source: { kind: 'whale:inbound', channel: 'feishu' } } },
    { type: 'user/message', seq: 6, time: Date.parse('2026-12-24T10:00:05Z'), data: { source: { kind: 'user' }, content: [{ type: 'text', text: '飞书发的' }] } },
  ]
  const projected = projectTalkHistory({ sessions: [{ sessionId: 's1', events }], limit: 50 })
  const items = projected.items
  assert.equal(items.length, 3)
  assert.equal(items[0].kind, 'message')
  assert.equal(items[0].text, '手机发的')
  assert.equal(items[1].kind, 'message')
  assert.equal(items[1].role, 'her')
  assert.equal(items[1].text, '回手机的')
  assert.equal(items[2].kind, 'transcript')
  assert.equal(items[2].channel, 'feishu')
})
