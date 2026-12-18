import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { Box3, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createServer } from 'vite'
import { DESKTOP_PET_BODY_CAPABILITIES as HOST_CAPS } from '../host/gateway/adapters/client-desktop.mjs'
import { DESKTOP_PET_BODY_CAPABILITIES as SHARED_CAPS } from '../host/protocol/body-surface.mjs'

let vite, petEngine
before(async () => {
  vite = await createServer({ server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' })
  petEngine = await vite.ssrLoadModule('/src/components/pet/engine/pet.js')
})
after(async () => { await vite?.close() })

test('host and app share the exact same single BodySurface capabilities object', () => {
  assert.strictEqual(HOST_CAPS, SHARED_CAPS)
  assert.equal(SHARED_CAPS.supportedCues.length, 14)
  assert.equal(SHARED_CAPS.supportedCues.find(cue => cue.name === 'listen_prone')?.channel, 'body')
  assert.equal(SHARED_CAPS.supportedCues.find(cue => cue.name === 'tail_sway')?.channel, 'tail')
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

test('expressions mix with the action mouth before drawing, including partial and replaced presets', () => {
  const pet = new petEngine.Pet()
  pet.request('surprise', 0, 1)
  const surprise = pet.tick(0, 0, 0)
  assert.equal(surprise.mouth, 1)
  assert.equal(surprise.mouthRound, 1)
  assert.equal(surprise.mouthCurious, 0)

  pet.request('expression', 0, 2, { preset: 'happy', weight: 0.75 })
  const mixed = pet.tick(0.4, 0, 0)
  assert.equal(mixed.mouth, 1)
  assert.equal(mixed.mouthRound, 0.25)
  pet.request('expression', 0.4, 3, { preset: 'curious', weight: 0.5 })
  assert.equal(pet.tick(0.4, 0, 0).mouthRound, mixed.mouthRound)
  const curious = pet.tick(0.8, 0, 0)
  assert.equal(curious.mouthRound, 1)
  assert.equal(curious.mouthCurious, 0.5)
  assert.equal(pet.tick(1.1, 0, 0).mouth, 0.5)

  pet.request('wave', 1.1, 4)
  pet.request('expression', 1.1, 5, { preset: 'smile' })
  assert.equal(pet.tick(2.4, 0, 0).mouth, 0)
})

test('whispers articulate over the current expression and rest at punctuation', () => {
  for (const fps of [30, 60]) {
    const pet = new petEngine.Pet()
    pet.request('expression', 0, 1, { preset: 'smile', duration_ms: 5000 })
    pet.speak('你好，Bloo！', 1, 5)
    let peaks = 0, resting = 0, open = false
    for (let i = 0; i <= 2 * fps; i++) {
      const pose = pet.tick(1 + i / fps, 0, 0)
      assert.equal(pose.expression.smile, 1)
      if (pose.mouth > 0.36 && !open) {
        peaks++
        open = true
      }
      if (pose.mouth < 0.25) open = false
      if (peaks === 2 && pose.mouth < 0.05) resting++
    }
    assert.equal(peaks, 3)
    assert.ok(resting / fps >= 0.12)
    assert.equal(pet.tick(3.1, 0, 0).mouth, 0)

    pet.request('expression', 3.2, 2, { preset: 'curious' })
    pet.speak('真的？', 4, 6)
    const curious = pet.tick(4.25, 0, 0)
    assert.equal(curious.mouthRound, 1)
    assert.ok(curious.mouth < 0.8)
    assert.equal(pet.tick(5.5, 0, 0).mouth, 1)
  }
})

test('curious speech keeps the smile width through tilted syllables and pauses', () => {
  const smile = new petEngine.Pet()
  const curious = new petEngine.Pet()
  smile.request('expression', 0, 1, { preset: 'smile' })
  curious.request('expression', 0, 1, { preset: 'curious' })
  curious.request('tilt_head', 0, 2, { side: 'left' })
  for (const pet of [smile, curious]) pet.speak('咦，真的吗？', 0.4, 4)
  for (let i = 0; i < 60; i++) {
    const time = 0.4 + i / 60
    const flat = smile.tick(time, 0, 0)
    const tilted = curious.tick(time, 0, 0)
    assert.ok(tilted.tilt > 0)
    assert.equal(tilted.mouthWidth, flat.mouthWidth)
    assert.equal(tilted.expression.curious, 1)
  }
})

test('whispers respect replacement, cancellation, quiet, reduced motion and draw throttling', () => {
  const pet = new petEngine.Pet()
  pet.speak('…！', 0, 4)
  assert.equal(pet.drawRate(0, false), 20)
  pet.speak('第一句还没有说完', 0, 4)
  assert.equal(pet.drawRate(0.1, false), 60)
  const first = pet.tick(0.13, 0, 0)
  assert.ok(first.mouth > 0.3)
  pet.speak('下一句', 0.13, 3)
  assert.equal(pet.tick(0.13, 0, 0).mouth, first.mouth)
  pet.stopSpeaking(0.23)
  assert.equal(pet.tick(0.45, 0, 0).mouth, 0)
  assert.equal(pet.drawRate(0.45, false), 20)
  pet.speak('时间不够', 0.5, 0.9)
  assert.equal(pet.tick(0.9, 0, 0).mouth, 0)
  pet.speak('打断', 1, 4)
  pet.reducedMotion = true
  assert.equal(pet.tick(1.13, 0, 0).mouth, 0)
  pet.reducedMotion = false
  assert.equal(pet.tick(1.36, 0, 0).mouth, 0)
  pet.speak('打断', 1.5, 4)
  pet.setQuiet(true, 1.6)
  assert.equal(pet.tick(1.63, 0, 0).mouth, 0)
})

test('dismissing a whisper on a weak beat never starts the next syllable', () => {
  const pet = new petEngine.Pet()
  pet.speak('hello', 0, 3)
  const low = pet.tick(0.28, 0, 0).mouth
  assert.ok(low > 0)
  pet.stopSpeaking(0.28)
  assert.ok(pet.tick(0.32, 0, 0).mouth < low)
  assert.equal(pet.tick(0.41, 0, 0).mouth, 0)
  pet.speak('一。二', 1, 3)
  assert.equal(pet.tick(1.35, 0, 0).mouth, 0)
  assert.equal(pet.drawRate(1.35, false), 20)
  assert.equal(pet.drawRate(1.61, false), 60)
  assert.ok(pet.tick(1.72, 0, 0).mouth > 0.4)
})

test('speech wakes the pet, layers over actions and yields to dragging', () => {
  for (const fps of [30, 60]) {
    const pet = new petEngine.Pet()
    pet.speak('  ', 100, 102)
    assert.equal(pet.tick(100, 0, 0).sleepy, true)
    pet.speak('醒醒，早上好。', 100, 103)
    assert.equal(pet.tick(100.6, 0, 0).sleepy, false)
    pet.request('wave', 101, 1)
    pet.request('hop', 101.1, 2)
    pet.speak('早上好，今天也要一起出去玩！', 101.1, 105)
    const modes = new Set()
    for (let i = 0; i < fps * 4; i++) {
      const pose = pet.tick(101.1 + i / fps, 0, 0)
      assert.ok(pose.mouth >= 0 && pose.mouth <= 1)
      assert.ok(pose.mouthWidth > 0 && pose.mouthWidth <= 1.1)
      if (pose.mouth > 0.4) modes.add(pet.mode)
    }
    assert.ok(modes.has('wave') && modes.has('hop'))
    pet.request('surprise', 106, 3)
    pet.speak('咦', 106, 110)
    const surprised = pet.tick(106.12, 0, 0)
    assert.equal(surprised.mouthRound, 1)
    assert.ok(surprised.mouth > 0.4 && surprised.mouth < 1)
    pet.speak('这一句还在说，下一句还没开始。', 108, 113)
    pet.down(40, 40, 108)
    pet.pointer(60, 40, true, 108.1, 168, 224)
    const drag = pet.tick(108.2, 0, 0)
    assert.equal(drag.mouthRound, 1)
    assert.equal(drag.mouth, 1)
    pet.up(108.3)
    assert.equal(pet.tick(109.2, 0, 0).mouth, 0)
  }
})

test('a wave keeps the head on a held gaze through lift, retargeting and release', () => {
  for (const fps of [30, 60]) {
    const pet = new petEngine.Pet()
    pet.request('look_at', 0, 1, { target: 'right', duration_ms: 5000 })
    let previous
    for (let frame = 0; frame <= 4 * fps; frame++) {
      const time = frame / fps
      if (time === 1) pet.request('wave', time, 2)
      if (time === 2) pet.request('look_at', time, 3, { target: 'left', duration_ms: 3000 })
      const pose = pet.tick(time, 0, 0)
      if (time >= 1 && time < 2) assert.ok(pose.headYaw > 0.15, `lost right gaze at ${time}s`)
      if (time >= 3) assert.ok(pose.headYaw < -0.15, `lost left gaze at ${time}s`)
      if (time >= 1) assert.ok(Math.abs(pose.headYaw - previous) * fps < 4, `head snapped at ${time}s`)
      previous = pose.headYaw
    }
  }
})

test('a smiling wave visibly reacquires a target before the head turns', () => {
  for (const fps of [30, 60]) {
    const pet = new petEngine.Pet()
    pet.request('look_at', 0, 1, { target: 'right', duration_ms: 5000 })
    let previous
    let acquired = false
    for (let frame = 0; frame <= 5 * fps; frame++) {
      const time = frame / fps
      if (time === 2) pet.request('wave', time, 2)
      if (time === 3) {
        assert.ok(previous.blink > 0.8)
        pet.request('look_at', time, 3, { target: 'left' })
      }
      const pose = pet.tick(time, 0, 0)
      if (time >= 3 && pose.headYaw > 0 && pose.gazeX < -0.3 && pose.blink < 0.3)
        acquired = true
      if (time === 3.2) assert.ok(acquired && pose.mouth > 0.5)
      if (previous) assert.ok(Math.abs(pose.mouth - previous.mouth) * fps < 6)
      previous = pose
    }
    assert.equal(previous.mouth, 0)
  }
})

test('a wake-up stretch can give way to a wave and a hop without snapping the smile', () => {
  for (const fps of [30, 60]) {
    const pet = new petEngine.Pet()
    assert.ok(pet.tick(95, 0, 0).sleepy)
    pet.request('look_at', 95, 1, { target: 'right', duration_ms: 6000 })
    let previous = 0
    const smiles = new Set()
    for (let frame = 0; frame <= 6 * fps; frame++) {
      const time = 95 + frame / fps
      if (frame === fps) pet.request('wave', time, 2)
      if (frame === 2 * fps) pet.request('hop', time, 3)
      const pose = pet.tick(time, 0, 0)
      if (pose.mouth > 0.7) smiles.add(pet.mode)
      assert.ok(Math.abs(previous - pose.mouth) * fps < 7, `mouth snapped at ${time}s`)
      previous = pose.mouth
    }
    assert.deepEqual([...smiles], ['idle', 'wave', 'hop'])
    assert.equal(previous, 0)
  }
})

test('a queued hop gathers under the lowering arm, then looks before pivoting on landing', () => {
  for (const fps of [20, 30, 60]) {
    for (const side of ['left', 'right']) {
      const pet = new petEngine.Pet()
      const starts = []
      for (const action of ['wave', 'hop', 'face_toward']) {
        pet.request(action, 0, action, { side, onResult: status => starts.push([action, status]) })
      }
      const sign = side === 'left' ? -1 : 1
      let gather = false, glance = false, follow = false, pivot = false
      for (let frame = 0; frame < 5 * fps; frame++) {
        const pose = pet.tick(frame / fps, 0, 0)
        if (pet.mode === 'hop') {
          gather ||= pose.frame > 0 && pose.waveWeight > 0.05 && pose.stretch < -0.035
          glance ||= pose.contact < 1 && sign * pose.gazeX > 0.3
          follow ||= glance && sign * pose.headYaw > 0.06 && Math.abs(pose.yaw) < 0.03
        }
        if (pet.mode === 'face_toward') {
          assert.equal(pose.contact, 1)
          pivot ||= follow && sign * pose.yaw > 0.02 && frame / fps < 3.75
        }
      }
      assert.ok(gather, 'the arm and crouch should overlap')
      assert.ok(pivot, 'eyes and head should lead the landing turn')
      assert.deepEqual(starts, [['wave', 'started'], ['hop', 'started'], ['face_toward', 'started']])
    }
  }
})

test('a protected clip, an expired turn and an explicit gaze take precedence over anticipation', () => {
  const pet = new petEngine.Pet()
  pet.request('wave', 0, 1, { interruptible: false })
  pet.request('hop', 0, 2)
  const results = []
  pet.request('face_toward', 0, 3, { side: 'left', ttl_ms: 3600, onResult: status => results.push(status) })
  for (let i = 0; i <= 240; i++) {
    const t = i / 60
    const pose = pet.tick(t, 0, 0)
    if (t < 2.8) assert.equal(pet.mode, 'wave')
    assert.equal(pose.gazeX, 0)
  }
  assert.deepEqual(results, ['expired'])
  pet.request('hop', 4, 4)
  pet.request('face_toward', 4, 5, { side: 'left' })
  pet.request('look_at', 4, 6, { target: 'right' })
  for (let i = 1; i <= 72; i++) assert.ok(pet.tick(4 + i / 60, 0, 0).gazeX > 0)
})

test('vertical gaze leads a visible head pitch and leaves room for a nod', () => {
  for (const fps of [20, 30, 60]) {
    for (const direction of [1, -1]) {
      const pet = new petEngine.Pet()
      pet.tick(0, 0, 0)
      const first = pet.tick(1 / fps, 0, direction)
      assert.ok(first.gazeY * direction > 0.15)
      assert.ok(Math.abs(first.nod) < 0.025)
      let pose
      for (let i = 2; i <= fps; i++) pose = pet.tick(i / fps, 0, direction)
      assert.ok(-direction * pose.nod > 0.11, 'the head follows the eyes')
      assert.equal(pose.headYaw, 0)

      pet.request('look_at', 1, 1, { target: 'down' })
      for (let i = 1; i <= fps; i++) pose = pet.tick(1 + i / fps, 0, 1)
      assert.ok(pose.nod > 0.11)
      const before = pose.nod
      pet.request('nod', 2, 2)
      for (let i = 1; i <= Math.round(fps / 4); i++) {
        pose = pet.tick(2 + i / fps, 0, 1)
        assert.ok(pose.nod < 0.24)
      }
      assert.ok(pose.nod > before + 0.04)
    }
  }
})

test('queued waves keep the hand up and pass to pointing without replaying the smile', () => {
  const pet = new petEngine.Pet()
  pet.lane = { x: 0, y: 0, scale: 1, foot_x: 126, foot_y: 317 }
  pet.request('wave', 0, 1)
  pet.request('wave', 0, 2)
  pet.request('wave', 0, 3)
  pet.request('point_at', 0, 4, { x: 600, y: 240, space: 'screen_px' })
  const ids = new Set()
  let previous
  for (let frame = 0; frame < 4 * 60; frame++) {
    const time = frame / 60
    const pose = pet.tick(time, 0, 0)
    ids.add(pet.id)
    if (time > 1 && time < 2.9) assert.ok(pose.waveBend > 0)
    if (time > 2.4) assert.equal(pose.mouth, 0)
    if (previous) assert.ok(Math.abs(pose.waveBend - previous.waveBend) < 0.08)
    previous = pose
  }
  assert.deepEqual([...ids], [1, 2, 3, 4])
  assert.equal(pet.mode, 'point_at')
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

test('release uses the same hold deadline between frames and during a frame', () => {
  for (const frame of [false, true]) {
    const pet = new petEngine.Pet()
    pet.tick(100, 0, 0)
    pet.down(123, 156, 100, 'tail')
    if (frame) pet.tick(100.6, 0, 0)
    const result = pet.up(100.6)
    assert.ok(pet.rest.wake, '600 ms must wake even between frames')
    assert.equal(result, null)
  }
})

test('only a completed short press yields a tap, once, even when motion is reduced', () => {
  for (const action of ['release', 'drag', 'cancel', 'quiet', 'reduced']) {
    const pet = new petEngine.Pet()
    pet.reducedMotion = action === 'reduced'
    pet.down(30, 187, 1, 'tail')
    if (action === 'drag') pet.pointer(42, 187, true, 1.04, 168, 224)
    if (action === 'quiet') pet.setQuiet(true, 1.04)
    const result = pet.up(1.599, action === 'cancel')
    assert.equal(result, ['release', 'reduced'].includes(action) ? 'tail' : null, action)
    assert.equal(pet.up(1.599), null)
  }
})

test('hover reports one stroke on reversal, never for jitter, a continued stroke or the tail', () => {
  for (const region of ['crown', 'leftFin', 'rightCheek', 'tail']) {
    const pet = new petEngine.Pet()
    const move = (x, time) => pet.pointer(x, 60, true, time, 168, 224, region)
    assert.equal(move(42, 1), undefined)
    assert.equal(move(43, 1.05), undefined)
    assert.equal(move(60, 1.1), undefined)
    assert.equal(move(42, 1.2), region === 'tail' ? undefined : region)
    assert.equal(move(60, 1.3), undefined)
    assert.equal(move(42, 1.4), undefined)
    assert.equal(pet.mode, region === 'tail' ? 'idle' : 'pat')
  }
})

test('touch reports use public zones, count three taps within 900 ms and throttle strokes', async t => {
  const { createTouchReporter } = await vite.ssrLoadModule('/src/components/pet/pet-runtime.ts')
  const events = []
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    events.push(JSON.parse(init.body))
    return Response.json({ ok: true })
  })
  const report = createTouchReporter()
  const pet = new petEngine.Pet()
  for (const time of [1, 2, 2.3, 2.8]) {
    pet.down(30, 187, time, 'tail')
    report.tap(pet.up(time + 0.1), time + 0.1)
  }
  report.activate('tail')
  report.stroke('leftFin', 3)
  report.stroke('leftFin', 5)
  report.stroke('crown', 10)
  assert.ok(events.every(event => event.surfaceId === 'desktop:pet' && SHARED_CAPS.interactionZones.includes(event.zone)))
  assert.deepEqual(events.map(({ kind, tier, zone, count }) => [kind, tier, zone, count]), [
    ['tap', 'reflex', 'body', 1],
    ['tap', 'reflex', 'body', 1],
    ['tap', 'reflex', 'body', 1],
    ['poke', 'agent', 'body', 3],
    ['activate', 'surface', 'body', undefined],
    ['pet', 'agent', 'leftFin', undefined],
    ['pet', 'agent', 'crown', undefined],
  ])
})

test('a cheek press follows the touched side and releases during drag, cancel or quiet', () => {
  for (const [region, sign] of [['leftCheek', -1], ['rightCheek', 1]]) {
    const pet = new petEngine.Pet()
    pet.down(40, 90, 0, region)
    assert.ok(pet.tick(0.16, 0, 0).cheekPress * sign > 0.9)
    pet.pointer(70, 90, true, 0.17, 168, 224, region)
    assert.equal(pet.tick(0.5, 0, 0).cheekPress, 0)
    pet.up(0.51)
    pet.down(40, 90, 2, region)
    pet.tick(2.15, 0, 0)
    pet.up(2.16, true)
    assert.equal(pet.tick(2.56, 0, 0).cheekPress, 0)
    pet.setQuiet(true, 3)
    pet.down(40, 90, 3, region)
    assert.equal(pet.tick(3.25, 0, 0).cheekPress, 0)
  }
})

test('a cheek tap between sleeping frames still compresses before release', () => {
  const pet = new petEngine.Pet()
  const nap = pet.tick(100, 0, 0)
  pet.down(45, 196, 100.05, 'leftCheek')
  pet.up(100.12)
  const released = pet.tick(100.125, 0, 0)
  assert.ok(released.leftCheek > nap.leftCheek + 0.2)
  assert.ok(pet.tick(100.2, 0, 0).leftCheek < released.leftCheek)
  assert.equal(pet.tick(102, 0, 0).leftCheek, nap.leftCheek)
})

test('a point confirms only on a rendered reach after native arrival', () => {
  for (const fps of [30, 60]) {
    for (const moves of [false, true]) {
      const pet = new petEngine.Pet()
      pet.lane = { left: 0, top: 0, right: 1500, bottom: 900, x: 0, y: 0, scale: 1, foot_x: 84, foot_y: 210 }
      const phases = []
      pet.request('point_at', 0, 1, {
        x: 600, y: 230, stand_at: { x: 880, y: 210 }, ttl_ms: 2000,
        onResult: status => phases.push(status), onPoint: phase => phases.push(phase),
      })
      for (let i = 0; i < 10 * fps; i++) {
        const pose = pet.tick(i / fps, 0, 0)
        if (pet.walk && moves) pet.lane.x = pet.walk.x
        if (pet.walk) assert.deepEqual(phases, ['started', 'approaching'])
        pet.present()
        if (pose.reach === 1) assert.equal(phases.at(-1), 'pointed')
      }
      assert.deepEqual(phases, moves ? ['started', 'approaching', 'pointed'] : ['started', 'approaching', 'unreachable'])
    }
  }
})

test('a point cue reports and shows its whisper only after the reach is presented', async (t) => {
  const { applyBodyCue } = await vite.ssrLoadModule('/src/components/pet/pet-runtime.ts')
  const pet = new petEngine.Pet()
  pet.lane = { left: 0, top: 0, right: 1500, bottom: 900, x: 0, y: 0, scale: 1, foot_x: 84, foot_y: 210 }
  const results = []
  const whispers = []
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    results.push(JSON.parse(init.body).payload.ext)
    return Response.json({ ok: true })
  })
  const cue = {
    id: 'point', resolvedCue: 'point_at', params: { x: 600, y: 230 },
    whisper: 'Here', taskId: 'task', durationMs: 1500,
  }
  const context = { pet, quiet: false, nextId: () => 1, showWhisper: (...args) => whispers.push(args) }
  applyBodyCue(cue, context)
  assert.equal(pet.tick(pet.since + 0.8, 0, 0).reach, 1)
  assert.deepEqual(results, [{ id: 'point', status: 'started' }])
  assert.deepEqual(whispers, [])
  pet.present()
  pet.present()
  assert.deepEqual(results, [{ id: 'point', status: 'started' }, { id: 'point', status: 'pointed' }])
  assert.deepEqual(whispers, [['Here', 'task', 4100]])

  applyBodyCue({ ...cue, id: 'quiet' }, { ...context, quiet: true })
  applyBodyCue({ ...cue, id: 'late', at: new Date(0).toISOString() }, context)
  assert.deepEqual(results.slice(2), [{ id: 'quiet', status: 'cancelled' }, { id: 'late', status: 'expired' }])
  assert.equal(whispers.length, 1)
})

test('screen cues wait for geometry and resolve once on start, expiry or cancellation', () => {
  const pet = new petEngine.Pet()
  const results = []
  const point = { x: 600, y: 230, ttl_ms: 500, onResult: status => results.push(status) }
  pet.request('point_at', 0, 1, point)
  pet.tick(0.25, 0, 0)
  assert.equal(pet.mode, 'idle')
  pet.lane = { x: 0, y: 0, scale: 1, foot_x: 84, foot_y: 210 }
  pet.tick(0.3, 0, 0)
  assert.equal(pet.mode, 'point_at')
  pet.down(20, 90, 0.4)
  pet.request('point_at', 0.5, 2, point)
  pet.tick(1.1, 0, 0)
  pet.request('look_at', 1.2, 3, { ...point, space: 'screen_px' })
  pet.setQuiet(true, 1.3)
  assert.deepEqual(results, ['started', 'expired', 'cancelled'])
})

test('a timed point supersedes interruptible clips but respects a protected wave', () => {
  for (const fps of [30, 60]) {
    for (const interruptible of [true, false]) {
      const pet = new petEngine.Pet()
      pet.lane = { x: 0, y: 0, scale: 1, foot_x: 84, foot_y: 210 }
      const results = []
      pet.request('wave', 0, 1, { interruptible })
      for (let i = 0; i < fps; i++) {
        if (i === fps / 2) pet.request('hop', 0.5, 2, { onResult: status => results.push(status) })
        pet.tick(i / fps, 0, 0)
      }
      const before = pet.lastPose
      pet.request('point_at', 1, 3, { x: 600, y: 230, ttl_ms: 400, onResult: status => results.push(status) })
      const first = pet.tick(1, 0, 0)
      assert.ok(Math.abs(before.shoulder - first.shoulder) < 0.08)
      assert.equal(pet.mode, interruptible ? 'point_at' : 'wave')
      for (let i = fps + 1; i < 4 * fps; i++) pet.tick(i / fps, 0, 0)
      assert.deepEqual(results, interruptible ? ['cancelled', 'started'] : ['expired', 'started'])
    }
  }
})

test('quiet presence settles once, ignores cursor motion and wakes on exit', () => {
  const pet = new petEngine.Pet()
  pet.request('wave', 1, 1)
  pet.request('hop', 1, 2)
  pet.tick(2, 0, 0)
  pet.setQuiet(true, 2)
  for (let frame = 1; frame <= 300; frame++) {
    const time = 2 + frame / 30
    if (frame % 30 === 0) pet.setQuiet(true, time)
    const pose = pet.tick(time, Math.sin(time), 0)
    if (time > 6) {
      assert.equal(pet.mode, 'idle')
      assert.equal(pose.blink, 1)
      assert.equal(pose.mouth, 0)
      assert.equal(pet.rest.wake, null)
    }
  }
  pet.request('wave', 12, 3)
  pet.request('expression', 12, 4, { preset: 'happy' })
  assert.equal(pet.mode, 'idle')
  assert.equal(pet.gestures.expression, null)
  pet.down(40, 40, 12)
  pet.pointer(60, 40, true, 12.1, 168, 224)
  assert.equal(pet.mode, 'drag')
  const moved = pet.tick(12.2, 0, 0)
  assert.equal(moved.blink, 1)
  assert.equal(moved.mouth, 0)
  pet.up(12.3)
  assert.equal(pet.tick(12.4, 0, 0).blink, 1)
  pet.setQuiet(false, 12.5)
  assert.equal(pet.tick(13, 0, 0).sleepy, false)
})

test('a quiet greeting keeps both feet planted and eyes open', () => {
  const pet = new petEngine.Pet()
  pet.request('set_energy', 0, 1, { value: 0.15, duration_ms: 6000 })
  pet.request('wave', 0, 2)
  let bend = 0
  for (let frame = 0; frame < 165; frame++) {
    const pose = pet.tick(frame / 60, 0, 0)
    bend = Math.max(bend, pose.waveBend)
    assert.equal(pose.step, 0)
    assert.ok(pose.blink < 0.5)
  }
  assert.ok(bend > 0.14)
})

test('a tail tap flicks the fluke without waving, waking or leaving a supported listen', () => {
  for (const state of ['standing', 'sleeping', 'listening']) {
    const now = state === 'standing' ? 1 : 100
    const pet = new petEngine.Pet()
    const control = new petEngine.Pet()
    for (const p of [pet, control]) {
      if (state === 'listening') p.request('listen_prone', now - 1, 1, { duration_ms: 4000 })
      p.tick(now, 0, 0)
    }
    const lastActive = pet.rest.lastActive
    pet.down(30, 187, now, 'tail')
    pet.up(now + 0.08)
    assert.equal(pet.mode, 'idle')
    assert.equal(pet.drawRate(now + 0.1, false), 60)
    let peak = 0
    for (let i = 0; i <= 60; i++) {
      const t = now + 0.08 + i / 60
      const pose = pet.tick(t, 0, 0)
      const rest = control.tick(t, 0, 0)
      assert.equal(pose.prone, rest.prone)
      assert.equal(pose.listening, rest.listening)
      assert.equal(pose.fin, 0)
      assert.equal(pose.wink, 0)
      const travel = Math.abs(pose.tailTip - rest.tailTip)
      peak = Math.max(peak, travel)
      if (i === 60) assert.ok(travel < 0.005)
    }
    assert.ok(peak > 0.035)
    if (state === 'sleeping') {
      assert.equal(pet.rest.lastActive, lastActive)
      assert.equal(pet.drawRate(now + 1.1, false), 8)
    }
  }
})

test('holding or dragging the tail lifts a sleeper, a suppressed tap leaves her asleep', () => {
  for (const action of ['hold', 'drag', 'cancel', 'quiet', 'reduced']) {
    const pet = new petEngine.Pet()
    if (action === 'quiet') pet.setQuiet(true, 100)
    if (action === 'reduced') pet.reducedMotion = true
    const nap = pet.tick(100, 0, 0)
    assert.equal(nap.sleepy, true)
    assert.equal(nap.prone, action === 'reduced' ? 0 : 1)
    const lastActive = pet.rest.lastActive
    pet.down(131, 152, 100, 'tail')
    if (action === 'drag') {
      pet.pointer(140, 150, true, 100.05, 168, 224)
      assert.equal(pet.mode, 'drag')
      assert.ok(Number.isFinite(pet.tick(100.08, 0, 0).tilt))
    }
    if (action === 'hold') assert.ok(pet.tick(100.7, 0, 0).prone < 1)
    pet.up(action === 'hold' ? 100.75 : 100.1, action === 'cancel')
    if (action === 'drag') assert.equal(pet.mode, 'land')
    const pose = pet.tick(100.8, 0, 0)
    assert.ok(Number.isFinite(pose.tilt) && Number.isFinite(pose.tailTip))
    if (action === 'hold' || action === 'drag') assert.ok(pose.prone < 1)
    else {
      assert.equal(pose.prone, nap.prone)
      assert.equal(pose.sleepy, true)
      assert.equal(pet.rest.lastActive, lastActive)
      assert.equal(pet.drawRate(100.8, false), 8)
    }
  }
})

test('a tail flick gives way to body and tail cues without delaying their receipts', () => {
  for (const cue of ['wave', 'listen_prone', 'tail_sway']) {
    const pet = new petEngine.Pet()
    pet.tick(1, 0, 0)
    pet.down(30, 187, 1, 'tail')
    pet.up(1.08)
    pet.tick(1.18, 0, 0)
    const reports = []
    pet.request(cue, 1.2, 1, { onResult: status => reports.push(status) })
    assert.deepEqual(reports, ['started'])
    const pose = pet.tick(1.4, 0, 0)
    if (cue === 'wave') assert.equal(pet.mode, 'wave')
    if (cue === 'listen_prone') assert.ok(pose.prone > 0)
    if (cue === 'tail_sway') {
      assert.ok(pet.gestures.tail)
      assert.ok(pose.tailSide < 1)
    }
  }
})

test('tail_sway crosses once and returns while a smile and head tilt stay active', () => {
  for (const fps of [20, 30, 60]) {
    const pet = new petEngine.Pet()
    const rest = pet.tick(0, 0, 0).tailSide
    const results = []
    pet.request('tilt_head', 0, 1, { side: 'left' })
    pet.request('expression', 0, 2, { preset: 'smile', duration_ms: 3000 })
    pet.request('tail_sway', 0, 3, { onResult: result => results.push(result) })
    assert.deepEqual(results, ['started'])
    assert.equal(pet.mode, 'idle')
    let previous = rest
    for (let i = 1; i <= 3 * fps; i++) {
      const pose = pet.tick(i / fps, 0, 0)
      assert.ok(Math.abs(pose.tailSide - previous) * fps < 4)
      previous = pose.tailSide
      if (i === Math.round(1.3 * fps)) {
        assert.equal(pose.tailSide, -rest)
        assert.ok(pose.expression.smile > 0.8 && pose.tilt > 0.05)
      }
    }
    assert.equal(previous, rest)
    assert.ok(!pet.gestures.layers.includes('tail_sway'))
  }
})

test('a sway keeps tracing an arc at full reach and the tip trails the base', () => {
  for (const fps of [20, 30, 60]) {
    const pet = new petEngine.Pet()
    pet.request('tail_sway', 0, 1)
    const arc = []
    for (let i = 0; i <= 3 * fps; i++) {
      const pose = pet.tick(i / fps, 0, 0)
      if (pose.tailSide === -1) arc.push(pose)
    }
    const pitch = arc.map(pose => pose.tailPitch)
    assert.ok(Math.max(...pitch) - Math.min(...pitch) > 0.1)
    assert.ok(arc.some(pose => pose.tailBase * pose.tailTip < 0))
  }
})

test('idle switches sides and stays there, including after a requested round trip', () => {
  const pet = new petEngine.Pet()
  const rest = pet.tick(0, 0, 0).tailSide
  let crossed
  for (let i = 1; i <= 42 * 20; i++) {
    const time = i / 20
    const pose = pet.tick(time, 0, 0)
    if (pose.tailSide === -rest) {
      crossed = time
      break
    }
  }
  assert.ok(crossed >= 20 && crossed <= 42)
  for (let i = 1; i <= 100; i++) {
    assert.equal(pet.tick(crossed + i / 20, 0, 0).tailSide, -rest)
  }
  pet.request('tail_sway', crossed + 5, 1)
  for (let i = 1; i <= 60; i++) {
    const pose = pet.tick(crossed + 5 + i / 20, 0, 0)
    if (i === 26) assert.equal(pose.tailSide, rest)
    if (i === 60) assert.equal(pose.tailSide, -rest)
  }
})

test('retriggering mid-return lands before the next sway, without interrupting a wave', () => {
  const pet = new petEngine.Pet()
  const rest = pet.tick(0, 0, 0).tailSide
  pet.request('wave', 0, 1, { interruptible: false })
  pet.request('tail_sway', 0, 2)
  let previous = rest
  for (let i = 1; i <= 360; i++) {
    const time = i / 60
    if (time === 2) pet.request('tail_sway', time, 3)
    const pose = pet.tick(time, 0, 0)
    assert.ok(Math.abs(pose.tailSide - previous) < 0.06)
    previous = pose.tailSide
    if (time < 2.8) assert.equal(pet.mode, 'wave')
    if (time >= 2.65 && time <= 3.15) assert.equal(pose.tailSide, rest)
    if (time === 1.2 || time === 4.5) assert.equal(pose.tailSide, -rest)
  }
  assert.equal(previous, rest)
})

test('quiet cancels tail cues and reduced motion keeps the fluke on one side', () => {
  const pet = new petEngine.Pet()
  pet.reducedMotion = true
  const rest = pet.tick(0, 0, 0).tailSide
  pet.request('tail_sway', 0, 1)
  for (let i = 1; i <= 45 * 20; i++) {
    assert.equal(pet.tick(i / 20, 0, 0).tailSide, rest)
  }
  pet.reducedMotion = false
  pet.request('tail_sway', 45, 2)
  for (let i = 1; i <= 24; i++) pet.tick(45 + i / 20, 0, 0)
  pet.setQuiet(true, 46.2)
  assert.ok(!pet.gestures.layers.includes('tail_sway'))
  const results = []
  pet.request('tail_sway', 46.3, 3, { onResult: result => results.push(result) })
  assert.deepEqual(results, ['cancelled'])
  for (let i = 1; i <= 45 * 20; i++) {
    assert.equal(pet.tick(46.2 + i / 20, 0, 0).tailSide, -rest)
  }
})

test('the fluke opens from its resting pose and folds in on turns', () => {
  for (const fps of [30, 60]) {
    for (const [action, params] of [
      ['wave', {}], ['hop', {}],
      ['face_toward', { side: 'left' }], ['face_toward', { side: 'right' }],
    ]) {
      const pet = new petEngine.Pet()
      const rest = pet.tick(0, 0, 0).tailFan
      assert.ok(rest > 0 && rest < 1)
      pet.request(action, 0, 1, params)
      const frames = Array.from({ length: fps * 4 }, (_, i) => pet.tick((i + 1) / fps, 0, 0))
      if (action === 'face_toward') {
        const profile = frames.filter(p => Math.abs(p.yaw) > 0.8)
        assert.ok(profile.length && profile.every(p => p.tailFan === 0))
      } else {
        assert.ok(frames.some(p => p.tailFan > rest))
      }
      assert.ok(Math.abs(frames.at(-1).tailFan - rest) < 0.01)
    }
    const quiet = new petEngine.Pet()
    quiet.reducedMotion = true
    const rest = quiet.tick(0, 0, 0).tailFan
    quiet.request('wave', 0, 1)
    for (let i = 1; i <= fps * 3; i++) {
      assert.equal(quiet.tick(i / fps, 0, 0).tailFan, rest)
    }
  }
})

test('the skirt trails a hop and settles at both animation rates', () => {
  for (const fps of [30, 60]) {
    const pet = new petEngine.Pet()
    pet.tick(0, 0, 0)
    pet.request('hop', 0, 1)
    let flare = 0
    let lag = 0
    for (let frame = 1; frame <= fps * 2; frame++) {
      const pose = pet.tick(frame / fps, 0, 0)
      flare = Math.max(flare, pose.hem)
      lag = Math.max(lag, Math.abs(pose.frontHem - pose.backHem))
      if (frame === fps * 2) {
        assert.ok(Math.abs(pose.hem) < 0.005)
        assert.ok(Math.abs(pose.backHem) < 0.005)
      }
    }
    assert.ok(flare > 0.02)
    assert.ok(lag > 0.01)
  }
})

test('reduced motion removes airborne hops and keeps walk destinations', () => {
  const pet = new petEngine.Pet()
  pet.reducedMotion = true
  pet.lane = { left: 0, right: 100, top: 0, bottom: 100, scale: 1, x: 0, y: 0 }
  pet.request('hop', 1, 1)
  assert.equal(pet.tick(1.5, 0, 0).lift, 0)
  pet.request('walk_to', 3, 2, { x: 0.8, y: 0.6 })
  const pose = pet.tick(3, 0, 0)
  assert.equal(pose.step, 0)
  assert.equal(pet.walk.x, 80)
  assert.equal(pet.walk.y, 60)
})

test('native hit failures are reported and retry only the latest cursor target', async (t) => {
  const { setPetHit } = await vite.ssrLoadModule('/src/lib/pet-gateway.ts')
  const calls = []
  const states = []
  const originalWindow = globalThis.window
  t.after(() => {
    if (originalWindow === undefined) delete globalThis.window
    else globalThis.window = originalWindow
  })
  globalThis.window = { __TAURI_INTERNALS__: {
    async invoke(cmd, { hit }) {
      calls.push([cmd, hit])
      if (calls.length === 1) throw new Error('transient native failure')
    },
  } }
  const pending = setPetHit(true, failed => states.push(failed))
  await setPetHit(false, failed => states.push(failed))
  await pending
  assert.deepEqual(calls, [['pet_set_hit', true], ['pet_set_hit', false]])
  assert.deepEqual(states, [true, false])
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const attempts = calls.length
  globalThis.window.__TAURI_INTERNALS__.invoke = async (_, { hit }) => {
    calls.push(hit)
    throw new Error('window unavailable')
  }
  const retry = setPetHit(true, failed => states.push(failed))
  for (let i = 0; i < 10; i++) {
    await new Promise(resolve => setImmediate(resolve))
    t.mock.timers.tick(2000)
  }
  assert.equal(calls.length - attempts, 6)
  await retry
  globalThis.window.__TAURI_INTERNALS__.invoke = async () => {}
  await setPetHit(false, failed => states.push(failed))
  assert.deepEqual(states, [true, false, true, false])
})

test('a stalled or unconfirmed surface registration cannot block later geometry updates', async t => {
  const { registerPetSurface } = await vite.ssrLoadModule('/src/components/pet/pet-runtime.ts')
  let signal
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    signal = init.signal
    return Response.json({ ok: false })
  })
  await assert.rejects(registerPetSurface(), /unconfirmed/)
  assert.ok(signal instanceof AbortSignal)
})

