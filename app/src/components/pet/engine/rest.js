import { envelope } from './touch.js'

export const napDelay = 90

const lowerAt = 1.7
const descent = 3.3
export const settledAt = lowerAt + descent
const peekDuration = 1.05
const nuzzleDuration = 1.36
const elbows = 0.72
const pillowTime = 0.92
const rise = 1.46
const breathRate = 1.54
const period = 2 * Math.PI / breathRate
const burst = 1.5 * period

export function catchBreath(pose, t) {
  const lean = envelope(t, 0, 2.15, 0.42)
  const puff = envelope(t, 0.16, 0.91, 0.36) + 0.85 * envelope(t, 0.98, 1.8, 0.4)
  pose.brace = lean
  pose.bend += 0.39 * lean
  pose.nod += 0.169 * lean - 0.077 * puff
  pose.stretch += 0.038 * puff - 0.071 * lean
  pose.blink = Math.max(pose.blink, 0.48 * lean - 0.21 * puff)
  pose.mouth = 0.63 * puff
  pose.mouthRound = 1
  pose.mouthWidth += 0.3 * puff
  pose.flutter -= 0.09 * puff
  pose.tailPitch -= 0.11 * lean
}

export function sleepyBlink(pose, age) {
  const heavy = envelope(age, -13, -12.05, 0.44)
  const dip = envelope(age, -7.6, -6.28, 0.65)
  const recover = envelope(age, -6.57, -5.84, 0.27)
  const hand = envelope(age, -2.95, -0.03, 0.83)
  const yawn = envelope(age, -2.61, -0.41, 0.95)
  pose.yawn = hand
  const attention = 1 - envelope(age, -3.4, 0, 0.56)
  pose.headX *= attention
  pose.headY *= attention
  pose.blink = Math.max(pose.blink, heavy, dip, yawn)
  pose.nod += 0.16 * dip - 0.063 * recover + 0.119 * hand - 0.035 * yawn
  pose.headYaw += 0.49 * hand
  pose.tilt -= 0.145 * hand
  pose.flutter -= 0.13 * yawn
  pose.stretch += 0.018 * yawn - 0.023 * dip
  pose.mouthRound = yawn
  pose.mouth = 0.95 * yawn
  pose.mouthWidth -= 0.06 * yawn
}

// Keep a single reversible clip clock. Retargeting a look or starting
// speech during the push-up must not restart the rise.
export class Rest {
  lastActive = 0
  x = 0
  y = 0
  wake = null
  listening = null
  wokeAt = 0
  depth = 0
  peekAt = -Infinity
  touch = null
  glance = 0
  nextDream = 0
  dream = null

  decorate(pose, now, enabled) {
    const resting = envelope(pose.prone, 0.82, Infinity, 0.18)
    pose.breathing = Math.sin(now * breathRate) * Math.max(resting, pose.listening)
    if (pose.nuzzle) pose.blush += 0.42 * Math.abs(pose.nuzzle)
    if (pose.prone < 1 || this.wake || this.listening) {
      this.dream = null
      this.nextDream = 0
      return
    }
    // Start on an exhale. Count whole breaths between chances (49–90 s)
    // so the bubble bursts at the second peak even at low drawing rates.
    if (!this.nextDream) {
      const earliest = Math.max(now, this.lastActive + napDelay + settledAt + 20)
      this.nextDream = (Math.ceil(earliest / period + 0.25) - 0.25) * period
    }
    if (now >= this.nextDream) {
      const roll = Math.random()
      this.dream = roll < 0.8 ? { start: this.nextDream, bubble: roll < 0.46 } : null
      this.nextDream += (12 + Math.floor(Math.random() * 11)) * period
      if (now >= this.nextDream) this.nextDream = 0
    }
    if (!enabled || this.peeking(now)) this.dream = null
    if (!this.dream) return
    const t = now - this.dream.start
    if (t >= (this.dream.bubble ? burst + 0.5 : 4.2)) this.dream = null
    else if (!this.dream.bubble) pose.zzz = t
    else if (t < burst) {
      const size = 0.64 + 0.36 * pose.breathing
      pose.bubble = size * envelope(t, 0, Infinity, 1) * (0.84 + 0.16 * envelope(t, period, Infinity, 1))
    } else pose.pop = (t - burst) / 0.5
  }

  peeking(now) {
    return now - this.peekAt < (this.touch ? nuzzleDuration : peekDuration)
  }

  nuzzle(now, side) {
    // Keep the visible eye open if the pointer already drew her attention.
    const glance = this.peeking(now) ? this.glance : 0
    if (!glance) this.peekSide = -side
    this.touch = { side, glance, from: this.lean(now) }
    this.peekAt = now
    this.dream = null
  }

  lean(now) {
    if (!this.touch || !this.peeking(now)) return 0
    const t = now - this.peekAt
    const { side, from } = this.touch
    const towards = from + (side - from) * envelope(t, 0, Infinity, 0.34)
    return towards * (1 - envelope(t, 0.44, Infinity, 0.8))
  }

