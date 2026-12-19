import * as React from 'react'
import { flushSync } from 'react-dom'
import { PaperPlaneRight } from '@phosphor-icons/react'
import whaleAvatarUrl from '@/assets/whale-avatar.png'
import whaleLogoUrl from '@/assets/whale-logo-mark.png'
import { Pet } from '../pet/engine/pet.js'
import { createWhale, type PetDrawFn } from '../pet/engine/whale.js'
import type { UiLocale } from '@/lib/locale'
import { promoMessages } from './promo-text'

/**
 * DEV only: the promo desktop stage (storyboard v2, promo/storyboard.md).
 * A 1920x1080 world (wallpaper, menu bar, the real <App /> in a window, the 3D pet) under
 * a virtual 3D camera, plus screen-space props (the phone). Camera, depth of field, pet
 * cues, gaze and app data stages are pure functions of the frame number. Render with a
 * device scale factor of 2 for a 3840x2160 master. The app is always in light mode.
 *
 * Framing rule: the app fills the frame by default; the desk only shows when space matters.
 * Depth: the window is a slab with edges, casts a shadow onto a far wallpaper plane, and the
 * pet stands in front of it. Depth of field is applied per layer (a filter or opacity on a
 * 3D ancestor would flatten the scene).
 */

const FPS = 30
const PERSPECTIVE = 1800

type Segment = { frames: number; now: string; clock: 'night' | 'morning'; view?: string; fixture?: string }

export const DESK_SEGMENTS: Record<string, Segment> = {
  // 1 · opening: face close-up in the dark, blink, pull back to her and the window's corner
  open: { frames: 160, now: '2026-12-16T21:40:00', clock: 'night' },
  // 2 · handoff: a message typed on the phone flies into the desk; the matter appears
  handoff: { frames: 240, now: '2026-12-16T21:41:00', clock: 'night', view: '3', fixture: 'handoff' },
  // 3 · overnight: a montage on the beat; she sleeps, the checklist fills, the clock says morning, she wakes
  night: { frames: 160, now: '2026-12-17T09:12:00', clock: 'morning', view: '3', fixture: 'night' },
  // 4 · carry on: at the desk the next morning; Feishu folds above, you say one line, she picks it up
  chat: { frames: 150, now: '2026-12-17T09:12:00', clock: 'morning', fixture: 'chat' },
  // 5 · delivery: she hops, says it's done; push in on the row; your click checks it off (the climax)
  deliver: { frames: 180, now: '2026-12-17T15:30:00', clock: 'morning', view: '3', fixture: 'trip' },
  // 6 · boundaries: she points at the visa; that box stays empty
  limit: { frames: 120, now: '2026-12-17T15:30:00', clock: 'morning', view: '3', fixture: 'trip' },
  // 7 · outro: a head pat, she is shy, waves; pull back to the whole desk; end card
  outro: { frames: 150, now: '2026-12-17T15:30:00', clock: 'morning', view: '3', fixture: 'trip' },
}

/** Single-frame look-development shots (?shot=), rendered against the `trip` fixture. */
const SHOTS = new Set(['near', 'close', 'side'])

const WORLD = { w: 1920, h: 1080 }
const WIN = { x: 260, y: 150, w: 1120, h: 760 }
const SLAB = 20 // window thickness
const RADIUS = 12
const WALL_Z = -900
const SHADOW_Z = -220
// The pet canvas renders at PET_SUPER times its base size so close-ups stay sharp.
const PET_BASE = { w: 150, h: 200 }
const PET_DESK = { x: 1580, y: 800, w: 150, h: 200, z: 140 }
const PET_FRONT = { x: WIN.x + WIN.w - 70, y: WIN.y + WIN.h - 260, w: 210, h: 280, z: 320 }
const PET_SUPER = 8
const PHONE = { x: 710, y: 72, w: 500, h: 950 }
const FLY_TO = { x: 900, y: 330 }

type Pt = { x: number; y: number }
type Cam = { cx: number; cy: number; z: number; rx: number; ry: number }
type Focus = 'pet' | 'window' | 'bar'
type Box = { x: number; y: number; w: number; h: number; z: number }
type PhoneState = {
  opacity: number
  /** Share of the message typed so far (0..1). */
  typed: number
  sent: boolean
  hideBubble: boolean
  fly: number
  rx: number
  ry: number
  drop: number
  blur: number
  caret: boolean
}

const clamp01 = (t: number) => Math.max(0, Math.min(1, t))
const smoother = (t: number) => {
  const x = clamp01(t)
  return x * x * x * (x * (6 * x - 15) + 10)
}
const mix = (a: number, b: number, t: number) => a + (b - a) * t
/** CSS-style cubic-bezier easing (x1, y1, x2, y2), solved by bisection so it is deterministic. */
function bezier(x1: number, y1: number, x2: number, y2: number) {
  const at = (a: number, b: number, t: number) => 3 * (1 - t) * (1 - t) * t * a + 3 * (1 - t) * t * t * b + t * t * t
  return (x: number) => {
    if (x <= 0) return 0
    if (x >= 1) return 1
    let lo = 0
    let hi = 1
    for (let i = 0; i < 28; i++) {
      const mid = (lo + hi) / 2
      if (at(x1, x2, mid) < x) lo = mid
      else hi = mid
    }
    return at(y1, y2, (lo + hi) / 2)
  }
}

/** Camera moves: a short ease in and a long settle, the way a placed move feels; not a symmetric S-curve. */
const camEase = bezier(0.4, 0, 0.2, 1)
/** A hand placing a cursor: quick off the mark, a long soft landing. */
const aim = bezier(0.3, 0, 0.1, 1)
/** A thrown bubble: slow to leave, quicker as it goes. */
const flyEase = bezier(0.5, 0, 0.8, 0.55)
/** Handheld drift strength (1 = default, 0 = locked off); `?handheld=` overrides it. */
const HAND = typeof window === 'undefined' ? 1 : Number(new URLSearchParams(window.location.search).get('handheld') ?? 1)

/**
 * Zoom interpolates in log space; the framed point stays stable across the zoom change.
 * Timing: a short ease in and a long settle; the turn (rx, ry) trails the move by a few frames.
 */
const mixCam = (a: Cam, b: Cam, t: number): Cam => {
  const k = camEase(t)
  const kr = camEase((t - 0.1) / 0.9)
  const z = Math.exp(mix(Math.log(a.z), Math.log(b.z), k))
  const w = a.z === b.z ? k : (1 / a.z - 1 / z) / (1 / a.z - 1 / b.z)
  return { cx: mix(a.cx, b.cx, w), cy: mix(a.cy, b.cy, w), z, rx: mix(a.rx, b.rx, kr), ry: mix(a.ry, b.ry, kr) }
}

/** A move that bends through a via point: the camera steers towards it without stopping there. */
function arcCam(a: Cam, via: Cam, b: Cam, t: number): Cam {
  const q = (x: number, v: number, y: number, s: number) => (1 - s) * (1 - s) * x + 2 * (1 - s) * s * v + s * s * y
  const k = camEase(t)
  const kr = camEase((t - 0.1) / 0.9)
  return {
    cx: q(a.cx, via.cx, b.cx, k),
    cy: q(a.cy, via.cy, b.cy, k),
    z: Math.exp(q(Math.log(a.z), Math.log(via.z), Math.log(b.z), k)),
    rx: q(a.rx, via.rx, b.rx, kr),
    ry: q(a.ry, via.ry, b.ry, kr),
  }
}

/** Deterministic handheld drift over the planned camera: a few screen pixels and a few hundredths of a degree, never dead still. */
function handheld(c: Cam, f: number, amount: number): Cam {
  if (amount <= 0) return c
  const wob = (rate: number, phase: number) => Math.sin(f * rate + phase) + 0.5 * Math.sin(f * rate * 2.37 + phase * 1.7)
  const px = (3 * amount) / c.z
  return {
    cx: c.cx + px * wob(0.047, 0.4),
    cy: c.cy + px * wob(0.039, 2.1),
    z: c.z * (1 + 0.0012 * amount * wob(0.031, 4.2)),
    rx: c.rx + 0.05 * amount * wob(0.027, 1.3),
    ry: c.ry + 0.07 * amount * wob(0.022, 3.3),
  }
}
const cam = (cx: number, cy: number, z: number, rx = 0, ry = 0): Cam => ({ cx, cy, z, rx, ry })