test('DND requires a matching, bounded presence acknowledgement', async (t) => {
  const { updateGatewayPresence } = await vite.ssrLoadModule('/src/lib/pet-gateway.ts')
  let result, signal
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    signal = init.signal
    return Response.json(result)
  })
  for (result of [{ ok: false }, { ok: 'false', presence: { dnd: true } }, { ok: true, presence: { dnd: false } }])
    await assert.rejects(updateGatewayPresence({ dnd: true }))
  result = { ok: true, presence: { dnd: true } }
  assert.deepEqual(await updateGatewayPresence({ dnd: true }), result)
  assert.ok(signal instanceof AbortSignal)
})

test('agent delivery requires an inbound receipt, even on HTTP 200', async (t) => {
  const { sendBodyInteraction } = await vite.ssrLoadModule('/src/lib/pet-gateway.ts')
  let result
  t.mock.method(globalThis, 'fetch', async () => Response.json(result))
  for (const kind of ['utterance', 'file_drop']) {
    const event = { kind, tier: 'agent', surfaceId: 'desktop:pet' }
    result = { ok: true, handled: 'recorded' }
    await assert.rejects(sendBodyInteraction(event), /receipt/)
    result = { ok: false, handled: 'agent_inbound' }
    await assert.rejects(sendBodyInteraction(event), /receipt/)
    result = { ok: true, handled: 'agent_inbound' }
    assert.deepEqual(await sendBodyInteraction(event), result)
  }
})

