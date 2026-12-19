import * as React from 'react'
import { flushSync } from 'react-dom'
import { Pet } from '../pet/engine/pet.js'
import { createWhale, type PetDrawFn } from '../pet/engine/whale.js'
import { PromoScene, SCENES } from './PromoScene'
import { promoLocale } from './promo-text'
import { installPromoGateway } from './promo-gateway'
import { PromoDesk } from './PromoDesk'
import { App } from '../../App'
import type { UiLocale } from '@/lib/locale'

/**
 * DEV only promo render stage (?surface=promo). Time comes from the frame number, never
 * from a real clock; randomness is seeded; the wall clock is frozen; scrolling is instant.
 * The same frame number therefore renders the same pixels on every run.
 * Driven by promo/render.mjs through window.__promo.
 *
 * URL params:
 *   scene      full-scene id (PromoScene.tsx); omitted renders the pet canvas alone
 *              `app` mounts the real <App /> against the in-page fake gateway
 *   w / h      pet-only canvas CSS size (default 480x640, pixel ratio 2)
 *   seed       random seed (default 7)
 *   cues       action schedule `20:wave,90:pat` (frame:action); scenes bring their own
 *   gaze       gaze target `0.4,0.1` (-1..1)
 *   theme      light | dark (default light)
 *   lang       zh | en (default: system)
 *   now        frozen wall clock, ISO (default 2026-12-17T15:30:00)
 */

const QUERY = new URLSearchParams(window.location.search)
const APP_MODE = QUERY.get('scene') === 'app'
const DESK_MODE = QUERY.get('scene') === 'desk'
if (APP_MODE) installPromoGateway()

// Frozen wall clock: chat dividers and relative dates must not depend on the render day.
const FIXED_NOW = Date.parse(QUERY.get('now') ?? '2026-12-17T15:30:00')
const RealDate = Date
class FixedDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(FIXED_NOW)
    else super(...(args as [number, number]))
  }
  static now() {
    return FIXED_NOW
  }
}
globalThis.Date = FixedDate as unknown as DateConstructor

// Instant scrolling: a smooth scroll would land at a different offset depending on wall time.
const realScrollTo = Element.prototype.scrollTo as (this: Element, options: ScrollToOptions) => void
Element.prototype.scrollTo = function (this: Element, a?: ScrollToOptions | number, b?: number) {
  if (a && typeof a === 'object') realScrollTo.call(this, { ...a, behavior: 'auto' })
  else realScrollTo.call(this, { left: typeof a === 'number' ? a : 0, top: b ?? 0, behavior: 'auto' })
} as typeof Element.prototype.scrollTo
const realIntoView = Element.prototype.scrollIntoView
Element.prototype.scrollIntoView = function (this: Element, arg?: boolean | ScrollIntoViewOptions) {
  realIntoView.call(this, arg && typeof arg === 'object' ? { ...arg, behavior: 'auto' } : arg)
}

type PromoApi = {
  ready: Promise<void>
  renderer: string
  frames: number
  /** Advance to frame n. Pet-only mode resolves the canvas PNG data URL; scene mode resolves '' (the script screenshots the page). */
  frame: (n: number) => Promise<string>
}

declare global {
  interface Window {
    __promo?: PromoApi
  }
}

const FPS = 30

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

function parseCues(raw: string | null | undefined) {
  const cues = new Map<number, string[]>()
  for (const part of (raw ?? '').split(',')) {
    const [at, action] = part.split(':')
    const n = Number(at)
    if (!action || !Number.isFinite(n)) continue
    cues.set(n, [...(cues.get(n) ?? []), action.trim()])
  }
  return cues
}

/** Wait for images to decode and the page to paint before the frame is captured. */
async function settle() {
  await Promise.all(Array.from(document.images).map((img) => (img.complete ? null : img.decode().catch(() => null))))
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null))))
}

export function PromoStage() {
  if (APP_MODE) return <PromoApp />
  if (DESK_MODE) {
    const lang = QUERY.get('lang')
    const locale: UiLocale = lang === 'zh' || lang === 'en' ? lang : promoLocale()
    return (
      <PromoDesk
        seg={QUERY.get('seg') ?? 'open'}
        shot={QUERY.get('shot')}
        locale={locale}
        theme={QUERY.get('theme') === 'dark' ? 'dark' : 'light'}
      />
    )
  }
  return <PromoCanvasStage />
}

function PromoApp() {
  React.useEffect(() => {
    document.documentElement.classList.toggle('dark', QUERY.get('theme') === 'dark')
  }, [])
  return (
    <>
      <style>{'*{transition:none!important;animation:none!important;caret-color:transparent!important}'}</style>
      {/* Video legibility: the product's whisper-quiet greys wash out under camera blur and
          h.264 compression. The promo stage deepens the reading greys; layout and hues are untouched. */}
      <style>{':root{--text-secondary:rgba(20,24,31,0.78)!important;--text-muted:rgba(20,24,31,0.60)!important}'}</style>
      <App />
    </>
  )
}

function PromoCanvasStage() {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null)
  const sceneId = QUERY.get('scene')
  const scene = sceneId ? SCENES[sceneId] : undefined
  const [frame, setFrame] = React.useState(0)
  const width = scene ? 360 : Number(QUERY.get('w') ?? 480)
  const height = scene ? 480 : Number(QUERY.get('h') ?? 640)

  React.useEffect(() => {
    document.documentElement.classList.toggle('dark', QUERY.get('theme') === 'dark')
    const canvas = canvasRef.current
    if (!canvas) return
    Math.random = seeded(Number(QUERY.get('seed') ?? 7))
    const cues = parseCues(QUERY.get('cues') ?? scene?.cues)
    const gazeRaw = QUERY.get('gaze')
    const [gazeX, gazeY] = gazeRaw ? gazeRaw.split(',').map(Number) : scene?.gaze ?? [0, 0]
    const pet = new Pet()
    let draw: PetDrawFn | null = null
    let current = -1

    const step = (n: number) => {
      const now = 1 + n / FPS
      for (const action of cues.get(n) ?? []) pet.request(action, now)
      const pose = pet.tick(Math.max(now, pet.since), gazeX || 0, gazeY || 0)
      draw!(pose, { x: -1000, y: -1000 }, true)
    }

    let resolveReady: () => void = () => {}
    const api: PromoApi = {
      ready: new Promise((r) => (resolveReady = r)),
      renderer: '',
      frames: scene?.frames ?? 0,
      async frame(n) {
        if (!draw) throw new Error('promo stage not ready')
        if (n < current) throw new Error(`frames must be requested in order (at ${current}, asked ${n})`)
        while (current < n) step(++current)
        if (scene) {
          flushSync(() => setFrame(n))
          await settle()
          return ''
        }
        return canvas.toDataURL('image/png')
      },
    }
    window.__promo = api

    let disposed = false
    void createWhale(canvas).then(async (created) => {
      if (disposed) return created.dispose()
      draw = created
      const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
      const info = gl?.getExtension('WEBGL_debug_renderer_info')
      api.renderer = info && gl ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : 'unknown'
      await document.fonts.ready
      resolveReady()
    })
    return () => {
      disposed = true
      draw?.dispose()
    }
  }, [scene])

  const petCanvas = <canvas ref={canvasRef} style={{ width, height, display: 'block' }} />
  const lang = QUERY.get('lang')
  const locale: UiLocale = lang === 'zh' || lang === 'en' ? lang : promoLocale()

  if (scene && sceneId) return <PromoScene id={sceneId} frame={frame} pet={petCanvas} locale={locale} />
  return <div className="min-h-screen bg-transparent">{petCanvas}</div>
}
