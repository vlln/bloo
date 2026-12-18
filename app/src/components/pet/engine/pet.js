import { Touch, envelope, tapDuration } from './touch.js'
import { Rest, napDelay, settledAt, catchBreath, sleepyBlink } from './rest.js'
import { Orbit } from './orbit.js'
import { Gestures, isGesture } from './gestures.js'
import { Walk } from './walk.js'
import { Inertia } from './inertia.js'
import { createPose } from './pose.ts'
import { applySpeech, articulating, createSpeech, stopSpeech } from './speech.ts'
import { Posture } from './posture.js'
import { greet, hop, hopDuration, pointingTarget, pointSteady, screenGaze, turn } from './actions.js'

const duration = {
  hop: hopDuration,
  wave: 2.8,
  pat: 1.45,
  tap: tapDuration,
  surprise: 1,
  land: 0.48,
}
// Turn at the low point of the hand arc, before it starts to rise again.
const waveBeat = (101 - 47) / 30
const extraSwing = 0.56
// The waving hand is descending and both feet are planted by this beat.
const gatherAt = 2.38
// Start the pivot at maximum landing compression, after sole contact.
const pivotAt = 0.87
// A local reaction can finish moving the upper body while the new cue
// already owns the feet, pointer contact, gaze target and action clock.
const reactionChannels = [
  'headX', 'headY', 'headYaw', 'nod', 'tilt', 'sway', 'stretch',
  'shoulder', 'elbow', 'bend', 'flutter',
]
const faceChannels = ['blink', 'mouth', 'mouthRound', 'mouthWidth']
const releaseChannels = [
  'neckYaw', 'upperYaw', 'chestYaw', 'ribYaw', 'waistYaw', 'pelvisYaw', 'pelvisShift',
  'yaw', 'sway', 'headYaw', 'nod', 'tilt', 'lift', 'stretch', 'contact', 'groundLift',
  'freeArm', 'restArm', 'shoulder', 'turn', 'armSwing', 'armOpen', 'elbow', 'waveBend', 'tuck', 'raise',
  'extension', 'pointBend', 'step', 'kick', 'bend', 'spread', 'swingKick', 'swingSpread', 'waveDrop',
]

function needsLane({ action, space }) {
  return action === 'walk_to' || action === 'point_at' || (action === 'look_at' && space === 'screen_px')
}

export class Pet {
  mode = 'idle'
  since = 0
  queue = []
  gestures = new Gestures()
  inertia = new Inertia()
  posture = new Posture()
  gazeX = 0
  gazeY = 0
  glance = 1
  headX = 0
  headY = 0
  nextBlink = 3
  lastTime = 0
  touch = new Touch()
  region = 'body'
  until = Infinity
  rest = new Rest()
  orbit = new Orbit()
  lastHop = -Infinity
  pantAt = -Infinity
  drowsiness = 0
  waveDelay = 0
  extraTime = 0
  waveEnded = -Infinity
  waveExit = null
  landingSince = null
  blinkReply = false
  lane = null
  walk = null
  point = null
  aim = null
  lastPose = null
  previousPose = null
  release = null
  quiet = false
  reducedMotion = false
  speech = null

  speak(text, now, deadline) {
    if (this.quiet || this.reducedMotion || this.mode === 'drag') return
    const previous = this.speech && now < this.speech.until ? this.lastPose : undefined
    this.speech = createSpeech(text, now, deadline, previous)
    if (this.speech) {
      this.rest.attend(now)
      this.rest.holdForSpeech(now, this.speech.until, this.lastPose)
    }
  }

  stopSpeaking(now) {
    if (!this.speech) return
    this.speech = stopSpeech(this.speech, now, this.lastPose)
    this.rest.holdForSpeech(now, this.speech?.until, this.lastPose)
  }

  setQuiet(quiet, now) {
    if (this.quiet === quiet) return
    this.quiet = quiet
    this.speech = null
    this.touch.reset()
    if (!quiet) {
      this.rest.wakeUp(now)
      return
    }
    this.rest.settle(now)
    this.cancelPending()
    this.gestures = new Gestures()
    if (this.mode !== 'drag') this.start('idle', now)
  }

