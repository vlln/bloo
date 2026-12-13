import { Stroke, envelope, react, tapDuration } from './touch.js'
import { Rest } from './rest.js'
import { Gestures, isGesture } from './gestures.js'
import { Walk } from './walk.js'
import { Inertia } from './inertia.js'
import { Posture } from './posture.js'
import { greet, hop, hopDuration, pointingTarget, pointSteady, screenGaze, turn } from './actions.js'

const clamp = (v) => Math.max(-1, Math.min(1, v))
const duration = {
  hop: hopDuration,
  wave: 2.8,
  pat: 1.45,
  tap: tapDuration,
  surprise: 1,
  land: 0.48,
}
// Frame 102 is the low point between two swings with the arm still raised.
const waveBeat = (102 - 47) / 30
const extraSwing = 0.56
const releaseChannels = [
  'neckYaw', 'upperYaw', 'chestYaw', 'ribYaw', 'waistYaw', 'pelvisYaw', 'pelvisShift',
  'yaw', 'sway', 'headYaw', 'nod', 'tilt', 'lift', 'stretch', 'contact', 'groundLift',
  'freeArm', 'restArm', 'shoulder', 'turn', 'armSwing', 'armOpen', 'elbow', 'tuck', 'raise',
  'extension', 'pointBend', 'step', 'kick', 'bend', 'spread', 'swingKick', 'swingSpread',
]

export class Pet {
  mode = 'idle'
  since = 0
  queue = []
  events = []
  gestures = new Gestures(this.events)
  inertia = new Inertia()
  posture = new Posture()
  gazeX = 0
  gazeY = 0
  glance = 1
  headX = 0
  headY = 0
  nextBlink = 3
  lastTime = 0
  stroke = null
  hover = null
  region = 'body'
  until = Infinity
  touchX = 0
  follow = 0
  swing = 0
  landingSpeed = 0
  landingDirection = 0
  rest = new Rest()
  cheek = 0
  drowsiness = 0
  waveDelay = 0
  extraTime = 0
  waveEnded = -Infinity
  waveExit = null
  blinkReply = false
  lane = null
  walk = null
  point = null
  aim = null
  lastPose = null
  previousPose = null
  release = null

  finish(interrupted) {
    this.events.push({
      event: 'finished',
      action: this.point ? 'point_at' : this.mode,
      id: this.id,
      interrupted,
    })
  }

  start(mode, now, id, region = 'body') {
    if (this.lastPose && now < this.until && this.mode !== 'idle' && this.mode !== 'drag')
      this.release = { from: this.lastPose, prior: this.previousPose, start: now }
    if (mode === 'wave') this.rest.wakeUp(now)
    else this.rest.reset(now)
    if (this.mode !== 'idle') {
      const interrupted = this.mode !== 'drag' && now < this.until
      this.finish(interrupted)
      if (this.mode === 'wave' && !interrupted && !this.blinkReply)
        this.waveEnded = this.until
    }
    this.walk = null
    this.waveExit = null
    this.point = null
    this.aim = null
    this.mode = mode
    this.id = id
    this.since = now
    if (mode === 'drag') this.dragStart = now
    this.until = now + (duration[mode] ?? Infinity)
    if (mode === 'wave') {
      this.extraTime = 0
      this.blinkReply = now - this.waveEnded < 0.55
      this.drowsiness = this.rest.drowsiness(now)
      const wakingFor = now - this.rest.wokeAt
      this.waveDelay = Math.max(0, 0.44 - wakingFor) * this.drowsiness
      if (this.blinkReply) this.until = now + 0.46
      else this.until += this.waveDelay
    }
    if (mode !== 'idle') this.waveEnded = -Infinity
    this.region = region
    this.hover = null
    if (this.touching) {
      this.gestures.finish('gaze', now)
      this.gestures.finish('head', now)
    }
  }

  // Hand off the request ID at the turning point. Only repeat the short
  // arc of the arm, keeping the original wake-up weight and facial timing.
  continueWave(now, previous) {
    const beat = this.since + this.waveDelay + waveBeat + this.extraTime
    if (previous >= beat || now < beat) return
    this.finish(false)
    this.id = this.queue.shift().id
    this.extraTime += extraSwing
    this.until += extraSwing
  }

