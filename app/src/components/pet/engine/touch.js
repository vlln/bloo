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
const clamp = (v) => Math.max(-1, Math.min(1, v))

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

function stroke(pose, region, follow, amount, now) {
  pose.sway = 0.01 * Math.sin(now * 2.1)
  if (region === 'crown') {
    pose.tilt = -0.063 * follow * amount
    return
  }
  pose.flutter = 0.015 * Math.sin(now * 2.1)
  if (region.endsWith('Fin')) {
    pose.fin = (-0.14 - 0.086 * follow * pose.side) * amount
  }
}

function drag(pose, pet, dragStart, now) {
  // Fade from the actual amount reached even after a very short drag.
  const released = pet.mode === 'land'
  const elapsed = (released ? pet.since : now) - dragStart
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

function land(pose, pet, touch, t) {
  const speed = touch.landingSpeed
  const direction = touch.landingDirection
  const phase = t / (pet.until - pet.since)
  const drop = envelope(t, 0, 0.31, 0.15)
  const settle = (1 - phase) ** 2
  const rock = Math.sin(4 * Math.PI * phase) * settle
  const held = 1 - envelope(t, 0, Infinity, 0.15)
  pose.lift += 0.016 * held - 0.006 * drop
  pose.kick += 0.15 * Math.sin(9 * (pet.since - touch.dragStart)) * held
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

// One contact owns the hold deadline, the local response and the tap
// returned to the surface. A cue may suppress the response while held.
export class Touch {
  press = null
  stroke = null
  hover = null
  touchX = 0
  follow = 0
  swing = 0
  landingSpeed = 0
  landingDirection = 0
  cheek = 0
  cheekPress = 0
  cheekAt = 0
  tailTap = -Infinity

  reset() {
    this.cheekPress = 0
    this.tailTap = -Infinity
    this.stroke = null
    this.hover = null
  }

  beginAction(mode, now, region) {
    this.hover = null
    if (mode === 'drag') {
      this.dragStart = now
      this.tailTap = -Infinity
    }
    // A dragged tail carries the body without pulling on the face.
    return region === 'tail' ? 'body' : region
  }

  down({ rest, mode, quiet, reducedMotion }, x, y, now, region) {
    // A light touch can leave her on the pillow or listening on her elbows.
    const gentle = region === 'tail'
      ? rest.listening || rest.prone(now) > 0
      : region.endsWith('Cheek') && !reducedMotion && rest.prone(now) === 1
    const sleeping = !quiet && mode === 'idle' && !rest.wake && Boolean(gentle)
    if (!quiet && !sleeping) rest.wakeUp(now)
    this.press = { x, y, now, holdAt: now + 0.6, region, sleeping }
    this.stroke = null
    this.hover = null
  }

  advance({ rest, mode, quiet }, now) {
    if (quiet) return
    if (this.press?.sleeping && now >= this.press.holdAt) {
      if (!rest.wake) rest.wakeUp(this.press.holdAt)
      this.press.sleeping = false
    }
    if (mode !== 'idle' || (this.press && !this.press.sleeping)) rest.lastActive = now
  }

  up(pet, now, cancel) {
    if (!this.press) return null
    const { region, motion, sleeping, holdAt } = this.press
    const dragging = pet.mode === 'drag'
    if (!cancel && !pet.quiet && region.endsWith('Cheek')) this.updateCheekPress(pet, now)
    this.press = null
    if (pet.quiet) {
      if (dragging) pet.start('idle', now)
      return null
    }
    if (dragging) {
      this.land(pet, now, motion, region)
      return null
    }

    const tapped = !cancel && now < holdAt
    if (sleeping || region === 'tail') {
      if (!cancel && !pet.rest.wake) this.gentleRelease(pet, now, region, tapped)
    } else {
      pet.rest.lastActive = now
      if (tapped) this.tap(pet, now, region)
    }
    return tapped ? region : null
  }

  tap(pet, now, region) {
    if (region === 'body' && pet.rest.risingFor(now)) pet.request('wave', now)
    else pet.start(region === 'body' ? 'wave' : 'tap', now, undefined, region)
  }

  gentleRelease({ rest, reducedMotion, gestures }, now, region, tapped) {
    if (!tapped) rest.wakeUp(now)
    else if (region === 'tail') {
      if (!reducedMotion && !gestures.tail) this.tailTap = now
    } else if (!reducedMotion) rest.nuzzle(now, sideOf[region])
    else rest.wakeUp(now)
  }

  // Render through the spring's return, beyond the impulse itself.
  animating(now) {
    return now - this.tailTap < 0.85
  }

  applyTail(pose, { rest, gestures, reducedMotion }, now) {
    if (rest.wake || gestures.tail || reducedMotion) this.tailTap = -Infinity
    const elapsed = now - this.tailTap
    if (elapsed >= 0.42) return
    const flick = envelope(elapsed, 0, 0.42, 0.12) * Math.sin(13 * elapsed)
    pose.tailYaw += (pose.prone ? 0.15 : 0.17 * pose.tailSide) * flick
    pose.tailPitch += 0.19 * flick
  }

  // Local coordinates follow the window during a drag. Measure release
  // velocity in screen points per second, smoothing over about 50 ms.
  trackDrag(x, y, now) {
    if (!this.press) return
    const prev = this.press.motion
    if (!prev) {
      this.press.motion = { x, y, now, vx: 0, vy: 0 }
      return
    }
    const dt = now - prev.now
    if (dt <= 0) return
    const blend = 1 - Math.exp(-dt / 0.05)
    prev.vx += ((x - prev.x) / dt - prev.vx) * blend
    prev.vy += ((y - prev.y) / dt - prev.vy) * blend
    prev.x = x
    prev.y = y
    prev.now = now
  }

  land(pet, now, motion, region) {
    pet.rest.lastActive = now
    const speed = motion ? Math.hypot(motion.vx, motion.vy) : 0
    const decay = motion ? Math.exp(-(now - motion.now) / 0.09) : 0
    this.landingSpeed = clamp((speed * decay) / 900)
    this.landingDirection = speed ? motion.vx / speed : 0
    pet.start('land', now, undefined, region)
    pet.until += 0.32 * this.landingSpeed
  }

  pointer(pet, x, y, inside, now, width, region) {
    if (this.press) {
      const dx = x - this.press.x,
        dy = y - this.press.y
      if (pet.mode !== 'drag' && Math.hypot(dx, dy) > 5)
        pet.start('drag', now, undefined, this.press.region)
      if (pet.mode === 'drag') this.swing = clamp(dx / 20)
      return
    }
    if (pet.quiet || !inside || !region || region === 'body' || region === 'tail') {
      this.stroke = null
      return
    }
    const entered = region !== this.stroke?.region
    if (
      entered &&
      (pet.mode === 'idle' || pet.mode === 'wave') &&
      (!this.hover || now - this.hover.time > 0.32)
    )
      this.hover = { region, time: now }
    if (entered || now - this.stroke.last > 0.48) {
      this.stroke = new Stroke(region, x, y, now, width)
      return
    }
    const delta = x - this.stroke.x
    if (Math.hypot(delta, y - this.stroke.y) < 1.5) return
    const reversed = this.stroke.move(x, y, now)
    const continuing = pet.mode === 'pat' && pet.region === region
    if (continuing) {
      pet.until = Math.max(pet.until, now + 0.64)
    } else if (reversed) {
      pet.start('pat', now, undefined, region)
    }
    if (pet.region === region)
      this.touchX = region.endsWith('Fin')
        ? clamp(delta / 2)
        : clamp((x / width - 0.5) * 4)
    if (reversed && !continuing) return region
  }

  sampleSwing(dt) {
    this.follow += (this.touchX - this.follow) * (1 - Math.exp(-Math.min(dt, 0.05) * 8))
    const swing = this.swing
    this.swing *= Math.exp(-dt * 9)
    return swing
  }

  // Sample on release as well as on frames. A whole tap can fit between
  // two draws while the pet is asleep.
  updateCheekPress(pet, now) {
    const contact = this.press && pet.mode !== 'drag' && this.press.region.endsWith('Cheek')
    const pressure = contact && !pet.reducedMotion ? sideOf[this.press.region] : 0
    const elapsed = now - (contact ? Math.max(this.cheekAt, this.press.now) : this.cheekAt)
    this.cheekAt = now
    const amount = 1 - Math.exp(-Math.max(0, elapsed) / (pressure ? 0.05 : 0.065))
    this.cheekPress += (pressure - this.cheekPress) * amount
    if (Math.abs(this.cheekPress - pressure) < 0.01) this.cheekPress = pressure
  }

  apply(pose, pet, now, pat, dt) {
    this.updateCheekPress(pet, now)
    pose.cheekPress = this.cheekPress
    pose.gazeX += 0.14 * this.cheekPress
    pose.tilt += 0.035 * this.cheekPress
    const free = pet.mode === 'idle' || pet.mode === 'wave'
    if (free && this.hover) passBy(pose, this.hover, now)
    // Lean towards a stroke quickly, then let the tilt and blush fade
    // independently of the action queue. The sign records the touched side.
    const stroking = pet.mode === 'pat' && pet.region.endsWith('Cheek')
    if (stroking) {
      const target = sideOf[pet.region]
      const elapsed = Math.min(dt, now - pet.since)
      this.cheek += (target - this.cheek) * (1 - Math.exp(-elapsed / 0.1))
    } else this.cheek *= Math.exp(-dt / 2.4)
    pose.blush += 0.36 * Math.abs(this.cheek)
    if (free || stroking) pose.tilt -= 0.091 * this.cheek
    if (pet.region !== 'body') {
      pose.side = sideOf[pet.region]
      if (pet.mode === 'tap') tap(pose, pet.region, now - pet.since)
      if (pet.mode === 'pat') stroke(pose, pet.region, this.follow, pat, now)
      if (pet.mode === 'drag' || pet.mode === 'land') drag(pose, pet, this.dragStart, now)
    }
    if (pet.mode === 'land') land(pose, pet, this, now - pet.since)
    if (pat) pose.blink = Math.max(pose.blink, pat * (pet.region.endsWith('Fin') ? 0.52 : 1))
    pose.finSide = pose.side
  }
}

// Measure a return stroke along the axis of the first pass. A diagonal
// stroke works on a small fin, but jitter and one-way passes don't count.
class Stroke {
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
