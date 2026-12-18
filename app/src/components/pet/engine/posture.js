import { envelope } from './touch.js'

// Small shifts have independent clocks. Schedule from the current frame
// so a sleeping or hidden window never builds up a backlog of movements.
export class Posture {
  turn = 0
  lean = 0
  pitch = 0
  lookPitch = 0
  shift = 0
  weightSide = 0
  nextShift = 0
  finSide = 0
  flick = 0
  nextFlick = 0
  sweepSide = 0
  sweep = 0
  nextSweep = 0
  restingSide = 1
  tailPhase = 1
  nextCrossing = 0
  attentionSide = 0
  attentionStart = 0
  incline = 0
  arrival = 0
  neck = 0
  shoulders = 0
  ribs = 0
  waist = 0
  pelvis = 0
  facing = 0
  belt = 0
  back = 0
  bow = 0
  beat = 0
  waveLook = 0
  stride = 0
  shoulderSwing = 0
  lead = 0
  pivot = 0

  followMotion(pose, dt) {
    // The moving base drives this chain upward. Its filters keep their
    // momentum through a handoff, including an interrupted wave.
    const follow = rate => 1 - Math.exp(-dt * rate)
    this.belt += (pose.transfer - this.belt) * follow(24)
    this.back += (this.belt - this.back) * follow(16)
    this.bow += (this.back - this.bow) * follow(13)
    this.beat += (pose.waveBeat - this.beat) * follow(19)
    pose.pelvisYaw += 0.046 * this.belt
    pose.waistYaw += 0.037 * this.back
    pose.ribYaw += 0.039 * this.bow + 0.014 * this.beat
    pose.upperYaw += 0.041 * this.bow + 0.042 * pose.waveBeat
    pose.pelvisShift -= 0.017 * this.belt
    pose.neckYaw -= 0.078 * this.bow + 0.021 * this.beat
    pose.tailYaw -= 0.057 * this.back

    const gaze = pose.headX * Math.abs(this.bow)
    this.waveLook += (gaze - this.waveLook) * follow(14)
    pose.headYaw += 0.17 * this.waveLook + 0.017 * this.beat
    pose.neckYaw += 0.055 * this.waveLook

    // Pelvis follows the advancing leg. The ribcage counter-rotates
    // with the opposite arm while the neck stabilizes the face.
    this.stride += (pose.stride - this.stride) * follow(38)
    this.shoulderSwing += (this.stride - this.shoulderSwing) * follow(36)
    pose.pelvisYaw -= 0.076 * this.stride
    pose.waistYaw += 0.044 * this.stride
    pose.ribYaw += 0.053 * this.shoulderSwing
    pose.upperYaw += 0.065 * this.shoulderSwing
    pose.neckYaw -= 0.042 * this.shoulderSwing
    pose.tailYaw += 0.082 * this.stride

    // Look into a turn before the planted feet pivot. Let the head
    // slow down first when the last step brings the body to a stop.
    this.lead += (pose.heading - this.lead) * follow(22)
    this.pivot += (this.lead - this.pivot) * follow(14)
    pose.headYaw += 0.29 * this.lead
    pose.neckYaw += 0.069 * this.lead
    pose.upperYaw += 0.065 * this.pivot
    pose.ribYaw += 0.038 * this.pivot
  }

  followGaze(pose, dt, standing, side, waveShare) {
    const across = pose.lookAcross ?? 0
    const turn = standing
      ? side
      : Math.sign(across) * envelope(Math.abs(across), 0.1, Infinity, 0.46)
    // Propagate a change of direction down the chain. Let the neck
    // initiate a small glance without having to rotate the whole body.
    const active = standing || pose.reach > 0.25
    const follow = rate => 1 - Math.exp(-dt * (active ? rate : 18))
    const glance = standing ? 0.27 * pose.headX : 0
    const aim = standing ? Math.sign(pose.headX) *
      envelope(Math.abs(pose.headX), 0.1, Infinity, 0.92) : 0
    // As the waving shoulder leads, followMotion supplies part of the turn.
    // Hand over that share gradually even if the gaze target changes.
    const facing = pose.anticipate ? 0.46 * pose.headX * pose.anticipate : (0.395 - 0.18 * waveShare) * aim
    this.facing += (facing - this.facing) * follow(19)
    pose.headYaw += this.facing
    this.neck += (glance + 0.73 * turn - this.neck) * follow(15)
    this.shoulders += (turn - this.shoulders) * follow(11)
    this.ribs += (this.shoulders - this.ribs) * follow(9)
    this.waist += (this.ribs - this.waist) * follow(8)
    this.pelvis += (this.waist - this.pelvis) * follow(7)
    pose.neckYaw = 0.113 * this.neck
    pose.upperYaw = 0.081 * this.shoulders
    pose.ribYaw = 0.064 * this.ribs
    pose.waistYaw = 0.046 * this.waist
    pose.pelvisYaw = 0.041 * this.pelvis
    pose.pelvisShift = 0.015 * this.pelvis
    pose.tailYaw -= 0.072 * this.pelvis
  }