  // A stationary point can borrow the raised hand immediately. To walk,
  // finish the swing first, then lower the foot during the wind-up.
  continueFromWave(now) {
    const next = this.queue[0]
    if (!this.lane || !next || !['point_at', 'walk_to'].includes(next.action)) return
    const moving = next.action === 'walk_to' || next.stand_at
    const t = now - this.since - this.waveDelay - this.extraTime
    if (t < (moving || this.extraTime ? waveBeat : 1.15) || t > 2.35) return
    if (next.action === 'walk_to' && !new Walk(this.lane, next.x, next.y, next.space).duration)
      return
    const exit = { time: t }
    this.until = now
    this.body(this.queue.shift(), now)
    this.waveExit = exit
  }

  get touching() {
    return (
      this.mode === 'drag' ||
      this.mode === 'land' ||
      this.mode === 'tap' ||
      (this.mode === 'pat' && this.region !== 'body')
    )
  }

  gesture(request, now) {
    this.rest.wakeUp(now)
    const delay = Math.max(0, this.rest.wokeAt + 0.38 - now) * this.rest.depth
    this.gestures.play(request, now, delay)
  }

  releaseGestures(now) {
    if (this.press || this.touching || !this.queue.some((r) => isGesture(r.action)))
      return
    // Release deferred gestures together, preserving FIFO for body actions.
    this.queue = this.queue.filter((request) => {
      if (!isGesture(request.action)) return true
      this.gesture(request, now)
      return false
    })
  }

  // The approach and the gesture share one request. Do not finish the
  // approach separately or start the pointing clock before native arrival.
  beginPoint(now) {
    const { x, y, duration_ms } = this.point
    this.walk = null
    this.mode = 'point_at'
    this.since = now
    this.until = now + (duration_ms ?? 3000) / 1000
    this.aim = pointingTarget(this.lane, x, y)
  }

  body(request, now) {
    const { action, id, x, y, space, side, duration_ms, stand_at } = request
    this.start(action, now, id)
    if ((action === 'walk_to' || action === 'point_at') && !this.lane) {
      this.start('idle', now)
      return
    }
    if (action === 'walk_to') {
      this.walk = new Walk(this.lane, x, y, space)
    } else if (action === 'point_at') {
      this.point = request
      if (stand_at) {
        this.mode = 'walk_to'
        this.walk = new Walk(this.lane, stand_at.x, stand_at.y, 'screen_px')
      } else this.beginPoint(now)
    } else if (action === 'face_toward') {
      this.aim = [side === 'left' ? -1.6 : 1.6, 0]
      this.until = now + (duration_ms ?? 3000) / 1000
    }
  }

  get upcomingPoint() {
    if (!this.walk) return null
    const next = this.queue[0]
    return this.point ?? (next?.action === 'point_at' && !next.stand_at ? next : null)
  }

  gazeTarget(t) {
    if (this.gestures.gaze) return this.gestures.target(this.lane)
    const target = this.upcomingPoint
    if (target && t >= this.walk.duration - 0.42)
      return screenGaze(this.lane, target.x, target.y)
    if (this.walk && t < this.walk.duration - 0.2) return this.walk.aim
    if (this.mode !== 'point_at') return this.aim
    const { x, y, look_back_ms } = this.point
    if (look_back_ms !== undefined && t >= pointSteady + look_back_ms / 1000)
      return [0, 0]
    return screenGaze(this.lane, x, y)
  }

  stopWalking(now) {
    if (this.walk || this.mode === 'point_at') this.start('idle', now)
    if (this.gestures.gaze?.space === 'screen_px') this.gestures.finish('gaze', now)
    this.queue = this.queue.filter(({ action, id, space }) => {
      if (action !== 'walk_to' && action !== 'point_at' && space !== 'screen_px') return true
      this.events.push({ event: 'finished', action, id, interrupted: true })
      return false
    })
  }

  request(action, now, id, options = {}) {
    this.releaseGestures(now)
    const request = { ...options, action, id }
    if (isGesture(action) && !this.press && !this.touching)
      this.gesture(request, now)
    else if (this.mode === 'idle' && !this.press && !this.queue.length)
      this.body(request, now)
    else if (this.queue.length < 8) this.queue.push(request)
    else this.events.push({ event: 'busy', action, id })
  }