  sleepingFace(pose, now, age) {
    const t = now - this.peekAt
    if (this.touch && this.peeking(now)) {
      pose.nuzzle = this.lean(now)
      const open = envelope(t, 0.16, Infinity, 0.32)
      const close = envelope(t, 0.79, Infinity, nuzzleDuration - 0.79)
      this.glance = (this.touch.glance * (1 - open) + 0.78 * open) * (1 - close)
    } else {
      // Look up once on the elbows, then let the lids lead the cheek down.
      const glance = envelope(age, 3.5, 4.68, 0.4)
      this.glance = 0.84 * Math.max(glance, envelope(t, 0, peekDuration, 0.29))
    }
    pose.blink *= 1 - this.glance
    if (this.glance && this.peeking(now)) {
      pose.wink = 1
      pose.side = this.peekSide
    }
  }

  // Speech, gaze and presence can share the supported pose. A body
  // action or direct contact still calls wakeUp to release both hands.
  attend(now) {
    this.finishListen(now)
    if (!this.listening) this.wakeUp(now)
  }

  finishListen(now) {
    if (!this.listening) return
    const end = this.listening.until + pillowTime
    if (now >= end) this.reset(end - napDelay - settledAt)
  }

  // Only requests sampled by this frame can be confirmed by its draw.
  finishReceipts(status) {
    const clip = this.listening
    if (!clip || !clip.reports.length) return
    const count = status === 'ready' ? clip.sampled : clip.reports.length
    if (!count) return
    clip.sampled = 0
    for (const report of clip.reports.splice(0, count)) report(status)
  }

  listen(now, duration, pose) {
    const current = this.listening
    if (current && now <= current.until) {
      current.holdUntil = Math.max(current.holdUntil, current.ready + duration, now + duration)
      current.until = Math.max(current.until, current.holdUntil)
      return
    }
    const from = this.prone(now)
    const travel = Math.abs(elbows - from) * (from > elbows ? 2.5 : descent)
    const ready = now + travel
    this.reset(now - napDelay - settledAt)
    this.listening = {
      from, start: now, ready, holdUntil: ready + duration, until: ready + duration,
      reports: [], sampled: 0,
      support: pose?.listening ?? 0,
      blink: pose?.blink ?? 0, wink: pose?.wink ?? 0, side: pose?.side,
      nuzzle: pose?.nuzzle ?? 0,
    }
  }

  holdForSpeech(now, speechEnd = now, pose) {
    const clip = this.listening
    if (!clip) return
    // A new sentence during the descent lifts her from the current frame.
    if (now > clip.until && speechEnd > now) {
      this.listen(now, 0, pose)
    }
    this.listening.until = Math.max(this.listening.holdUntil, speechEnd)
  }

  listeningFace(pose, now) {
    const { start, ready, until, blink, wink, side, nuzzle, support } = this.listening
    const brace = envelope(now, Math.max(start, ready - 0.44), Infinity, 0.44)
    pose.listening = (support + (1 - support) * brace) * (1 - envelope(now, until, Infinity, 0.4))
    this.listening.weight = pose.listening
    if (now > until) this.finishReceipts('cancelled')
    else if (now >= ready && pose.listening === 1) this.listening.sampled = this.listening.reports.length
    const open = envelope(now, start, Infinity, 0.36)
    const close = envelope(now, until, Infinity, 0.65)
    pose.blink = Math.max(blink * (1 - open), pose.blink * open, close)
    pose.wink = wink * (1 - open)
    if (pose.wink) pose.side = side
    pose.nuzzle = nuzzle * (1 - open)
    pose.sleepy = now > until || (blink > 0.9 && open < 0.5)
    this.glance = 1 - pose.blink
  }

  prone(now) {
    if (this.listening) {
      const { from, start, ready, until } = this.listening
      if (now < ready)
        return from + (elbows - from) * envelope(now, start, Infinity, ready - start)
      return elbows + (1 - elbows) * envelope(now, until, Infinity, pillowTime)
    }
    if (!this.wake) {
      const age = now - this.lastActive - napDelay
      return Math.max(0, Math.min(1, (age - lowerAt) / descent))
    }
    const { start, lowered, brake, speed, incoming } = this.wake
    const t = Math.max(0, now - start)
    if (t < brake)
      return lowered + incoming * t - (incoming + speed) * t * t / (2 * brake)
    return speed * this.risingFor(now)
  }

  settle(now) {
    const progress = this.prone(now)
    this.reset(progress > 0
      ? now - napDelay - lowerAt - progress * descent
      : Math.min(this.lastActive, now - napDelay))
  }

  risingFor(now) {
    return this.wake ? Math.max(0, this.wake.standAt - now) : 0
  }

  reset(now) {
    this.finishReceipts('cancelled')
    this.dream = null
    this.nextDream = 0
    this.lastActive = now
    this.wake = null
    this.listening = null
    this.peekAt = -Infinity
    this.touch = null
    this.glance = 0
    this.depth = 0
  }

