import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createGateway } from 'whale-girl-bot/gateway'
import { createWebClientAdapter } from 'whale-girl-bot/gateway/adapters/client-web'
import {
  computeKeyFingerprint,
  decodePairingToken,
  derivePairKeys,
  deriveSessionKey,
  generateX25519KeyPair,
  openFrame,
  sealFrame,
} from '../../host/protocol/relay-crypto.mjs'
import { computeKeyFingerprintSync } from '../../host/protocol/device-registry.mjs'
import { connectWebSocket } from '../../host/protocol/ws-codec.mjs'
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

async function startFixtureGateway({ runtimeDir, secret, relayUrl, inboundLog = [] }) {
  const gw = createGateway({
    runtimeDir,
    disableLanAutoStart: true,
    enableRelayAutoStart: true,
    hyperAgent: {
      async submitInput(env) {
        inboundLog.push({ id: env.id, text: env.content?.[0]?.text || '' })
        return { messageId: `uref-${inboundLog.length}`, text: `echo:${env.content?.[0]?.text || ''}` }
      },
    },
  })
  await gw.registerChannel(createWebClientAdapter({ id: 'web' }))
  const started = await gw.startServer({
    host: '127.0.0.1',
    port: 0,
    runtimeDir,
    secret,
    relayUrl,
  })
  return { gw, started }
}