/** Project a world point to the 1920×1080 screen, mirroring the CSS transform chain
 *  `translate(center) scale rotateX rotateY translate(-cx,-cy)` plus the pet's own
 *  `translateZ`, under the shared `perspective`. Speech bubbles must sit in screen
 *  space: rendered inside the world they ride the camera's motion blur and smear
 *  beyond legibility exactly when the copy matters most. */
function projectToScreen(c: Cam, x: number, y: number, z: number): Pt {
  const rad = Math.PI / 180
  const x1 = x - c.cx
  const y1 = y - c.cy
  const z1 = z
  const cyw = Math.cos(c.ry * rad)
  const syw = Math.sin(c.ry * rad)
  const x2 = x1 * cyw + z1 * syw
  const z2 = -x1 * syw + z1 * cyw
  const cxr = Math.cos(c.rx * rad)
  const sxr = Math.sin(c.rx * rad)
  const y3 = y1 * cxr - z2 * sxr
  const z3 = y1 * sxr + z2 * cxr
  const x4 = x2 * c.z
  const y4 = y3 * c.z
  const z4 = z3 * c.z
  const persp = PERSPECTIVE / (PERSPECTIVE - z4)
  return { x: WORLD.w / 2 + x4 * persp, y: WORLD.h / 2 + y4 * persp }
}

const faceOf = (b: Box) => ({ x: b.x + b.w * 0.49, y: b.y + b.h * 0.38 })

type Frame = {
  cam: Cam
  focus: Focus
  /** Black fade over everything (opening). */
  black: number
  /** Canvas-coloured curtain over the desk world only, under screen-space props. */
  curtain: number
  gaze: [number, number]
  blinkAt: Set<number>
  cues: Map<number, string[]>
  pet: Box
  phone?: PhoneState
  /** App data stage this frame needs, a selector that proves it has rendered, and a row to open in the editor. */
  stage?: { name: string; expect: string; reopen?: string }
  /** Rack focus between the window (0) and the pet (1); overrides the per-layer depth for those two. */
  rack?: number
  /** Keep both the window and the pet sharp (the background still softens). */
  sharp?: boolean
  /** Her bubble (a promo copy key), shown above her head. */
  whisper?: 'whisperDone' | 'whisperVisa' | 'whisperPat'
  /** The owner's cursor: window-local px, or pet-canvas px. */
  cursor?: { space: 'window' | 'pet'; x: number; y: number; pressed: boolean }
  /** A hand on her crown, in pet-canvas px: fed to the product's own touch path. */
  touch?: Pt
  /** The product's own point_at gesture toward a world point. */
  point?: { at: number; target: Pt; ms: number }
  /** A real click inside the app at frame `at`. */
  act?: { at: number; name: 'check' }
  /** End card opacity over a canvas-coloured curtain. */
  card?: number
  /** Wallpaper grade: 0 = night (cool, deep), 1 = morning (warm). The app itself stays light. */
  grade: number
  /** Scrim over the app window: at night the unlit desk around it is deep blue, so the
   *  window clips to paper-white and every out-of-focus pass blows into a featureless
   *  card. A dimming scrim holds its highlights the way a camera exposure would. */
  dimWindow?: number
  clock: 'night' | 'morning'
  /** Product sleep / wake: fall asleep at `sleepAt`, wake (and stretch) at `wakeAt`. */
  rest?: { sleepAt?: number; wakeAt?: number }
}

function openTimeline(f: number): Frame {
  const face = faceOf(PET_DESK)
  // zoom 10 cropped her antenna at the top and cut her bow at the chin; 7 keeps the
  // intimacy while framing the whole head and collar.
  const close = cam(face.x - 14, face.y - 2, 5.2)
  // Medium shot: her and the window's lower-right corner, turned enough to show the slab.
  const drift = cam(1440, 796, 2.25, 4, -15)
  const look = smoother((f - 92) / 36)
  const camAt = mixCam(close, drift, (f - 40) / 130)
  return {
    cam: camAt,
    focus: 'pet',
    black: 1 - smoother(f / 15),
    curtain: 0,
    gaze: [mix(0, -0.5, look), mix(0.05, 0.1, look)],
    blinkAt: new Set([40]),
    cues: new Map(),
    pet: PET_DESK,
    grade: 0,
    clock: 'night',
  }
}

function handoffTimeline(f: number, target: Pt | null): Frame {
  // the phone is a screen-space overlay: to center it vertically the camera aims
  // lower in the world, since the overlay never moves.
  const sideA = cam(WIN.x + WIN.w * 0.5, WIN.y + WIN.h * 0.52, 1.06, 7, -26)
  const sideB = cam(WIN.x + WIN.w * 0.5, WIN.y + WIN.h * 0.5, 1.12, 6, -20)
  const goal = target ?? { x: WIN.x + WIN.w * 0.5, y: WIN.y + 200 }
  const end = cam(goal.x + 40, goal.y + 74, 2.15, 2, -6)
  const camAt = arcCam(sideA, sideB, end, (f - 96) / 142)
  const out = smoother((f - 96) / 24)
  const look = smoother((f - 150) / 26)
  const appeared = f >= 148
  return {
    cam: camAt,
    focus: 'window',
    black: 0,
    curtain: 1 - smoother((f - 100) / 26),
    gaze: [mix(-0.15, -0.75, look), mix(0.04, 0.12, look)],
    blinkAt: new Set([60, 200]),
    cues: new Map(),
    pet: PET_FRONT,
    grade: 0,
    clock: 'night',
    dimWindow: 0.26,
    phone:
      f < 130
        ? {
            opacity: 1 - out,
            typed: clamp01((f - 20) / 50),
            sent: f >= 78,
            hideBubble: f >= 92,
            fly: clamp01((f - 92) / 36),
            rx: 6,
            ry: mix(-14, -8, clamp01(f / 120)),
            drop: 80 * out,
            blur: 12 * out,
            caret: f < 78 && Math.floor(f / 15) % 2 === 0,
          }
        : undefined,
    stage: appeared
      ? { name: 'after', expect: '[data-list-row-id="mt_trip"]' }
      : { name: 'before', expect: '[data-list-row-id="mt_cat"]' },
  }
}

function nightTimeline(f: number, _row: Pt | null, editor: Pt | null): Frame {
  const face = faceOf(PET_FRONT)
  const ed = editor ?? { x: WIN.x + WIN.w * 0.5, y: WIN.y + 300 }
  const base = {
    black: 0,
    curtain: 0,
    cues: new Map<number, string[]>(),
    pet: PET_FRONT,
    rest: { sleepAt: 0, wakeAt: 122 },
    stage: f < 80
      ? { name: 's1', expect: '[data-list-row-id="mt_trip_a"]', reopen: 'mt_trip_a' }
      : { name: 's2', expect: '[data-list-row-id="mt_trip_b"]', reopen: 'mt_trip_b' },
  }
  const asleep: [number, number] = [-0.2, 0.02]
  // A · asleep, night
  if (f < 40) {
    return { ...base, cam: mixCam(cam(face.x, face.y + 10, 2.1, 4, -14), cam(face.x - 8, face.y + 8, 2.22, 4, -16), f / 40), focus: 'pet', grade: 0, clock: 'night', gaze: asleep, blinkAt: new Set(), dimWindow: 0.28 }
  }
  // B · the matter card, 1 of 3
  if (f < 80) {
    return { ...base, cam: mixCam(cam(ed.x, ed.y, 2.1), cam(ed.x + 12, ed.y, 2.2), (f - 40) / 40), focus: 'window', grade: 0.08, clock: 'night', gaze: asleep, blinkAt: new Set(), dimWindow: 0.24 }
  }
  // C · 2 of 3, dawn begins
  if (f < 100) {
    const k = (f - 80) / 20
    return { ...base, cam: mixCam(cam(ed.x + 6, ed.y + 4, 2.36), cam(ed.x + 14, ed.y + 4, 2.44), k), focus: 'window', grade: mix(0.32, 0.55, k), clock: 'night', gaze: asleep, blinkAt: new Set() }
  }
  // D · the menu bar clock, morning
  if (f < 120) {
    // the bar must read as a full-width band: aim near its middle at a wider zoom so
    // both ends bleed out of frame instead of dangling truncated mid-air.
    return { ...base, cam: mixCam(cam(1785, 15, 3.15), cam(1791, 15, 3.35), (f - 100) / 20), focus: 'bar', grade: 1, clock: 'morning', gaze: asleep, blinkAt: new Set() }
  }
  // E · she wakes, stretches, turns to the window
  const look = smoother((f - 142) / 16)
  return {
    ...base,
    cam: mixCam(cam(face.x, face.y + 20, 1.9, 4, -12), cam(face.x - 20, face.y + 10, 2.05, 4, -15), (f - 120) / 40),
    focus: 'pet',
    grade: 1,
    clock: 'morning',
    gaze: f < 122 ? asleep : [mix(-0.2, -0.7, look), mix(0.02, 0.12, look)],
    blinkAt: new Set([154]),
  }
}

