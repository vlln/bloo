import { envelope } from './touch.js'

const clamp = (x, min, max) => Math.max(min, Math.min(max, x))
const smooth = (t) => t * t * (3 - 2 * t)
const settle = 0.28

function destination(lane, x, y, space) {
  if (space === 'screen_px') {
    return [
      clamp(x / lane.scale - lane.foot_x, lane.left, lane.right),
      clamp(y / lane.scale - lane.foot_y, lane.top, lane.bottom),
    ]
  }
  return [
    lane.left + x * (lane.right - lane.left),
    y === undefined ? lane.y : lane.top + y * (lane.bottom - lane.top),
  ]
}

export class Walk {
  constructor(lane, x, y, space) {
    this.origin = lane.x
    this.x = lane.x
    this.originY = lane.y
    this.y = lane.y
    this.horizontalOnly = y === undefined
    const [goal, goalY] = destination(lane, x, y, space)
    this.goal = goal
    this.goalY = goalY
    const delta = this.goal - this.origin
    const dy = goalY - lane.y
    const distance = Math.hypot(delta, dy)
    this.direction = Math.sign(delta)
    this.aim = distance ? [1.5 * delta / distance, -1.5 * dy / distance] : [0, 0]
    this.swimming = Math.abs(dy) >= 1
    this.running = !this.swimming && Math.abs(delta) >= 150
    this.lead = this.running ? 0.38 : 0.23
    this.stepTime = this.running ? 0.155 : 0.215
    if (this.swimming) {
      this.travelTime = 0.65 + distance / 330
      this.arc = Math.max(0, Math.min(65, distance * 0.16, Math.min(lane.y, goalY) - lane.top))
      this.duration = this.lead + this.travelTime + settle
      return
    }
    // Start and finish with feet together. Each of those steps travels
    // half a stride, with the leading foot moving first.
    const maxStride = this.running ? 26 : 12
    this.steps = 1 + Math.ceil(Math.abs(delta) / maxStride)
    this.stride = delta / Math.max(1, this.steps - 1)
    this.duration = Math.max(Math.abs(delta), Math.abs(dy)) < 0.5
      ? 0
      : this.lead + this.steps * this.stepTime + settle
  }

  arrived(lane) {
    return Math.abs(lane.x - this.goal) < 0.75 && Math.abs(lane.y - this.goalY) < 0.75
  }

  animate(pose, t, armWeight = 1) {
    if (!this.duration) return
    const shoulder = pose.shoulder
    if (this.swimming) this.swim(pose, t)
    else this.walk(pose, t)
    pose.shoulder = shoulder + (pose.shoulder - shoulder) * armWeight
    pose.tuck *= armWeight
    pose.armOpen *= armWeight
    pose.armSwing *= armWeight
    // Lift the hands slightly over the hem when entering or leaving the pose.
    pose.shoulder += 0.16 * pose.tuck * (1 - pose.tuck)
    const size = this.swimming ? 1 : Math.min(1, Math.abs(this.stride) / 12)
    const stop = envelope(t, this.duration - settle, this.duration, 0.12) * size
    pose.bend += 0.15 * stop
    pose.stretch -= 0.015 * stop
    pose.nod += 0.04 * stop
  }

  swim(pose, t) {
    const p = smooth(clamp((t - this.lead) / this.travelTime, 0, 1))
    this.x = this.origin + (this.goal - this.origin) * p
    this.y = this.originY + (this.goalY - this.originY) * p - this.arc * 4 * p * (1 - p)
    const weight = envelope(t, 0.05, this.duration, 0.32)
    const flap = Math.sin(14 * t)
    pose.yaw += 0.46 * this.aim[0] * weight
    pose.sway -= 0.08 * this.aim[0] * weight
    pose.flutter += 0.2 * flap * weight
    pose.curl += 0.12 * Math.sin(14 * t - 0.7) * weight
    pose.tuck = weight
    pose.armOpen = (0.44 + 0.16 * Math.sin(14 * t - 0.4)) * weight
    pose.shoulder += (0.23 + 0.06 * flap) * weight
    pose.bend += 0.25 * weight
    pose.kick += 0.16 * Math.sin(10 * t) * weight
    pose.lift += 0.012 * flap * weight
  }

  walk(pose, t) {
    const progress = clamp((t - this.lead) / this.stepTime, 0, this.steps)
    const index = Math.min(this.steps - 1, Math.floor(progress))
    const phase = progress - index
    const swing = this.direction * (index % 2 ? -1 : 1)
    const first = index === 0
    const last = index === this.steps - 1
    // Carry speed through a footfall. Only the first and last half
    // strides accelerate from and decelerate to rest.
    const ease = first ? phase ** 2 : last ? phase * (2 - phase) : phase
    const travel = (first ? 0 : index - 0.5) + (first || last ? 0.5 : 1) * ease
    this.x = this.origin + travel * this.stride
    this.y = this.goalY

    // The planted foot cancels window travel. The other travels between
    // contacts with zero screen velocity at both ends of the swing.
    const offset = (first ? 0 : ease - 1) + (last ? 0 : ease)
    const strideCount = first || last ? 1 : 2
    const arc = 2 * strideCount * (smooth(phase) - ease)
    const size = Math.min(1, Math.abs(this.stride) / 12)
    const lift = (phase === 1 ? 0 : Math.sin(Math.PI * phase) ** 2) * size
    const reach = swing * offset * this.stride
    // At the authored scale the hip to round-foot centre projects to
    // 32.7 points in profile and 37.5 points from the front.
    const span = this.running ? 65.4 : 75
    const plantedAngle = Math.asin(reach / span)
    const freeAngle = Math.asin((reach + swing * arc * this.stride) / span)
    // Stride is signed by which leg leads, not which way the window
    // travels. Its extrema coincide with foot contact, including turns.
    const crossing = swing * ((first ? 0 : smooth(phase) - 1) + (last ? 0 : smooth(phase)))
    pose.stride = crossing * this.stride / (this.running ? 26 : 20)
    const start = envelope(t, 0, this.lead, this.lead * 0.46)
    const brake = envelope(t, this.duration - 0.42, this.duration, 0.19)
    pose.heading = this.direction * (start - brake) * size * (this.running ? 1 : 0.48)
    if (this.running) {
      const weight = envelope(t, 0.06, this.duration, 0.32)
      pose.yaw += 1.04 * this.direction * weight
      pose.kick = -plantedAngle
      pose.swingKick = plantedAngle - freeAngle
      // The relaxed hands are in front of the apron. Open the shoulders
      // before swinging each arm past the skirt on the opposite step.
      pose.shoulder += 0.15 * weight
      pose.tuck = weight
      pose.armOpen = 1.05 * weight
      const trailing = Math.sin(phase * Math.PI) * swing * this.stride
      pose.armSwing = 0.413 * pose.stride - 0.13 * trailing / 26
      pose.lift += 0.016 * lift
    } else {
      pose.spread = plantedAngle
      pose.swingSpread = freeAngle - plantedAngle
      pose.yaw += 0.16 * this.direction * size * envelope(t, 0.05, this.duration, 0.27)
    }
    const step = swing * lift
    pose.step += step
    pose.sway += 0.028 * step
    pose.tailYaw += 0.115 * step
    pose.nod += 0.027 * Math.sin(2 * Math.PI * phase) * size
    pose.elbow += 0.048 * lift
    pose.turn -= 0.048 * step
    pose.shoulder += 0.055 * lift
    pose.flutter += 0.045 * lift
    pose.curl -= 0.09 * step
    pose.lift += 0.006 * lift - 0.004 * Math.abs(offset) * size
  }
}
