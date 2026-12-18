import { envelope } from './touch.js'

export const hopDuration = 1.14
const reachStart = 0.18
const reachRamp = 0.33
export const pointSteady = reachStart + reachRamp

// The clip carries the greeting arm and head. Transfer weight to the
// opposite foot before freeing the near one, then let the free arm follow.
export function greet(pose, t, energy, weight, elapsed, breath, enthusiasm) {
  const armDrive = weight * (0.55 + 0.64 * energy)
  const drive = armDrive * (0.22 + 0.78 * enthusiasm)
  const gather = envelope(t, 0, 0.51, 0.21)
  const balance = envelope(t, 0.19, 2.66, 0.52)
  const float = envelope(t, 0.58, 2.33, 0.39)
  const returnStep = envelope(t, 2.26, 2.79, 0.23)
  const pulse = Math.sin((t - 0.72) * 10.6)
  // The raised arm cycles through the same clip on repeated greetings.
  // Keep the first sweep broad, then ease the effort across the whole run.
  const settle = envelope(elapsed, 0.97, Infinity, 0.84)
  const accent = 1 + 0.1 * Math.sin(breath) - 0.46 * settle
  const curl = 0.5 + 0.5 * Math.cos((t - 0.96) * 11.1)
  const bend = 0.12 + 0.34 * curl * accent
  const smallBend = 0.13 + 0.52 * curl * accent
  const elbowDrive = (1 - enthusiasm) * smallBend * weight + enthusiasm * Math.min(1, armDrive) * bend
  pose.waveBend = envelope(t, 0.4, 2.39, 0.45) * elbowDrive
  pose.waveDrop = weight * float * (0.32 - 0.06 * enthusiasm)
  pose.shoulder -= 0.052 * settle * curl * float * drive
  pose.bend += drive * (0.26 * gather + 0.19 * returnStep)
  pose.stretch += drive * (0.007 * pulse * float - 0.019 * gather - 0.012 * returnStep)
  pose.sway += drive * (0.049 * balance - 0.018 * gather - 0.02 * returnStep + 0.012 * float * pulse)
  pose.nod += drive * (0.052 * envelope(t, 0.07, 0.6, 0.25) - 0.032 * float)
  // Keep the standing foot under her. The hips initiate the transfer,
  // but only the shoulder girdle follows the fast beats of the hand.
  pose.yaw += drive * 0.084 * balance
  pose.transfer += drive * (balance - 0.36 * gather - 0.25 * returnStep)
  pose.waveBeat += drive * float * pulse
  pose.headYaw -= 0.42 * pose.yaw
  pose.step += enthusiasm * drive * float * (0.5 + 0.31 * energy + 0.065 * pulse)
  pose.freeArm = drive * envelope(t, 0.34, 2.68, 0.6) * (1 - 0.13 * pulse)
  // Open the fluke opposite the waving hand and trail the weight shift.
  pose.tailYaw += drive * (-0.1 * gather + 0.085 * balance)
  pose.counterbalance = drive * envelope(t, 0.39, 2.58, 0.53)
  pose.flutter += 0.065 * pulse * float * drive
}

export function hop(pose, t, energy) {
  const strength = 1 + 0.6 * (energy - 0.5)
  const crouch = envelope(t, 0, 0.29, 0.145)
  const phase = Math.max(0, Math.min(1, (t - 0.26) / 0.46))
  const air = 4 * phase * (1 - phase)
  const land = envelope(t, 0.71, 1.01, 0.127)
  const rebound = envelope(t, 0.94, hopDuration, 0.1)
  const open = envelope(t, 0.15, 1.06, 0.355)
  const release = envelope(t, 0.82, hopDuration, 0.16)
  const kick = envelope(t, 0.27, 0.705, 0.21)
  const smile = envelope(t, 0.23, 0.82, 0.13)
  // Keep enough headroom for the curl while the feet tuck up.
  pose.lift += (0.085 + (energy - 0.5) * (energy < 0.5 ? 0.076 : 0.018)) * air
  pose.contact = 1 - envelope(t, 0.25, 0.72, 0.055)
  pose.stretch += 0.008 * rebound - 0.053 * crouch - 0.026 * air - 0.047 * land
  pose.bend += strength * (0.32 * crouch + 0.37 * land) + 0.48 * kick
  pose.spread = (0.27 + 0.19 * energy) * kick
  pose.sway += 0.038 * strength * (kick - 0.53 * land)
  pose.turn += 0.047 * (air - land)
  pose.nod += 0.068 * envelope(t, 0.042, 0.34, 0.14) - 0.054 * air
  pose.nod += 0.091 * envelope(t, 0.733, 1.06, 0.16) - 0.018 * rebound
  pose.tuck = open
  pose.armOpen = open * 0.79
  pose.shoulder += (0.405 + 0.06 * energy) * open - 0.042 * release
  pose.shoulder += 0.196 * strength * envelope(t, 0.32, 0.82, 0.25)
  pose.elbow += 0.29 * envelope(t, 0.31, 0.95, 0.3) - 0.056 * release
  pose.blush += 0.32 * smile
  pose.mouth = envelope(t, 0.18, 0.92, 0.25)
  const bounce = Math.sin(15 * (t - 0.32)) * envelope(t, 0.14, hopDuration, 0.29)
  pose.curl += 0.2 * bounce * strength
  pose.flutter -= 0.13 * bounce * strength
  pose.tailYaw += 0.14 * strength * (kick - land)
  pose.counterbalance = strength * air
  pose.tailPitch = 0.22 * Math.sin(12 * (t - 0.41)) * envelope(t, 0.23, hopDuration, 0.27)
  return smile
}