function chatTimeline(f: number): Frame {
  const a = cam(WIN.x + WIN.w * 0.4, WIN.y + WIN.h * 0.44, 1.08, 3, -8)
  const b = cam(WIN.x + WIN.w * 0.44, WIN.y + WIN.h * 0.52, 1.22, 3, -12)
  const rack = f < 34 ? 0 : f < 46 ? smoother((f - 34) / 12) : f < 80 ? 1 : f < 90 ? 1 - smoother((f - 80) / 10) : 0
  const look = smoother((f - 26) / 14)
  return {
    cam: mixCam(a, b, f / 150),
    focus: 'window',
    rack,
    black: 0,
    curtain: 0,
    gaze: [mix(-0.3, -0.75, look), mix(0.05, 0.12, look)],
    blinkAt: new Set([60]),
    cues: new Map([[86, ['hop']]]),
    pet: PET_FRONT,
    grade: 1,
    clock: 'morning',
    stage:
      f < 18 ? { name: 'start', expect: '' }
      : f < 26 ? { name: 'ask', expect: '' }
      : f < 80 ? { name: 'think', expect: '' }
      : { name: 'reply', expect: '' },
  }
}

type Extra = { check: Pt | null; visa: Pt | null }
const CANVAS = { w: PET_BASE.w * PET_SUPER, h: PET_BASE.h * PET_SUPER }

/** Piecewise-eased position along `[frame, point]` stops. */
function along(f: number, stops: Array<[number, Pt]>): Pt {
  if (f <= stops[0][0]) return stops[0][1]
  for (let i = 1; i < stops.length; i++) {
    const [f0, p0] = stops[i - 1]
    const [f1, p1] = stops[i]
    if (f <= f1) {
      const k = aim(f1 === f0 ? 1 : (f - f0) / (f1 - f0))
      const dx = p1.x - p0.x
      const dy = p1.y - p0.y
      const len = Math.hypot(dx, dy) || 1
      // a hand travels in an arc: bend the path sideways in proportion to the distance
      const bend = len * 0.14 * Math.sin(Math.PI * k)
      return { x: mix(p0.x, p1.x, k) - (dy / len) * bend, y: mix(p0.y, p1.y, k) + (dx / len) * bend }
    }
  }
  return stops[stops.length - 1][1]
}

function deliverTimeline(f: number, row: Pt | null, _editor: Pt | null, extra: Extra): Frame {
  const r = row ?? { x: WIN.x + WIN.w * 0.5, y: WIN.y + 220 }
  const wide = cam(WIN.x + WIN.w * 0.58, WIN.y + WIN.h * 0.52, 1.15, 4, -14)
  const camAt = mixCam(wide, cam(r.x - 30, r.y - 42, 2.15, 2, -5), (f - 30) / 76)
  const c = extra.check ?? { x: 300, y: 220 }
  const at = along(f, [
    [76, { x: c.x + 320, y: c.y + 210 }],
    [106, c],
    [118, c],
    [140, { x: c.x + 140, y: c.y + 100 }],
  ])
  return {
    cam: camAt,
    focus: 'window',
    sharp: f < 100,
    black: 0,
    curtain: 0,
    gaze: [-0.7, 0.12],
    blinkAt: new Set([70]),
    cues: new Map([[30, ['hop']]]),
    pet: PET_FRONT,
    grade: 1,
    clock: 'morning',
    whisper: f >= 36 && f < 108 ? 'whisperDone' : undefined,
    cursor: f >= 76 ? { space: 'window', x: at.x, y: at.y, pressed: f >= 108 && f < 114 } : undefined,
    act: { at: 110, name: 'check' },
  }
}

function limitTimeline(f: number, _row: Pt | null, _editor: Pt | null, extra: Extra): Frame {
  const face = faceOf(PET_FRONT)
  const v = extra.visa ?? { x: WIN.x + 420, y: WIN.y + 280 }
  const mid = { x: (v.x + face.x) / 2, y: (v.y + face.y) / 2 + 20 }
  return {
    cam: mixCam(cam(mid.x - 34, mid.y + 26, 0.94, 5, -18), cam(mid.x - 20, mid.y + 32, 1.0, 5, -15), f / 120),
    focus: 'window',
    sharp: true,
    black: 0,
    curtain: 0,
    gaze: [-0.7, 0.1],
    blinkAt: new Set([96]),
    cues: new Map(),
    pet: PET_FRONT,
    grade: 1,
    clock: 'morning',
    stage: { name: 'done', expect: '' },
    point: { at: 16, target: v, ms: 3200 },
    whisper: f >= 30 && f < 112 ? 'whisperVisa' : undefined,
  }
}

function outroTimeline(f: number): Frame {
  const face = faceOf(PET_FRONT)
  const near = cam(face.x - 6, face.y + 26, 2.05, 4, -12)
  // aim left of center: in the wide shot she stood astride the window's right edge,
  // split by the light/dark seam. Shifting the frame rightward of her puts her fully
  // on the calm dark desk with her own shadow reading clean.
  const whole = cam(WORLD.w / 2 - 90, WORLD.h / 2 + 6, 1.08, 2, -4)
  const head = { x: CANVAS.w * 0.5, y: CANVAS.h * 0.2 }
  const touch = f >= 12 && f < 62 ? { x: CANVAS.w * (0.5 + 0.09 * Math.sin((2 * Math.PI * (f - 12)) / 14)), y: head.y } : undefined
  const hand = touch ?? along(f, [
    [0, { x: CANVAS.w * 0.95, y: CANVAS.h * 0.62 }],
    [12, head],
    [62, head],
    [84, { x: CANVAS.w * 1.15, y: CANVAS.h * 0.5 }],
  ])
  return {
    cam: mixCam(near, whole, (f - 56) / 76),
    focus: 'pet',
    sharp: f >= 72,
    black: 0,
    curtain: smoother((f - 108) / 20),
    card: smoother((f - 116) / 22),
    dimWindow: 0.1 * smoother((f - 70) / 30),
    gaze: [0.05, 0.08],
    blinkAt: new Set([100]),
    cues: new Map([[78, ['wave']]]),
    pet: PET_FRONT,
    grade: 1,
    clock: 'morning',
    stage: { name: 'done', expect: '' },
    touch,
    cursor: f < 12 ? { space: 'pet', x: hand.x, y: hand.y, pressed: false } : undefined,
    whisper: f >= 30 && f < 80 ? 'whisperPat' : undefined,
  }
}

const TIMELINES: Record<string, (f: number, row: Pt | null, editor: Pt | null, extra: Extra) => Frame> = {
  open: (f) => openTimeline(f),
  handoff: (f, row) => handoffTimeline(f, row),
  night: nightTimeline,
  chat: (f) => chatTimeline(f),
  deliver: deliverTimeline,
  limit: limitTimeline,
  outro: (f) => outroTimeline(f),
}