test('idle and sleep throttle drawing, but motion restores hit testing immediately', () => {
  const pet = new petEngine.Pet()
  assert.equal(pet.drawRate(1, false), 20)
  assert.equal(pet.drawRate(1, true), 60)
  pet.tick(100, 0, 0)
  pet.setQuiet(true, 100)
  assert.equal(pet.tick(100.02, 1, 0).blink, 1)
  assert.equal(pet.drawRate(100.02, false), 8)
  assert.equal(pet.drawRate(100.02, true), 60)
  pet.setQuiet(false, 101)
  pet.request('wave', 101, 1)
  assert.equal(pet.drawRate(101, false), 60)
})

test('sleep settles onto the hands, peeks once and rises before starting a body cue', () => {
  for (const fps of [30, 60]) {
    const pet = new petEngine.Pet()
    let previous = 0
    let glanced = false
    for (let i = 0; i <= 6 * fps; i++) {
      const pose = pet.tick(90 + i / fps, 0, 0)
      assert.ok(pose.prone >= previous && pose.prone - previous < 1 / fps)
      if (pose.prone > 0.65 && pose.blink < 0.5) glanced = true
      previous = pose.prone
    }
    assert.ok(glanced)
    assert.equal(previous, 1)
    pet.tick(96.1, 0.5, 0)
    const peek = pet.tick(96.45, 0.5, 0)
    assert.equal(peek.prone, 1)
    assert.ok(peek.wink > 0.9 && peek.blink < 0.5)
    assert.equal(pet.tick(97.3, 0.5, 0).blink, 1)

    const events = []
    pet.request('wave', 98, 1, { onResult: status => events.push(status) })
    pet.request('hop', 98, 2, { ttl_ms: 150, onResult: status => events.push(status) })
    assert.deepEqual(events, [])
    for (let i = 0; i <= 2 * fps; i++) {
      const pose = pet.tick(98 + i / fps, 0.5, 0)
      assert.ok(pose.prone <= previous && previous - pose.prone < 1 / fps)
      if (pose.prone > 0) assert.equal(pet.mode, 'idle')
      previous = pose.prone
    }
    assert.equal(pet.mode, 'wave')
    assert.deepEqual(events, ['expired', 'started'])
  }
})

