// phi-metrology Observer B: Relay & DeviceRegistry fault injection, persistence, and concurrency probes.
// 5D coordinate: Dynamic · External · Temporal · Physical · Adversarial
// Zero internal mocks: exercises real RelayServer, DeviceRegistry, Gateway, WebSocket client, and disk files.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createGateway } from 'whale-girl-bot/gateway'
import { createWebClientAdapter } from 'whale-girl-bot/gateway/adapters/client-web'
import { createDeviceRegistry } from '../../host/protocol/device-registry.mjs'
import {
  decodePairingToken,
  derivePairKeys,
  deriveSessionKey,
  generateX25519KeyPair,
  openFrame,
  sealFrame,
} from '../../host/protocol/relay-crypto.mjs'
import { connectWebSocket } from '../../host/protocol/ws-codec.mjs'
import { writeEndpoint } from '../../host/protocol/runtime-endpoints.mjs'
import { createRelayServer } from '../../relay/server.mjs'

function waitForMessage(ws, predicate, timeoutMs = 5_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMsg)
      reject(new Error('Timed out waiting for WebSocket message'))
    }, timeoutMs)
    const onMsg = (raw) => {
      let msg
      try { msg = JSON.parse(raw) } catch { return }
      if (predicate(msg)) {
        clearTimeout(timer)
        ws.off('message', onMsg)
        resolve(msg)
      }
    }
    ws.on('message', onMsg)
  })
}

async function waitForCondition(fn, timeoutMs = 5_000, intervalMs = 50) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  throw new Error('Timed out waiting for condition')
}

function collectFilesRecursive(dir) {
  if (!existsSync(dir)) return []
  const out = []
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, ent.name)
    if (ent.isDirectory()) out.push(...collectFilesRecursive(full))
    else if (ent.isFile()) out.push(full)
  }
  return out
}

async function startFixtureGateway({ runtimeDir, secret, relayUrl, inboundLog = [] }) {
  const gw = createGateway({
    runtimeDir,
    disableLanAutoStart: true,
    enableRelayAutoStart: true,
    hyperAgent: {
      async submitInput(env) {
        const text = env.content?.[0]?.text || ''
        inboundLog.push({ id: env.id, text, clientMsgId: env.clientMsgId || '' })
        return { messageId: `mf-${inboundLog.length}`, text: `ack:${text}` }
      },
    },
  })
  await gw.registerChannel(createWebClientAdapter({ id: 'web' }))
  const started = await gw.startServer({ host: '127.0.0.1', port: 0, runtimeDir, secret, relayUrl })
  return { gw, started }
}

