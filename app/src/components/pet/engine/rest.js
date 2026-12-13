import { envelope } from './touch.js'

export const napDelay = 90

// Rest is part of idle. A gesture or a queued action can take over at once.
export class Rest {
  lastActive = 0
  x = 0
  y = 0
  wake = null
  wokeAt = 0
  depth = 0

  reset(now) {
    this.lastActive = now
    this.wake = null
    this.depth = 0
  }

  wakeUp(now, x = this.x) {
    const sleepyTime = now - this.lastActive - napDelay
    if (sleepyTime > 0) {
      this.wake = { start: now, sleepyTime, side: x < 0 ? 1 : -1 }
      this.depth = envelope(sleepyTime, 0, Infinity, 3.6)
      this.wokeAt = now
    }
    this.lastActive = now
  }

  drowsiness(now) {
    return this.depth * (1 - envelope(now - this.wokeAt, 0, Infinity, 4))
  }

  animate(pose, now, x, y, stretchWeight = 1) {
    if (Math.hypot(x - this.x, y - this.y) > 0.018) {
      this.x = x
      this.y = y
      if (Math.hypot(x, y) < 1.5) this.wakeUp(now, x)
    }
    const sleepyTime = now - this.lastActive - napDelay
    if (this.wake && now - this.wake.start >= 1.9) this.wake = null
    if (!this.wake && sleepyTime <= 0) return

    const age = this.wake?.sleepyTime ?? sleepyTime
    const t = this.wake ? now - this.wake.start : 0
    const depth = envelope(age, 0, Infinity, 3.6)
    const nod = envelope(age, 0.4, 1.65, 0.6) + envelope(age, 1.8, 3.25, 0.7)
    const settling = 1 - envelope(t, 0, Infinity, 0.56)
    const heavy = Math.min(1, depth + 0.38 * nod)
    const sleeping = depth * settling
    pose.sleepy = t < 0.48
    pose.blink = Math.max(
      pose.blink * (1 - depth),
      heavy * (1 - envelope(t, 0, Infinity, 0.26)),
    )
    pose.nod = (0.11 * depth + 0.095 * nod) * settling
    pose.tilt += 0.06 * sleeping
    pose.stretch -= 0.018 * sleeping
    pose.flutter -= 0.11 * sleeping
    pose.curl -= 0.14 * sleeping
    if (!this.wake) return

    // Open the eye nearest the pointer first, then lift shoulders and elbows
    // in sequence, keeping the elbows away from the cheeks.
    pose.wink = heavy * (1 - envelope(t, 0.22, Infinity, 0.26))
    if (pose.wink > 0) pose.side = this.wake.side
    const stretch = depth * stretchWeight
    const reach = stretch * envelope(t, 0.48, 1.79, 0.54)
    pose.shoulder += 0.51 * reach
    pose.elbow += 0.44 * stretch * envelope(t, 0.61, 1.9, 0.54)
    pose.nod -= 0.062 * reach
    pose.stretch += 0.021 * reach
    pose.flutter += 0.13 * depth * Math.sin(22 * t) * envelope(t, 0.25, 1, 0.28)
    pose.curl += 0.15 * reach
    pose.blink = Math.max(pose.blink, stretch * envelope(t, 0.69, 1.5, 0.25))
    if (reach > 0.39) pose.mouth = 1
  }
}