test('interrupting the descent retraces the current pose and reduced motion keeps the standing doze', () => {
  const pet = new petEngine.Pet()
  const before = pet.tick(93, 0, 0)
  assert.ok(before.prone > 0 && before.prone < 1)
  pet.speak('早上好！', 93, 96)
  assert.equal(pet.tick(93, 0, 0).prone, before.prone)
  assert.ok(pet.tick(93.2, 0, 0).prone < before.prone)
  pet.setQuiet(true, 93.2)
  assert.ok(Math.abs(pet.tick(93.2, 0, 0).prone - before.prone) < 0.2)
  assert.equal(pet.tick(99, 0, 0).prone, 1)
  pet.reducedMotion = true
  const doze = pet.tick(100, 0, 0)
  assert.equal(doze.prone, 0)
  assert.equal(doze.blink, 1)
})

test('a cue during the last glance keeps the eyes open and waits for a drawn point', () => {
  const pet = new petEngine.Pet()
  pet.lane = { left: 0, right: 1200, top: 0, bottom: 800, scale: 1, x: 300, y: 400 }
  const glance = pet.tick(94, 0, 0)
  const results = []
  const report = status => results.push(status)
  pet.request('point_at', 94, 1, { x: 600, y: 230, ttl_ms: 2000, onResult: report, onPoint: report })
  const first = pet.tick(94, 0, 0)
  assert.equal(first.prone, glance.prone)
  assert.equal(first.blink, glance.blink)
  assert.deepEqual(results, [])
  assert.equal(pet.tick(95.3, 0, 0).prone, 0)
  assert.equal(pet.tick(96, 0, 0).reach, 1)
  assert.deepEqual(results, ['started'])
  pet.present()
  pet.present()
  assert.deepEqual(results, ['started', 'pointed'])
})

