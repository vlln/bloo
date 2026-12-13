const clamp = (x, limit) => Math.max(-limit, Math.min(limit, x))

// Integrate at most 1/120 s at a time so the same spring works at idle
// and while animating. A suspended window resumes at the current target.
class Spring {
  angle = 0
  speed = 0

  constructor(frequency, damping, limit) {
    this.frequency = frequency
    this.damping = damping
    this.limit = limit
  }

  update(target, dt) {
    const goal = clamp(target, this.limit)
    if (dt > 0.15) {
      this.angle = goal
      this.speed = 0
    } else if (dt > 0) {
      const steps = Math.ceil(dt * 120)
      const step = dt / steps
      for (let i = 0; i < steps; i++) {
        const pull = (goal - this.angle) * this.frequency ** 2
        const drag = 2 * this.damping * this.frequency * this.speed
        this.speed += (pull - drag) * step
        this.angle += this.speed * step
        if (Math.abs(this.angle) > this.limit) {
          this.angle = clamp(this.angle, this.limit)
          this.speed = 0
        }
      }
    }
    return this.angle
  }
}

export class Inertia {
  tail = new Spring(16, 0.52, 0.21)
  base = new Spring(26, 0.82, 0.19)
  middle = new Spring(21, 0.72, 0.21)
  tip = new Spring(15, 0.63, 0.19)
  balance = new Spring(17, 0.84, 1)
  hem = new Spring(25, 0.65, 0.055)
  fluke = new Spring(18, 0.54, 0.22)
  leftFin = new Spring(29, 0.57, 0.19)
  rightFin = new Spring(29, 0.57, 0.19)
  curl = new Spring(36, 0.48, 0.29)
  yaw = 0
  roll = 0
  height = 0

  apply(pose, dt, motion, now) {
    const roll = pose.sway + pose.tilt + pose.chestRoll
    const height = pose.lift + pose.stretch
    const rate = dt > 0 && dt <= 0.15 ? 1 / dt : 0
    const turn = clamp((pose.yaw - this.yaw) * rate, 4)
    const rock = clamp((roll - this.roll) * rate, 2)
    const rise = clamp((height - this.height) * rate, 1)
    this.yaw = pose.yaw
    this.roll = roll
    this.height = height

    // Screen motion dies away even if a held pointer stops sending events.
    const follow = motion ? Math.exp(-Math.max(0, now - motion.now) / 0.09) / 850 : 0
    const dx = motion ? clamp(motion.vx * follow, 1) : 0
    const dy = motion ? clamp(motion.vy * follow, 1) : 0
    const sweep = pose.tailYaw - 0.027 * turn - 0.18 * dx
    pose.tailBase = this.base.update(sweep, dt)
    pose.tailMiddle = this.middle.update(pose.tailBase * 1.15, dt)
    pose.tailYaw = this.tail.update(pose.tailMiddle, dt)
    pose.tailTip = this.tip.update(pose.tailYaw, dt)
    // The turn itself reveals the fluke in profile.
    pose.counterbalance = this.balance.update(pose.counterbalance, dt) *
      Math.max(0, Math.min(1, (0.74 - Math.abs(pose.yaw)) / 0.44))
    pose.tailPitch = this.fluke.update(pose.tailPitch + 0.12 * (rise - dy), dt)
    pose.hem = this.hem.update(0.052 * (dy - rise), dt)
    // Apply the root's bend limit after combining the two sources of motion.
    const flutter = pose.flutter - 0.09 * (rise - dy)
    pose.leftFin = this.leftFin.update(flutter + (pose.finSide === -1 ? pose.fin : 0), dt)
    pose.rightFin = this.rightFin.update(flutter + (pose.finSide === 1 ? pose.fin : 0), dt)
    pose.curl = this.curl.update(pose.curl - 0.06 * rock + 0.14 * dx - 0.018 * turn, dt)
  }
}
