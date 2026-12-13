import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'
import { DESKTOP_PET_BODY_CAPABILITIES } from '../host/gateway/adapters/client-desktop.mjs'

let vite, petText, petEngine
before(async () => {
  vite = await createServer({ server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' })
  petText = await vite.ssrLoadModule('/src/components/pet/pet-text.ts')
  petEngine = await vite.ssrLoadModule('/src/components/pet/engine/pet.js')
})
after(async () => { await vite?.close() })

test('registered pet cues stay in lockstep with host default body capabilities', () => {
  const pet = petText.PET_SUPPORTED_CUES.map(({ name, category, channel }) => `${name}:${category}:${channel}`).sort()
  const host = DESKTOP_PET_BODY_CAPABILITIES.supportedCues
    .map(({ name, category, channel }) => `${name}:${category}:${channel}`)
    .sort()
  assert.deepEqual(pet, host)
})

test('3D Pet engine queues body cues and layers head, gaze, expression and energy orthogonally', () => {
  const pet = new petEngine.Pet()
  pet.request('wave', 1.0, 1)
  pet.request('expression', 1.0, 2, { preset: 'happy', weight: 0.8, duration_ms: 4000 })
  pet.request('look_at', 1.0, 3, { target: 'right', duration_ms: 3000 })
  pet.request('nod', 1.0, 4)
  pet.request('set_energy', 1.0, 5, { value: 0.75, duration_ms: 4000 })

  assert.equal(pet.mode, 'wave')
  assert.deepEqual(pet.gestures.layers.sort(), ['expression', 'look_at', 'nod', 'set_energy'])

  const pose = pet.tick(1.5, 0, 0)
  assert.ok(pose.expression.happy > 0.5)
  assert.ok(pose.gazeX > 0.3)
})

test('3D Pet engine drives walk_to and point_at when display lane is available', () => {
  const pet = new petEngine.Pet()
  pet.lane = {
    left: 0,
    right: 1200,
    top: 0,
    bottom: 800,
    x: 200,
    y: 400,
    scale: 2,
    width: 1452,
    height: 1136,
    foot_x: 126,
    foot_y: 317,
  }
  pet.request('walk_to', 1.0, 1, { x: 0.8, y: 0.5 })
  assert.equal(pet.mode, 'walk_to')
  assert.ok(pet.walk)

  pet.stopWalking(1.2)
  assert.equal(pet.mode, 'idle')

  pet.request('point_at', 2.0, 2, { x: 1840, y: 920, space: 'screen_px', duration_ms: 3000 })
  assert.equal(pet.mode, 'point_at')
})