test('listen_prone starts from sleep, layers a whisper and mood, then rests without standing', async t => {
  const { applyBodyCue, applyPetPresence } = await vite.ssrLoadModule('/src/components/pet/pet-runtime.ts')
  const pet = new petEngine.Pet()
  const receipts = []
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    receipts.push(JSON.parse(init.body).payload.ext)
    return Response.json({ ok: true })
  })
  t.mock.method(performance, 'now', () => 100000)
  const whispers = []
  const context = {
    pet, quiet: false, nextId: () => 1,
    showWhisper: text => {
      whispers.push(text)
      pet.speak(text, 100, 105)
    },
  }
  const cue = { id: 'chat', resolvedCue: 'listen_prone', durationMs: 1600, whisper: '嗯，在听。', params: { mood: 'smile' } }
  pet.tick(100, 0, 0)
  applyBodyCue(cue, context)
  assert.deepEqual(receipts, [{ id: 'chat', status: 'started' }])
  assert.equal(pet.tick(100, 0, 0).prone, 1)
  assert.ok(pet.tick(100.13, 0, 0).mouth > 0.4)
  const held = pet.tick(100.9, 0.3, 0)
  assert.ok(held.prone >= 0.68 && held.prone <= 0.75)
  assert.equal(held.blink, 0)
  assert.ok(held.expression.smile > 0.6)
  assert.deepEqual(receipts, [{ id: 'chat', status: 'started' }])
  pet.present()
  pet.present()
  assert.deepEqual(receipts, [{ id: 'chat', status: 'started' }, { id: 'chat', status: 'ready' }])
  assert.deepEqual(whispers, ['嗯，在听。'])
  applyPetPresence(pet, { coreState: 'working' }, () => 2)
  assert.equal(pet.tick(102, -0.4, 0).prone, held.prone)
  assert.equal(pet.tick(103.5, 0, 0).prone, 1)
  assert.equal(pet.lastPose.blink, 1)
  assert.equal(pet.rest.wake, null)
  applyBodyCue({ ...cue, id: 'quiet' }, { ...context, quiet: true })
  applyBodyCue({ ...cue, id: 'late', params: { ttl_ms: 0 } }, context)
  assert.deepEqual(receipts.slice(2), [{ id: 'quiet', status: 'cancelled' }, { id: 'late', status: 'expired' }])
})

test('each listen_prone renewal waits for its own supported frame, even after ready', () => {
  const pet = new petEngine.Pet()
  const results = []
  const listen = (id, now) => pet.request('listen_prone', now, id, {
    onResult: status => results.push([id, status]),
  })
  listen(1, 0)
  listen(2, 1)
  pet.tick(2, 0, 0)
  pet.present()
  assert.deepEqual(results, [[1, 'started'], [2, 'started']])
  pet.tick(2.5, 0, 0)
  pet.present()
  assert.deepEqual(results.slice(2), [[1, 'ready'], [2, 'ready']])
  listen(3, 3)
  pet.present()
  assert.deepEqual(results.slice(4), [[3, 'started']])
  pet.tick(3.01, 0, 0)
  pet.present()
  pet.speak('嗯，在听。', 3.02, 6)
  assert.equal(pet.tick(3.15, 0, 0).listening, 1)
  assert.ok(pet.lastPose.mouth > 0.4)
  pet.request('wave', 3.2)
  assert.deepEqual(results.slice(4), [[3, 'started'], [3, 'ready']])
})

test('interrupted listening never reports ready from a stale or skipped frame', () => {
  for (const action of ['wave', 'drag', 'quiet', 'reduce', 'skip', 'dispose']) {
    const pet = new petEngine.Pet()
    const results = []
    pet.tick(100, 0, 0)
    pet.request('listen_prone', 100, 1, { onResult: status => results.push(status) })
    pet.tick(100.8, 0, 0)
    if (action === 'wave') pet.request('wave', 100.8)
    if (action === 'drag') {
      pet.down(50, 180, 100.8, 'body')
      pet.pointer(60, 180, true, 100.8, 168, 224)
    }
    if (action === 'quiet') pet.setQuiet(true, 100.8)
    if (action === 'reduce') pet.reducedMotion = true
    if (action === 'dispose') pet.cancelPending()
    pet.tick(action === 'skip' ? 104 : 100.9, 0, 0)
    pet.present()
    pet.tick(108, 0, 0)
    pet.present()
    assert.deepEqual(results, ['started', 'cancelled'], action)
  }
})

test('listen_prone from standing plants both arms, renews and waits for the last spoken beat', () => {
  for (const fps of [20, 30, 60]) {
    const pet = new petEngine.Pet()
    pet.request('listen_prone', 0, 1, { duration_ms: 900 })
    let previous = 0
    for (let i = 0; i <= 3 * fps; i++) {
      const pose = pet.tick(i / fps, 0, 0)
      assert.ok(pose.prone >= previous && pose.prone - previous < 0.04)
      previous = pose.prone
    }
    assert.ok(previous >= 0.68 && previous <= 0.75)
    pet.request('listen_prone', 3, 2, { duration_ms: 1400 })
    pet.request('look_at', 3, 3, { target: 'right' })
    assert.equal(pet.tick(4.1, 0, 0).prone, previous)
    assert.ok(pet.lastPose.gazeX > 0.2)
    pet.speak('等一下，还有一件事。', 4.2, 10)
    assert.equal(pet.tick(5.6, 0, 0).prone, previous)
    pet.stopSpeaking(5.6)
    assert.equal(pet.tick(6.9, 0, 0).prone, 1)
    assert.equal(pet.drawRate(7, false), 8)
  }
})

test('a fresh sentence can catch the descent, but a later message wakes her after suspended frames', () => {
  const pet = new petEngine.Pet()
  pet.tick(100, 0, 0)
  pet.request('listen_prone', 100)
  const held = pet.tick(103.29, 0, 0)
  assert.equal(held.listening, 1)
  const lowering = pet.tick(103.48, 0, 0)
  assert.ok(lowering.prone > held.prone && lowering.prone < 1)
  pet.speak('还有一句话。', 103.48, 106)
  const resumed = pet.tick(103.48, 0, 0)
  assert.equal(resumed.prone, lowering.prone)
  assert.equal(resumed.listening, lowering.listening)
  assert.equal(pet.tick(104.1, 0, 0).prone, held.prone)
  pet.speak('醒醒。', 120, 122)
  assert.equal(pet.tick(122, 0, 0).prone, 0)
})

test('quiet and reduced motion clear listening and suppress further poses and speech', () => {
  for (const quiet of [true, false]) {
    const pet = new petEngine.Pet()
    pet.tick(100, 0, 0)
    pet.request('listen_prone', 100)
    assert.equal(pet.tick(101, 0, 0).listening, 1)
    if (quiet) pet.setQuiet(true, 101)
    else pet.reducedMotion = true
    pet.speak('晚安。', 101, 105)
    const pose = pet.tick(103, 0, 0)
    assert.equal(pose.listening, 0)
    assert.equal(pose.prone, quiet ? 1 : 0)
    assert.equal(pose.mouth, 0)
    pet.request('listen_prone', 104)
    assert.equal(pet.tick(105, 0, 0).listening, 0)
  }
})