// Measure from the resting eye line, halfway from window top to feet.
// Keep the same scale on both axes so a diagonal stays diagonal.
export function screenGaze(lane, x, y) {
  return [
    (x / lane.scale - lane.x - lane.foot_x) / lane.foot_x,
    (lane.y + lane.foot_y * 0.5 - y / lane.scale) / lane.foot_x,
  ]
}

// Sample after any queued movement, using the resting shoulder height.
export function pointingTarget(lane, x, y) {
  const dx = x / lane.scale - lane.x - lane.foot_x
  const dy = lane.y + lane.foot_y * 0.68 - y / lane.scale
  const length = Math.hypot(dx, dy)
  return length ? [1.6 * (dx / length), 1.6 * (dy / length)] : [1.6, 0]
}

export function turn(pose, t, duration, aim, pointing, fromWave = false) {
  const [x, y] = aim
  const side = x < 0 ? -1 : 1
  const weight = envelope(t, 0.09, duration, 0.38)
  const angle = pointing ? 0.34 + 0.15 * Math.abs(x) : 0.86
  const turnYaw = side * angle * weight
  pose.yaw += turnYaw
  // Gaze is in screen space. Lead with the head, then counter-rotate the
  // neck as the body catches up. Looking forward keeps the arm on target.
  const lead = envelope(t, 0, duration, 0.21)
  const relative = angle * pose.headX * lead - turnYaw
  pose.headYaw += Math.max(-0.68, Math.min(0.68, relative))
  const pivot = 4 * weight * (1 - weight)
  const outward = 1 - 2 * envelope(t, duration / 2 - 0.08, Infinity, 0.16)
  const pivotSide = side * outward
  const prep = envelope(t, 0, Math.min(duration, 0.37), 0.16)
  const settle = envelope(t, 0.32, Math.min(duration, 0.76), 0.18)
  pose.step += pivotSide * (fromWave ? 0.32 : 0.57) * pivot
  pose.sway += side * (0.028 * prep - 0.019 * settle)
  pose.stretch -= 0.011 * prep + 0.008 * settle
  pose.nod += 0.034 * settle
  pose.bend += 0.12 * pivot
  pose.tailYaw -= pivotSide * 0.21 * pivot
  pose.flutter += 0.065 * pivot
  if (!pointing) return

  const start = fromWave ? 0.04 : reachStart
  const reach = envelope(t, start, duration - 0.1, pointSteady - start)
  const slope = y / 1.6
  pose.pointSide = side
  pose.takeover = 1 - weight
  pose.lookTakeover = 1 - lead
  pose.reach = reach
  // Measure the requested head turn relative to the held arm. Ignore
  // head gestures here so a shake doesn't whip the torso side to side.
  pose.lookAcross = relative * reach
  // Leave room below the nearer cheek, especially during a simultaneous tilt.
  const clearance = Math.max(0, -pose.tilt * side) * 1.4
  // A long hold gets a small shoulder dip. Counter it at the elbow
  // while the arm is extended, keeping the direction of the forearm.
  const held = t - pointSteady
  const rest = 0.052 * envelope(held, 2.6, 5.2, 1.05) + 0.067 * envelope(held, 8, 11.4, 1.4)
  pose.raise = (Math.min(0.66 - clearance, 0.44 + 0.28 * slope) - rest) * reach
  pose.pointBend = rest * reach
  pose.restArm = reach * (0.063 * envelope(held, 0.38, Infinity, 1.15) + 0.18 * rest)
  pose.sway -= 0.035 * side * reach
  pose.elbow += 0.04 * reach
}
