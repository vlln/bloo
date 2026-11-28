import test from 'node:test'
import assert from 'node:assert/strict'
import { createDebugEventBus, isDebugMutationAllowed, isLoopbackAddress } from '../../host/lib/debug-bus.mjs'
import { staleDshAuthCookieHeaders } from '../../host/lib/debug-http.mjs'

test('DebugEventBus maintains bounded ring buffer, monotonic seq, live subscribers, and clear()', () => {
  const bus = createDebugEventBus({ maxEvents: 25 })
  const seen = []
  const unsub = bus.subscribe((ev) => seen.push(ev.seq))

  for (let i = 0; i < 30; i += 1) {
    bus.push({ source: 'host', domain: 'head', event: 'tick', summary: `tick ${i}` })
  }
  assert.equal(bus.size, 25)
  assert.equal(seen.length, 30)
  const snap = bus.snapshot()
  assert.equal(snap[0].seq, 6)
  assert.equal(snap[snap.length - 1].seq, 30)

  unsub()
  bus.push({ source: 'gateway', domain: 'pet', event: 'cue', summary: 'happy' })
  assert.equal(seen.length, 30)

  bus.clear()
  assert.equal(bus.size, 0)
  assert.deepEqual(bus.snapshot(), [])
})

test('Debug auth enforces loopback-only + explicit x-whale-debug or x-whale-secret header', () => {
  assert.equal(isLoopbackAddress('127.0.0.1'), true)
  assert.equal(isLoopbackAddress('::1'), true)
  assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true)
  assert.equal(isLoopbackAddress('10.0.0.5'), false)

  assert.equal(isDebugMutationAllowed({ socket: { remoteAddress: '127.0.0.1' }, headers: {} }, 'sec'), false)
  assert.equal(isDebugMutationAllowed({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-whale-debug': '1' } }, 'sec'), true)
  assert.equal(isDebugMutationAllowed({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-whale-secret': 'sec' } }, 'sec'), true)
  assert.equal(isDebugMutationAllowed({ socket: { remoteAddress: '192.168.1.9' }, headers: { 'x-whale-debug': '1' } }, 'sec'), false)
})

test('staleDshAuthCookieHeaders keeps newest cookie for current host and expires stale dsh-auth-* cookies', () => {
  const mk = (authority, issuedAt) => `v1.${Buffer.from(JSON.stringify({ authority, issuedAt })).toString('base64url')}.sig`
  const header = [
    `other=1`,
    `dsh-auth-old1=${mk('127.0.0.1:54380', 1000)}`,
    `dsh-auth-otherport=${mk('127.0.0.1:61234', 3000)}`,
    `dsh-auth-current=${mk('127.0.0.1:54380', 2000)}`,
  ].join('; ')
  const expired = staleDshAuthCookieHeaders(header, '127.0.0.1:54380')
  assert.equal(expired.length, 2)
  assert.ok(expired.some((c) => c.startsWith('dsh-auth-old1=; Max-Age=0;')))
  assert.ok(expired.some((c) => c.startsWith('dsh-auth-otherport=; Max-Age=0;')))
  assert.ok(!expired.some((c) => c.startsWith('dsh-auth-current=')))
  assert.ok(!expired.some((c) => c.startsWith('other=')))
  assert.deepEqual(staleDshAuthCookieHeaders(`dsh-auth-only=${mk('127.0.0.1:54380', 1000)}`, '127.0.0.1:54380'), [])
})