test('wave, walking and dragging take over from listening without returning to the pillow', () => {
  for (const action of ['wave', 'walk_to', 'drag']) {
    const pet = new petEngine.Pet()
    pet.lane = { left: 0, top: 0, right: 1500, bottom: 900, x: 0, y: 0, scale: 1, foot_x: 84, foot_y: 210 }
    pet.tick(100, 0, 0)
    pet.request('listen_prone', 100, 1, { duration_ms: 9000 })
    const before = pet.tick(101, 0, 0)
    const results = []
    if (action === 'drag') {
      pet.down(50, 180, 101, 'body')
      pet.pointer(60, 180, true, 101, 168, 224)
      assert.equal(pet.mode, 'drag')
    } else pet.request(action, 101, 2, { x: 0.8, onResult: status => results.push(status) })
    assert.equal(pet.tick(101, 0, 0).prone, before.prone)
    assert.equal(pet.lastPose.listening, before.listening)
    assert.equal(pet.lastPose.blink, before.blink)
    assert.ok(pet.tick(101.3, 0, 0).prone < before.prone)
    assert.equal(pet.tick(102.2, 0, 0).prone, 0)
    assert.equal(pet.mode, action)
    assert.deepEqual(results, action === 'drag' ? [] : ['started'])
  }
})

test('a sleeping cheek tap nuzzles towards the touch, peeks and settles on the same sleep clock', () => {
  for (const fps of [20, 30, 60]) {
    for (const [region, side] of [['leftCheek', -1], ['rightCheek', 1]]) {
      const pet = new petEngine.Pet()
      pet.tick(100, 0, 0)
      const nextDream = pet.rest.nextDream
      pet.down(46, 202, 100, region)
      const held = pet.tick(100.09, 0, 0)
      assert.equal(held.prone, 1)
      assert.ok(held.cheekPress * side > 0.5)
      pet.up(100.1)
      let moved = false
      let looked = false
      for (let i = 0; i <= 2 * fps; i++) {
        const now = 100.1 + i / fps
        const pose = pet.tick(now, 0, 0)
        assert.equal(pose.prone, 1)
        assert.equal(pose.sleepy, true)
        assert.equal(pet.rest.nextDream, nextDream)
        if (pose.nuzzle * side > 0.65) moved = true
        if (pose.blink < 0.4) {
          assert.equal(pose.wink * pose.side, -side)
          looked = true
        }
        if (pose.nuzzle || pose.wink) assert.equal(pet.drawRate(now, false), 60)
      }
      assert.ok(moved && looked)
      assert.equal(pet.lastPose.nuzzle, 0)
      assert.equal(pet.lastPose.blink, 1)
      assert.equal(pet.drawRate(102.1, false), 8)
    }
  }
})

test('a sleeping tap preserves a passing glance and yields to a wake cue or drag', () => {
  for (const action of ['wave', 'drag', 'speak']) {
    const pet = new petEngine.Pet()
    pet.tick(99.7, -0.4, 0)
    pet.down(90, 188, 99.95, 'rightCheek')
    const peek = pet.tick(100, 0, 0)
    pet.up(100)
    const first = pet.tick(100, 0, 0)
    assert.ok(first.blink < 0.4)
    assert.equal(first.blink, peek.blink)
    assert.equal(first.side, peek.side)
    const before = pet.tick(100.34, 0, 0)
    assert.ok(before.nuzzle > 0.7)
    if (action === 'drag') {
      pet.down(88, 189, 100.34, 'rightCheek')
      pet.pointer(95, 189, true, 100.34, 168, 224)
      assert.equal(pet.mode, 'drag')
    } else if (action === 'wave') pet.request('wave', 100.34)
    else pet.speak('醒啦', 100.34, 103)
    const after = pet.tick(100.34, 0, 0)
    assert.equal(after.prone, 1)
    assert.equal(after.nuzzle, before.nuzzle)
    assert.equal(after.blink, before.blink)
    assert.equal(after.side, before.side)
    assert.equal(pet.tick(100.65, 0, 0).nuzzle, 0)
    if (action === 'drag') {
      assert.equal(after.contact, 0)
      pet.up(100.66)
      const landing = pet.tick(100.81, 0, 0)
      assert.ok(landing.prone > 0.6)
      assert.equal(landing.bend, 0)
    }
    assert.equal(pet.tick(101.81, 0, 0).prone, 0)
    if (action === 'wave') assert.equal(pet.mode, 'wave')
  }
})

test('a second sleeping tap starts from the current cheek and motion settings clear the response', () => {
  for (const setting of ['quiet', 'reduced']) {
    const pet = new petEngine.Pet()
    pet.tick(100, 0, 0)
    pet.down(45, 202, 100, 'leftCheek')
    pet.up(100.05)
    pet.down(90, 188, 100.45, 'rightCheek')
    const before = pet.tick(100.5, 0, 0)
    assert.ok(before.nuzzle < -0.9)
    pet.up(100.5)
    const after = pet.tick(100.5, 0, 0)
    assert.equal(after.nuzzle, before.nuzzle)
    assert.equal(after.wink * after.side, before.wink * before.side)
    assert.ok(pet.tick(100.85, 0, 0).nuzzle > 0.9)
    if (setting === 'quiet') pet.setQuiet(true, 100.9)
    else pet.reducedMotion = true
    assert.equal(pet.tick(100.91, 0, 0).nuzzle, 0)
    pet.reducedMotion = false
    assert.equal(pet.tick(101, 0, 0).nuzzle, 0)
  }
})

test('only a short cheek tap at rest triggers a sleeping response', () => {
  for (const action of ['body', 'cancel', 'hold', 'quiet', 'reduced', 'wave']) {
    const pet = new petEngine.Pet()
    pet.tick(100, 0, 0)
    pet.down(90, 188, 100, action === 'body' ? 'body' : 'rightCheek')
    if (action === 'wave') pet.request('wave', 100.03)
    if (action === 'quiet') pet.setQuiet(true, 100.03)
    if (action === 'reduced') pet.reducedMotion = true
    if (action === 'hold') assert.ok(pet.tick(100.7, 0, 0).prone < 1)
    pet.up(action === 'hold' ? 100.73 : 100.1, action === 'cancel')
    const pose = pet.tick(100.9, 0, 0)
    assert.equal(pose.nuzzle, 0)
    assert.equal(pose.prone === 1, ['quiet', 'cancel'].includes(action))
    if (action === 'wave') {
      pet.tick(101.5, 0, 0)
      assert.equal(pet.mode, 'wave')
    }
  }
})

test('holding the pet keeps her awake until release', () => {
  const pet = new petEngine.Pet()
  pet.down(40, 90, 1)
  pet.pointer(60, 90, true, 1.1, 168, 224)
  assert.equal(pet.mode, 'drag')
  assert.equal(pet.tick(101, 0, 0).prone, 0)
  pet.up(101)
  assert.equal(pet.tick(102, 0, 0).prone, 0)
})

test('two continuous circles around the face cause one dizzy recovery on stopping', () => {
  for (const fps of [20, 30, 60]) {
    for (const direction of [-1, 1]) {
      const pet = new petEngine.Pet()
      for (let i = 0; i <= fps * 4; i++) {
        const t = i / fps
        const angle = direction * t * 2 * Math.PI
        const pose = pet.tick(t, 0.65 * Math.cos(angle), 0.12 + 0.49 * Math.sin(angle))
        assert.equal(pose.spiral, 0)
        if (t === 2) assert.ok(pose.shoulder > 0.1)
      }
      const stopped = pet.tick(4.4, 0.65, 0.12)
      assert.equal(stopped.spiral, 1)
      assert.equal(Math.sign(stopped.spin), direction)
      assert.equal(pet.drawRate(4.9, false), 60)
      pet.request('wave', 4.5, 1)
      assert.equal(pet.tick(4.51, 0.65, 0.12).spiral, 0)
      assert.equal(pet.mode, 'wave')
    }
  }
})

test('dizziness settles with a double blink and can be triggered again after a pause', () => {
  for (const fps of [30, 60]) {
    const pet = new petEngine.Pet()
    for (const start of [0, 5]) {
      let blinks = 0
      let closed = false
      let dizzy = false
      for (let i = 0; i <= 4 * fps; i++) {
        const t = i / fps
        const angle = Math.min(t, 2) * Math.PI * 2
        const pose = pet.tick(start + t, 0.65 * Math.cos(angle), 0.12 + 0.49 * Math.sin(angle))
        if (t > 2.2 && t < 3.65) {
          dizzy ||= pose.spiral === 1
          if (!closed && pose.blink > 0.5) blinks++
          closed = pose.blink > 0.5
        }
        if (t > 3.7) assert.equal(pose.spin, 0)
      }
      assert.ok(dizzy)
      assert.equal(blinks, 2)
    }
  }
})

test('sweeps, distant circles, slow turns and suppressed tracking do not cause dizziness', () => {
  for (const kind of ['sweep', 'far', 'slow', 'jitter', 'quiet', 'reduced', 'press', 'drag', 'sleep']) {
    const pet = new petEngine.Pet()
    if (kind === 'quiet') pet.setQuiet(true, 0)
    if (kind === 'reduced') pet.reducedMotion = true
    if (kind === 'press' || kind === 'drag') pet.down(50, 70, 0)
    if (kind === 'drag') pet.pointer(90, 70, true, 0.01, 168, 224)
    if (kind === 'sleep') pet.tick(96, 0, 0)
    const radius = kind === 'jitter' ? 0.06 : 0.65
    for (let i = 0; i <= 150; i++) {
      const angle = Math.min(i, 120) * Math.PI / (kind === 'slow' ? 30 : 15)
      const x = radius * Math.cos(angle) + (kind === 'far' ? 3 : 0)
      const y = kind === 'sweep' ? 0.14 : 0.12 + 0.75 * radius * Math.sin(angle)
      const pose = pet.tick((kind === 'sleep' ? 97 : 0.02) + i / 30, x, y)
      assert.equal(pose.spiral, 0, kind)
      if (kind === 'sleep') assert.equal(pose.prone, 1)
    }
  }
})

test('a pair of hops or a completed run earns two breaths only while idle', () => {
  for (const fps of [30, 60]) {
    for (const kind of ['single', 'double', 'run']) {
      const pet = new petEngine.Pet()
      pet.lane = { left: 0, right: 600, top: 0, bottom: 400, x: 0, y: 200 }
      if (kind === 'run') pet.request('walk_to', 0, 1, { x: 0.5 })
      else pet.request('hop', 0, 1)
      if (kind === 'double') pet.request('hop', 0, 2)
      let breaths = 0
      let opening = false
      for (let i = 0; i <= fps * 6; i++) {
        const pose = pet.tick(i / fps, 0, 0)
        if (pet.walk) pet.lane.x = pet.walk.x
        if (pet.mode !== 'idle') continue
        if (pose.mouth > 0.26 && !opening) breaths++
        opening = pose.mouth > 0.26
      }
      assert.equal(pet.tick(6.1, 0, 0).mouth, 0)
      assert.equal(breaths, kind === 'single' ? 0 : 2, kind)
    }
  }
})