  wakeUp(now, x = this.x) {
    this.finishListen(now)
    const sleepyTime = now - this.lastActive - napDelay
    if (sleepyTime > 0) {
      const peek = this.peeking(now)
      const side = peek ? this.peekSide : (x < 0 ? 1 : -1)
      // Reverse the descent with constant acceleration, then push up at
      // the speed needed to reach standing on the original cue deadline.
      const lowered = this.prone(now)
      const duration = rise * lowered
      const brake = Math.min(0.18, duration * 0.32)
      const velocity = this.listening ? (lowered - this.prone(now - 0.001)) * 1000 : 1 / descent
      const incoming = brake ? Math.min(velocity, (1 - lowered) / brake) : 0
      const speed = duration ? (lowered + incoming * brake / 2) / (duration - brake / 2) : 0
      this.wake = {
        start: now, sleepyTime, side, glance: this.glance, peek, nuzzle: this.lean(now),
        standAt: now + duration, lowered, brake, incoming, speed, listening: this.listening?.weight,
      }
      this.finishReceipts('cancelled')
      this.listening = null
      this.peekAt = -Infinity
      this.touch = null
      this.glance = 0
      this.depth = envelope(sleepyTime, 0, Infinity, 3.6)
      this.wokeAt = now
    }
    this.lastActive = now
  }

  drowsiness(now) {
    return this.depth * (1 - envelope(now - this.wokeAt, 0, Infinity, 4))
  }

  // Keep the open eye through both a push-up and a direct lift.
  wakingFace(pose, t, heavy) {
    const { glance, peek, side, nuzzle } = this.wake
    if (this.wake.listening) pose.listening = this.wake.listening * (1 - envelope(t, 0, Infinity, 0.2))
    if (t < 0.22) pose.nuzzle = nuzzle * (1 - envelope(t, 0, Infinity, 0.22))
    const closed = heavy * (1 - envelope(t, 0, Infinity, 0.26))
    pose.blink = Math.max(pose.blink, closed) * (1 - glance)
    pose.wink = heavy * (peek ? 1 : 1 - glance) * (1 - envelope(t, 0.22, Infinity, 0.26))
    if (pose.wink > 0) pose.side = side
  }

  animate(pose, now, x, y, stretchWeight = 1, quiet = false, reduced = false) {
    this.finishListen(now)
    if (reduced) {
      if (this.listening) this.reset(now)
      this.touch = null
      this.peekAt = -Infinity
      if (this.wake) this.wake.nuzzle = 0
    }
    if (!quiet && Math.hypot(x - this.x, y - this.y) > 0.018) {
      this.x = x
      this.y = y
      if (!this.listening && Math.hypot(x, y) < 1.5) {
        if (reduced || this.prone(now) < 1) this.wakeUp(now, x)
        else if (now - this.peekAt > 5) {
          this.touch = null
          this.peekAt = now
          this.peekSide = x < 0 ? 1 : -1
        }
      }
    }
    if (this.listening) return this.listeningFace(pose, now)
    const sleepyTime = now - this.lastActive - napDelay
    if (this.wake && now - this.wake.start >= 1.9) this.wake = null
    if (!this.wake && sleepyTime <= 0) return

    const age = this.wake?.sleepyTime ?? sleepyTime
    const t = this.wake ? now - this.wake.start : 0
    const depth = envelope(age, 0, Infinity, 3.6)
    const nod = quiet ? 0 : envelope(age, 0.4, 1.65, 0.6) + envelope(age, 1.8, 3.25, 0.7)
    const settling = 1 - envelope(t, 0, Infinity, 0.56)
    const heavy = Math.min(1, depth + 0.38 * nod)
    const sleeping = depth * settling
    pose.sleepy = t < 0.48
    pose.blink *= 1 - depth
    pose.nod = (0.11 * depth + 0.095 * nod) * settling
    pose.tilt += 0.06 * sleeping
    pose.stretch -= 0.018 * sleeping
    pose.flutter -= 0.11 * sleeping
    pose.curl -= 0.14 * sleeping
    if (!this.wake) {
      pose.blink = Math.max(pose.blink, heavy)
      this.glance = 0
      if (!quiet && !reduced) this.sleepingFace(pose, now, age)
      return
    }

    this.wakingFace(pose, t, heavy)
    if (this.wake.listening) return
    const stretch = depth * stretchWeight
    const reach = stretch * envelope(t, 0.48, 1.79, 0.54)
    // A push-up replaces the overhead stretch when the hands are planted.
    const freeArms = reduced ? 1 : 1 - envelope(age, lowerAt, Infinity, 0.6)
    pose.shoulder += 0.51 * reach * freeArms
    pose.elbow += 0.44 * stretch * freeArms * envelope(t, 0.61, 1.9, 0.54)
    pose.nod -= 0.062 * reach
    pose.stretch += 0.021 * reach
    pose.flutter += 0.13 * depth * Math.sin(22 * t) * envelope(t, 0.25, 1, 0.28)
    pose.curl += 0.15 * reach
    pose.blink = Math.max(pose.blink, stretch * envelope(t, 0.69, 1.5, 0.25))
    pose.mouth = Math.max(pose.mouth, reach)
  }
}