/** Still shots; `target` is the world-space centre of the row a close-up frames. */
function shotFrame(shot: string, target: Pt | null): Frame {
  const still = { black: 0, curtain: 0, grade: 1, clock: 'morning' as const, blinkAt: new Set<number>(), cues: new Map<number, string[]>() }
  if (shot === 'close') {
    const t = target ?? { x: WIN.x + WIN.w / 2, y: WIN.y + WIN.h / 2 }
    return { ...still, cam: cam(t.x + 90, t.y + 20, 2.8), focus: 'window', gaze: [-0.5, 0.1], pet: PET_DESK }
  }
  if (shot === 'side') {
    return { ...still, cam: cam(WIN.x + WIN.w * 0.56, WIN.y + WIN.h * 0.52, 1.12, 6, -22), focus: 'window', gaze: [-0.7, 0.05], pet: PET_FRONT }
  }
  // near: the window fills 90% of the frame height
  return { ...still, cam: cam(WIN.x + WIN.w / 2, WIN.y + WIN.h / 2, (WORLD.h * 0.9) / WIN.h), focus: 'window', gaze: [-0.5, 0.1], pet: PET_DESK }
}

function seeded(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function settle(docs: Document[]) {
  for (const d of docs) {
    await Promise.all(Array.from(d.images).map((img) => (img.complete ? null : img.decode().catch(() => null))))
  }
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null))))
}

type GatewayWindow = Window & { __promoGateway?: { log: string[]; applyStage?: (name: string) => void } }

/** Wait until the framed app has mounted and its fake-gateway traffic has gone quiet. */
async function waitForApp(frame: HTMLIFrameElement) {
  for (let i = 0; i < 300 && !frame.contentDocument?.querySelector('main'); i++) await sleep(50)
  const win = frame.contentWindow as GatewayWindow | null
  let last = -1
  for (let i = 0; i < 60; i++) {
    const n = win?.__promoGateway?.log.length ?? 0
    if (n === last) return
    last = n
    await sleep(150)
  }
}

/** Switch the framed app to a primary view through its own ⌘N shortcut. */
async function openView(frame: HTMLIFrameElement, key: string, readySelector: string) {
  const win = frame.contentWindow as (Window & typeof globalThis) | null
  if (!win) return
  win.dispatchEvent(new win.KeyboardEvent('keydown', { key, metaKey: true, bubbles: true }))
  for (let i = 0; i < 200 && !frame.contentDocument?.querySelector(readySelector); i++) await sleep(50)
  await waitForApp(frame)
}

/** Swap the fake gateway's data stage and wait until the app has rendered it. */
async function applyStage(frame: HTMLIFrameElement, name: string, expect: string) {
  ;(frame.contentWindow as GatewayWindow | null)?.__promoGateway?.applyStage?.(name)
  await sleep(30)
  for (let i = 0; expect && i < 200 && !frame.contentDocument?.querySelector(expect); i++) await sleep(20)
  await waitForApp(frame)
}

/** Open a matter row in the editor through the product's own double-click, and wait for the card. */
async function openEditor(frame: HTMLIFrameElement, rowId: string, title: string) {
  const doc = frame.contentDocument
  const win = frame.contentWindow as (Window & typeof globalThis) | null
  if (!doc || !win) return
  doc.querySelector(`[data-list-row-id="${rowId}"]`)?.dispatchEvent(new win.MouseEvent('dblclick', { bubbles: true }))
  for (let i = 0; i < 200; i++) {
    if (Array.from(doc.querySelectorAll('input')).some((el) => el.value === title)) break
    await sleep(20)
  }
  await waitForApp(frame)
}

/** An element showing exactly `text`: an input or textarea by value, else a leaf by text. */
function findText(doc: Document, text: string): Element | null {
  for (const el of Array.from(doc.querySelectorAll('input, textarea'))) {
    if ((el as HTMLInputElement).value === text) return el
  }
  for (const el of Array.from(doc.querySelectorAll('body *'))) {
    if (el.children.length === 0 && el.textContent?.trim() === text) return el
  }
  return null
}

/** Wallpaper layers for a grade between night (0) and morning (1). */
function wallpaper(grade: number) {
  const g = clamp01(grade)
  // One deep-sea family all day: night is a dark ink-blue abyss, morning is a cool
  // north-light mist. Never warm amber — the film's palette is the whale's own blue.
  const night = ((1 - g) * 88).toFixed(1)
  const depth = mix(26, 9, g).toFixed(1)
  return [
    `radial-gradient(1500px 1000px at 76% 18%, color-mix(in srgb, #7fb2f0 ${(g * 40).toFixed(1)}%, transparent), transparent 70%)`,
    `radial-gradient(1200px 900px at 20% 90%, color-mix(in srgb, #a8c4e8 ${(g * 26).toFixed(1)}%, transparent), transparent 72%)`,
    `linear-gradient(color-mix(in srgb, #0c1730 ${night}%, transparent), color-mix(in srgb, #0c1730 ${night}%, transparent))`,
    `linear-gradient(color-mix(in srgb, #16283f ${depth}%, transparent), color-mix(in srgb, #16283f ${depth}%, transparent))`,
    'radial-gradient(1300px 900px at 68% 62%, color-mix(in srgb, var(--accent-primary) 30%, transparent), transparent 72%)',
    'radial-gradient(1000px 800px at 34% 38%, color-mix(in srgb, var(--accent-primary) 16%, transparent), transparent 70%)',
    'linear-gradient(168deg, #eef2f7, #dde5ef)',
  ].join(', ')
}

/** A virtual screen lane for the pet box, so the product's point_at has a geometry to aim with. */
function laneFor(b: Box) {
  return { left: 0, right: WORLD.w, top: 0, bottom: WORLD.h, x: b.x, y: b.y, scale: 1, width: b.w, height: b.h, foot_x: b.w / 2, foot_y: b.h * 0.95 }
}

/** The owner's click on the trip row's checkbox, through the app's own handler. */
async function clickCheck(frame: HTMLIFrameElement) {
  const doc = frame.contentDocument
  const win = frame.contentWindow as (Window & typeof globalThis) | null
  if (!doc || !win) return
  const sel = '[data-list-row-id="mt_trip"] button[aria-label]'
  doc.querySelector(sel)?.dispatchEvent(new win.MouseEvent('click', { bubbles: true }))
  for (let i = 0; i < 100; i++) {
    const b = doc.querySelector(sel)
    if (!b || b.querySelector('svg')) break
    await sleep(20)
  }
  await waitForApp(frame)
}

function Cursor({ x, y, pressed }: { x: number; y: number; pressed: boolean }) {
  return (
    <div
      className="pointer-events-none absolute left-0 top-0 z-50 origin-top-left"
      style={{ transform: `translate(${x}px, ${y}px) scale(${pressed ? 0.86 : 1})` }}
    >
      <svg width="22" height="27" viewBox="0 0 14 17" className="text-[var(--text-primary)] drop-shadow">
        <path d="M1 1 L1 14 L4.5 10.8 L7 16 L9.2 15 L6.8 9.9 L11.5 9.9 Z" fill="white" stroke="currentColor" strokeWidth="1" strokeLinejoin="round" />
      </svg>
    </div>
  )
}

const EDGE_DARK = 'color-mix(in srgb, var(--bg-panel) 62%, black)'
const EDGE_LIGHT = 'color-mix(in srgb, var(--bg-panel) 88%, white)'