  drawRate(now, cursorMoved) {
    const age = now - this.rest.lastActive - napDelay
    if (!this.quiet && !this.reducedMotion &&
        ((age > -3 && age <= 0) || now - this.pantAt < 2.15 || this.touch.animating(now))) return 60
    if (!this.reducedMotion && ((age > 0 && age < settledAt) || this.rest.peeking(now))) return 60
    const sleeping = age >= settledAt
    const blinking = !sleeping && now >= this.nextBlink - 0.08 && now <= this.nextBlink + 0.32
    const responding = this.mode !== 'idle' || this.press || this.rest.wake || this.rest.listening ||
      (this.speech && articulating(this.speech, now)) ||
      this.gestures.head || this.gestures.gaze || this.gestures.expression || this.gestures.tail
    if (cursorMoved || responding || blinking || this.posture.crossing || this.release || this.orbit.recovering(now)) return 60
    if (sleeping && this.rest.dream && !this.quiet && !this.reducedMotion) return 30
    return sleeping || this.reducedMotion ? 8 : 20
  }

  start(mode, now, id, region = 'body') {
    this.finishPoint('cancelled')
    this.interruptible = true
    if (this.lastPose && now < this.until && this.mode !== 'idle' && this.mode !== 'drag')
      this.release = { from: this.lastPose, prior: this.previousPose, start: now }
    if (mode === 'wave' || (!this.quiet && this.rest.prone(now))) this.rest.wakeUp(now)
    else if (!this.quiet) this.rest.reset(now)
    if (this.mode !== 'idle') {
      const interrupted = this.mode !== 'drag' && now < this.until
      if (this.mode === 'wave' && !interrupted && !this.blinkReply)
        this.waveEnded = this.until
    }
    this.walk = null
    this.waveExit = null
    this.landingSince = null
    this.point = null
    this.aim = null
    this.mode = mode
    this.id = id
    this.since = now
    this.until = now + (duration[mode] ?? Infinity)
    if (mode === 'wave') {
      this.extraTime = 0
      this.blinkReply = now - this.waveEnded < 0.55
      this.drowsiness = this.rest.drowsiness(now)
      const wakingFor = now - this.rest.wokeAt
      this.waveDelay = Math.max(0, 0.44 - wakingFor) * this.drowsiness
      if (this.blinkReply) this.until = now + 0.46
      else {
        this.until += this.waveDelay
        // The brief smile already closes the eyes. Avoid a second blink
        // as they reopen and acquire the next target.
        const blinkTime = this.nextBlink - now - this.waveDelay
        if (blinkTime > 0.33 && blinkTime < 1.85) this.nextBlink += 1.65
      }
    }
    if (mode !== 'idle') this.waveEnded = -Infinity
    this.region = this.touch.beginAction(mode, now, region)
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
    const request = this.queue.shift()
    this.id = request.id
    this.interruptible = request.interruptible !== false
    request.onResult?.('started')
    this.extraTime += extraSwing
    this.until += extraSwing
  }

  // A stationary point can borrow the raised hand immediately. To walk,
  // finish the swing first, then lower the foot during the wind-up.
  continueFromWave(now) {
    const next = this.queue[0]
    if (!this.interruptible || !next) return
    const t = now - this.since - this.waveDelay - this.extraTime
    if (next.action === 'hop') {
      if (this.reducedMotion || t < gatherAt) return
    } else {
      if (!this.lane || !['point_at', 'walk_to'].includes(next.action)) return
      const moving = next.action === 'walk_to' || next.stand_at
      if (t < (moving || this.extraTime ? waveBeat : 1.15) || t > 2.35) return
      if (next.action === 'walk_to' && !new Walk(this.lane, next.x, next.y, next.space).duration)
        return
    }
    const exit = { time: t, extraTime: this.extraTime }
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
    this.rest.attend(now)
    let delay = Math.max(0, this.rest.wokeAt + 0.38 - now) * this.rest.depth
    if (!this.reducedMotion) delay = Math.max(delay, this.rest.risingFor(now))
    if (request.action === 'tail_sway' && this.posture.crossing && !this.gestures.tail) {
      // Let an idle crossing land and show the fork before reversing.
      delay = Math.max(delay, this.posture.crossing + 0.6)
    }
    this.gestures.play(request, now, delay)
    request.onResult?.('started')
  }

