import test from 'node:test'
import assert from 'node:assert/strict'
import { createGateway } from '../../host/gateway/index.mjs'
import { registerDesktopChannels } from '../../host/gateway/adapters/client-desktop.mjs'

test('desktop registration is offline; streams track multiple clients and legacy polls expire', async (t) => {
  let clock = Date.now()
  const gateway = createGateway({ nowFn: () => new Date(clock) })
  await registerDesktopChannels(gateway)
  gateway.registerBodySurface({ surfaceId: 'desktop:pet:rive' })
  const status = async (id) => (await gateway.getWorkModeState()).runtime.surfaces.find((surface) => surface.id === id)?.status
  assert.equal(await status('desktop:pet'), 'offline')
  assert.equal(await status('desktop:panel'), 'offline')
  assert.equal(await status('desktop:pet:rive'), 'offline')
  const server = await gateway.startServer({ port: 0, host: '127.0.0.1', secret: 'test-only' })
  t.after(() => server.close())
  const controllers = [new AbortController(), new AbortController()]
  t.after(() => controllers.forEach((controller) => controller.abort()))
  const streams = await Promise.all(controllers.map((controller) => fetch(`${server.url}/gateway/stream?channelId=desktop:panel`, { signal: controller.signal })))
  assert.ok(streams.every((stream) => stream.status === 200))
  assert.equal(await status('desktop:panel'), 'online')
  controllers[0].abort()
  await streams[0].body.cancel().catch(() => {})
  assert.equal(await status('desktop:panel'), 'online')
  controllers[1].abort()
  await streams[1].body.cancel().catch(() => {})
  for (let i = 0; i < 100 && await status('desktop:panel') !== 'offline'; i++) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(await status('desktop:panel'), 'offline')
  // Unknown desktop surfaces are no longer rejected with 400: the stream itself
  // counts as implicit registration (capability reporting is advisory).
  {
    const unknownAbort = new AbortController()
    t.after(() => unknownAbort.abort())
    const unknownStream = await fetch(`${server.url}/gateway/stream?channelId=desktop:unknown`, { signal: unknownAbort.signal })
    assert.equal(unknownStream.status, 200)
    assert.equal(await status('desktop:unknown'), 'online')
    unknownAbort.abort()
    await unknownStream.body.cancel().catch(() => {})
    assert.ok((await gateway.getBodyCapabilities()).some((surface) => surface.surfaceId === 'desktop:unknown'))
  }
  assert.equal((await fetch(`${server.url}/whale/presence`)).status, 403)
  assert.equal(await status('desktop:pet'), 'offline')
  await fetch(`${server.url}/whale/presence`, { headers: { 'x-whale-secret': 'test-only' } })
  assert.equal(await status('desktop:pet'), 'online')
  assert.equal(await status('desktop:panel'), 'offline')
  clock += 30_001
  assert.equal(await status('desktop:pet'), 'offline')
})
