import { envelope } from './touch.js'
import { screenGaze } from './actions.js'

const targets = {
  center: [0, 0],
  left: [-1.6, 0],
  right: [1.6, 0],
  up: [0, 1.4],
  down: [0, -1.4],
}

export function isGesture(action) {
  return ['look_at', 'tilt_head', 'nod', 'shake_head', 'expression', 'set_energy'].includes(action)
}

const neutral = { smile: 0, happy: 0, curious: 0, shy: 0, sad: 0, focused: 0 }

// A replacement inherits the current mix, even halfway through a transition.
function sample(layer, now, defaults) {
  if (!layer || now >= layer.until) return defaults
  const fade = Math.min(0.32, (layer.until - layer.start) / 2)
  const enter = envelope(now, layer.start, Infinity, fade)
  const hold = envelope(layer.until - now, 0, Infinity, fade)
  const result = {}
  for (const key in defaults) {
    const value = layer.from[key] * (1 - enter) + (layer.to[key] ?? 0) * enter
    result[key] = defaults[key] + (value - defaults[key]) * hold
  }
  return result
}

const normalEnergy = { value: 0.5 }

// Each layer has its own lifetime and request ID alongside the body clip.
export class Gestures {
  gaze = null
  head = null
  expression = null
  energy = null

  get layers() {
    return [this.gaze, this.head, this.expression, this.energy]
      .filter(Boolean)
      .map((layer) => layer.action)
  }

  intensity(now) {
    return sample(this.energy, now, normalEnergy).value
  }

  constructor(events) {
    this.events = events
  }

  finish(channel, now) {
    const current = this[channel]
    if (!current) return
    const { action, id, until } = current
    this.events.push({ event: 'finished', action, id, interrupted: now < until })
    this[channel] = null
  }

  play(request, now, delay) {
    const { action, id, target = 'cursor', side = 'right', duration_ms } = request
    if (action === 'expression' || action === 'set_energy') {
      const face = action === 'expression'
      const channel = face ? 'expression' : 'energy'
      const from = sample(this[channel], now, face ? neutral : normalEnergy)
      const to = face ? { [request.preset]: request.weight ?? 1 } : { value: request.value }
      this.finish(channel, now)
      const until = now + (duration_ms ?? 5000) / 1000
      this[channel] = { action, id, start: now, until, from, to }
      return
    }
    if (action === 'look_at') {
      this.finish('gaze', now)
      const { space, x, y } = request
      this.gaze = { action, id, target, space, x, y, until: now + (duration_ms ?? 3000) / 1000 }
      return
    }
    const from = this.offsets(now)
    this.finish('head', now)
    const start = now + delay
    const duration = { nod: 0.78, shake_head: 1.08 }[action] ?? (duration_ms ?? 1800) / 1000
    this.head = { action, id, side, from, start, duration, until: start + duration }
  }

  expire(now) {
    for (const channel of ['gaze', 'head', 'expression', 'energy']) {
      if (this[channel] && now >= this[channel].until) this.finish(channel, now)
    }
  }

  offsets(now) {
    if (!this.head || now >= this.head.until) return { tilt: 0, nod: 0, curl: 0, yaw: 0 }
    const { action, side, start, duration, from } = this.head
    const t = now - start
    const fade = 1 - envelope(t, 0, Infinity, 0.22)
    let tilt = from.tilt * fade
    let nod = from.nod * fade
    let curl = from.curl * fade
    let yaw = from.yaw * fade
    if (action === 'nod') {
      nod += 0.136 * envelope(t, 0, 0.5, 0.24) - 0.025 * envelope(t, 0.45, 0.74, 0.14)
      curl += 0.14 * Math.sin((t - 0.09) * 10) * envelope(t, 0.09, duration, 0.2)
    } else if (action === 'shake_head') {
      const strength = envelope(t, 0, duration, 0.26)
      yaw += 0.21 * Math.sin(t * 4 * Math.PI / duration) * strength
      curl += 0.13 * Math.sin((t - 0.09) * 4 * Math.PI / duration) * strength
    } else {
      tilt += (side === 'left' ? 1 : -1) * 0.115 * envelope(t, 0, duration, 0.24)
    }
    return { tilt, nod, curl, yaw }
  }

  apply(pose, now, energy, actionSmile = 0, glance = 1) {
    const face = sample(this.expression, now, neutral)
    pose.expression = face
    pose.blush += 0.44 * face.smile + 0.55 * face.happy + 1.1 * face.shy
    pose.blush *= 1 - face.focused
    pose.gazeX += glance * (0.52 * face.shy - 0.34 * face.curious)
    pose.gazeY += glance * (0.42 * face.curious - 0.3 * face.sad - 0.52 * face.shy)
    // Blend out the automatic smile but keep blinks and touch reactions.
    const weight = face.smile + face.happy + face.curious + face.shy + face.sad + face.focused
    const joy = Math.min(1, face.happy + actionSmile * (1 - weight))
    const smileEyes = joy ** 3 * (1 - glance) + Math.min(1, joy + face.shy) ** 3 * glance
    const eyelid = 0.44 * face.focused + 0.14 * face.sad + 0.32 * face.shy
    pose.blink = Math.max(pose.blink, smileEyes, eyelid)
    if (!this.head) return
    const strength = 1 + 0.6 * (energy - 0.5)
    const offsets = this.offsets(now)
    const tilt = offsets.tilt * strength
    const nod = offsets.nod * strength
    const curl = offsets.curl * strength
    const yaw = offsets.yaw * strength
    pose.headYaw += yaw
    pose.gazeX -= 1.6 * yaw
    pose.flutter += 0.36 * curl
    // Limit the combined offsets when a cheek lean or wake-up is still fading.
    pose.tilt = Math.max(-0.14, Math.min(0.14, pose.tilt + tilt))
    pose.nod = Math.min(0.16, pose.nod + nod)
    pose.curl += curl
    if (tilt && !pose.fin) {
      pose.finSide = Math.sign(tilt)
      pose.fin = Math.abs(tilt)
    }
  }

  target(lane) {
    if (this.gaze?.space === 'screen_px')
      return screenGaze(lane, this.gaze.x, this.gaze.y)
    return this.gaze && targets[this.gaze.target]
  }
}