test('a new gesture takes over mid-breath without delaying the cue or resuming fatigue', () => {
  const pet = new petEngine.Pet()
  pet.request('hop', 0, 1)
  pet.request('hop', 0, 2)
  for (let i = 0; i < 84; i++) pet.tick(i / 30, 0, 0)
  assert.ok(pet.tick(2.8, 0, 0).brace > 0.9)
  pet.request('nod', 2.81, 3)
  assert.equal(pet.tick(2.82, 0, 0).brace, 0)
  assert.ok(pet.gestures.head)
  assert.equal(pet.tick(4.1, 0, 0).brace, 0)
})

test('pre-sleep yawn lifts a hand, yields to speech and respects quiet and reduced motion', () => {
  const pet = new petEngine.Pet()
  const yawn = pet.tick(88.5, 0, 0)
  assert.ok(yawn.yawn > 0.9 && yawn.mouth > 0.65 && yawn.blink > 0.8)
  pet.speak('醒醒', 88.51, 91)
  assert.equal(pet.tick(88.9, 0, 0).yawn, 0)
  assert.equal(pet.tick(96, 0, 0).prone, 0)
  for (const mode of ['quiet', 'reduced']) {
    const muted = new petEngine.Pet()
    if (mode === 'quiet') muted.setQuiet(true, 0)
    else muted.reducedMotion = true
    assert.equal(muted.tick(88.5, 0, 0).yawn, 0)
  }
})

test('a message during a yawn opens the eyes before the raised hand comes down', () => {
  for (const fps of [20, 30, 60]) {
    const pet = new petEngine.Pet()
    const before = pet.tick(88.5 - 1 / fps, 0, 0)
    pet.speak('收到啦', 88.5, 91)
    const first = pet.tick(88.5, 0, 0)
    for (const key of ['headYaw', 'tilt', 'yawn', 'blink', 'mouth', 'mouthRound'])
      assert.ok(Math.abs(first[key] - before[key]) < 0.03, key)
    const answering = pet.tick(88.63, 0, 0)
    assert.ok(answering.blink < 0.2 && answering.yawn > 0.5)
    assert.ok(answering.mouth > 0.5 && answering.mouthRound < 0.1)
    assert.equal(pet.tick(88.89, 0, 0).yawn, 0)
  }
})

test('natural sleep, motion settings and suspended frames leave no raised hand behind', () => {
  for (const mode of ['sleep', 'quiet', 'reduced', 'resume']) {
    const pet = new petEngine.Pet()
    if (mode === 'sleep') {
      pet.tick(89.94, 0, 0)
      assert.equal(pet.tick(90, 0, 0).yawn, 0)
      continue
    }
    pet.tick(88.5, 0, 0)
    pet.speak('收到', 88.51, 91)
    assert.ok(pet.tick(88.52, 0, 0).yawn > 0.9)
    if (mode === 'quiet') pet.setQuiet(true, 88.53)
    if (mode === 'reduced') pet.reducedMotion = true
    assert.equal(pet.tick(mode === 'resume' ? 88.75 : 88.54, 0, 0).yawn, 0)
  }
})

test('a press takes over dizzy balance without snapping the arms shut or delaying drag', () => {
  for (const fps of [20, 30, 60]) {
    const pet = new petEngine.Pet()
    for (let i = 0; i < 2.4 * fps; i++) {
      const a = Math.min(i / fps, 2) * Math.PI * 2
      pet.tick(i / fps, 0.65 * Math.cos(a), 0.12 + 0.49 * Math.sin(a))
    }
    const before = pet.lastPose
    assert.equal(before.spiral, 1)
    pet.down(95, 90, 2.4)
    const held = pet.tick(2.4, 0.65, 0.12)
    assert.ok(Math.abs(held.elbow - before.elbow) < 0.05)
    const t = 2.4 + 1 / fps
    pet.pointer(123, 91, true, t, 168, 224)
    const lifted = pet.tick(t, 0, 0)
    assert.equal(pet.mode, 'drag')
    assert.equal(lifted.contact, 0)
    assert.ok(lifted.elbow > 0.4)
    const blink = pet.tick(2.48, 0, 0)
    assert.equal(blink.blink, 1)
    assert.equal(blink.spiral, 0)
    const clear = pet.tick(2.8, 0, 0)
    assert.equal(clear.blink, 0)
    assert.equal(clear.spiral, 0)
    assert.ok(Math.abs(clear.elbow) < 0.1)
  }
})

test('a wake cue brakes the descent before pushing up and keeps the original arrival time', () => {
  for (const fps of [20, 30, 60]) {
    for (const now of [92.4, 93.3, 94.9, 95.3]) {
      const pet = new petEngine.Pet()
      const before = pet.tick(now, 0, 0)
      pet.request('wave', now, 1)
      const arrival = now + 1.46 * before.prone
      const next = pet.tick(now + 1 / fps, 0, 0)
      assert.ok(Math.abs(next.prone - before.prone) * fps < 0.36)
      assert.ok(next.prone <= 1)
      assert.ok(pet.tick(now + 0.2, 0, 0).prone < before.prone)
      assert.ok(pet.tick(arrival - 0.001, 0, 0).prone > 0)
      assert.equal(pet.mode, 'idle')
      assert.equal(pet.tick(arrival + 0.001, 0, 0).prone, 0)
      assert.equal(pet.mode, 'wave')
    }
  }
})

test('deep sleep samples one decoration at a time and cancels on peek, wake or motion settings', t => {
  for (const fps of [30, 60]) {
    for (const [roll, effect] of [[0.1, 'bubble'], [0.64, 'zzz'], [0.99, null]]) {
      t.mock.method(Math, 'random', () => roll)
      const pet = new petEngine.Pet()
      let first = null
      let last = 0
      let popped = false
      for (let i = 0; i < 35 * fps; i++) {
        const now = 95 + i / fps
        const pose = pet.tick(now, 0, 0)
        if (pose.bubble || pose.zzz || pose.pop) {
          assert.ok(now >= 115 && pose.prone === 1 && pose.blink === 1)
          assert.equal(pose.zzz ? 'zzz' : 'bubble', effect)
          assert.ok(!pose.zzz || (!pose.bubble && !pose.pop))
          assert.ok(pet.drawRate(now, false) >= 30)
          first ??= now
          last = now
          popped ||= pose.pop > 0
        }
      }
      assert.equal(!!first, !!effect)
      assert.equal(popped, effect === 'bubble')
      assert.ok(last - first < 8)
      assert.equal(pet.drawRate(130, false), 8)
      if (effect) {
        let next = 130
        while (next < 215 && !pet.tick(next, 0, 0)[effect]) next += 0.1
        assert.ok(next - first >= 45 && next - first < 91)
        for (const interrupt of ['peek', 'tap', 'wake', 'quiet', 'reduced']) {
          const other = new petEngine.Pet()
          other.tick(95, 0, 0)
          other.tick(115, 0, 0)
          assert.ok(other.tick(first + 0.5, 0, 0)[effect])
          if (interrupt === 'tap') {
            other.down(45, 202, first + 0.52, 'leftCheek')
            other.up(first + 0.55)
          }
          if (interrupt === 'wake') other.request('wave', first + 0.55, 1)
          if (interrupt === 'quiet') other.setQuiet(true, first + 0.55)
          if (interrupt === 'reduced') other.reducedMotion = true
          assert.equal(other.tick(first + 0.65, interrupt === 'peek' ? 0.5 : 0, 0)[effect], 0)
        }
      }
      t.mock.restoreAll()
    }
  }
})

async function loadFloorRig() {
  // Exercise the actual skinned mesh without needing a DOM for the texture.
  const loader = new GLTFLoader().register(parser => ({
    name: 'geometryOnly',
    beforeRoot() { delete parser.json.meshes[0].primitives[0].material },
  }))
  const bytes = await readFile(new URL('./public/pet-vrm/Blueberry.vrm', import.meta.url))
  const { scene: root } = await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), '')
  const bone = name => root.getObjectByName(name)
  const mesh = bone('Whale')
  const proneRest = mesh.morphTargetDictionary.ProneRest
  assert.ok(Number.isInteger(proneRest))
  const arms = ['Left', 'Right'].map((side, i) => ({
    shoulder: bone(side + 'Shoulder'), upper: bone(side + 'Arm'),
    elbow: bone(side + 'ForeArm'), hand: bone(side + 'Hand'),
    restShape: mesh.morphTargetDictionary[i ? 'ArmRest.R' : 'ArmRest.L'],
  }))
  const { createPronePose } = await vite.ssrLoadModule('/src/components/pet/engine/prone.js')
  const clip = createPronePose({
    proneRest,
    root, mesh, arms, hips: bone('Hips'), head: bone('Head'),
    spine: ['Spine', 'Spine1', 'Spine2', 'Neck'].map(bone),
    legs: ['LeftUpLeg', 'RightUpLeg'].map(bone),
    knees: ['LeftLeg', 'RightLeg'].map(bone),
    tail: ['Tail_01', 'Tail_02', 'Tail_03', 'Tail_04'].map(bone),
    frontHem: ['Skirt_FrontL', 'Skirt_FrontR'].map(bone),
    fins: ['EarFin_01L', 'EarFin_01R'].map(bone),
  })
  const bind = mesh.skeleton.bones.map(joint => joint.matrix.clone())
  function apply(pose) {
    clip.reset()
    mesh.skeleton.bones.forEach((joint, i) => bind[i].decompose(joint.position, joint.quaternion, joint.scale))
    clip.apply(pose)
    root.updateMatrixWorld(true)
  }
  return { root, mesh, clip, proneRest, arms, apply }
}

test('Blueberry keeps her standing head shape when resting on her hands', async () => {
  const { mesh, proneRest, apply } = await loadFloorRig()
  const { skinIndex, skinWeight } = mesh.geometry.attributes
  const head = mesh.skeleton.bones.find(bone => bone.name === 'Head')
  const delta = mesh.geometry.morphAttributes.position[proneRest]
  const point = new Vector3()
  for (let i = 0; i < skinIndex.count; i++) {
    const bone = mesh.skeleton.bones[skinIndex.getX(i)]
    if (skinWeight.getX(i) === 1 && /^(Head|EarFin_|Ahoge_)/.test(bone.name)) {
      assert.ok(point.fromBufferAttribute(delta, i).length() < 1e-5, `fixed head dent at ${i}`)
    }
  }
  for (const prone of [0.72, 0.86, 1, 0.86, 0]) {
    apply({ prone, breathing: 0 })
    const scale = head.getWorldScale(point)
    assert.ok(Math.max(...scale) - Math.min(...scale) < 1e-5)
  }
})