  releaseGestures(now) {
    if (this.press || this.touching || !this.queue.some((r) => isGesture(r.action)))
      return
    // Release deferred gestures together, preserving FIFO for body actions.
    const ready = this.queue.filter(request => isGesture(request.action) && (this.lane || !needsLane(request)))
    this.queue = this.queue.filter(request => !ready.includes(request))
    for (const request of ready) this.gesture(request, now)
  }

  finishPoint(status) {
    if (!this.point?.onPoint) return
    const report = this.point.onPoint
    this.point.onPoint = null
    report(status)
  }

  // Only the surface can confirm a rendered reach or supported pose.
  present() {
    this.rest.finishReceipts('ready')
    if (this.mode === 'point_at' && this.lastPose?.reach === 1)
      this.finishPoint('pointed')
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
    this.interruptible = request.interruptible !== false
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
    request.onResult?.('started')
    if (this.point && this.walk) request.onPoint?.('approaching')
  }

  get upcomingPoint() {
    if (!this.walk) return null
    const next = this.queue[0]
    return this.point ?? (next?.action === 'point_at' && !next.stand_at ? next : null)
  }

  get landingTurn() {
    const next = this.queue[0]
    if (this.mode !== 'hop' || !this.interruptible || this.reducedMotion || this.press ||
        next?.action !== 'face_toward' || next.deadline <= this.since + pivotAt) return null
    return next
  }

  gazeTarget(t, upcomingTurn) {
    if (this.gestures.gaze) return this.gestures.target(this.lane)
    if (upcomingTurn) return [upcomingTurn.side === 'left' ? -1.6 : 1.6, 0]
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
    this.cancelPending(needsLane)
  }

  cancelPending(matches, status = 'cancelled') {
    if (!matches) this.rest.finishReceipts('cancelled')
    this.queue = this.queue.filter(request => {
      if (matches && !matches(request)) return true
      request.onResult?.(status)
      return false
    })
  }

  releasePending(now) {
    if (!this.queue.length) return
    this.cancelPending(request => now >= request.deadline, 'expired')
    this.releaseGestures(now)
    if (this.press || this.touching || !this.queue.length) return

    // Enter the floor clip directly, including when already on the pillow.
    // Keep the body lane free for a follow-up that needs her on her feet.
    if (this.mode === 'idle' && this.queue[0].action === 'listen_prone') {
      const request = this.queue.shift()
      if (this.reducedMotion) {
        // Keep the text and expression, but no pose will be presented.
        request.onResult?.('started')
        request.onResult?.('cancelled')
        return
      }
      const ms = request.duration_ms
      const duration = Number.isFinite(ms) && ms > 0 ? ms / 1000 : 2.6
      this.rest.listen(now, duration, this.lastPose)
      if (this.speech) this.rest.holdForSpeech(now, this.speech.until)
      if (request.onResult) this.rest.listening.reports.push(request.onResult)
      request.onResult?.('started')
      return
    }

    // Keep deadlines live while the hands are supporting the body.
    if (this.mode === 'idle' && !this.reducedMotion && this.rest.prone(now)) {
      this.rest.wakeUp(now)
      return
    }

    // A timed point can replace a greeting and its queued flourishes.
    // Preserve walking approaches, airborne hops and explicitly protected clips.
    const index = this.queue.findIndex(r => r.action === 'point_at' && Number.isFinite(r.ttl_ms))
    if (index >= 0 && this.lane && this.interruptible !== false &&
        ['idle', 'wave', 'face_toward', 'point_at', 'surprise'].includes(this.mode)) {
      const earlier = this.queue.slice(0, index)
      if (earlier.every(r => r.interruptible !== false && !needsLane(r))) {
        const point = this.queue[index]
        this.queue.splice(0, index + 1)
        for (const request of earlier) request.onResult?.('cancelled')
        this.body(point, now)
        return
      }
    }
    const next = this.queue[0]
    if (this.mode === 'idle' && (this.lane || !needsLane(next))) this.body(this.queue.shift(), now)
  }

