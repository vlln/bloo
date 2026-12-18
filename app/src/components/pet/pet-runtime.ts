import {
  registerBodySurface, sendBodyInteraction,
  type BodyCuePayload, type BodyInteractionEvent, type PetGeometry, type PresenceState,
} from '../../lib/pet-gateway'
import { DESKTOP_PET_BODY_CAPABILITIES } from '../../../../host/protocol/body-surface.mjs'
import type { Pet } from './engine/pet.js'
import type { PetZone } from './engine/whale.js'
import { neutralExpression } from './engine/pose'

const expressionPresets = new Set(Object.keys(neutralExpression))

export function nowSec() {
  return performance.now() / 1000
}

export function isQuiet(presence: PresenceState) {
  return Boolean(presence.dnd || presence.coreState === 'dnd' || presence.activity === 'sleeping')
}

export function registerPetSurface(geometry?: PetGeometry) {
  return registerBodySurface('desktop:pet', DESKTOP_PET_BODY_CAPABILITIES, geometry)
}

// A local subregion (e.g. the tail) belongs to the body until the protocol names it.
export function createTouchReporter() {
  let taps: number[] = []
  let lastStroke = -Infinity

  function send(region: PetZone, event: Pick<BodyInteractionEvent, 'kind' | 'tier' | 'count'>) {
    const zone = DESKTOP_PET_BODY_CAPABILITIES.interactionZones.includes(region) ? region : 'body'
    void sendBodyInteraction({ ...event, surfaceId: 'desktop:pet', zone })
      .catch(error => console.warn('[pet] touch unconfirmed', error))
  }

  return {
    tap(region: PetZone | null, now: number) {
      if (!region) return
      taps = taps.filter(time => now < time + 0.9)
      taps.push(now)
      if (taps.length === 3) {
        taps = []
        send(region, { kind: 'poke', tier: 'agent', count: 3 })
      } else {
        send(region, { kind: 'tap', tier: 'reflex', count: 1 })
      }
    },
    stroke(region: PetZone, now: number) {
      if (now <= lastStroke + 6) return
      lastStroke = now
      send(region, { kind: 'pet', tier: 'agent' })
    },
    activate(region: PetZone) {
      send(region, { kind: 'activate', tier: 'surface' })
    },
  }
}

interface CueContext {
  pet: Pet | null
  quiet: boolean
  nextId: () => number
  showWhisper: (text: string, taskId?: string, durationMs?: number) => void
}

export function applyBodyCue(cue: BodyCuePayload, { pet, quiet, nextId, showWhisper }: CueContext) {
  const action = cue.resolvedCue
  const params = cue.params && typeof cue.params === 'object' ? cue.params : {}
  // A point may spend several seconds approaching. The bubble belongs to the rendered reach.
  const onResult = (status: 'started' | 'ready' | 'expired' | 'cancelled' | 'approaching' | 'pointed' | 'unreachable') => {
    const visible = action === 'point_at' ? status === 'pointed' : status === 'started'
    if (visible && cue.whisper)
      showWhisper(cue.whisper, cue.taskId, (cue.durationMs ?? 2600) + 2600)
    if (status === 'started' && action && !['expression', 'set_energy'].includes(action) &&
        typeof params.mood === 'string' && expressionPresets.has(params.mood)) {
      pet?.request('expression', nowSec(), nextId(), {
        preset: params.mood, weight: 0.75, duration_ms: cue.durationMs ?? 3500,
      })
    }
    if (!cue.id) return
    void sendBodyInteraction({
      kind: 'cue_result', tier: 'reflex', surfaceId: 'desktop:pet', payload: { ext: { id: cue.id, status } },
    }).catch(error => console.warn('[pet] cue result unconfirmed', error))
  }
  if (quiet) return onResult('cancelled')
  if (action && !DESKTOP_PET_BODY_CAPABILITIES.supportedCues.some(entry => entry.name === action))
    return onResult('cancelled')
  const ttl = typeof params.ttl_ms === 'number' ? params.ttl_ms : action === 'point_at' ? 2000 : undefined
  const sent = Date.parse(cue.at ?? '')
  const age = Number.isFinite(sent) ? Math.max(0, Date.now() - sent) : 0
  const ttl_ms = ttl === undefined ? undefined : ttl - age
  if (ttl_ms !== undefined && ttl_ms <= 0) return onResult('expired')
  if (!action) return onResult(cue.whisper ? 'started' : 'cancelled')
  if (!pet) return onResult('cancelled')
  const time = nowSec()
  const durationMs = typeof cue.durationMs === 'number' && cue.durationMs > 0 ? cue.durationMs : undefined

  if (action === 'expression') {
    const preset = typeof params.preset === 'string' && expressionPresets.has(params.preset)
      ? params.preset
      : typeof params.mood === 'string' && expressionPresets.has(params.mood)
        ? params.mood
        : 'smile'
    const weight = typeof params.weight === 'number' ? params.weight : 1
    pet.request('expression', time, nextId(), {
      ttl_ms, onResult,
      preset,
      weight,
      duration_ms: durationMs ?? 5000,
    })
    return
  }

  if (action === 'set_energy') {
    const value = typeof params.value === 'number' ? params.value : 0.5
    pet.request('set_energy', time, nextId(), {
      ttl_ms, onResult,
      value,
      duration_ms: durationMs ?? 5000,
    })
    return
  }

  pet.request(action, time, nextId(), {
    ...params,
    onPoint: action === 'point_at' ? onResult : undefined,
    ttl_ms, onResult,
    ...(durationMs !== undefined ? { duration_ms: durationMs } : {}),
  })
}

export function applyPetPresence(pet: Pet, next: PresenceState, nextId: () => number) {
  const time = nowSec()
  const core = next.coreState || (next.dnd ? 'dnd' : next.busy ? 'working' : 'idle')

  pet.setQuiet(isQuiet(next), time)
  if (pet.quiet) return

  if (core === 'working') {
    pet.rest.attend(time)
    pet.request('expression', time, nextId(), { preset: 'focused', weight: 0.7, duration_ms: 15000 })
    pet.request('set_energy', time, nextId(), { value: 0.55, duration_ms: 15000 })
    return
  }

  if (core === 'waiting_user') {
    pet.rest.attend(time)
    pet.request('expression', time, nextId(), { preset: 'curious', weight: 0.7, duration_ms: 8000 })
    pet.request('tilt_head', time, nextId(), { side: 'left', duration_ms: 2400 })
    return
  }

  if (next.mood && expressionPresets.has(next.mood)) {
    pet.request('expression', time, nextId(), { preset: next.mood, weight: 0.65, duration_ms: 6000 })
  }
}
