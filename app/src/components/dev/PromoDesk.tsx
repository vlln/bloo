import * as React from 'react'
import { flushSync } from 'react-dom'
import { PaperPlaneRight } from '@phosphor-icons/react'
import whaleAvatarUrl from '@/assets/whale-avatar.png'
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
const PHONE = { x: 740, y: 90, w: 440, h: 900 }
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
/** Zoom interpolates in log space; the framed point stays stable across the zoom change. */
const mixCam = (a: Cam, b: Cam, t: number): Cam => {
  const k = smoother(t)
  const z = Math.exp(mix(Math.log(a.z), Math.log(b.z), k))
  const w = a.z === b.z ? k : (1 / a.z - 1 / z) / (1 / a.z - 1 / b.z)
  return { cx: mix(a.cx, b.cx, w), cy: mix(a.cy, b.cy, w), z, rx: mix(a.rx, b.rx, k), ry: mix(a.ry, b.ry, k) }
}
const cam = (cx: number, cy: number, z: number, rx = 0, ry = 0): Cam => ({ cx, cy, z, rx, ry })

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
  /** Wallpaper grade: 0 = night (cool, deep), 1 = morning (warm). The app itself stays light. */
  grade: number
  clock: 'night' | 'morning'
  /** Product sleep / wake: fall asleep at `sleepAt`, wake (and stretch) at `wakeAt`. */
  rest?: { sleepAt?: number; wakeAt?: number }
}

