import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'
import { DESKTOP_PET_BODY_CAPABILITIES } from '../host/gateway/adapters/client-desktop.mjs'

let vite, perf
before(async () => {
  vite = await createServer({ server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' })
  perf = await vite.ssrLoadModule('/src/components/pet/performance.ts')
})
after(async () => { await vite?.close() })

const idle = { coreState: 'idle' }
const cue = (resolvedCue, extra = {}) => ({ cue: resolvedCue ?? 'x', resolvedCue, category: 'emotion', ...extra })

test('every cue the pet registers has a performance, and the host default list names the same cues', () => {
  const pet = perf.PET_SUPPORTED_CUES.map(({ name, category }) => `${name}:${category}`).sort()
  const host = DESKTOP_PET_BODY_CAPABILITIES.supportedCues.map(({ name, category }) => `${name}:${category}`).sort()
  assert.deepEqual(pet, host)
  assert.deepEqual([...DESKTOP_PET_BODY_CAPABILITIES.supportedMoods].sort(), Object.keys(perf.MOOD_EXPRESSIONS).sort())
})

test('named cues drive arms, props and face; an unresolved cue plays no body action', () => {
  assert.equal(perf.resolvePerformance(idle, cue('wave')).armL, 'wave')
  assert.equal(perf.resolvePerformance(idle, cue('wave')).earExcited, true)
  const alert = perf.resolvePerformance(idle, cue('alert'))
  assert.deepEqual([alert.armR, alert.propR, alert.expression], ['raise', 'megaphone', 'angry'])
  const none = perf.resolvePerformance(idle, cue(null))
  assert.deepEqual([none.armL, none.armR, none.propL, none.propR, none.expression], ['rest', 'rest', undefined, undefined, 'rest'])
})

test('a mood carried by the cue sets her face; presence mood is the fallback', () => {
  assert.equal(perf.resolvePerformance(idle, cue('happy_bounce', { params: { mood: 'happy' } })).expression, 'curious')
  assert.equal(perf.resolvePerformance({ ...idle, mood: 'tired' }, cue('happy_bounce', { params: { mood: 'happy' } })).expression, 'curious')
  assert.equal(perf.resolvePerformance({ ...idle, mood: 'tired' }, null).expression, 'sad')
})

test('presence picks the base action, and an active cue clears desk and bed props', () => {
  const coding = { coreState: 'working', activity: 'coding' }
  assert.equal(perf.resolvePerformance(coding, null).scene, 'desk')
  assert.equal(perf.resolvePerformance(coding, cue('ack')).scene, undefined)
  assert.equal(perf.resolvePerformance(coding, cue(null)).scene, 'desk')
  assert.equal(perf.resolvePerformance(coding, cue('ack')).armR, 'hold')
  assert.equal(perf.resolvePerformance(coding, cue('ack')).armL, 'type')
  const dnd = perf.resolvePerformance({ coreState: 'dnd', dnd: true }, null)
  assert.deepEqual([dnd.baseAction, dnd.scene, dnd.eyesClosed, dnd.speed], ['bed_rest', 'bed', true, 0.65])
  assert.equal(perf.resolvePerformance({ coreState: 'waiting_user' }, null).baseAction, 'tilt_listen')
  assert.equal(perf.resolvePerformance(idle, null, 'desk_work').working, true)
})