  request(action, now, id, options = {}) {
    const request = { ...options, action, id }
    if (this.quiet) return request.onResult?.('cancelled')
    const layoutTimeout = !this.lane && needsLane(request) ? 3000 : Infinity
    const ttl = Number.isFinite(request.ttl_ms) ? request.ttl_ms : layoutTimeout
    request.deadline = now + ttl / 1000
    if (ttl <= 0) return request.onResult?.('expired')
    this.queue.push(request)
    if (this.press?.sleeping && action !== 'listen_prone') this.rest.wakeUp(now)
    this.releasePending(now)
    if (this.queue.length > 8) this.queue.pop().onResult?.('cancelled')
  }

  get press() {
    return this.touch.press
  }

  down(x, y, now, region = 'body') {
    this.stopWalking(now)
    this.touch.down(this, x, y, now, region)
  }

  trackDrag(x, y, now) {
    this.touch.trackDrag(x, y, now)
  }

  up(now, cancel = false) {
    return this.touch.up(this, now, cancel)
  }

  pointer(x, y, inside, now, width, height, region = y / height < 0.4 ? 'crown' : 'body') {
    return this.touch.pointer(this, x, y, inside, now, width, region)
  }

  advanceActions(now) {
    this.releasePending(now)
    if (this.mode === 'wave' && !this.blinkReply && !this.press && now < this.until) {
      if (this.queue[0]?.action === 'wave') this.continueWave(now, this.lastTime)
      else this.continueFromWave(now)
    }
    if (this.landingTurn && now >= this.since + pivotAt && now < this.until) {
      const since = this.since
      this.until = now
      this.body(this.queue.shift(), now)
      this.landingSince = since
    }
    this.lastTime = now
    if ((this.walk || this.mode === 'point_at') && !this.lane) {
      this.finishPoint('unreachable')
      this.start('idle', now)
    }
    if (this.walk && now - this.since >= this.walk.duration) {
      // Only acknowledge arrival once the native window has caught up.
      if (this.walk.arrived(this.lane)) {
        if (this.point) this.beginPoint(now)
        else this.until = now
      } else if (now - this.since > this.walk.duration + 0.75) {
        this.finishPoint('unreachable')
        this.start('idle', now)
      }
    }
    if (now >= this.until) {
      if (!this.quiet && !this.reducedMotion && now - this.until < 0.2) {
        const hopping = this.mode === 'hop'
        if (this.walk?.running || (hopping && now - this.lastHop < 2.6)) this.pantAt = now
        if (hopping) this.lastHop = now
      }
      this.finishPoint('unreachable')
      this.start('idle', now)
    }
    this.gestures.expire(now)
    this.releasePending(now)
    if (!this.lane && this.gestures.gaze?.space === 'screen_px')
      this.gestures.finish('gaze', now)
    if (this.walk && this.reducedMotion && this.walk.duration) {
      this.walk.x = this.walk.goal
      this.walk.y = this.walk.goalY
      this.walk.duration = 0
      this.since = now
    }
  }

  sampleWave(now, energy) {
    const t = now - this.since
    const wave = this.mode === 'wave'
    const hopping = this.mode === 'hop'
    const fadeEnd = hopping ? 0.24 : pointSteady
    if (this.waveExit && t >= fadeEnd) this.waveExit = null
    const greeting = (wave && !this.blinkReply) || !!this.waveExit
    // Let the arm finish descending over a crouch. Pointing and walking
    // take over higher in the swing, so ease the sampled arm to a stop.
    const exitTime = this.waveExit && Math.min(duration.wave,
      this.waveExit.time + (hopping ? t : 0.1 * (1 - Math.exp(-10 * t))))
    const smileTime = this.waveExit ? exitTime + this.waveExit.extraTime : Math.max(0, t - this.waveDelay)
    let waveTime = smileTime - this.extraTime
    if (this.waveExit) waveTime = exitTime
    else if (greeting && this.extraTime > 0 && waveTime < waveBeat) {
      // Sweep back to the crest at frame 92 and return with zero endpoint velocity.
      const arc = Math.sin((Math.PI * (waveBeat - waveTime)) / extraSwing)
      waveTime = waveBeat - (9 / 30) * arc ** 2
    }
    const waveMix = this.waveExit ? 1 - envelope(t, 0.04, Infinity, fadeEnd - 0.04) : 1
    const enthusiasm = this.reducedMotion ? 0 : envelope(energy, 0.25, Infinity, 0.25)
    const grin = greeting ? envelope(smileTime, 0.58, 2.14, 0.53) * waveMix * enthusiasm : 0
    // Ease out the breathing motion when the greeting takes over the arms.
    const relaxed = greeting ? 1 - waveMix * envelope(waveTime, 0, duration.wave, 0.35) : 1
    const breath = now * 1.88 + 0.39 * Math.sin(now * 0.81)
    return { breath, greeting, waveTime, smileTime, waveMix, enthusiasm, grin, relaxed }
  }