function openTimeline(f: number): Frame {
  const face = faceOf(PET_DESK)
  const close = cam(face.x, face.y, 10)
  const nearer = cam(face.x, face.y, 10.6)
  // Medium shot: her and the window's lower-right corner, turned enough to show the slab.
  const medium = cam(1450, 800, 2.3, 4, -12)
  const drift = cam(1440, 796, 2.25, 4, -15)
  const look = smoother((f - 92) / 36)
  const camAt = f < 60 ? mixCam(close, nearer, f / 60) : f < 150 ? mixCam(nearer, medium, (f - 60) / 90) : mixCam(medium, drift, (f - 150) / 60)
  return {
    cam: camAt,
    focus: 'pet',
    black: 1 - smoother(f / 24),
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
  const sideA = cam(WIN.x + WIN.w * 0.5, WIN.y + WIN.h * 0.46, 1.06, 7, -26)
  const sideB = cam(WIN.x + WIN.w * 0.5, WIN.y + WIN.h * 0.44, 1.12, 6, -20)
  const goal = target ?? { x: WIN.x + WIN.w * 0.5, y: WIN.y + 200 }
  const end = cam(goal.x + 40, goal.y + 110, 1.6, 2, -6)
  const camAt = f < 150 ? mixCam(sideA, sideB, (f - 100) / 50) : mixCam(sideB, end, (f - 150) / 88)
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
    return { ...base, cam: mixCam(cam(face.x, face.y + 10, 2.1, 4, -14), cam(face.x - 8, face.y + 8, 2.22, 4, -16), f / 40), focus: 'pet', grade: 0, clock: 'night', gaze: asleep, blinkAt: new Set() }
  }
  // B · the matter card, 1 of 3
  if (f < 80) {
    return { ...base, cam: mixCam(cam(ed.x, ed.y, 2.1), cam(ed.x + 12, ed.y, 2.2), (f - 40) / 40), focus: 'window', grade: 0.08, clock: 'night', gaze: asleep, blinkAt: new Set() }
  }
  // C · 2 of 3, dawn begins
  if (f < 100) {
    const k = (f - 80) / 20
    return { ...base, cam: mixCam(cam(ed.x + 6, ed.y + 4, 2.36), cam(ed.x + 14, ed.y + 4, 2.44), k), focus: 'window', grade: mix(0.32, 0.55, k), clock: 'night', gaze: asleep, blinkAt: new Set() }
  }
  // D · the menu bar clock, morning
  if (f < 120) {
    return { ...base, cam: mixCam(cam(1800, 16, 3.6), cam(1806, 16, 3.8), (f - 100) / 20), focus: 'bar', grade: 1, clock: 'morning', gaze: asleep, blinkAt: new Set() }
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

const TIMELINES: Record<string, (f: number, row: Pt | null, editor: Pt | null) => Frame> = {
  open: (f) => openTimeline(f),
  handoff: (f, row) => handoffTimeline(f, row),
  night: nightTimeline,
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
  for (let i = 0; i < 200 && !frame.contentDocument?.querySelector(expect); i++) await sleep(20)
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
  const night = ((1 - g) * 80).toFixed(1)
  return [
    `radial-gradient(1500px 1000px at 76% 18%, color-mix(in srgb, #ffcf9e ${(g * 58).toFixed(1)}%, transparent), transparent 70%)`,
    `radial-gradient(1200px 900px at 20% 90%, color-mix(in srgb, #ffe7c9 ${(g * 34).toFixed(1)}%, transparent), transparent 72%)`,
    `linear-gradient(color-mix(in srgb, #0c1730 ${night}%, transparent), color-mix(in srgb, #0c1730 ${night}%, transparent))`,
    'radial-gradient(1300px 900px at 68% 62%, color-mix(in srgb, var(--accent-primary) 30%, transparent), transparent 72%)',
    'radial-gradient(1000px 800px at 34% 38%, color-mix(in srgb, var(--accent-primary) 16%, transparent), transparent 70%)',
    'var(--bg-canvas)',
  ].join(', ')
}

const EDGE_DARK = 'color-mix(in srgb, var(--bg-panel) 50%, black)'
const EDGE_LIGHT = 'color-mix(in srgb, var(--bg-panel) 78%, black)'

/** The four edges that give the window its thickness; they extend backwards from the front face. */
function SlabEdges({ style }: { style?: React.CSSProperties }) {
  const inner = WIN.h - 2 * RADIUS
  const innerW = WIN.w - 2 * RADIUS
  const face = (s: React.CSSProperties, shade: string) => (
    <div className="absolute" style={{ ...s, ...style, background: shade, backfaceVisibility: 'visible' }} />
  )
  return (
    <>
      {face({ left: WIN.x, top: WIN.y + RADIUS, width: SLAB, height: inner, transformOrigin: 'left center', transform: 'rotateY(90deg)' }, `linear-gradient(to right, ${EDGE_LIGHT}, ${EDGE_DARK})`)}
      {face({ left: WIN.x + WIN.w, top: WIN.y + RADIUS, width: SLAB, height: inner, transformOrigin: 'left center', transform: 'rotateY(90deg)' }, `linear-gradient(to right, ${EDGE_LIGHT}, ${EDGE_DARK})`)}
      {face({ left: WIN.x + RADIUS, top: WIN.y, width: innerW, height: SLAB, transformOrigin: 'center top', transform: 'rotateX(-90deg)' }, `linear-gradient(to bottom, ${EDGE_LIGHT}, ${EDGE_DARK})`)}
      {face({ left: WIN.x + RADIUS, top: WIN.y + WIN.h, width: innerW, height: SLAB, transformOrigin: 'center top', transform: 'rotateX(-90deg)' }, `linear-gradient(to bottom, ${EDGE_LIGHT}, ${EDGE_DARK})`)}
    </>
  )
}

const BUBBLE_CLASS = 'rounded-[20px] bg-[var(--accent-primary)] px-4 py-2.5 text-[17px] leading-snug text-white'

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
                <span className="rounded-full bg-[var(--bg-pill)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]">{p.phoneChannel}</span>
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
  const appSrc = React.useMemo(() => {
    const q = new URLSearchParams({ surface: 'promo', scene: 'app', lang: locale, theme, now: spec.now })
    if (spec.fixture) q.set('fixture', spec.fixture)
    return `/?${q}`
  }, [locale, theme, spec.now, spec.fixture])
  const timelineAt = React.useCallback(
    (n: number) => (still ? shotFrame(still, target) : (TIMELINES[seg] ?? TIMELINES.open)(n, target, editorAt)),
    [still, target, editorAt, seg],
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
      if (t.blinkAt.has(n)) pet.nextBlink = now + 0.1
      for (const action of t.cues.get(n) ?? []) pet.request(action, now)
      const pose = pet.tick(Math.max(now, pet.since), t.gaze[0], t.gaze[1])
      draw!(pose, { x: -1000, y: -1000 }, true)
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
      const row = appFrame.contentDocument?.querySelector('[data-list-row-id="mt_trip"]')
      if (!row) return
      const r = row.getBoundingClientRect()
      flushSync(() => setTarget({ x: WIN.x + r.left + r.width / 2, y: WIN.y + r.top + r.height / 2 }))
    }

    let resolveReady: () => void = () => {}
    const api = {
      ready: new Promise<void>((r) => (resolveReady = r)),
      renderer: '',
      frames: spec.frames,
      async frame(n: number) {
        if (!draw) throw new Error('promo desk not ready')
        if (n < current) throw new Error(`frames must be requested in order (at ${current}, asked ${n})`)
        while (current < n) step(++current)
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
    Object.assign(window, { __promo: api })

    let disposed = false
    void (async () => {
      const created = await createWhale(canvas)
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
  const c = t.cam
  const worldTransform =
    `translate(${WORLD.w / 2}px, ${WORLD.h / 2}px) scale(${c.z}) rotateX(${c.rx}deg) rotateY(${c.ry}deg) translate(${-c.cx}px, ${-c.cy}px)`
  // Depth of field per layer: the focused subject stays sharp, the rest softens with zoom and angle.
  const depth = clamp01((c.z - 1) / 8) * 28 + Math.abs(c.ry) * 0.3
  const blurPx = (layer: Focus | 'back') =>
    layer === t.focus ? 0 : layer === 'back' || layer === 'bar' ? depth + (t.focus === 'window' ? 6 : 0) + 4 : depth
  const blur = (layer: Focus | 'back') => {
    const amount = blurPx(layer)
    return amount > 0.05 ? { filter: `blur(${amount.toFixed(2)}px)` } : undefined
  }
  // A plane pushed back by WALL_Z looks smaller; scale it up so it still fills the frame.
  const wallScale = (PERSPECTIVE - WALL_Z) / PERSPECTIVE
  const turn = clamp01(Math.abs(c.ry) / 20)
  const sheenX = 50 + c.ry * 2.2
  const fly = t.phone && t.phone.hideBubble && t.phone.fly < 1 ? bubbleRect.current : null

  return (
    <div className="relative h-[1080px] w-[1920px] overflow-hidden bg-[var(--bg-canvas)]" style={{ perspective: PERSPECTIVE }}>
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

        <div
          className="absolute left-0 top-0 flex h-[30px] w-[1920px] items-center justify-between bg-[var(--bg-panel)]/70 px-5 text-[13px] text-[var(--text-primary)]"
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
          <span className="tabular-nums">{t.clock === 'morning' ? p.clockMorning : p.clockNight}</span>
        </div>

        <SlabEdges style={blur('window')} />

        <div
          className="absolute overflow-hidden rounded-[12px] shadow-[var(--shadow-surface)] ring-1 ring-[var(--border-hairline)]"
          style={{ left: WIN.x, top: WIN.y, width: WIN.w, height: WIN.h, ...blur('window') }}
        >
          <iframe ref={frameRef} src={appSrc} title="app" className="block h-full w-full border-0" />
          <div className="pointer-events-none absolute left-[16px] top-[16px] flex gap-2">
            <span className="h-3 w-3 rounded-full bg-[var(--status-danger)]" />
            <span className="h-3 w-3 rounded-full bg-[var(--status-warning)]" />
            <span className="h-3 w-3 rounded-full bg-[var(--status-success)]" />
          </div>
          {/* light on the glass: only when the window is turned, travelling with the angle */}
          <div
            className="pointer-events-none absolute inset-0"
            style={{
              opacity: 0.55 * turn,
              background: `linear-gradient(112deg, transparent ${sheenX - 18}%, color-mix(in srgb, white 16%, transparent) ${sheenX}%, transparent ${sheenX + 18}%)`,
            }}
          />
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
        </div>
      </div>

      {/* curtain over the desk only; screen-space props sit above it */}
      {t.curtain > 0.001 && (
        <div className="pointer-events-none absolute inset-0 bg-[var(--bg-canvas)]" style={{ opacity: t.curtain }} />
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
              const k = smoother(t.phone.fly)
              const dx = mix(0, FLY_TO.x - (fly.left + fly.width / 2), k)
              const dy = mix(0, FLY_TO.y - (fly.top + fly.height / 2), k)
              return `translate(${dx}px, ${dy}px) scale(${mix(1, 0.45, k)})`
            })(),
            opacity: 1 - smoother((t.phone.fly - 0.55) / 0.45),
            filter: `blur(${mix(0, 3, smoother(t.phone.fly)).toFixed(2)}px)`,
          }}
        >
          {p.feishuOwner}
        </div>
      )}

      <div className="pointer-events-none absolute inset-0" style={{ background: 'black', opacity: t.black }} />
    </div>
  )
}