  down(x, y, now, region = 'body') {
    this.stopWalking(now)
    this.rest.wakeUp(now)
    this.press = { x, y, now, region }
    this.stroke = null
    this.hover = null
  }

  // Local coordinates follow the window during a drag. Measure release
  // velocity in screen points per second, smoothing over about 50 ms.
  trackDrag(x, y, now) {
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

  up(now, cancel = false) {
    if (!this.press) return
    const { region, motion } = this.press
    const short = now - this.press.now < 0.6
    this.press = null
    this.rest.lastActive = now
    if (this.mode === 'drag') {
      const speed = motion ? Math.hypot(motion.vx, motion.vy) : 0
      const decay = motion ? Math.exp(-(now - motion.now) / 0.09) : 0
      this.landingSpeed = clamp((speed * decay) / 900)
      this.landingDirection = speed ? motion.vx / speed : 0
      this.start('land', now, undefined, region)
      this.until += 0.32 * this.landingSpeed
    } else if (!cancel && short)
      this.start(region === 'body' ? 'wave' : 'tap', now, undefined, region)
  }

  pointer(
    x,
    y,
    inside,
    now,
    width,
    height,
    region = y / height < 0.4 ? 'crown' : 'body',
  ) {
    if (this.press) {
      const dx = x - this.press.x,
        dy = y - this.press.y
      if (this.mode !== 'drag' && Math.hypot(dx, dy) > 5)
        this.start('drag', now, undefined, this.press.region)
      if (this.mode === 'drag') this.swing = clamp(dx / 20)
      return
    }
    if (!inside || !region || region === 'body') {
      this.stroke = null
      return
    }
    const entered = region !== this.stroke?.region
    if (
      entered &&
      (this.mode === 'idle' || this.mode === 'wave') &&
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
    if (this.mode === 'pat' && this.region === region) {
      this.until = Math.max(this.until, now + 0.64)
    } else if (reversed) {
      this.start('pat', now, undefined, region)
    }
    if (this.region === region)
      this.touchX = region.endsWith('Fin')
        ? clamp(delta / 2)
        : clamp((x / width - 0.5) * 4)
  }

  tick(now, x, y) {
    const dt = Math.max(0, now - this.lastTime)
    if (this.mode === 'wave' && !this.blinkReply && !this.press && now < this.until) {
      if (this.queue[0]?.action === 'wave') this.continueWave(now, this.lastTime)
      else this.continueFromWave(now)
    }
    this.lastTime = now
    if ((this.walk || this.mode === 'point_at') && !this.lane) this.start('idle', now)
    if (this.walk && now - this.since >= this.walk.duration) {
      // Only acknowledge arrival once the native window has caught up.
      if (this.walk.arrived(this.lane)) {
        if (this.point) this.beginPoint(now)
        else this.until = now
      } else if (now - this.since > this.walk.duration + 0.75)
        this.start('idle', now)
    }
    if (now >= this.until) this.start('idle', now)
    this.gestures.expire(now)
    this.releaseGestures(now)
    if (!this.lane && this.gestures.gaze?.space === 'screen_px')
      this.gestures.finish('gaze', now)
    if (this.mode === 'idle' && !this.press && this.queue.length) {
      this.body(this.queue.shift(), now)
    }
    const t = now - this.since
    if (now > this.nextBlink + 0.32)
      this.nextBlink = now + 2.5 + Math.random() * 3.2
    const wave = this.mode === 'wave',
      dragging = this.mode === 'drag'
    const pat =
      this.mode === 'pat' ? envelope(t, 0, this.until - this.since, 0.22) : 0
    if (this.waveExit && t >= pointSteady) this.waveExit = null
    const greeting = (wave && !this.blinkReply) || !!this.waveExit
    // Continue the sampled clip at its incoming velocity, easing to a
    // stop before the authored lowering of the hand takes over.
    const exitTime = this.waveExit && this.waveExit.time + 0.1 * (1 - Math.exp(-10 * t))
    const smileTime = exitTime ?? Math.max(0, t - this.waveDelay)
    let waveTime = smileTime - this.extraTime
    if (this.waveExit) waveTime = exitTime
    else if (greeting && this.extraTime > 0 && waveTime < waveBeat) {
      // Sweep back to frame 94 and return to 102 with zero endpoint velocity.
      const arc = Math.sin((Math.PI * (waveBeat - waveTime)) / extraSwing)
      waveTime = waveBeat - (8 / 30) * arc ** 2
    }
    const waveMix = this.waveExit ? 1 - envelope(t, 0.04, Infinity, pointSteady - 0.04) : 1
    const happy = greeting ? envelope(smileTime, 0.79, 1.87, 0.17) * waveMix : pat
    const squint = this.region.endsWith('Fin') && this.mode === 'pat' ? 0.52 : 1
    // Follow with the eyes first. As the head catches up, the eyes settle
    // towards the middle of the sockets. Fade attention at the screen edges.
    const target = this.gazeTarget(t)
    const aimX = target ? target[0] : x
    const aimY = target ? target[1] : y
    const distance = Math.hypot(aimX, aimY)
    const fixed = this.gestures.gaze || this.mode === 'point_at'
    const attention = fixed ? 1 : 1 / (1 + (distance / 6) ** 4)
    const reach = dragging ? 0 : attention / Math.hypot(0.65, distance)
    const step = Math.min(dt, 0.05)
    const eyes = 1 - Math.exp(-step * 15)
    // Fade the expression's glance while the eyes acquire a target.
    const freeLook = !this.gestures.gaze && !target && !dragging
    this.glance += (Number(freeLook) - this.glance) * eyes
    const head = 1 - Math.exp(-step * 4)
    this.follow += (this.touchX - this.follow) * (1 - Math.exp(-step * 8))
    this.gazeX += (aimX * reach - this.gazeX) * eyes
    this.gazeY += (aimY * reach - this.gazeY) * eyes
    this.headX += (this.gazeX - this.headX) * head
    this.headY += (this.gazeY - this.headY) * head
    const breath = now * 1.88 + 0.39 * Math.sin(now * 0.81)
    const bob = Math.sin(breath)
    const energy = this.gestures.intensity(now)
    // Ease out the breathing motion when the greeting takes over the arms.
    const relaxed = greeting ? 1 - waveMix * envelope(waveTime, 0, duration.wave, 0.35) : 1
    const swing = this.swing
    this.swing *= Math.exp(-dt * 9)
    const pose = {
      frame: greeting ? 47 + waveTime * 30 : 0,
      waveWeight: greeting
        ? waveMix * (1 - Math.max(0.39 * this.drowsiness, 0.86 * (0.5 - energy)))
        : 1,
      shoulder: relaxed * (0.033 * Math.sin(breath - 0.36) + 0.03 * pat),
      elbow: relaxed * (0.048 * Math.sin(breath - 0.94) - 0.055 * pat),
      turn: relaxed * 0.017 * this.headX,
      lift: 0.016 * Number(dragging),
      stretch: 0.009 * bob - 0.018 * pat,
      sway: dragging
        ? 0.065 * swing
        : 0.01 * Math.sin(now * 1.16) + 0.045 * pat * Math.sin(t * 4),
      kick: dragging ? 0.15 * Math.sin(9 * t) + 0.09 * swing : 0,
      armSwing: 0,
      armOpen: 0,
      freeArm: 0,
      restArm: 0,
      counterbalance: 0,
      transfer: 0,
      waveBeat: 0,
      stride: 0,
      heading: 0,
      tuck: 0,
      bend: 0,
      spread: 0,
      step: 0,
      swingKick: 0,
      swingSpread: 0,
      yaw: 0,
      headYaw: 0,
      tailYaw: 0,
      tailPitch: 0,
      pointSide: 0,
      reach: 0,
      raise: 0,
      pointBend: 0,
      flutter: 0.015 * Math.sin(breath - 0.68) + 0.085 * pat * Math.sin(13 * t),
      blink: envelope(now, this.nextBlink, this.nextBlink + 0.32, 0.14),
      blush: 0.82 + 0.18 * happy,
      mouth: dragging || this.mode === 'surprise' ? 2 : Number(happy > 0.3),
      gazeX: this.gazeX - this.headX * 0.25,
      gazeY: this.gazeY - this.headY * 0.25,
      headX: this.headX,
      headY: this.headY,
      tilt: 0,
      nod: 0,
      sleepy: false,
      curl: 0,
      wink: 0,
      fin: 0,
      side: 0,
    }
    react(pose, this, now, pat, dt)
    if (this.mode === 'idle' || wave) {
      const stretchWeight = wave ? 1 - envelope(t, 0, Infinity, 0.36) : 1
      this.rest.animate(pose, now, x, y, stretchWeight)
    }
    if (!wave) pose.blink = Math.max(pose.blink, happy * squint)
    if (wave && this.blinkReply) {
      pose.blink = Math.max(pose.blink, envelope(t, 0, 0.32, 0.13))
      pose.nod += 0.055 * envelope(t, 0, 0.46, 0.22)
    }
    if (greeting) {
      greet(pose, waveTime, energy, pose.waveWeight)
      pose.lift += 0.012 * energy * (1 - relaxed)
    }
    if (this.walk) {
      // Clear the raised foot before the first stride. The hands continue
      // to descend after the weight transfer is complete.
      if (this.waveExit) pose.step *= 1 - envelope(t, 0, Infinity, this.walk.lead)
      this.walk.animate(pose, t, this.waveExit ? 1 - waveMix : 1)
    }
    let actionSmile = greeting ? happy : 0
    if (this.mode === 'hop') actionSmile = hop(pose, t, energy)
    this.gestures.apply(pose, now, energy, actionSmile, this.glance)
    if (greeting) pose.sway -= 0.24 * Math.max(0, pose.tilt) * (1 - relaxed)
    if (this.mode === 'hop') {
      // A lowered cheek reduces the space available above the hands.
      const limit = 0.75 - 1.47 * Math.abs(pose.tilt) - Math.abs(pose.turn)
      pose.shoulder = Math.min(pose.shoulder, limit)
    }
    if (this.aim)
      turn(pose, t, this.until - this.since, this.aim, this.mode === 'point_at', !!this.waveExit)
    const standing = this.mode === 'idle' && !pose.sleepy && !this.press && !this.rest.wake
    const quiet = standing && !this.gestures.head && !this.gestures.gaze
    const nextPoint = this.upcomingPoint
    const prepare = nextPoint && this.walk.duration
      ? pointingTarget(this.lane, nextPoint.x, nextPoint.y)[0] *
        envelope(t, this.walk.duration - 0.38, Infinity, 0.32)
      : 0
    this.posture.apply(pose, now, dt, standing, quiet, prepare, !this.gestures.head)
    pose.contact ??= dragging || this.walk?.swimming ? 0 : 1
    pose.groundLift = this.mode === 'hop' ? 0 : pose.lift
    // Cancel the request immediately while the shoulder finishes its arc.
    pose.extension = pose.reach
    if (this.release) this.blendRelease(pose, now)
    if (dt > 0) this.previousPose = this.lastPose
    this.lastPose = { ...pose, time: now }
    this.inertia.apply(pose, dt, dragging ? this.press?.motion : null, now)
    return pose
  }

  blendRelease(pose, now) {
    const { start, from, prior } = this.release
    const t = now - start
    const weight = 1 - envelope(t, 0, Infinity, 0.29)
    if (!weight || start - from.time > 0.15) {
      this.release = null
      return
    }
    // Carry a short, bounded portion of the outgoing velocity. A suspended
    // or duplicate sample contains no useful velocity information.
    const dt = prior && from.time - prior.time
    const lead = dt > 0.001 && dt < 0.09 ? 0.045 * (1 - Math.exp(-t / 0.045)) / dt : 0
    for (const channel of releaseChannels) {
      const delta = lead ? from[channel] - prior[channel] : 0
      const outgoing = from[channel] + delta * lead
      pose[channel] += weight * (outgoing - pose[channel])
    }
    if (from.extension && !pose.reach) pose.pointSide = from.pointSide
    if (from.frame || from.exitWeight) {
      // The outgoing clip can still be visible when a click starts a new wave.
      pose.exitFrame = from.exitFrame ?? from.frame
      pose.exitWeight = weight * (from.exitWeight ?? from.waveWeight)
    }
    pose.contact = Math.max(0, Math.min(1, pose.contact))
    pose.extension = Math.max(0, Math.min(1, pose.extension))
    pose.tuck = Math.max(0, Math.min(1, pose.tuck))
  }
}