test('palm pressure yields to touch and rebounds as the head rises', () => {
  for (const fps of [30, 60]) {
    for (const [side, other] of [['leftCheek', 'rightCheek'], ['rightCheek', 'leftCheek']]) {
      const pet = new petEngine.Pet()
      const nap = pet.tick(100, 0, 0)
      assert.ok(nap[side] > 0 && nap[side] < 1)
      pet.down(50, 200, 100, side)
      const held = pet.tick(100.14, 0, 0)
      assert.ok(held[side] > nap[side] && held[side] <= 1)
      assert.equal(held[other], nap[other])
      pet.up(100.14)
      const lean = pet.tick(100.55, 0, 0)
      assert.ok(lean[side] > nap[side] && lean[other] < nap[other])
      pet.tick(102, 0, 0)
      pet.request('listen_prone', 102, 1, { duration_ms: 1000 })
      const samples = []
      for (let i = 0; i <= fps * 3; i++) samples.push(pet.tick(102 + i / fps, 0, 0))
      assert.ok(samples.some(pose => pose[side] > 0 && pose[side] < nap[side] / 2))
      assert.ok(samples.some(pose => pose[side] < -0.02), 'cheek should round past neutral on release')
      assert.equal(samples[fps][side], 0)
      assert.ok(samples.some(pose => pose.prone > 0.98 && pose[side] > nap[side]))
      assert.ok(Math.abs(samples.at(-1)[side] - nap[side]) < 0.01)
    }
  }
})

test('Blueberry keeps both ear fins outside the hood as the cheek settles', async () => {
  const { mesh, apply, clip } = await loadFloorRig()
  const { bones } = mesh.skeleton
  const { skinIndex } = mesh.geometry.attributes
  const head = bones.findIndex(bone => bone.name === 'Head')
  const fins = ['EarFin_01L', 'EarFin_01R'].map(name => bones.find(bone => bone.name === name))
  const origins = fins.map(fin => fin.position.clone())
  const tips = fins.map(fin => bones.indexOf(fin.children[0]))
  const vertex = new Vector3()
  for (const prone of [0.72, 0.86, 1]) {
    apply({ prone, breathing: 0 })
    const hood = []
    const flaps = [[], []]
    for (let i = 0; i < skinIndex.count; i++) {
      const joint = skinIndex.getX(i)
      const side = tips.indexOf(joint)
      if (joint !== head && side === -1) continue
      mesh.getVertexPosition(i, vertex).applyMatrix4(mesh.matrixWorld)
      vertex.z = 0
      if (joint === head) hood.push(vertex.clone())
      else flaps[side].push(vertex.clone())
    }
    for (const flap of flaps) {
      const gap = sample => {
        let nearest = Infinity
        for (const point of hood) nearest = Math.min(nearest, point.distanceToSquared(sample))
        return Math.sqrt(nearest) * 224 / 1.912
      }
      const tip = flap.reduce((a, b) => Math.abs(a.x) > Math.abs(b.x) ? a : b)
      const clearance = gap(tip)
      assert.ok(clearance > 7.5, `ear fin recessed at ${prone}: ${clearance} pt`)
      // A long tip alone can hide a pinched middle under the hood.
      if (prone === 1) {
        const exposed = flap.filter(point => gap(point) > 6)
        assert.ok(exposed.length > flap.length / 2, `ear fin folded: ${exposed.length}/${flap.length}`)
      }
    }
    clip.reset()
    fins.forEach((fin, i) => assert.deepEqual(fin.position, origins[i]))
  }
})

test('Blueberry keeps the curl round while lowering and lifting her head', async () => {
  const { mesh, apply } = await loadFloorRig()
  const { skinIndex } = mesh.geometry.attributes
  const hair = []
  for (let i = 0; i < skinIndex.count; i++) {
    if (mesh.skeleton.bones[skinIndex.getX(i)].name.startsWith('Ahoge_')) hair.push(i)
  }
  const point = new Vector3()
  for (const prone of [0, 0.72, 0.86, 1, 0.72]) {
    apply({ prone, breathing: 0 })
    const bounds = new Box3()
    for (const i of hair) {
      bounds.expandByPoint(mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld))
    }
    const size = bounds.getSize(point)
    const ratio = size.y / size.x
    assert.ok(ratio > 0.65 && ratio < 1.1, `curl aspect ratio at ${prone}: ${ratio}`)
  }
})

test('Blueberry keeps the upper fin ridge sloping out from the hood', async () => {
  const { mesh, apply } = await loadFloorRig()
  const { position, skinIndex } = mesh.geometry.attributes
  const fin = mesh.skeleton.bones.findIndex(bone => bone.name === 'EarFin_01L')
  const tip = mesh.skeleton.bones.findIndex(bone => bone.name === 'EarFin_02L')
  const point = new Vector3()
  apply({ prone: 1, breathing: 0 })
  // Compare the upper outline on either side of the crease in bind space.
  let rootHeight = -Infinity
  let tipHeight = -Infinity
  for (let i = 0; i < skinIndex.count; i++) {
    const joint = skinIndex.getX(i)
    if (joint !== fin && joint !== tip) continue
    const y = mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld).y
    if (position.getX(i) < 0.52) rootHeight = Math.max(rootHeight, y)
    if (position.getX(i) > 0.56) tipHeight = Math.max(tipHeight, y)
  }
  assert.ok(rootHeight > tipHeight, `fin ridge dips toward hood: ${rootHeight} vs ${tipHeight}`)
})

test('Blueberry moves the visible tip of the folded tail at sleep and listening frame rates', async () => {
  const { mesh, apply } = await loadFloorRig()
  const { skinIndex } = mesh.geometry.attributes
  const fluke = mesh.skeleton.bones.findIndex(bone => bone.name === 'Tail_04')
  const vertex = new Vector3()
  const pointsPerUnit = 224 / 1.912
  for (const fps of [8, 60]) {
    const pet = new petEngine.Pet()
    if (fps === 60) pet.request('listen_prone', 99, 1, { duration_ms: 10000 })
    apply(pet.tick(100, 0, 0))
    // Track the same outermost vertex throughout two breaths.
    let tip = -1
    let right = -Infinity
    for (let i = 0; i < skinIndex.count; i++) {
      if (skinIndex.getX(i) !== fluke) continue
      const x = mesh.getVertexPosition(i, vertex).applyMatrix4(mesh.matrixWorld).x
      if (x > right) {
        tip = i
        right = x
      }
    }
    assert.ok(tip >= 0)
    const bounds = new Box3()
    let previous
    for (let frame = 1; frame <= 8 * fps; frame++) {
      apply(pet.tick(100 + frame / fps, 0, 0))
      mesh.getVertexPosition(tip, vertex).applyMatrix4(mesh.matrixWorld).multiplyScalar(pointsPerUnit)
      bounds.expandByPoint(vertex)
      if (previous !== undefined) assert.ok(Math.abs(vertex.y - previous) * fps < 25, 'tail jumped')
      previous = vertex.y
    }
    const travel = bounds.max.y - bounds.min.y
    assert.ok(travel > 5 && travel < 20, `${fps} fps, tail travel: ${travel} pt`)
  }
})

test('Blueberry keeps both arm lengths through the floor clip and resets the palms', async () => {
  const { root, mesh, clip, proneRest, arms, apply } = await loadFloorRig()
  // Measure in avatar space so framing the whole character doesn't count as stretch.
  const local = joint => root.worldToLocal(joint.getWorldPosition(new Vector3()))
  function lengths({ upper, elbow, hand }) {
    const pivot = local(elbow)
    return [local(upper).distanceTo(pivot), pivot.distanceTo(local(hand))]
  }
  const original = arms.map(lengths)
  // Moving the shoulder socket can stretch the sleeve even with rigid bones.
  // Follow the same three cross sections of Blueberry's T-pose through skinning.
  const { position } = mesh.geometry.attributes
  const sections = [1, -1].map(side => [0.3366, 0.4173, 0.5507].map(x => {
    const indices = []
    for (let i = 0; i < position.count; i++) {
      const y = position.getY(i)
      if (y > 0.4 && y < 0.64 && Math.abs(position.getX(i) * side - x) < 0.0001) indices.push(i)
    }
    assert.ok(indices.length >= 32)
    return indices
  }))
  function center(indices) {
    const bounds = new Box3()
    const vertex = new Vector3()
    for (const index of indices) bounds.expandByPoint(mesh.getVertexPosition(index, vertex))
    return bounds.getCenter(new Vector3()).applyMatrix4(mesh.matrixWorld)
  }
  for (const fps of [30, 60]) {
    const frames = Math.round(3.3 * fps)
    for (let frame = 0; frame <= frames; frame++) {
      apply({ prone: frame / frames, breathing: 0 })
      arms.forEach((arm, i) => {
        lengths(arm).forEach((length, segment) => {
          const delta = length - original[i][segment]
          assert.ok(Math.abs(delta) < 1e-5, `${fps} fps, frame ${frame}, ${arm.upper.name} segment ${segment}: ${delta}`)
        })
        assert.equal(arm.hand.scale.x, 1)
        const [sleeve, forearm, palm] = sections[i].map(center)
        const span = sleeve.distanceTo(forearm) + forearm.distanceTo(palm)
        // The same three sections measure 0.255 model units in the standing pose.
        assert.ok(span < 0.255 * 1.05, `${fps} fps, frame ${frame}, ${arm.upper.name} mesh: ${span}`)
      })
    }
    assert.equal(mesh.morphTargetInfluences[proneRest], 1)
    clip.reset()
    assert.equal(mesh.morphTargetInfluences[proneRest], 0)
    for (const { hand } of arms) assert.deepEqual(hand.scale.toArray(), [1, 1, 1])
  }
  const pet = new petEngine.Pet()
  pet.request('listen_prone', 0, 1, { duration_ms: 6000 })
  const planted = []
  for (let frame = 0; frame <= 150; frame++) {
    const pose = pet.tick(2.5 + frame / 30, 0, 0)
    assert.equal(pose.listening, 1)
    apply(pose)
    arms.forEach((arm, i) => {
      lengths(arm).forEach((length, segment) => assert.ok(Math.abs(length - original[i][segment]) < 1e-5))
      const palm = center(sections[i][2])
      if (!frame) planted[i] = palm
      assert.ok(palm.distanceTo(planted[i]) < 0.01, `sliding palm: ${arm.hand.name}, frame ${frame}`)
    })
  }
})
