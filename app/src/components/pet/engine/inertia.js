import { envelope } from './touch.js'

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
  hem = new Spring(24, 0.68, 0.095)
  frontHem = new Spring(31, 0.78, 0.075)
  backHem = new Spring(19, 0.74, 0.048)
  hemTwist = new Spring(21, 0.76, 0.044)
  fluke = new Spring(18, 0.54, 0.22)
  leftFin = new Spring(29, 0.57, 0.19)
  rightFin = new Spring(29, 0.57, 0.19)
  curl = new Spring(36, 0.48, 0.29)
  leftPalm = new Spring(22, 0.44, 1)
  rightPalm = new Spring(22, 0.44, 1)
  yaw = 0
  roll = 0
  height = 0

  apply(pose, dt, motion, now, reducedMotion) {
    // The cheek reaches the mittens at the end of the descent. Transfer
    // weight across the palms while nuzzling, leaving room for a finger.
    const contact = envelope(pose.prone, 0.93, Infinity, 0.07)
    // Let the spring pass slightly through zero as she lifts her head.
    // Clear residual movement when leaving the clip or disabling motion.
    const elapsed = pose.prone && !reducedMotion ? dt : Infinity
    const left = this.leftPalm.update(contact * (0.59 - 0.28 * pose.nuzzle), elapsed)
    const right = this.rightPalm.update(contact * (0.44 + 0.31 * pose.nuzzle), elapsed)
    const pressLeft = Math.max(0, -pose.cheekPress)
    const pressRight = Math.max(0, pose.cheekPress)
    pose.leftCheek = pressLeft + (1 - pressLeft) * (Math.abs(left) < 0.01 ? 0 : left)
    pose.rightCheek = pressRight + (1 - pressRight) * (Math.abs(right) < 0.01 ? 0 : right)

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
    // The turn itself reveals the fluke. Fold with the body angle directly
    // so the tip stays inside the window even during a quick pivot.
    const opening = this.balance.update(reducedMotion ? 0 : pose.counterbalance, dt)
    const profile = envelope(Math.abs(pose.yaw + pose.pelvisYaw), 0.1, Infinity, 0.55)
    pose.tailFan = (0.93 + 0.07 * opening) * (1 - profile)
    pose.tailPitch = this.fluke.update(pose.tailPitch + 0.12 * (rise - dy), dt)
    // The apron settles first. Limit the rear panel near the tail root.
    const cloth = reducedMotion ? 0 : 1
    const flare = cloth * (dy - rise + 0.54 * pose.spread)
    pose.hem = this.hem.update(0.125 * flare, dt)
    pose.frontHem = this.frontHem.update(0.102 * flare, dt)
    pose.backHem = this.backHem.update(0.065 * flare, dt)
    pose.hemTwist = this.hemTwist.update(-0.023 * turn * cloth, dt)
    // Apply the root's bend limit after combining the two sources of motion.
    const flutter = pose.flutter - 0.09 * (rise - dy)
    pose.leftFin = this.leftFin.update(flutter + (pose.finSide === -1 ? pose.fin : 0), dt)
    pose.rightFin = this.rightFin.update(flutter + (pose.finSide === 1 ? pose.fin : 0), dt)
    pose.curl = this.curl.update(pose.curl - 0.06 * rock + 0.14 * dx - 0.018 * turn, dt)
  }
}