  idle(pose, now) {
    if (now >= this.nextFlick) {
      this.flick = now + 4 + Math.random() * 11
      this.nextFlick = this.flick + 0.6
      this.finSide = Math.random() < 0.5 ? -1 : 1
    }
    if (!pose.fin && now >= this.flick) {
      const t = now - this.flick
      pose.fin = 0.14 * envelope(t, 0, 0.24, 0.11) - 0.05 * envelope(t, 0.21, 0.46, 0.12)
      pose.finSide = this.finSide
    }
    if (now >= this.nextSweep) {
      this.sweep = now + 1 + Math.random() * 4
      this.nextSweep = this.sweep + 4.6
      this.sweepSide = -this.sweepSide || (Math.random() < 0.5 ? -1 : 1)
    }
    pose.tailYaw += 0.16 * this.sweepSide * envelope(now - this.sweep, 0, 4.6, 1.8)
    if (!this.nextShift) this.nextShift = now + 1.5 + Math.random() * 2
    if (now >= this.nextShift) {
      this.weightSide = -this.weightSide || (Math.random() < 0.5 ? -1 : 1)
      this.nextShift = now + 9 + Math.random() * 10
    }
  }

  // Seconds still needed to settle at the resting side.
  get crossing() {
    return Math.abs(this.restingSide - this.tailPhase) / 2
  }

  swayTail(pose, now, dt, idle, cue, reducedMotion) {
    // On entering quiet or reduced motion, settle on the nearer side.
    if (reducedMotion) this.restingSide = Math.sign(this.tailPhase) || this.restingSide
    // An idle crossing changes the resting side. An explicit sway borrows
    // the opposite side for one beat and returns to the current resting side.
    if (!idle || cue || reducedMotion) this.nextCrossing = 0
    else if (now >= this.nextCrossing) {
      if (this.nextCrossing && dt <= 0.15) this.restingSide *= -1
      this.nextCrossing = now + 20 + Math.random() * 20
    }
    const across = !reducedMotion && cue && now >= cue.start && now < cue.until - 1
    const target = across ? -this.restingSide : this.restingSide
    // One second per crossing, easing at both ends. Retarget from the
    // live phase so an interruption never teleports the fluke.
    const step = 2 * (across ? Math.min(dt, now - cue.start) : dt)
    this.tailPhase += Math.max(-step, Math.min(step, target - this.tailPhase))
    pose.tailSide = Math.sin(this.tailPhase * Math.PI / 2)
    if (reducedMotion) {
      if (cue) pose.tailPitch += 0.04 * envelope(now, cue.start, cue.until, 1)
    } else {
      pose.sway += 0.03 * this.tailPhase * (1 - this.tailPhase ** 2)
      if (pose.prone) {
        // A slow shift under the breath keeps successive strokes unequal.
        // Feed the same springs as standing so the fork trails the base.
        const resting = envelope(pose.prone, 0.5, Infinity, 0.22)
        const drift = 0.031 * Math.sin(0.83 * now)
        const lift = (0.065 + 0.049 * pose.listening) * pose.breathing
        pose.tailYaw += resting * (drift + lift + 0.05 * Math.abs(pose.nuzzle))
      }
      if (cue) {
        // Round the far end of the stroke. Reverse the base while the
        // spring chain is still carrying the tip out and up.
        const t = now - cue.start
        const arc = envelope(t, 0.54, 2.15, 0.56)
        const angle = (t - 1.1) * Math.PI
        pose.tailYaw += this.restingSide * 0.105 * arc * Math.sin(angle)
        pose.tailPitch += 0.14 * arc * Math.cos(angle)
      }
    }
  }