/** The four edges that give the window its thickness; they extend backwards from the front face. */
function SlabEdges({ style }: { style?: React.CSSProperties }) {
  const inner = WIN.h - 2 * RADIUS
  const innerW = WIN.w - 2 * RADIUS
  const face = (s: React.CSSProperties, shade: string) => (
    <div className="absolute" style={{ ...s, ...style, background: shade, backfaceVisibility: 'visible' }} />
  )
  return (
    <>
      {/* overlap the front face by 0.75px and each other at the corners: sub-pixel
          rasterization otherwise shows a bright/dark seam where two planes meet */}
      {face({ left: WIN.x - 0.75, top: WIN.y + RADIUS - 0.75, width: SLAB + 0.75, height: inner + 1.5, transformOrigin: '0.75px center', transform: 'rotateY(90deg)' }, `linear-gradient(to right, ${EDGE_LIGHT}, ${EDGE_DARK})`)}
      {face({ left: WIN.x + WIN.w, top: WIN.y + RADIUS - 0.75, width: SLAB + 0.75, height: inner + 1.5, transformOrigin: 'left center', transform: 'rotateY(90deg)' }, `linear-gradient(to right, ${EDGE_LIGHT}, ${EDGE_DARK})`)}
      {face({ left: WIN.x + RADIUS - 0.75, top: WIN.y - 0.75, width: innerW + 1.5, height: SLAB + 0.75, transformOrigin: 'center 0.75px', transform: 'rotateX(-90deg)' }, `linear-gradient(to bottom, ${EDGE_LIGHT}, ${EDGE_DARK})`)}
      {face({ left: WIN.x + RADIUS - 0.75, top: WIN.y + WIN.h, width: innerW + 1.5, height: SLAB + 0.75, transformOrigin: 'center top', transform: 'rotateX(-90deg)' }, `linear-gradient(to bottom, ${EDGE_LIGHT}, ${EDGE_DARK})`)}
    </>
  )
}

const BUBBLE_CLASS = 'rounded-[20px] bg-[var(--accent-primary)] px-4 py-2.5 text-[22px] leading-snug text-white'

const PHONE_DEPTH = 34
const PHONE_R = 72
const METAL_FRONT = 'linear-gradient(135deg, #e6e8ec 0%, #a9adb5 36%, #f3f4f6 52%, #8f949c 100%)'
const METAL_SIDE = 'linear-gradient(to right, #d7dadf 0%, #9ca1a9 48%, #70757d 100%)'
const METAL_CAP = 'linear-gradient(to bottom, #d7dadf 0%, #9ca1a9 48%, #70757d 100%)'
const BUTTON = 'linear-gradient(to right, #eceef1, #b4b8bf)'

/**
 * A generic modern phone (not a replica of any vendor's device or UI), built as a slab:
 * metal rim and four side faces with buttons, a centred pill cutout, glass sheen that
 * travels with the angle. Opacity and blur go on each face: on the 3D parent they would
 * flatten it.
 */