  followGaze(dt, x, y, target, dragging) {
    // Follow with the eyes first. As the head catches up, the eyes settle
    // towards the middle of the sockets. Fade attention at the screen edges.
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
    this.gazeX += (aimX * reach - this.gazeX) * eyes
    this.gazeY += (aimY * reach - this.gazeY) * eyes
    this.headX += (this.gazeX - this.headX) * head
    this.headY += (this.gazeY - this.headY) * head
  }

  basePose(now, dt, x, y, clip, dragging) {
    const { breath, greeting, waveTime, smileTime, waveMix, enthusiasm, grin, relaxed } = clip
    const t = now - this.since
    const wave = this.mode === 'wave'
    const pat = this.mode === 'pat' ? envelope(t, 0, this.until - this.since, 0.22) : 0
    // The cheeks warm just after the mouth opens and fade last.
    const flush = greeting ? envelope(smileTime, 0.73, 2.56, 0.72) * waveMix : pat
    const bob = Math.sin(breath)
    const swing = this.touch.sampleSwing(dt)
    const pose = createPose()
    if (greeting) {
      pose.frame = 47 + waveTime * 30
      pose.waveWeight = waveMix * (1 - Math.max(0.39 * this.drowsiness, 0.34 * (1 - enthusiasm)))
    }
    pose.shoulder = relaxed * (0.033 * Math.sin(breath - 0.36) + 0.03 * pat)
    pose.elbow = relaxed * (0.048 * Math.sin(breath - 0.94) - 0.055 * pat)
    pose.turn = relaxed * 0.017 * this.headX
    pose.lift = 0.016 * Number(dragging)
    pose.stretch = 0.009 * bob - 0.018 * pat
    pose.sway = dragging
      ? 0.065 * swing
      : 0.01 * Math.sin(now * 1.16) + 0.045 * pat * Math.sin(t * 4)
    pose.kick = dragging ? 0.15 * Math.sin(9 * t) + 0.09 * swing : 0
    pose.contact = dragging || this.walk?.swimming ? 0 : 1
    pose.flutter = 0.015 * Math.sin(breath - 0.68) + 0.085 * pat * Math.sin(13 * t)
    pose.blink = envelope(now, this.nextBlink, this.nextBlink + 0.32, 0.14)
    pose.blush += 0.18 * flush
    if (dragging || this.mode === 'surprise') {
      pose.mouth = 1
      pose.mouthRound = 1
    } else pose.mouth = grin + pat
    pose.gazeX = this.gazeX - this.headX * 0.25
    pose.gazeY = this.gazeY - this.headY * 0.25
    pose.headX = this.headX
    pose.headY = this.headY
    if (!this.quiet) this.touch.apply(pose, this, now, pat, dt)
    if (this.mode === 'idle' || wave || this.quiet) {
      const stretchWeight = wave ? 1 - envelope(t, 0, Infinity, 0.36) : 1
      this.rest.animate(pose, now, x, y, stretchWeight, this.quiet, this.reducedMotion)
    } else if (!this.reducedMotion && this.rest.wake && (dragging || this.mode === 'land')) {
      const elapsed = now - this.rest.wake.start
      if (elapsed < 0.48) this.rest.wakingFace(pose, elapsed, this.rest.depth)
    }
    if (!this.reducedMotion && (this.mode === 'idle' || this.quiet || this.rest.wake)) {
      pose.prone = this.rest.prone(now)
    }
    if (wave && this.blinkReply) {
      pose.blink = Math.max(pose.blink, envelope(t, 0, 0.32, 0.13))
      pose.nod += 0.055 * envelope(t, 0, 0.46, 0.22)
    }
    return pose
  }