  apply(pose, now, dt, standing, quiet, prepare = 0, freeHead = true) {
    if (quiet) this.idle(pose, now)
    else {
      this.nextFlick = this.nextSweep = this.nextShift = 0
      this.weightSide = 0
    }

    // A planted glance can shift weight. Pointing uses the angle
    // relative to the target while the feet hold the authored pivot.
    const follow = 1 - Math.exp(-dt * (standing ? 5 : 15))
    const glance = standing ? pose.headX : 0
    const waveShare = Math.min(1, Math.max(0, pose.transfer))
    const side = Math.sign(glance) * envelope(Math.abs(glance), 0.42, Infinity, 0.56) * (1 - 0.78 * waveShare)
    this.followGaze(pose, dt, standing, side, waveShare)
    // The final step can end already facing a nearby target. Brake
    // only the part of the turn that won't carry into that gesture.
    const carry = Math.max(0, -pose.heading * prepare)
    pose.heading *= 1 - Math.min(0.85, carry)
    this.followMotion(pose, dt)
    // Respond once per sustained glance. Hysteresis avoids retriggering
    // when a pointer hovers around the threshold.
    const threshold = this.attentionSide ? 0.51 : 0.72
    const direction = freeHead && Math.abs(glance) > threshold ? Math.sign(glance) : 0
    if (direction !== this.attentionSide) {
      this.attentionStart = now
      this.attentionSide = direction
    }
    const incline = -0.052 * direction * envelope(now - this.attentionStart, 0.24, 2.13, 0.58)
    this.incline += (incline - this.incline) * (1 - Math.exp(-dt * 12))
    pose.tilt += this.incline
    const tilt = standing ? pose.tilt : 0
    const pitch = standing ? 0.18 * pose.nod - 0.023 * pose.headY : 0
    // The eyes acquire the target first. Ease the larger standing glance
    // out as a jump, touch or sleep takes over, keeping room for the chin.
    const glancePitch = -pose.headY * (pose.headY > 0 ? 0.18 : 0.12)
    this.lookPitch += ((standing ? glancePitch : 0) - this.lookPitch) * (1 - Math.exp(-dt * 16))
    // Preserve an authored nod even when already looking down.
    const room = Math.max(0, 1 - Math.abs(pose.nod) / 0.23)
    pose.nod += (this.lookPitch - 0.035 * pose.headY) * room
    this.turn += (0.088 * side + 0.026 * prepare - this.turn) * follow
    // Retain part of the final turn while the pointing shoulder takes
    // over. Only pivot once the stride has finished travelling.
    if (!pose.pointSide) {
      const remaining = Math.max(0, 1 - Math.abs(pose.yaw) / 1.04)
      this.arrival = prepare * remaining
    } else if (!pose.takeover) this.arrival = 0
    const arrival = this.arrival * (pose.takeover ?? 1)
    const pivot = 0.275 * arrival
    pose.yaw += pivot
    pose.headYaw += 0.327 * this.arrival * (pose.lookTakeover ?? 1) - pivot
    pose.neckYaw += 0.047 * arrival
    pose.upperYaw += 0.034 * arrival
    pose.waistYaw += 0.019 * arrival
    pose.shoulder += 0.056 * Math.abs(arrival)
    pose.turn += 0.056 * arrival
    this.lean += (0.18 * tilt - 0.028 * side - this.lean) * follow
    this.pitch += (pitch - this.pitch) * follow
    const shift = quiet ? 0.044 * this.weightSide : 0
    this.shift += (shift - this.shift) * (1 - Math.exp(-dt * (quiet ? 1.3 : 8)))
    // Move the hips above the supporting foot. The renderer compensates
    // the thighs so the soles stay planted as the shoulders settle.
    pose.pelvisShift += 0.35 * this.shift
    pose.chestYaw = this.turn + pose.ribYaw
    // Share the weight shift with the hips. Too much simultaneous
    // twist and forward bend folds the fabric at the waist.
    pose.chestPitch = Math.min(this.pitch, 0.034 - 0.21 * Math.abs(this.turn))
    pose.chestRoll = 0.24 * (this.lean + this.shift)
    pose.sway += 0.58 * (this.lean + this.shift)
    pose.headYaw += 0.38 * this.turn
    pose.tilt -= 0.36 * this.shift
    pose.turn += 0.95 * this.shift
    pose.elbow += 0.4 * this.lean
    pose.tailYaw -= 0.54 * this.turn + 1.8 * this.shift
  }
}
