import { envelope } from './touch.js'

function balance(pose, angle, weight) {
  const rock = Math.cos(angle) * weight
  pose.tilt -= 0.14 * rock
  pose.nod += 0.065 * Math.sin(angle) * weight
  pose.sway -= 0.041 * rock
  pose.shoulder += 0.21 * weight
  pose.elbow += 0.64 * weight
}

// Measure signed turns around the face, before the gaze springs smooth
// the cursor. A straight pass through the centre must never count as a turn.
export class Orbit {
  angle = null
  travel = 0
  moved = -Infinity
  recovery = -Infinity
  direction = 0
  phase = 0

  recovering(now) {
    return now - this.recovery < 1.55
  }

  balancing(now) {
    return Math.abs(this.travel) >= Math.PI * 2 || this.recovering(now)
  }

  reset() {
    this.angle = null
    this.travel = 0
    this.recovery = -Infinity
  }

  apply(pose, now, x, y) {
    if (!this.recovering(now)) this.track(pose, now, x, y)
    const t = now - this.recovery
    if (this.recovering(now)) {
      const weight = 1 - envelope(t, 0.58, Infinity, 0.92)
      const arc = this.phase + this.direction * Math.PI * Math.min(1, t / 0.55)
      balance(pose, arc, weight)
      pose.tailYaw += 0.18 * Math.cos(arc) * weight
      pose.bend += 0.1 * weight
      pose.mouth = 0.32 * weight
      pose.spiral = envelope(t, 0, 0.94, 0.16)
      pose.spin = this.direction * (1 + 4 * t)
      pose.blink = envelope(t, 0.86, 1.1, 0.1) + envelope(t, 1.16, 1.42, 0.11)
    }
  }

  track(pose, now, x, y) {
    // Undo the 168:224 window aspect ratio and centre on the eye line.
    const dy = (y - 0.12) * 4 / 3
    const radius = Math.hypot(x, dy)
    const angle = Math.atan2(dy, x)
    const delta = angle - this.angle
    const step = Math.atan2(Math.sin(delta), Math.cos(delta))
    const near = radius >= 0.19 && radius <= 2.1
    const paused = now - this.moved > 0.12
    const complete = Math.abs(this.travel) >= 3.9 * Math.PI
    if (complete && (!near || (paused && Math.abs(step) < 0.035))) {
      this.direction = Math.sign(this.travel)
      this.phase = this.angle
      this.recovery = near ? this.moved + 0.12 : now
      this.angle = null
      this.travel = 0
      return
    }
    if (!near || this.angle === null || paused || Math.abs(step) > 1.4 ||
        (!complete && now - this.start > 2.25) || step * Math.sign(this.travel) < -0.13) {
      this.start = now
      this.travel = 0
      this.moved = now
      this.angle = near ? angle : null
      return
    }
    if (Math.abs(step) > 0.015) {
      this.travel += step
      this.moved = now
      this.angle = angle
    }
    const chase = envelope(Math.abs(this.travel), 2 * Math.PI, Infinity, 1.6 * Math.PI)
    balance(pose, angle, chase)
    pose.gazeX *= 1 - 0.38 * chase
    pose.gazeY *= 1 - 0.38 * chase
  }
}