  applyActions(pose, now, clip, energy, upcomingTurn) {
    const { greeting, waveTime, smileTime, waveMix, enthusiasm, grin, relaxed } = clip
    const t = now - this.since
    const hopping = this.mode === 'hop'
    if (greeting) {
      greet(pose, waveTime, energy, pose.waveWeight, smileTime, clip.breath, enthusiasm)
      pose.lift += 0.012 * energy * (1 - relaxed) * enthusiasm
    }
    if (this.walk) {
      // Clear the raised foot before the first stride. The hands continue
      // to descend after the weight transfer is complete.
      if (this.waveExit) pose.step *= 1 - envelope(t, 0, Infinity, this.walk.lead)
      this.walk.animate(pose, t, this.waveExit ? 1 - waveMix : 1)
    }
    // Let the eyes lead a change of target, even at the peak of the smile.
    let actionSmile = 0
    if (greeting) {
      const tracking = Math.hypot(this.gazeX - this.headX, this.gazeY - this.headY)
      const squint = envelope(smileTime, 0.69, 1.19, 0.2) * waveMix * enthusiasm
      actionSmile = Math.max(0.4 * grin, squint * (1 - envelope(tracking, 0.08, Infinity, 0.65)))
    }
    // Keep sampling the outgoing landing through the rebound. The turn
    // supplies the direction while the knees finish absorbing the jump.
    const hopTime = this.landingSince === null ? t : now - this.landingSince
    const landing = this.landingSince !== null && hopTime < hopDuration && !this.reducedMotion
    if (hopping || landing) {
      if (this.reducedMotion) {
        actionSmile = envelope(t, 0, hopDuration, 0.4)
        pose.mouth = actionSmile
      } else actionSmile = hop(pose, hopTime, energy)
    }
    this.gestures.apply(pose, now, energy, actionSmile, this.glance)
    if (greeting) pose.sway -= 0.24 * Math.max(0, pose.tilt) * (1 - relaxed)
    if (hopping || landing) {
      // A lowered cheek reduces the space available above the hands.
      const limit = 0.75 - 1.47 * Math.abs(pose.tilt) - Math.abs(pose.turn)
      pose.shoulder = Math.min(pose.shoulder, limit)
    }
    // Let the neck keep following the eyes until the pivot catches up.
    if (upcomingTurn) pose.anticipate = 1
    if (this.landingSince !== null) pose.anticipate = 1 - envelope(t, 0, Infinity, 0.165)
    if (this.aim)
      turn(pose, t, this.until - this.since, this.aim, this.mode === 'point_at', !!this.waveExit)
  }

  applyPosture(pose, now, dt) {
    const wave = this.mode === 'wave'
    const t = now - this.since
    const standing = (this.mode === 'idle' || wave) && !pose.sleepy && !pose.prone && !this.press && !this.rest.wake
    const quiet = standing && !wave && !this.gestures.head && !this.gestures.gaze
    const nextPoint = this.upcomingPoint
    const prepare = nextPoint && this.walk.duration
      ? pointingTarget(this.lane, nextPoint.x, nextPoint.y)[0] *
        envelope(t, this.walk.duration - 0.38, Infinity, 0.32)
      : 0
    this.posture.apply(pose, now, dt, standing, quiet && !this.reducedMotion, prepare, !this.gestures.head)
    this.posture.swayTail(pose, now, dt, quiet, this.gestures.tail, this.quiet || this.reducedMotion)
    this.touch.applyTail(pose, this, now)
    if (this.reducedMotion) {
      for (const key of ['stretch', 'sway', 'nod', 'tilt', 'curl', 'flutter', 'kick', 'lift', 'tailYaw'])
        pose[key] *= 0.15
    }
  }

  idleReactions(pose, now, x, y) {
    const free = !this.quiet && !this.reducedMotion && !this.press && !this.speech &&
      this.mode === 'idle' && !this.rest.wake && !this.gestures.head &&
      !this.gestures.gaze && !this.gestures.expression && !this.gestures.tail
    this.rest.decorate(pose, now, free)
    if (!free || pose.sleepy || this.rest.listening) {
      this.orbit.reset()
      this.pantAt = -Infinity
      return false
    }
    this.orbit.apply(pose, now, x, y)
    const idleAge = now - this.rest.lastActive
    if (this.orbit.balancing(now)) {
      this.pantAt = -Infinity
      return true
    }
    if (now - this.pantAt < 2.15) catchBreath(pose, now - this.pantAt)
    else if (idleAge > napDelay - 14) sleepyBlink(pose, idleAge - napDelay)
    return pose.yawn > 0
  }

