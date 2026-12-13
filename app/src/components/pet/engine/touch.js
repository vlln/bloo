// Directions are the viewer's left and right, including for the two eyes.
const sideOf = {
  crown: 0,
  body: 0,
  leftFin: -1,
  rightFin: 1,
  leftCheek: -1,
  rightCheek: 1,
}

export const tapDuration = 0.66

export function envelope(t, start, end, ramp) {
  const k = Math.max(0, Math.min(1, (t - start) / ramp, (end - t) / ramp))
  return k * k * (3 - 2 * k)
}

function passBy(pose, { region, time }, now) {
  const glance = envelope(now - time, 0, 0.4, 0.18)
  pose.side = sideOf[region]
  if (region === 'crown') pose.gazeY += 0.32 * glance
  else if (region.endsWith('Fin')) pose.fin = 0.14 * glance
  else pose.gazeX += 0.21 * pose.side * glance
}

function tap(pose, region, t) {
  if (region === 'crown') {
    pose.stretch -= 0.04 * envelope(t, 0, 0.38, 0.13)
    pose.blink = Math.max(pose.blink, envelope(t, 0, 0.27, 0.1))
    pose.curl = 0.24 * Math.sin(17 * t) * envelope(t, 0, tapDuration, 0.16)
    return
  }
  pose.wink = envelope(t, 0, 0.47, 0.135)
  if (region.endsWith('Fin'))
    pose.fin = 0.22 * Math.sin((4 * Math.PI * t) / tapDuration)
  else pose.tilt = pose.side * 0.09 * pose.wink
}

function stroke(pose, pet, amount, now) {
  pose.sway = 0.01 * Math.sin(now * 2.1)
  if (pet.region === 'crown') {
    pose.tilt = -0.063 * pet.follow * amount
    return
  }
  pose.flutter = 0.015 * Math.sin(now * 2.1)
  if (pet.region.endsWith('Fin')) {
    pose.fin = (-0.14 - 0.086 * pet.follow * pose.side) * amount
  }
}

function drag(pose, pet, now) {
  // Fade from the actual amount reached even after a very short drag.
  const released = pet.mode === 'land'
  const elapsed = (released ? pet.since : now) - pet.dragStart
  const release = released ? Math.max(0, 1 - (now - pet.since) / 0.24) : 1
  const held = Math.min(elapsed / 0.14, 1) * release
  if (pet.region === 'crown') {
    pose.kick += 0.12 * Math.sin(9 * elapsed) * held
    pose.stretch += 0.018 * held
  } else if (pet.region.endsWith('Fin')) {
    pose.fin = 0.16 * held
    pose.tilt = -pose.side * 0.09 * held
  } else {
    pose.tilt = -pose.side * 0.052 * held
    pose.headX += pose.side * held
  }
}

function land(pose, pet, t) {
  const speed = pet.landingSpeed
  const direction = pet.landingDirection
  const phase = t / (pet.until - pet.since)
  const drop = envelope(t, 0, 0.31, 0.15)
  const settle = (1 - phase) ** 2
  const rock = Math.sin(4 * Math.PI * phase) * settle
  const held = 1 - envelope(t, 0, Infinity, 0.15)
  pose.lift += 0.016 * held - 0.006 * drop
  pose.kick += 0.15 * Math.sin(9 * (pet.since - pet.dragStart)) * held
  pose.bend = (0.16 + 0.19 * speed) * drop
  pose.stretch -= (0.018 + 0.023 * speed) * drop
  pose.sway += direction * speed * 0.125 * rock
  pose.tilt += direction * speed * 0.054 * rock
  pose.nod += 0.052 * drop
  pose.shoulder += speed * 0.15 * drop
  // Let the curl trail the body as the feet settle.
  const lag = Math.max(0, phase - 0.12)
  pose.curl +=
    (0.08 + 0.21 * speed) *
    Math.sin(4 * Math.PI * lag) *
    (1 - lag / 0.88) ** 2 *
    (direction < 0 ? -1 : 1)
}

export function react(pose, pet, now, pat, dt) {
  const free = pet.mode === 'idle' || pet.mode === 'wave'
  if (free && pet.hover) passBy(pose, pet.hover, now)
  // Lean towards a stroke quickly, then let the tilt and blush fade
  // independently of the action queue. The sign records the touched side.
  const stroking = pet.mode === 'pat' && pet.region.endsWith('Cheek')
  if (stroking) {
    const target = sideOf[pet.region]
    const elapsed = Math.min(dt, now - pet.since)
    pet.cheek += (target - pet.cheek) * (1 - Math.exp(-elapsed / 0.1))
  } else pet.cheek *= Math.exp(-dt / 2.4)
  pose.blush += 0.36 * Math.abs(pet.cheek)
  if (free || stroking) pose.tilt -= 0.091 * pet.cheek
  if (pet.region !== 'body') {
    pose.side = sideOf[pet.region]
    if (pet.mode === 'tap') tap(pose, pet.region, now - pet.since)
    if (pet.mode === 'pat') stroke(pose, pet, pat, now)
    if (pet.mode === 'drag' || pet.mode === 'land') drag(pose, pet, now)
  }
  if (pet.mode === 'land') land(pose, pet, now - pet.since)
  pose.finSide = pose.side
}

// Measure a return stroke along the axis of the first pass. A diagonal
// stroke works on a small fin, but jitter and one-way passes don't count.
export class Stroke {
  constructor(region, x, y, time, width) {
    this.region = region
    this.x = x
    this.y = y
    this.last = time
    this.startX = x
    this.startY = y
    this.start = time
    this.distance = 0
    const pixels = region === 'crown' ? 17 : region.endsWith('Fin') ? 5 : 8
    this.threshold = (pixels * width) / 252
  }

  move(x, y, time) {
    this.x = x
    this.y = y
    this.last = time
    const dx = x - this.startX
    const dy = y - this.startY
    if (this.distance >= this.threshold) {
      const along = dx * this.axisX + dy * this.axisY
      if (this.distance - along >= this.threshold && time - this.start >= 0.14)
        return true
    }
    const distance = Math.hypot(dx, dy)
    if (distance > this.distance) {
      this.distance = distance
      this.axisX = dx / distance
      this.axisY = dy / distance
    }
    return false
  }
}