test('Relay E2EE: pairing, tampered AAD/ct rejection, RPC/SSE/ownerOnly, offline inbox flush, and 4403 revocation', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'whale-relay-e2ee-'))
  const relayDir = join(tmp, 'relay')
  const runtimeDir = join(tmp, 'runtime')
  const ownerSecret = 'owner-secret-relay-test'
  const inboundLog = []

  const relaySrv = createRelayServer({ dataDir: relayDir })
  const relay = await relaySrv.start({ host: '127.0.0.1', port: 0 })
  let gw1 = await startFixtureGateway({ runtimeDir, secret: ownerSecret, relayUrl: relay.url, inboundLog })
  let gw2 = null
  const socketsToClose = []

  t.after(async () => {
    for (const s of socketsToClose) s.close(1000, 'cleanup')
    await gw2?.started?.close?.().catch(() => {})
    await gw1?.started?.close?.().catch(() => {})
    await relay.close().catch(() => {})
    rmSync(tmp, { recursive: true, force: true })
  })

  // Wait until Brain connects to Relay.
  await waitForCondition(async () => {
    const res = await fetch(`${gw1.started.url}/gateway/devices`, {
      headers: { authorization: `Bearer ${ownerSecret}` },
    })
    const body = await res.json()
    return body.relayConnected === true
  })

  // 1. Issue pairing ticket and perform full X25519 + HKDF E2EE pairing over Relay.
  const ticketRes = await fetch(`${gw1.started.url}/gateway/devices/pair-ticket`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${ownerSecret}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ relayUrl: relay.url }),
  })
  assert.equal(ticketRes.status, 200)
  const ticket = await ticketRes.json()
  assert.ok(ticket.pairToken.startsWith('bloo1_'))
  const parsedToken = decodePairingToken(ticket.pairToken)
  assert.ok(parsedToken)
  assert.equal(parsedToken.brainId, ticket.brainId.toLowerCase())
  const FP_RE = /^[0-9A-F]{4}( [0-9A-F]{4}){3}$/
  assert.match(ticket.brainFingerprint, FP_RE)
  assert.equal(ticket.brainFingerprint, await computeKeyFingerprint(ticket.brainPub))
  assert.equal(ticket.brainFingerprint, computeKeyFingerprintSync(ticket.brainPub))
  assert.equal(await computeKeyFingerprint(''), '')
  assert.equal(await computeKeyFingerprint('not-a-valid-key'), '')
  assert.equal(computeKeyFingerprintSync(''), '')
  assert.equal(computeKeyFingerprintSync('not-a-valid-key'), '')

  const deviceKp = await generateX25519KeyPair()
  const { pairEncKey, relayAuthToken } = await derivePairKeys({
    myPrivJwk: deviceKp.privateKeyJwk,
    peerPubB64: parsedToken.brainPub,
    pairKeyB64: parsedToken.key,
  })
  const pairWs = await connectWebSocket(`${relay.wsUrl}?role=pair`)
  socketsToClose.push(pairWs)
  const pairResPromise = waitForMessage(pairWs, (m) => m.kind === 'pair_res' || m.kind === 'pair_error')
  const pairStreamId = 'pair-1'
  const pairReqFrame = await sealFrame(
    pairEncKey,
    { brainId: parsedToken.brainId, deviceId: '', kind: 'pair_req', streamId: pairStreamId, seq: 0 },
    { pairCode: parsedToken.code, name: 'Test Pixel', platform: 'android' },
  )
  pairWs.sendJson({
    v: 1,
    kind: 'pair_req',
    brainId: parsedToken.brainId,
    streamId: pairStreamId,
    devicePub: deviceKp.publicKeyB64,
    iv: pairReqFrame.iv,
    ct: pairReqFrame.ct,
  })
  const pairResMsg = await pairResPromise
  assert.equal(pairResMsg.kind, 'pair_res')
  const paired = await openFrame(pairEncKey, pairResMsg)
  assert.equal(paired.ok, true)
  assert.ok(paired.deviceToken.startsWith('wgd_'))
  const deviceId = paired.deviceId
  const brainId = paired.brainId.toLowerCase()
  const devListRes = await fetch(`${gw1.started.url}/gateway/devices`, {
    headers: { authorization: `Bearer ${ownerSecret}` },
  })
  const devListBody = await devListRes.json()
  assert.equal(devListBody.brainFingerprint, ticket.brainFingerprint)
  const devEntry = devListBody.devices.find((d) => d.deviceId === deviceId)
  assert.ok(devEntry)
  assert.match(devEntry.fingerprint, FP_RE)
  assert.equal(devEntry.fingerprint, await computeKeyFingerprint(deviceKp.publicKeyB64))
  assert.equal(devEntry.fingerprint, computeKeyFingerprintSync(deviceKp.publicKeyB64))

  // Relay store must never contain plaintext pairKey or deviceToken, only relayAuthHash.
  const brainsRaw = readFileSync(join(relayDir, 'brains.json'), 'utf8')
  assert.equal(brainsRaw.includes(parsedToken.key), false)
  assert.equal(brainsRaw.includes(paired.deviceToken), false)
  assert.ok(brainsRaw.includes(deviceId))

  const sessionKey = await deriveSessionKey({
    myPrivJwk: deviceKp.privateKeyJwk,
    peerPubB64: parsedToken.brainPub,
    brainId,
    deviceId,
  })

  // 2. Tamper check: modified ciphertext or modified AAD must fail AES-GCM decryption.
  const goodFrame = await sealFrame(
    sessionKey,
    { brainId, deviceId, kind: 'rpc_req', streamId: 'tamper-1', seq: 1 },
    { method: 'GET', path: '/gateway/health' },
  )
  await assert.rejects(() => openFrame(sessionKey, { ...goodFrame, seq: 2 }))
  await assert.rejects(() => openFrame(sessionKey, { ...goodFrame, kind: 'inbox_push' }))
  await assert.rejects(() => openFrame(sessionKey, { ...goodFrame, ct: `${goodFrame.ct.slice(0, -2)}AA` }))

  // 3. Connect authenticated device socket and verify E2EE RPC, SSE, and ownerOnly boundary.
  const devWs = await connectWebSocket(`${relay.wsUrl}?role=device&brainId=${brainId}&deviceId=${deviceId}`)
  socketsToClose.push(devWs)
  const readyPromise = waitForMessage(devWs, (m) => m.kind === 'relay_ready')
  devWs.sendJson({ kind: 'hello_device', brainId, deviceId, relayAuthToken })
  const readyMsg = await readyPromise
  assert.equal(readyMsg.ok, true)
  assert.equal(readyMsg.brainOnline, true)

  // Live E2EE SSE stream_open -> stream_event (ready event)
  const ssePromise = waitForMessage(devWs, (m) => m.kind === 'stream_event' && m.streamId === 'sse-1')
  devWs.sendJson(await sealFrame(
    sessionKey,
    { brainId, deviceId, kind: 'stream_open', streamId: 'sse-1', seq: 0 },
    { path: '/gateway/stream?after=0&channelId=mobile', headers: { authorization: `Bearer ${paired.deviceToken}` } },
  ))
  const sseFrame = await ssePromise
  const ssePlain = await openFrame(sessionKey, sseFrame)
  assert.match(ssePlain.rawBlock, /event:\s*ready/)

  // Live E2EE RPC POST /gateway/inbound
  const rpcInPromise = waitForMessage(devWs, (m) => m.kind === 'rpc_res' && m.streamId === 'rpc-in-1')
  devWs.sendJson(await sealFrame(
    sessionKey,
    { brainId, deviceId, kind: 'rpc_req', streamId: 'rpc-in-1', seq: 0 },
    {
      method: 'POST',
      path: '/gateway/inbound',
      headers: { authorization: `Bearer ${paired.deviceToken}`, 'content-type': 'application/json' },
      bodyBase64: Buffer.from(JSON.stringify({
        channelId: 'mobile',
        senderId: 'owner',
        clientMsgId: 'live-msg-1',
        text: 'hello over e2ee relay',
      })).toString('base64'),
    },
  ))
  const rpcInRes = await openFrame(sessionKey, await rpcInPromise)
  assert.equal(rpcInRes.status, 200)
  assert.equal(inboundLog.some((m) => m.text === 'hello over e2ee relay'), true)

  // Live E2EE RPC GET /gateway/channels must still enforce ownerOnly (403 OWNER_ONLY).
  const ownerOnlyPromise = waitForMessage(devWs, (m) => m.kind === 'rpc_res' && m.streamId === 'rpc-owner-1')
  devWs.sendJson(await sealFrame(
    sessionKey,
    { brainId, deviceId, kind: 'rpc_req', streamId: 'rpc-owner-1', seq: 0 },
    {
      method: 'GET',
      path: '/gateway/channels',
      headers: { authorization: `Bearer ${paired.deviceToken}` },
    },
  ))
  const ownerOnlyRes = await openFrame(sessionKey, await ownerOnlyPromise)
  assert.equal(ownerOnlyRes.status, 403)
  const ownerOnlyBody = JSON.parse(Buffer.from(ownerOnlyRes.bodyBase64, 'base64').toString('utf8'))
  assert.equal(ownerOnlyBody.code, 'OWNER_ONLY')

  // 4. Stop gateway -> push offline encrypted inbox -> restart gateway -> flush & ack.
  const offlinePromise = waitForMessage(devWs, (m) => m.kind === 'brain_presence' && m.brainOnline === false)
  await gw1.started.close()
  gw1 = null
  await offlinePromise

  const offlineMsgId = 'offline-msg-1'
  const queuedPromise = waitForMessage(devWs, (m) => m.kind === 'inbox_queued' && m.clientMsgId === offlineMsgId)
  devWs.sendJson(await sealFrame(
    sessionKey,
    { brainId, deviceId, kind: 'inbox_push', streamId: 'inbox-1', seq: 0, clientMsgId: offlineMsgId },
    {
      method: 'POST',
      path: '/gateway/inbound',
      headers: { authorization: `Bearer ${paired.deviceToken}`, 'content-type': 'application/json' },
      bodyBase64: Buffer.from(JSON.stringify({
        channelId: 'mobile',
        senderId: 'owner',
        clientMsgId: offlineMsgId,
        text: 'sent while laptop lid closed',
      })).toString('base64'),
    },
  ))
  const queuedMsg = await queuedPromise
  assert.equal(queuedMsg.clientMsgId, offlineMsgId)

  // Confirm ciphertext persisted on disk and plaintext absent.
  const inboxPath = join(relayDir, 'inbox', `${brainId}.json`)
  assert.equal(existsSync(inboxPath), true)
  assert.equal(readFileSync(inboxPath, 'utf8').includes('sent while laptop lid closed'), false)

  // Restart gateway on same runtimeDir -> auto-connects & flushes inbox (verifying inbox_push AAD fix!).
  const flushedPromise = waitForMessage(devWs, (m) => m.kind === 'inbox_flushed' && m.clientMsgId === offlineMsgId)
  gw2 = await startFixtureGateway({ runtimeDir, secret: ownerSecret, relayUrl: relay.url, inboundLog })
  const flushedMsg = await flushedPromise
  assert.equal(flushedMsg.clientMsgId, offlineMsgId)
  await waitForCondition(() => inboundLog.some((m) => m.text === 'sent while laptop lid closed'))
  assert.equal(relaySrv.store.listInbox(brainId).length, 0)

  // 5. Revoke device -> active socket immediately receives DEVICE_REVOKED & closes 4403; reconnect rejected.
  const revokedErrPromise = waitForMessage(devWs, (m) => m.kind === 'auth_error' && m.code === 'DEVICE_REVOKED')
  const revokedClosePromise = new Promise((resolve) => devWs.once('close', (code) => resolve(code)))
  const revokeRes = await fetch(`${gw2.started.url}/gateway/devices/revoke`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${ownerSecret}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ deviceId }),
  })
  assert.equal(revokeRes.status, 200)
  await revokedErrPromise
  assert.equal(await revokedClosePromise, 4403)

  const devWs2 = await connectWebSocket(`${relay.wsUrl}?role=device&brainId=${brainId}&deviceId=${deviceId}`)
  socketsToClose.push(devWs2)
  const rejectPromise = waitForMessage(devWs2, (m) => m.kind === 'auth_error' && m.code === 'DEVICE_REVOKED')
  const rejectClosePromise = new Promise((resolve) => devWs2.once('close', (code) => resolve(code)))
  devWs2.sendJson({ kind: 'hello_device', brainId, deviceId, relayAuthToken })
  await rejectPromise
  assert.equal(await rejectClosePromise, 4403)
})