  /** @returns {import('./pose').PetPose} */
  tick(now, x, y) {
    if (this.quiet || this.reducedMotion) x = y = 0
    const dt = Math.max(0, now - this.lastTime)
    this.touch.advance(this, now)
    this.advanceActions(now)
    const t = now - this.since
    if (now > this.nextBlink + 0.32)
      this.nextBlink = now + 2.5 + Math.random() * 3.2
    const dragging = this.mode === 'drag' && !this.quiet
    const energy = this.gestures.intensity(now)
    const clip = this.sampleWave(now, energy)
    const upcomingTurn = t >= 0.61 && this.landingTurn
    const target = this.gazeTarget(t, upcomingTurn)
    this.followGaze(dt, x, y, target, dragging)

    const pose = this.basePose(now, dt, x, y, clip, dragging)
    // A natural finish already eases out. Only carry the hand when a new
    // interaction resets the idle clock, never from a blended frame.
    const cutYawn = this.lastPose?.yawn && !this.release &&
      (this.rest.listening || this.rest.lastActive >= this.lastPose.time)
    const balancing = this.orbit.balancing(now)
    const reacting = this.idleReactions(pose, now, x, y)
    if ((cutYawn || balancing) && !reacting && dt <= 0.15) {
      this.release = {
        from: this.lastPose, prior: this.previousPose, start: now,
        reaction: true, blinkAway: !!this.press && this.lastPose.spiral > 0,
      }
    }
    if (this.release?.reaction && (this.quiet || this.reducedMotion || dt > 0.15))
      this.release = null
    this.applyActions(pose, now, clip, energy, upcomingTurn)
    if (this.speech) {
      if (dragging || this.reducedMotion || now >= this.speech.until) this.speech = null
      else applySpeech(pose, this.speech, now)
    }
    this.applyPosture(pose, now, dt)
    pose.groundLift = this.mode === 'hop' ? 0 : pose.lift
    // Cancel the request immediately while the shoulder finishes its arc.
    pose.extension = pose.reach
    if (this.release) this.blendRelease(pose, now)
    // The floor clip owns the knees until they clear the folded skirt.
    if (pose.prone) {
      const free = 1 - envelope(pose.prone, 0, Infinity, 0.24)
      pose.kick *= free
      pose.bend *= free
    }
    if (dt > 0) this.previousPose = this.lastPose
    this.lastPose = { ...pose, time: now }
    this.inertia.apply(pose, dt, dragging ? this.press?.motion : null, now, this.reducedMotion)
    return pose
  }

  blendRelease(pose, now) {
    const { start, from, prior, reaction } = this.release
    const t = now - start
    const weight = 1 - envelope(t, 0, Infinity, from.yawn ? 0.36 : 0.29)
    if (!weight || start - from.time > 0.15) {
      this.release = null
      return
    }
    // Carry a short, bounded portion of the outgoing velocity. A suspended
    // or duplicate sample contains no useful velocity information.
    const dt = prior && from.time - prior.time
    const lead = dt > 0.001 && dt < 0.09 ? 0.045 * (1 - Math.exp(-t / 0.045)) / dt : 0
    for (const channel of reaction ? reactionChannels : releaseChannels) {
      const delta = lead ? from[channel] - prior[channel] : 0
      const outgoing = from[channel] + delta * lead
      pose[channel] += weight * (outgoing - pose[channel])
    }
    if (from.yawn) pose.yawn = from.yawn * weight
    if (reaction) {
      // Reopen the eyes and join the first syllable ahead of the arm.
      const face = 1 - envelope(t, 0, Infinity, 0.13)
      for (const key of faceChannels) pose[key] += face * (from[key] - pose[key])
      if (this.release.blinkAway) {
        // Swap the spiral for the iris only while the lids are closed.
        pose.blink = Math.max(pose.blink, envelope(t, 0, 0.19, 0.065))
        if (t < 0.075) {
          pose.spiral = from.spiral
          pose.spin = from.spin
        }
      }
      return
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