function Phone({
  s,
  message,
  p,
  bubbleRef,
}: {
  s: PhoneState
  message: string
  p: (typeof promoMessages)['zh']
  bubbleRef: React.Ref<HTMLDivElement>
}) {
  const chars = Array.from(message)
  const typed = chars.slice(0, Math.round(s.typed * chars.length)).join('')
  const draft = s.sent ? '' : typed
  const fx: React.CSSProperties = {
    opacity: s.opacity,
    filter: s.blur > 0.05 ? `blur(${s.blur.toFixed(2)}px)` : undefined,
    backfaceVisibility: 'visible',
  }
  const straightH = PHONE.h - 2 * PHONE_R
  const straightW = PHONE.w - 2 * PHONE_R
  /** A button on a side face: `y` is measured from the phone's top, `len` along the side. */
  const button = (y: number, len: number) => (
    <div
      className="absolute rounded-full"
      style={{ left: PHONE_DEPTH * 0.3, top: y - PHONE_R, width: PHONE_DEPTH * 0.4, height: len, background: BUTTON }}
    />
  )
  const sheenX = 50 + s.ry * 2.6
  return (
    <div className="pointer-events-none absolute inset-0" style={{ perspective: 2200 }}>
      <div
        className="absolute rounded-[50%]"
        style={{
          left: PHONE.x + 50,
          top: PHONE.y + PHONE.h + s.drop - 26,
          width: PHONE.w - 100,
          height: 56,
          background: 'black',
          opacity: 0.2 * s.opacity,
          filter: `blur(${(28 + s.blur).toFixed(1)}px)`,
        }}
      />
      <div
        className="absolute"
        style={{
          left: PHONE.x,
          top: PHONE.y + s.drop,
          width: PHONE.w,
          height: PHONE.h,
          transformStyle: 'preserve-3d',
          transform: `rotateX(${s.rx}deg) rotateY(${s.ry}deg)`,
        }}
      >
        {/* back plate: the four straight side strips leave open notches at the rounded corners;
            a full rounded back closes the hull so no see-through gaps show at any angle */}
        <div className="absolute inset-0" style={{ borderRadius: PHONE_R, transform: `translateZ(${-PHONE_DEPTH}px)`, background: METAL_SIDE, ...fx }} />
        {/* side faces extend backwards from the front: left (action + volume), right (power), top, bottom */}
        <div className="absolute" style={{ left: 0, top: PHONE_R, width: PHONE_DEPTH, height: straightH, transformOrigin: 'left center', transform: 'rotateY(90deg)', background: METAL_SIDE, ...fx }}>
          {button(170, 44)}
          {button(248, 76)}
          {button(342, 76)}
        </div>
        <div className="absolute" style={{ left: PHONE.w, top: PHONE_R, width: PHONE_DEPTH, height: straightH, transformOrigin: 'left center', transform: 'rotateY(90deg)', background: METAL_SIDE, ...fx }}>
          {button(270, 118)}
        </div>
        <div className="absolute" style={{ left: PHONE_R, top: 0, width: straightW, height: PHONE_DEPTH, transformOrigin: 'center top', transform: 'rotateX(-90deg)', background: METAL_CAP, ...fx }} />
        <div className="absolute flex items-center justify-center gap-2" style={{ left: PHONE_R, top: PHONE.h, width: straightW, height: PHONE_DEPTH, transformOrigin: 'center top', transform: 'rotateX(-90deg)', background: METAL_CAP, ...fx }}>
          {[0, 1, 2, 3, 4].map((i) => <span key={`l${i}`} className="h-1.5 w-1.5 rounded-full" style={{ background: '#3b3e43' }} />)}
          <span className="mx-3 rounded-full" style={{ width: 46, height: 12, background: '#2a2c30' }} />
          {[0, 1, 2, 3, 4].map((i) => <span key={`r${i}`} className="h-1.5 w-1.5 rounded-full" style={{ background: '#3b3e43' }} />)}
        </div>

        {/* front: metal rim, black bezel, screen */}
        <div className="absolute inset-0" style={{ borderRadius: PHONE_R, background: METAL_FRONT, padding: 5, ...fx }}>
          <div className="h-full w-full" style={{ borderRadius: PHONE_R - 5, background: '#08080a', padding: 9 }}>
            <div className="relative flex h-full w-full flex-col overflow-hidden bg-[var(--bg-canvas)]" style={{ borderRadius: PHONE_R - 14 }}>
              <div className="absolute left-1/2 z-10 -translate-x-1/2" style={{ top: 14, width: 118, height: 34, borderRadius: 17, background: '#050506' }} />
              <div className="flex shrink-0 items-center justify-between px-8" style={{ height: 62 }}>
                <span className="text-[16px] font-semibold tabular-nums text-[var(--text-primary)]">{p.phoneTime}</span>
                <span className="flex items-end gap-1.5">
                  {[6, 9, 12, 15].map((h) => <span key={h} className="w-1 rounded-[1px] bg-[var(--text-primary)]" style={{ height: h }} />)}
                  <span className="ml-1.5 flex items-center">
                    <span className="flex h-3.5 w-7 items-center rounded-[4px] border border-[var(--text-primary)] p-0.5">
                      <span className="h-full w-4/5 rounded-[2px] bg-[var(--text-primary)]" />
                    </span>
                  </span>
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-3 border-b border-[var(--border-hairline)] px-5 pb-3">
                <img src={whaleAvatarUrl} alt="" className="h-9 w-9 rounded-full object-cover" />
                <span className="text-[17px] font-semibold text-[var(--text-primary)]">{p.personaName}</span>
                <span className="rounded-full bg-[var(--bg-pill)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-primary)]">{p.phoneChannel}</span>
              </div>
              <div className="flex flex-1 flex-col justify-end p-5">
                {s.sent && (
                  <div
                    ref={bubbleRef}
                    className={`ml-auto max-w-[80%] ${BUBBLE_CLASS}`}
                    style={{ visibility: s.hideBubble ? 'hidden' : 'visible' }}
                  >
                    {message}
                  </div>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-3 px-4 pb-8 pt-2">
                <div className="flex h-11 flex-1 items-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-4 text-[16px]">
                  {draft ? (
                    <span className="truncate text-[var(--text-primary)]">{draft}</span>
                  ) : (
                    <span className="text-[var(--text-muted)]">{p.phonePlaceholder}</span>
                  )}
                  {s.caret && <span className="ml-0.5 h-5 w-0.5 bg-[var(--accent-primary)]" />}
                </div>
                <div className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--accent-primary)] text-white">
                  <PaperPlaneRight className="h-5 w-5" weight="fill" />
                </div>
              </div>
              <div className="absolute bottom-2 left-1/2 h-1 w-32 -translate-x-1/2 rounded-full bg-[var(--text-primary)]" />
              {/* light on the glass, travelling with the angle */}
              <div
                className="pointer-events-none absolute inset-0"
                style={{
                  background: `linear-gradient(115deg, transparent ${sheenX - 20}%, color-mix(in srgb, white 22%, transparent) ${sheenX}%, transparent ${sheenX + 20}%)`,
                }}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export function PromoDesk({
  seg,
  shot,
  locale,
  theme,
}: {
  seg: string
  shot: string | null
  locale: UiLocale
  theme: 'dark' | 'light'
}) {
  const still = shot && SHOTS.has(shot) ? shot : null
  const spec: Segment = still
    ? { frames: 1, now: '2026-12-17T15:30:00', clock: 'morning', view: '3', fixture: 'trip' }
    : DESK_SEGMENTS[seg] ?? DESK_SEGMENTS.open
  const p = promoMessages[locale]
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null)
  const frameRef = React.useRef<HTMLIFrameElement | null>(null)
  const bubbleRef = React.useRef<HTMLDivElement | null>(null)
  const bubbleRect = React.useRef<DOMRect | null>(null)
  const [frame, setFrame] = React.useState(0)
  const [target, setTarget] = React.useState<Pt | null>(null)
  const [editorAt, setEditorAt] = React.useState<Pt | null>(null)
  const [extra, setExtra] = React.useState<Extra>({ check: null, visa: null })
  const appSrc = React.useMemo(() => {
    const q = new URLSearchParams({ surface: 'promo', scene: 'app', lang: locale, theme, now: spec.now })
    if (spec.fixture) q.set('fixture', spec.fixture)
    return `/?${q}`
  }, [locale, theme, spec.now, spec.fixture])
  const timelineAt = React.useCallback(
    (n: number) => (still ? shotFrame(still, target) : (TIMELINES[seg] ?? TIMELINES.open)(n, target, editorAt, extra)),
    [still, target, editorAt, extra, seg],
  )
  const timelineRef = React.useRef(timelineAt)
  timelineRef.current = timelineAt

  React.useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark')
    const canvas = canvasRef.current
    const appFrame = frameRef.current
    if (!canvas || !appFrame) return
    Math.random = seeded(7)
    const pet = new Pet()
    let draw: PetDrawFn | null = null
    let current = -1
    let appliedStage: string | null = null
    const copy = promoMessages[locale]

    const step = (n: number) => {
      const now = 1 + n / FPS
      const t = timelineRef.current(n)
      const rest = pet.rest as typeof pet.rest & { x: number; y: number; wakeUp(now: number, x?: number): void }
      if (t.rest?.sleepAt === n) {
        // Long idle: the product's own drowsiness takes over. Pin the gaze it compares against so it stays asleep.
        rest.lastActive = now - 400
        rest.x = t.gaze[0]
        rest.y = t.gaze[1]
      }
      if (t.rest?.wakeAt === n) rest.wakeUp(now, t.gaze[0])
      if (t.point?.at === n) {
        pet.lane = laneFor(t.pet)
        pet.request('point_at', now, undefined, { x: t.point.target.x, y: t.point.target.y, duration_ms: t.point.ms })
      }
      if (t.blinkAt.has(n)) pet.nextBlink = now + 0.1
      for (const action of t.cues.get(n) ?? []) pet.request(action, now)
      poseAt(n)
    }

    /** Advance the pet to the continuous time of frame n (fractions included) and draw.
     *  Discrete cues fire only inside step(); continuous motion (idle, hop arcs, touch
     *  strokes) is pure in the clock, so fractional poses are exact inbetweens. */
    const poseAt = (n: number) => {
      const now = 1 + n / FPS
      const t = timelineRef.current(n)
      const pose = pet.tick(Math.max(now, pet.since), t.gaze[0], t.gaze[1])
      draw!(pose, { x: -1000, y: -1000 }, true)
      // A hand on her crown goes through the product's own touch path, as a real stroke would.
      if (t.touch) pet.pointer(t.touch.x, t.touch.y, true, now, canvas.clientWidth, canvas.clientHeight, 'crown')
    }

    // The open editor card: frame the title through the last checklist step.
    const measureEditor = () => {
      const doc = appFrame.contentDocument
      if (!doc) return
      const a = findText(doc, copy.tripTitle)
      if (!a) return
      const b = findText(doc, copy.stepDaily) ?? a
      const ra = a.getBoundingClientRect()
      const rb = b.getBoundingClientRect()
      const x = (Math.min(ra.left, rb.left) + Math.max(ra.right, rb.right)) / 2
      const y = (Math.min(ra.top, rb.top) + Math.max(ra.bottom, rb.bottom)) / 2
      flushSync(() => setEditorAt({ x: WIN.x + x, y: WIN.y + y }))
    }

    // Close-ups and push-ins frame a real row: measure it inside the app (window-local) and lift to world space.
    const measureTrip = () => {
      const doc = appFrame.contentDocument
      if (!doc) return
      const mid = (el: Element | null | undefined): Pt | null => {
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      }
      const row = mid(doc.querySelector('[data-list-row-id="mt_trip"]'))
      const check = mid(doc.querySelector('[data-list-row-id="mt_trip"] button[aria-label]'))
      const visa = mid(findText(doc, copy.visaTitle))
      flushSync(() => {
        if (row) setTarget({ x: WIN.x + row.x, y: WIN.y + row.y })
        setExtra({ check, visa: visa ? { x: WIN.x + visa.x, y: WIN.y + visa.y } : null })
      })
    }

    let resolveReady: () => void = () => {}
    const api = {
      ready: new Promise<void>((r) => (resolveReady = r)),
      renderer: '',
      frames: spec.frames,
      /** The camera as rendered at frame n (planned move plus handheld drift), for checking motion profiles. */
      camera: (n: number) => handheld(timelineRef.current(n).cam, n, HAND),
      async frame(n: number) {
        if (!draw) throw new Error('promo desk not ready')
        // Fractional frames render true inbetweens: discrete pet cues and app stages advance
        // on integer frames only, but continuous motion (camera, pet idle/hop/stroke, cursors)
        // is re-evaluated at the exact sub-frame time — the temporal supersampling therefore
        // blurs everything that moves, not just the camera.
        if (n < current) throw new Error(`frames must be requested in order (at ${current}, asked ${n})`)
        const stepTo = Math.max(0, Math.floor(n))
        while (current < stepTo) {
          step(++current)
          const act = timelineRef.current(current).act
          if (act && act.at === current && act.name === 'check') await clickCheck(appFrame)
        }
        // Pet poses are drawn at integer frames only. Fractional sub-frames must NOT tick
        // the engine again: the pose followers integrate per-tick, so six sub-frame ticks
        // per frame converged the body turn six times too fast (she faced away in the outro).
        // Continuous-time purity is impossible without a pose-evaluable engine, so the pet
        // is motion-blurred only through camera-space movement — consistent with the DOM.
        const want = timelineRef.current(n).stage
        if (want && want.name !== appliedStage) {
          appliedStage = want.name
          await applyStage(appFrame, want.name, want.expect)
          if (want.reopen) {
            await openEditor(appFrame, want.reopen, copy.tripTitle)
            measureEditor()
          }
          measureTrip()
        }
        flushSync(() => setFrame(n))
        await settle([document, appFrame.contentDocument].filter(Boolean) as Document[])
        return ''
      },
    }
    Object.assign(window, { __promo: api, __promoPet: pet })

    let disposed = false
    void (async () => {
      // Headless renders go through ANGLE Metal, where MSAA rasterisation of
      // the face's custom gl_FragDepth extrapolation is nondeterministic —
      // the same pose flip-flops between lit skin and black triangles across
      // identical runs. MSAA only smooths the silhouette, which the 4× DPR
      // supersampling covers anyway, so the offline pipeline drops it.
      const created = await createWhale(canvas, { antialias: false })
      if (disposed) return created.dispose()
      draw = created
      const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
      const info = gl?.getExtension('WEBGL_debug_renderer_info')
      api.renderer = info && gl ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : 'unknown'
      await waitForApp(appFrame)
      if (spec.view) await openView(appFrame, spec.view, '[data-list-row-id]')
      measureTrip()
      await document.fonts.ready
      await appFrame.contentDocument?.fonts.ready
      // Zero-cost texture health probe for the offline renderer. The face texture
      // decode races at page load: a faulty load renders the skin palette black for
      // the load's whole lifetime. Rather than probing mid-timeline captures, draw one
      // pose onto the real canvas before frame zero and read the pixels straight back
      // out of the GL context — no frame state is consumed because stepping has not
      // begun, and the first real step redraws over it. A healthy probe shows thousands
      // of skin-colored pixels; the fault shows zero.
      {
        const probePose = pet.tick(1, 0, 0)
        created(probePose, { x: -1000, y: -1000 }, true)
        const glc = (canvas.getContext('webgl2') ?? canvas.getContext('webgl')) as WebGL2RenderingContext | WebGLRenderingContext | null
        let skin = 0
        if (glc) {
          const w = glc.drawingBufferWidth
          const h = glc.drawingBufferHeight
          const buf = new Uint8Array(w * h * 4)
          glc.readPixels(0, 0, w, h, glc.RGBA, glc.UNSIGNED_BYTE, buf)
          for (let i = 0; i < buf.length; i += 4) {
            const r = buf[i]
            const g = buf[i + 1]
            const b = buf[i + 2]
            if (r > 150 && g > 90 && g < 200 && b < r - 30) skin++
          }
        }
        ;(window as unknown as { __promoSkin: number }).__promoSkin = skin
      }
      resolveReady()
    })()
    return () => {
      disposed = true
      draw?.dispose()
    }
  }, [spec.frames, spec.view, theme, locale])

  // The flying bubble starts where the phone's bubble was last seen (measured after each frame).
  React.useLayoutEffect(() => {
    const el = bubbleRef.current
    if (el && el.style.visibility !== 'hidden') bubbleRect.current = el.getBoundingClientRect()
  }, [frame])

  const t = timelineAt(frame)
  // Text legibility mandate: UI must never smear. The camera pose driving the world
  // transform quantizes to the integer frame, so every DOM interface element renders
  // identically in all sub-frame captures of one output frame — the temporal
  // supersampler then composites them without any blur. Camera moves still read as
  // motion because consecutive output frames differ; the pet alone carries true
  // motion blur through her fractional lane evaluation below.
  const qframe = Math.max(0, Math.round(frame))
  const c = handheld(timelineAt(qframe).cam, qframe, HAND)
  const worldTransform =
    `translate(${WORLD.w / 2}px, ${WORLD.h / 2}px) scale(${c.z}) rotateX(${c.rx}deg) rotateY(${c.ry}deg) translate(${-c.cx}px, ${-c.cy}px)`
  // Depth of field per layer: the focused subject stays sharp, the rest softens with zoom and angle.
  const depth = clamp01((c.z - 1) / 8) * 28 + Math.abs(c.ry) * 0.3
  const blurPx = (layer: Focus | 'back') => {
    if (t.sharp && (layer === 'window' || layer === 'pet')) return 0
    if (t.rack !== undefined && (layer === 'window' || layer === 'pet')) return 5.5 * (layer === 'window' ? t.rack : 1 - t.rack)
    if (layer === t.focus) return 0
    if (layer === 'back' || layer === 'bar') return depth + (t.focus === 'window' ? 6 : 0) + 4
    // she stands in front of the window: when the window is the focus plane her defocus
    // is the shallow foreground kind, not the deep background kind — cap it well under
    // the window's own blur so the two never read as mismatched focus distances.
    if (layer === 'pet' && t.focus === 'window') return Math.min(depth, 5.5)
    return depth
  }
  const blur = (layer: Focus | 'back') => {
    const amount = blurPx(layer)
    return amount > 0.05 ? { filter: `blur(${amount.toFixed(2)}px)` } : undefined
  }
  // A plane pushed back by WALL_Z looks smaller; scale it up so it still fills the frame.
  const wallScale = (PERSPECTIVE - WALL_Z) / PERSPECTIVE
  const fly = t.phone && t.phone.hideBubble && t.phone.fly < 1 ? bubbleRect.current : null

  return (
    <div className="relative h-[1080px] w-[1920px] overflow-hidden bg-[var(--bg-canvas)]" style={{ perspective: PERSPECTIVE }}>
      <style data-promo-hide-placeholder>{`input::placeholder{color:transparent!important}`}</style>
      <div
        className="absolute left-0 top-0 h-[1080px] w-[1920px] origin-top-left"
        style={{ transform: worldTransform, transformStyle: 'preserve-3d' }}
      >
        {/* far wallpaper plane */}
        <div
          className="absolute -inset-[1400px]"
          style={{
            ...blur('back'),
            transform: `translateZ(${WALL_Z}px) scale(${wallScale})`,
            background: wallpaper(t.grade),
          }}
        />

        {/* the window's shadow, cast backwards onto the space behind it */}
        <div
          className="absolute rounded-[40px]"
          style={{
            left: WIN.x + 40,
            top: WIN.y + 70,
            width: WIN.w,
            height: WIN.h,
            background: 'black',
            opacity: 0.35,
            transform: `translateZ(${SHADOW_Z}px)`,
            filter: `blur(${(60 + blurPx('back')).toFixed(1)}px)`,
          }}
        />

        {/* wider than the world so close-ups on it always bleed both frame edges —
            a 1920 bar at zoom 3+ ends visibly mid-frame otherwise */}
        <div
          className="absolute left-0 top-0 flex h-[30px] w-[2560px] items-center justify-between bg-[var(--bg-panel)]/70 px-5 text-[13px] text-[var(--text-primary)]"
          style={blur('bar')}
        >
          <div className="flex items-center gap-5">
            <span className="font-semibold">{p.menuApp}</span>
            <span>{p.menuFile}</span>
            <span>{p.menuEdit}</span>
            <span>{p.menuView}</span>
            <span>{p.menuWindow}</span>
            <span>{p.menuHelp}</span>
          </div>
          <span className="tabular-nums" style={{ marginRight: 640 }}>{t.clock === 'morning' ? p.clockMorning : p.clockNight}</span>
        </div>

        <SlabEdges style={blur('window')} />

        <div
          className="absolute overflow-hidden rounded-[12px] shadow-[var(--shadow-surface)] ring-1 ring-[var(--border-hairline)]"
          style={{ left: WIN.x, top: WIN.y, width: WIN.w, height: WIN.h, ...blur('window') }}
        >
          <iframe ref={frameRef} src={appSrc} title="app" className="block h-full w-full border-0" />
          {t.cursor?.space === 'window' && <Cursor x={t.cursor.x} y={t.cursor.y} pressed={t.cursor.pressed} />}
          <div className="pointer-events-none absolute left-[16px] top-[16px] flex gap-2">
            <span className="h-3 w-3 rounded-full bg-[var(--status-danger)]" />
            <span className="h-3 w-3 rounded-full bg-[var(--status-warning)]" />
            <span className="h-3 w-3 rounded-full bg-[var(--status-success)]" />
          </div>
          {(t.dimWindow ?? 0) > 0.001 && (
            <div className="pointer-events-none absolute inset-0 bg-black" style={{ opacity: t.dimWindow }} />
          )}
          {/* glass tonal response: without it the lit screen reads as a featureless
              white slab in every wide shot. a soft top light and edge falloff. */}
          <div
            className="pointer-events-none absolute inset-0"
            style={{
              background: [
                'linear-gradient(174deg, rgba(255,255,255,0.10), transparent 26%)',
                'linear-gradient(4deg, rgba(15,23,42,0.09), transparent 30%)',
                'linear-gradient(92deg, rgba(15,23,42,0.06), transparent 18%, transparent 82%, rgba(15,23,42,0.06))',
              ].join(', '),
            }}
          />
          {/* glass sheen removed: at any width or strength the defocused band reads as a
              floating lamp fixture against the night wall — the turn shading on the slab
              edges already sells the glass. */}
        </div>

        {/* the pet, standing in front of the window, with a soft contact shadow */}
        <div
          className="absolute"
          style={{ left: t.pet.x, top: t.pet.y, width: t.pet.w, height: t.pet.h, transform: `translateZ(${t.pet.z}px)`, transformStyle: 'preserve-3d' }}
        >
          <div
            className="absolute rounded-[50%]"
            style={{
              left: t.pet.w * 0.18,
              top: t.pet.h * 0.9,
              width: t.pet.w * 0.64,
              height: t.pet.h * 0.08,
              background: 'black',
              opacity: 0.3,
              filter: `blur(${(6 + blurPx('pet')).toFixed(1)}px)`,
            }}
          />
          <canvas
            ref={canvasRef}
            className="relative block origin-top-left"
            style={{
              width: PET_BASE.w * PET_SUPER,
              height: PET_BASE.h * PET_SUPER,
              transform: `scale(${t.pet.w / (PET_BASE.w * PET_SUPER)})`,
              ...blur('pet'),
            }}
          />
          {t.cursor?.space === 'pet' && (
            <Cursor x={t.cursor.x * (t.pet.w / CANVAS.w)} y={t.cursor.y * (t.pet.w / CANVAS.w)} pressed={t.cursor.pressed} />
          )}
        </div>
      </div>

      {/* the menu-bar close-up renders as a screen-space overlay: the world-space bar is
          an iframe-free DOM element already, but inside the world transform it rasterizes
          once and magnifies soft. Re-composed at screen level it is native vector sharp,
          which is the entire point of the clock beat. */}
      {t.focus === 'bar' && timelineAt(frame).focus === 'bar' && c.z > 2.5 && (
        <div className="pointer-events-none absolute inset-0 z-30 flex flex-col" style={{ background: 'linear-gradient(180deg, #e8edf5, #dbe3ef)' }}>
          <div className="flex h-[86px] items-center justify-between bg-[var(--bg-panel)] px-16 text-[34px] text-[var(--text-primary)] shadow-[0_1px_0_rgba(15,23,42,0.08),0_10px_40px_rgba(15,23,42,0.10)]">
            <div className="flex items-center gap-14">
              <span className="font-semibold">{p.menuApp}</span>
              <span>{p.menuFile}</span>
              <span>{p.menuEdit}</span>
              <span>{p.menuView}</span>
              <span>{p.menuWindow}</span>
              <span>{p.menuHelp}</span>
            </div>
            <span className="tabular-nums font-medium">{t.clock === 'morning' ? p.clockMorning : p.clockNight}</span>
          </div>
        </div>
      )}

      {/* curtain over the desk only; screen-space props sit above it */}
      {t.curtain > 0.001 && (
        <div
          className="pointer-events-none absolute inset-0"
          style={{
            opacity: t.curtain,
            // not the flat canvas white: a cool deep-sea wash with a soft top light,
            // so the phone floats in designed negative space instead of a blown void.
            background: [
              'radial-gradient(1200px 800px at 50% 12%, color-mix(in srgb, #c8d6ea 62%, transparent), transparent 74%)',
              'linear-gradient(172deg, #dde6f2, #c2cfe2)',
            ].join(', '),
          }}
        />
      )}

      {t.phone && <Phone s={t.phone} message={p.feishuOwner} p={p} bubbleRef={bubbleRef} />}

      {fly && t.phone && (
        <div
          className={`pointer-events-none absolute ${BUBBLE_CLASS}`}
          style={{
            left: fly.left,
            top: fly.top,
            width: fly.width,
            transformOrigin: 'center',
            transform: (() => {
              const k = flyEase(t.phone.fly)
              const dx = mix(0, FLY_TO.x - (fly.left + fly.width / 2), k)
              const dy = mix(0, FLY_TO.y - (fly.top + fly.height / 2), k) - 70 * Math.sin(Math.PI * t.phone.fly)
              return `translate(${dx}px, ${dy}px) scale(${mix(1, 0.45, k)})`
            })(),
            // it flies toward the window but must never be seen overlapping it: a flat
            // screen-space bubble crossing a perspective plane breaks the 3D read.
            opacity: 1 - smoother((t.phone.fly - 0.3) / 0.26),
          }}
        >
          {p.feishuOwner}
        </div>
      )}

      {/* her bubble rides no camera: projected once per frame into screen space it stays
          optically sharp through every move, while still tracking her head. */}
      {t.whisper && t.curtain < 0.02 && (() => {
        // Motion-blur exemption: the temporal supersampler averages every sub-frame capture,
        // so a continuously tracked anchor smears the glyphs exactly like world-space did.
        // Quantizing the evaluation to the integer frame freezes the bubble inside each
        // output frame's shutter — pixel-sharp type — while still following her frame to frame.
        const anchor = projectToScreen(c, t.pet.x + t.pet.w * 0.45, t.pet.y, t.pet.z)
        return (
          <div
            className="liquid-glass-menu pointer-events-none absolute z-20 whitespace-nowrap rounded-[14px] px-3 py-1.5 text-[15px] text-[var(--text-primary)] ring-1 ring-black/10 shadow-[0_2px_10px_rgba(15,23,42,0.18)]"
            style={{ left: anchor.x, top: anchor.y - 92, transform: 'translateX(-50%)' }}
          >
            {p[t.whisper]}
            {/* pointer tail: reads as speech toward her crown, and clears the antenna arc */}
            <div
              className="absolute left-1/2 top-full h-3 w-3 -translate-x-1/2 -translate-y-1.5 rotate-45 rounded-[2px] ring-1 ring-black/10"
              style={{ background: 'inherit' }}
            />
          </div>
        )
      })()}

      {(t.card ?? 0) > 0.001 && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-8" style={{ opacity: t.card }}>
          {/* the artwork is a tight transparent cutout of her head — no white tile */}
          <img src={whaleLogoUrl} alt="" className="h-44 w-auto" />
          {/* Mixed-script baselines only align optically: Latin cap-height sits above the
              CJK em-box top, so the Chinese half drops by the script-metric difference. */}
          <div className="flex items-end gap-5 text-[92px] font-semibold leading-none tracking-tight text-[var(--text-primary)]">
            <span>{p.brandName}</span>
            <span className="pb-[6px] text-[56px] font-medium text-[var(--text-secondary)]">{p.brandNameZh}</span>
          </div>
          <div className="text-[34px] text-[var(--text-secondary)]">{p.tagline}</div>
          {/* muted on this near-white canvas fails contrast; primary ink clears 4.5:1. */}
          <div className="absolute bottom-12 right-16 text-[16px] text-[var(--text-primary)] opacity-70">{p.credit}</div>
        </div>
      )}
      <div className="pointer-events-none absolute inset-0" style={{ background: 'black', opacity: t.black }} />
    </div>
  )
}