async function pairDeviceOverRelay(gwUrl, ownerSecret, relayWsUrl, name) {
  const ticket = await (await fetch(`${gwUrl}/gateway/devices/pair-ticket`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ownerSecret}`, 'content-type': 'application/json' },
    body: JSON.stringify({}),
  })).json()
  const parsed = decodePairingToken(ticket.pairToken)
  const kp = await generateX25519KeyPair()
  const pairKeys = await derivePairKeys({
    myPrivJwk: kp.privateKeyJwk,
    peerPubB64: parsed.brainPub,
    pairKeyB64: parsed.key,
  })
  const pairWs = await connectWebSocket(`${relayWsUrl}?role=pair`)
  const streamId = `pair-${Math.random().toString(36).slice(2, 8)}`
  const resP = waitForMessage(pairWs, (m) => m.kind === 'pair_res' || m.kind === 'pair_error')
  const reqFrame = await sealFrame(
    pairKeys.pairEncKey,
    { brainId: parsed.brainId, deviceId: '', kind: 'pair_req', streamId, seq: 0 },
    { pairCode: parsed.code, name, platform: 'android' },
  )
  pairWs.sendJson({
    v: 1,
    kind: 'pair_req',
    brainId: parsed.brainId,
    streamId,
    devicePub: kp.publicKeyB64,
    iv: reqFrame.iv,
    ct: reqFrame.ct,
  })
  const resMsg = await resP
  pairWs.close(1000, 'paired')
  assert.equal(resMsg.kind, 'pair_res')
  const plain = await openFrame(pairKeys.pairEncKey, resMsg)
  const sessionKey = await deriveSessionKey({
    myPrivJwk: kp.privateKeyJwk,
    peerPubB64: parsed.brainPub,
    brainId: plain.brainId.toLowerCase(),
    deviceId: plain.deviceId,
  })
  return {
    brainId: plain.brainId.toLowerCase(),
    deviceId: plain.deviceId,
    deviceToken: plain.deviceToken,
    relayAuthToken: pairKeys.relayAuthToken,
    pairKey: parsed.key,
    sessionKey,
  }
}

test('B1: Relay crash/restart preserves encrypted offline inbox, deduplicates clientMsgId, and leaks zero plaintext on disk', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'whale-metrology-b1-'))
  const relayDir = join(tmp, 'relay')
  const runtimeDir = join(tmp, 'runtime')
  const ownerSecret = 'metrology-b1-owner'
  const inboundLog = []

  let relaySrv = createRelayServer({ dataDir: relayDir })
  let relay = await relaySrv.start({ host: '127.0.0.1', port: 0 })
  let gw1 = await startFixtureGateway({ runtimeDir, secret: ownerSecret, relayUrl: relay.url, inboundLog })
  let gw2 = null
  let relay2 = null
  let devWs = null

  t.after(async () => {
    devWs?.close(1000, 'cleanup')
    await gw2?.started?.close?.().catch(() => {})
    await gw1?.started?.close?.().catch(() => {})
    await relay2?.close?.().catch(() => {})
    await relay?.close?.().catch(() => {})
    rmSync(tmp, { recursive: true, force: true })
  })

  await waitForCondition(async () => (await (await fetch(`${gw1.started.url}/gateway/devices`, {
    headers: { authorization: `Bearer ${ownerSecret}` },
  })).json()).relayConnected === true)

  const dev = await pairDeviceOverRelay(gw1.started.url, ownerSecret, relay.wsUrl, 'Metrology Phone')
  devWs = await connectWebSocket(`${relay.wsUrl}?role=device&brainId=${dev.brainId}&deviceId=${dev.deviceId}`)
  const readyP = waitForMessage(devWs, (m) => m.kind === 'relay_ready')
  devWs.sendJson({ kind: 'hello_device', brainId: dev.brainId, deviceId: dev.deviceId, relayAuthToken: dev.relayAuthToken })
  await readyP

  // Take Brain offline
  const offP = waitForMessage(devWs, (m) => m.kind === 'brain_presence' && m.brainOnline === false)
  await gw1.started.close()
  gw1 = null
  await offP

  const secretText1 = 'ULTRA_SECRET_OFFLINE_MESSAGE_ALPHA_9876'
  const secretText2 = 'ULTRA_SECRET_OFFLINE_MESSAGE_BETA_5432'
  const pushInbox = async (clientMsgId, text) => {
    const qP = waitForMessage(devWs, (m) => m.kind === 'inbox_queued' && m.clientMsgId === clientMsgId)
    devWs.sendJson(await sealFrame(
      dev.sessionKey,
      { brainId: dev.brainId, deviceId: dev.deviceId, kind: 'inbox_push', streamId: `in-${clientMsgId}`, seq: 0, clientMsgId },
      {
        method: 'POST',
        path: '/gateway/inbound',
        headers: { authorization: `Bearer ${dev.deviceToken}`, 'content-type': 'application/json' },
        bodyBase64: Buffer.from(JSON.stringify({ channelId: 'mobile', senderId: 'owner', clientMsgId, text })).toString('base64'),
      },
    ))
    return qP
  }

  await pushInbox('dedupe-id-1', secretText1)
  await pushInbox('dedupe-id-1', secretText1) // duplicate must dedupe
  await pushInbox('unique-id-2', secretText2)

  // Crash/restart Relay on exact same dataDir
  devWs.close(1000, 'relay-restart')
  devWs = null
  await relay.close()
  relay = null

  // Assert zero plaintext / pairKey / deviceToken anywhere in relayDir
  const files = collectFilesRecursive(relayDir)
  assert.ok(files.length >= 2, 'Expected persisted brains.json and inbox JSON on disk')
  for (const f of files) {
    const content = readFileSync(f, 'utf8')
    assert.equal(content.includes(secretText1), false, `Plaintext message 1 leaked in ${f}`)
    assert.equal(content.includes(secretText2), false, `Plaintext message 2 leaked in ${f}`)
    assert.equal(content.includes(dev.pairKey), false, `pairKey leaked in ${f}`)
    assert.equal(content.includes(dev.deviceToken), false, `deviceToken leaked in ${f}`)
  }

  const relaySrv2 = createRelayServer({ dataDir: relayDir })
  relay2 = await relaySrv2.start({ host: '127.0.0.1', port: 0 })
  assert.equal(relaySrv2.store.listInbox(dev.brainId).length, 2, 'Expected 2 deduplicated inbox items after Relay restart')

  gw2 = await startFixtureGateway({ runtimeDir, secret: ownerSecret, relayUrl: relay2.url, inboundLog })
  await waitForCondition(() => inboundLog.length >= 2)
  // Give a short window to catch accidental duplicate flush
  await new Promise((r) => setTimeout(r, 250))
  assert.deepEqual(
    inboundLog.map((m) => m.text),
    [secretText1, secretText2],
    'Expected exact ordered delivery of both deduplicated offline messages',
  )
  assert.equal(relaySrv2.store.listInbox(dev.brainId).length, 0, 'Expected inbox drained to 0 after flush')
})

test('B2: Corrupt/truncated state files boot safely without crash and fail closed', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'whale-metrology-b2-'))
  const runtimeDir = join(tmp, 'runtime')
  const relayDir = join(tmp, 'relay')
  const inboxDir = join(relayDir, 'inbox')
  mkdirSync(runtimeDir, { recursive: true })
  mkdirSync(inboxDir, { recursive: true })
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const fakeBrainId = '11111111-1111-4111-8111-111111111111'
  const fakeDeviceId = '22222222-2222-4222-8222-222222222222'
  writeFileSync(join(runtimeDir, 'devices.json'), '{truncated json!!!')
  writeFileSync(join(relayDir, 'brains.json'), '{"v":1,"brains":BROKEN')
  writeFileSync(join(inboxDir, `${fakeBrainId}.json`), '[not valid')

  const reg = createDeviceRegistry({ runtimeDir })
  assert.deepEqual(reg.listDevices(), [])
  assert.equal(reg.verifyBearerHeader('Bearer wgd_old_token_from_corrupt_file', 'owner').ok, false)
  assert.equal(reg.verifyBearerHeader('Bearer wrong', 'owner').ok, false)

  const relaySrv = createRelayServer({ dataDir: relayDir })
  const relay = await relaySrv.start({ host: '127.0.0.1', port: 0 })
  t.after(() => relay.close().catch(() => {}))

  assert.equal(relaySrv.store.listInbox(fakeBrainId).length, 0)
  const devWs = await connectWebSocket(`${relay.wsUrl}?role=device&brainId=${fakeBrainId}&deviceId=${fakeDeviceId}`)
  t.after(() => devWs.close(1000, 'cleanup'))
  const errP = waitForMessage(devWs, (m) => m.kind === 'auth_error')
  const closeP = new Promise((resolve) => devWs.once('close', (code) => resolve(code)))
  devWs.sendJson({ kind: 'hello_device', brainId: fakeBrainId, deviceId: fakeDeviceId, relayAuthToken: 'stale-token' })
  await errP
  const closeCode = await closeP
  assert.ok(closeCode >= 4000, `Expected fail-closed WS close code >= 4000, got ${closeCode}`)
})

test('B3: Per-caller pairing rate limit preserves owner ticket; malformed Relay frames never kill healthy RPC', async (t) => {
  const reg = createDeviceRegistry({ nowFn: () => 1_700_000_000_000 })
  const ticket = reg.issuePairingTicket({ ttlMs: 120_000 })

  // Attacker IP burns 5 attempts -> 6th attempt gets 429 PAIR_RATE_LIMITED
  for (let i = 0; i < 5; i += 1) {
    assert.throws(
      () => reg.redeemPairingTicket({ pairCode: 'AAAA-BBBB', callerKey: '198.51.100.7' }),
      (err) => err?.statusCode === 403 && err?.code === 'PAIR_CODE_INVALID',
    )
  }
  assert.throws(
    () => reg.redeemPairingTicket({ pairCode: ticket.pairCode, callerKey: '198.51.100.7' }),
    (err) => err?.statusCode === 429 && err?.code === 'PAIR_RATE_LIMITED',
  )

  // Owner from another IP MUST still redeem the exact same valid ticket on first try!
  const redeemed = reg.redeemPairingTicket({ pairCode: ticket.pairCode, name: 'Owner Phone', callerKey: '192.168.1.42' })
  assert.ok(redeemed.deviceToken.startsWith('wgd_'))

  // Malformed & tampered frames sent to live Relay must not kill service for healthy device.
  const tmp = mkdtempSync(join(tmpdir(), 'whale-metrology-b3-'))
  const relay = await createRelayServer({ dataDir: join(tmp, 'relay') }).start({ host: '127.0.0.1', port: 0 })
  const ownerSecret = 'metrology-b3-owner'
  const gw = await startFixtureGateway({ runtimeDir: join(tmp, 'runtime'), secret: ownerSecret, relayUrl: relay.url })
  let devWs = null
  let badWs = null

  t.after(async () => {
    badWs?.close(1000, 'cleanup')
    devWs?.close(1000, 'cleanup')
    await gw.started.close().catch(() => {})
    await relay.close().catch(() => {})
    rmSync(tmp, { recursive: true, force: true })
  })

  await waitForCondition(async () => (await (await fetch(`${gw.started.url}/gateway/devices`, {
    headers: { authorization: `Bearer ${ownerSecret}` },
  })).json()).relayConnected === true)

  const dev = await pairDeviceOverRelay(gw.started.url, ownerSecret, relay.wsUrl, 'Healthy Phone')
  devWs = await connectWebSocket(`${relay.wsUrl}?role=device&brainId=${dev.brainId}&deviceId=${dev.deviceId}`)
  const readyP = waitForMessage(devWs, (m) => m.kind === 'relay_ready')
  devWs.sendJson({ kind: 'hello_device', brainId: dev.brainId, deviceId: dev.deviceId, relayAuthToken: dev.relayAuthToken })
  await readyP

  // Flood malformed JSON / missing fields / tampered AAD frames
  badWs = await connectWebSocket(`${relay.wsUrl}?role=pair`)
  badWs.sendText('{not-json')
  badWs.sendJson({ kind: 'pair_req' })
  badWs.sendJson({ v: 1, kind: 'rpc_req', brainId: dev.brainId, streamId: 'x', iv: 'AA', ct: 'BB' })
  devWs.sendText('not json at all')
  devWs.sendJson({ v: 1, kind: 'rpc_req', brainId: dev.brainId, deviceId: dev.deviceId, streamId: 'bad-aad', seq: 99, iv: 'AAAAAAAAAAAAAAAA', ct: 'BBBB' })

  await new Promise((r) => setTimeout(r, 150))

  // Healthy encrypted RPC still succeeds immediately
  const resP = waitForMessage(devWs, (m) => m.kind === 'rpc_res' && m.streamId === 'healthy-rpc')
  devWs.sendJson(await sealFrame(
    dev.sessionKey,
    { brainId: dev.brainId, deviceId: dev.deviceId, kind: 'rpc_req', streamId: 'healthy-rpc', seq: 0 },
    { method: 'GET', path: '/gateway/health', headers: { authorization: `Bearer ${dev.deviceToken}` } },
  ))
  const rpcRes = await openFrame(dev.sessionKey, await resP)
  assert.equal(rpcRes.status, 200)
})

test('B4: Idempotency cache isolates same clientMsgId across devices and returns 409 on payload conflict', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'whale-metrology-b4-'))
  const runtimeDir = join(tmp, 'runtime')
  const ownerSecret = 'metrology-b4-owner'
  const inboundLog = []

  const gw = await startFixtureGateway({ runtimeDir, secret: ownerSecret, relayUrl: '', inboundLog })
  t.after(async () => {
    await gw.started.close().catch(() => {})
    rmSync(tmp, { recursive: true, force: true })
  })

  const redeemOne = async (name) => {
    const ticket = await (await fetch(`${gw.started.url}/gateway/devices/pair-ticket`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ownerSecret}`, 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })).json()
    return (await fetch(`${gw.started.url}/gateway/devices/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pairCode: ticket.pairCode, name, platform: 'android' }),
    })).json()
  }

  const devA = await redeemOne('Phone A')
  const devB = await redeemOne('Phone B')
  assert.ok(devA.deviceToken && devB.deviceToken)

  const postInbound = async (token, clientMsgId, text) => {
    const res = await fetch(`${gw.started.url}/gateway/inbound`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ channelId: 'mobile', senderId: 'owner', clientMsgId, text }),
    })
    return { status: res.status, body: await res.json() }
  }

  // Exact same clientMsgId from two different devices MUST NOT collide!
  const sharedKey = 'shared-client-msg-001'
  const rA = await postInbound(devA.deviceToken, sharedKey, 'from-device-A')
  const rB = await postInbound(devB.deviceToken, sharedKey, 'from-device-B')
  assert.equal(rA.status, 200)
  assert.equal(rB.status, 200)
  assert.equal(Boolean(rA.body.deduplicated), false)
  assert.equal(Boolean(rB.body.deduplicated), false, 'Different devices with same clientMsgId must not collide')
  assert.deepEqual(inboundLog.map((m) => m.text), ['from-device-A', 'from-device-B'])

  // Same device reusing clientMsgId with identical payload deduplicates cleanly
  const rAdup = await postInbound(devA.deviceToken, sharedKey, 'from-device-A')
  assert.equal(rAdup.status, 200)
  assert.equal(rAdup.body.deduplicated, true)
  assert.equal(inboundLog.length, 2)

  // Same device reusing clientMsgId with different payload -> 409 IDEMPOTENCY_CONFLICT
  const rAconflict = await postInbound(devA.deviceToken, sharedKey, 'TAMPERED_DIFFERENT_TEXT')
  assert.equal(rAconflict.status, 409)
  assert.equal(rAconflict.body.code, 'IDEMPOTENCY_CONFLICT')
  assert.equal(inboundLog.length, 2)
})

test('B5: Tunnel Bearer auth, ownerOnly internal routes, status hostUrl omission, and hello_brain offline revocation pruning', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'whale-metrology-b5-'))
  const relayDir = join(tmp, 'relay')
  const runtimeDir = join(tmp, 'runtime')
  const ownerSecret = 'metrology-b5-owner'
  const inboundLog = []

  const relaySrv = createRelayServer({ dataDir: relayDir })
  const relay = await relaySrv.start({ host: '127.0.0.1', port: 0 })
  let gw = await startFixtureGateway({ runtimeDir, secret: ownerSecret, relayUrl: relay.url, inboundLog })
  let devWs = null

  t.after(async () => {
    devWs?.close(1000, 'cleanup')
    await gw?.started?.close?.().catch(() => {})
    await relay?.close?.().catch(() => {})
    rmSync(tmp, { recursive: true, force: true })
  })

  // Write a fake host endpoint so GET /gateway/status has a hostUrl for owner callers.
  writeEndpoint(runtimeDir, 'host', { url: 'http://127.0.0.1:49999' })

  await waitForCondition(async () => (await (await fetch(`${gw.started.url}/gateway/devices`, {
    headers: { authorization: `Bearer ${ownerSecret}` },
  })).json()).relayConnected === true)

  const devA = await pairDeviceOverRelay(gw.started.url, ownerSecret, relay.wsUrl, 'Phone A')
  const devB = await pairDeviceOverRelay(gw.started.url, ownerSecret, relay.wsUrl, 'Phone B')

  // Owner sees hostUrl; device does NOT.
  const ownerStatus = await (await fetch(`${gw.started.url}/gateway/status`, {
    headers: { authorization: `Bearer ${ownerSecret}` },
  })).json()
  assert.equal(ownerStatus.hostUrl, 'http://127.0.0.1:49999')

  const devStatus = await (await fetch(`${gw.started.url}/gateway/status`, {
    headers: { authorization: `Bearer ${devA.deviceToken}` },
  })).json()
  assert.equal('hostUrl' in devStatus, false)

  // Device calling host-internal write routes MUST get 403 OWNER_ONLY.
  const ownerOnlyPaths = [
    '/gateway/approval/present',
    '/gateway/outbound',
    '/gateway/observe',
    '/gateway/cron',
    '/gateway/events',
    '/gateway/tasks/progress',
    '/gateway/pause',
    '/gateway/card-state',
    '/gateway/presence',
    '/gateway/body/register',
    '/gateway/body/cue',
  ]
  for (const path of ownerOnlyPaths) {
    const res = await fetch(`${gw.started.url}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${devA.deviceToken}`, 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(res.status, 403, `Expected 403 OWNER_ONLY on ${path}`)
    const body = await res.json()
    assert.equal(body.code, 'OWNER_ONLY', `Expected code OWNER_ONLY on ${path}`)
  }

  // Tunnel rejects missing Bearer and mismatched device Bearer (devB token sent on devA frame) with 403.
  devWs = await connectWebSocket(`${relay.wsUrl}?role=device&brainId=${devA.brainId}&deviceId=${devA.deviceId}`)
  const readyP = waitForMessage(devWs, (m) => m.kind === 'relay_ready')
  devWs.sendJson({ kind: 'hello_device', brainId: devA.brainId, deviceId: devA.deviceId, relayAuthToken: devA.relayAuthToken })
  await readyP

  for (const [streamId, headers] of [
    ['missing-bearer', {}],
    ['wrong-device-bearer', { authorization: `Bearer ${devB.deviceToken}` }],
  ]) {
    const resP = waitForMessage(devWs, (m) => m.kind === 'rpc_res' && m.streamId === streamId)
    devWs.sendJson(await sealFrame(
      devA.sessionKey,
      { brainId: devA.brainId, deviceId: devA.deviceId, kind: 'rpc_req', streamId, seq: 0 },
      { method: 'GET', path: '/gateway/state', headers },
    ))
    const opened = await openFrame(devA.sessionKey, await resP)
    assert.equal(opened.status, 403, `Expected tunnel 403 for ${streamId}`)
  }

  // Revoke devA offline (simulate Brain stopping, devices.json mutated, Brain restarting with hello_brain).
  const offP = waitForMessage(devWs, (m) => m.kind === 'brain_presence' && m.brainOnline === false)
  await gw.started.close()
  gw = null
  await offP

  const devicesPath = join(runtimeDir, 'devices.json')
  const persisted = JSON.parse(readFileSync(devicesPath, 'utf8'))
  const rec = persisted.devices.find((d) => d.deviceId === devA.deviceId)
  rec.revokedAt = new Date().toISOString()
  writeFileSync(devicesPath, JSON.stringify(persisted, null, 2))

  const revokedMsgP = waitForMessage(devWs, (m) => m.kind === 'auth_error' && m.code === 'DEVICE_REVOKED')
  const closeP = new Promise((resolve) => devWs.once('close', (code) => resolve(code)))
  gw = await startFixtureGateway({ runtimeDir, secret: ownerSecret, relayUrl: relay.url, inboundLog })
  const revokedMsg = await revokedMsgP
  assert.equal(revokedMsg.code, 'DEVICE_REVOKED')
  const closeCode = await closeP
  assert.equal(closeCode, 4403)
})
