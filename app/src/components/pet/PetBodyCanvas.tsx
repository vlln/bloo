import { useEffect, useRef } from 'react'
import type { BodyCuePayload, PresenceState } from '../../lib/gateway'
import { WebGLMeshRenderer } from './webglMesh'

export type ExpressionKey = 'rest' | 'curious' | 'angry' | 'sad' | 'cry'
export type BrowShape = 'flat_arch' | 'high_arch' | 'angled_down' | 'outer_drop'
export type EyeShape = 'bright_open' | 'narrow_open' | 'happy_arc' | 'closed_line'
export type MouthShape = 'gentle_smile' | 'wavy_closed' | 'open_oval' | 'wide_fang' | 'cry_wide'
export type BaseAction = 'idle_breathe' | 'desk_work' | 'bed_rest' | 'tilt_listen'

export interface PetDebugOverrides {
  showCompanion?: boolean
  showProps?: boolean
  forceExpression?: 'auto' | ExpressionKey
  brow?: 'auto' | BrowShape
  eye?: 'auto' | EyeShape
  mouth?: 'auto' | MouthShape
  tears?: 'auto' | boolean
  baseAction?: 'auto' | BaseAction
  soloPart?: string | null
  hiddenLayers?: Record<string, boolean>
}

interface PetBodyCanvasProps {
  presence: PresenceState
  activeCue: BodyCuePayload | null
  pointerOffset: { x: number; y: number }
  reflexPulse: number
  isDragging?: boolean
  size?: 'compact' | 'stage'
  debugOverrides?: PetDebugOverrides
  onZoneDown: (zone: 'head' | 'body', e: React.PointerEvent) => void
  onZoneUp: (zone: 'head' | 'body', e: React.PointerEvent) => void
  onZoneMove: (zone: 'head' | 'body', e: React.PointerEvent) => void
  onZoneCancel?: (zone: 'head' | 'body', e: React.PointerEvent) => void
  onZoneDoubleClick: (zone: 'head' | 'body') => void
}

interface LayerSpec {
  key: string
  src: string
  x: number
  y: number
  w: number
  h: number
}

const RIG_LAYERS: LayerSpec[] = [
  { key: 'back_hair', src: '/pet-assets/layers/01_back_hair.png', x: 127, y: 319, w: 758, h: 588 },
  { key: 'legwear', src: '/pet-assets/layers/02_legwear.png', x: 383, y: 749, w: 265, h: 274 },
  { key: 'footwear', src: '/pet-assets/layers/03_footwear.png', x: 384, y: 743, w: 262, h: 281 },
  { key: 'arm_r', src: '/pet-assets/layers/04_arm_r.png', x: 257, y: 587, w: 206, h: 205 },
  { key: 'arm_l', src: '/pet-assets/layers/05_arm_l.png', x: 567, y: 587, w: 206, h: 205 },
  { key: 'neck', src: '/pet-assets/layers/06_neck.png', x: 480, y: 518, w: 72, h: 92 },
  { key: 'dress', src: '/pet-assets/layers/07_dress.png', x: 280, y: 560, w: 473, h: 393 },
  { key: 'face', src: '/pet-assets/layers/08_face.png', x: 323, y: 168, w: 386, h: 414 },
  { key: 'brow_r', src: '/pet-assets/layers/15_brow_r.png', x: 383, y: 334, w: 78, h: 33 },
  { key: 'headwear', src: '/pet-assets/layers/headband_only.png', x: 259, y: 63, w: 514, h: 269 },
  { key: 'ear_fin', src: '/pet-assets/layers/ear_fin.png', x: 716, y: 344, w: 155, h: 130 },
  { key: 'hairpin', src: '/pet-assets/layers/hairpin.png', x: 704, y: 294, w: 98, h: 106 },
  { key: 'front_hair', src: '/pet-assets/layers/front_hair_no_ahoge.png', x: 267, y: 136, w: 497, h: 551 },
  { key: 'ahoge', src: '/pet-assets/layers/ahoge.png', x: 361, y: 0, w: 164, h: 145 },
  { key: 'tail', src: '/pet-assets/layers/tail.png', x: 600, y: 740, w: 290, h: 178 },
  { key: 'companion', src: '/pet-assets/layers/companion.png', x: -120, y: 750, w: 235, h: 208 },
]

const PROP_SRCS: Record<string, string> = {
  desk: '/pet-assets/props/desk.png',
  bed: '/pet-assets/props/bed.png',
  megaphone: '/pet-assets/props/megaphone.png',
  mug: '/pet-assets/props/mug.png',
  baton: '/pet-assets/props/baton.png',
}

type Rect = { x: number; y: number; w: number; h: number }

const EXPRESSION_META: Record<ExpressionKey, Record<string, Rect>> = {
  rest: {
    brow_l: { h: 62, w: 103, x: 553, y: 351 },
    brow_r: { h: 65, w: 108, x: 371, y: 344 },
    eye_l: { h: 89, w: 111, x: 560, y: 404 },
    eye_r: { h: 92, w: 111, x: 363, y: 402 },
    iris_l: { h: 86, w: 83, x: 563, y: 405 },
    iris_r: { h: 88, w: 82, x: 385, y: 404 },
    lash_l: { h: 78, w: 128, x: 560, y: 388 },
    lash_r: { h: 84, w: 129, x: 346, y: 385 },
    mouth: { h: 29, w: 45, x: 493, y: 507 },
  },
  curious: {
    brow_l: { h: 40, w: 104, x: 544, y: 336 },
    brow_r: { h: 39, w: 96, x: 373, y: 333 },
    eye_l: { h: 119, w: 103, x: 561, y: 385 },
    eye_r: { h: 115, w: 107, x: 362, y: 386 },
    iris_l: { h: 106, w: 84, x: 563, y: 396 },
    iris_r: { h: 105, w: 82, x: 385, y: 396 },
    lash_l: { h: 117, w: 129, x: 559, y: 370 },
    lash_r: { h: 113, w: 124, x: 339, y: 370 },
    mouth: { h: 66, w: 78, x: 476, y: 489 },
  },
  angry: {
    brow_l: { h: 56, w: 101, x: 547, y: 346 },
    brow_r: { h: 58, w: 103, x: 374, y: 340 },
    eye_l: { h: 91, w: 106, x: 559, y: 404 },
    eye_r: { h: 93, w: 110, x: 360, y: 401 },
    iris_l: { h: 92, w: 83, x: 563, y: 403 },
    iris_r: { h: 94, w: 82, x: 385, y: 402 },
    lash_l: { h: 89, w: 129, x: 556, y: 389 },
    lash_r: { h: 91, w: 131, x: 344, y: 387 },
    mouth: { h: 81, w: 104, x: 464, y: 483 },
  },
  sad: {
    brow_l: { h: 44, w: 81, x: 553, y: 351 },
    brow_r: { h: 40, w: 81, x: 385, y: 351 },
    eye_l: { h: 93, w: 101, x: 558, y: 397 },
    eye_r: { h: 91, w: 103, x: 370, y: 398 },
    iris_l: { h: 99, w: 90, x: 560, y: 401 },
    iris_r: { h: 99, w: 94, x: 377, y: 399 },
    lash_l: { h: 87, w: 120, x: 556, y: 384 },
    lash_r: { h: 85, w: 118, x: 354, y: 384 },
    mouth: { h: 28, w: 71, x: 479, y: 508 },
  },
  cry: {
    brow_l: { h: 57, w: 101, x: 541, y: 347 },
    brow_r: { h: 57, w: 77, x: 390, y: 351 },
    lash_l: { h: 56, w: 85, x: 561, y: 416 },
    lash_r: { h: 56, w: 85, x: 384, y: 416 },
    mouth: { h: 97, w: 139, x: 446, y: 472 },
    tears: { h: 313, w: 525, x: 253, y: 453 },
  },
}

const SHADOW_SVG_SRC =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="64"><defs><radialGradient id="g"><stop offset="0%" stop-color="rgba(22,42,70,0.22)"/><stop offset="100%" stop-color="rgba(22,42,70,0)"/></radialGradient></defs><ellipse cx="128" cy="32" rx="124" ry="28" fill="url(#g)"/></svg>',
  )

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * Math.min(1, t)
}

/**
 * 60fps WebGL2 Vertex-Mesh 2.5D Rig Renderer.
 * Applies true 3D spherical cap projection to head/hair, 3D conical projection to dress,
 * and continuous GPU soft-body ribbon waves to back_hair and whale tail with zero strip seams.
 */
export function PetBodyCanvas({
  presence,
  activeCue,
  pointerOffset,
  reflexPulse,
  isDragging = false,
  size = 'compact',
  debugOverrides,
  onZoneDown,
  onZoneUp,
  onZoneMove,
  onZoneCancel,
  onZoneDoubleClick,
}: PetBodyCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const imagesRef = useRef<Record<string, HTMLImageElement>>({})
  const stateRef = useRef({
    presence,
    activeCue,
    pointerOffset,
    isDragging,
    debugOverrides,
  })
  stateRef.current = { presence, activeCue, pointerOffset, isDragging, debugOverrides }

  const springRef = useRef({
    t: 0,
    irisX: 0,
    irisY: 0,
    saccadeX: 0,
    saccadeY: 0,
    saccadeTimer: 2.0,
    yaw: 0,
    pitch: 0,
    hairLag: 0,
    ahogeRot: 0,
    ahogeVel: 0,
    earWiggle: 0,
    headTilt: 0,
    armR: 0,
    armL: 0,
    tailWag: 0,
    bounceY: 0,
    bounceVel: 0,
    dragTilt: 0,
    blinkTimer: 2.6,
    blinkAlpha: 0,
  })

  useEffect(() => {
    if (!reflexPulse) return
    springRef.current.bounceVel = -260
    springRef.current.ahogeVel = 2.8
  }, [reflexPulse])

  useEffect(() => {
    let alive = true
    const load = (key: string, src: string) => {
      const img = new Image()
      img.src = src
      img.onload = () => {
        if (alive) imagesRef.current[key] = img
      }
    }
    load('_shadow', SHADOW_SVG_SRC)
    for (const l of RIG_LAYERS) load(l.key, l.src)
    for (const [k, src] of Object.entries(PROP_SRCS)) load(`prop_${k}`, src)
    for (const [exprKey, parts] of Object.entries(EXPRESSION_META)) {
      for (const partKey of Object.keys(parts)) {
        load(`expr_${exprKey}_${partKey}`, `/pet-assets/expressions/${exprKey}/${partKey}.png`)
      }
    }
    load('expr_rest_smile_mouth', '/pet-assets/expressions/rest/smile_mouth.png')
    load('expr_rest_happy_lash_r', '/pet-assets/expressions/rest/happy_lash_r.png')
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    let glRenderer: WebGLMeshRenderer | null = null
    try {
      glRenderer = new WebGLMeshRenderer(canvas, 18)
    } catch {
      return
    }

    let rafId = 0
    let lastTime = performance.now()

    const render = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000))
      lastTime = now

      const dpr = window.devicePixelRatio || 1
      const cssW = canvas.clientWidth || 220
      const cssH = canvas.clientHeight || 200
      const targetW = Math.round(cssW * dpr)
      const targetH = Math.round(cssH * dpr)
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW
        canvas.height = targetH
      }

      const { presence: p, activeCue: cue, pointerOffset: ptr, isDragging: dragging, debugOverrides: dbg } =
        stateRef.current
      const sp = springRef.current
      const imgs = imagesRef.current
      const hidden = dbg?.hiddenLayers || {}
      const showProps = dbg?.showProps !== false && !hidden.props
      const showCompanion = dbg?.showCompanion !== false && !hidden.companion
      const layerMap = Object.fromEntries(RIG_LAYERS.map((l) => [l.key, l]))

      // Solo Part Inspection Mode (1:1 centered in screen space)
      if (dbg?.soloPart) {
        glRenderer!.beginFrame(targetW, targetH, 1, 1, 0, 0)
        const soloKeyMap: Record<string, string> = {
          brow_flat_arch: 'brow_r',
          brow_high_arch: 'brow_r',
          brow_angled_down: 'expr_angry_brow_r',
          brow_outer_drop: 'expr_sad_brow_r',
          eye_bright_open: 'expr_curious_eye_r',
          iris_bright_open: 'expr_curious_iris_r',
          lash_bright_open: 'expr_curious_lash_r',
          eye_narrow_open: 'expr_angry_eye_r',
          eye_happy_arc: 'expr_rest_happy_lash_r',
          lash_closed_line: 'expr_cry_lash_r',
          mouth_gentle_smile: 'expr_rest_smile_mouth',
          mouth_wavy_closed: 'expr_sad_mouth',
          mouth_open_oval: 'expr_curious_mouth',
          mouth_wide_fang: 'expr_angry_mouth',
          mouth_cry_wide: 'expr_cry_mouth',
          tears_stream: 'expr_cry_tears',
        }
        const soloImg = imgs[soloKeyMap[dbg.soloPart] || dbg.soloPart]
        if (soloImg) {
          const pad = 36 * dpr
          const maxW = Math.max(1, targetW - pad * 2)
          const maxH = Math.max(1, targetH - pad * 2)
          const s = Math.min(maxW / soloImg.width, maxH / soloImg.height)
          const dw = soloImg.width * s
          const dh = soloImg.height * s
          glRenderer!.draw(soloImg, {
            x: (targetW - dw) / 2,
            y: (targetH - dh) / 2,
            w: dw,
            h: dh,
          })
        }
        rafId = requestAnimationFrame(render)
        return
      }

      const forcedAction = dbg?.baseAction && dbg.baseAction !== 'auto' ? dbg.baseAction : null
      const coreState = p.coreState || (p.dnd ? 'dnd' : p.busy ? 'working' : 'idle')
      const cueName = cue?.resolvedCue || cue?.cue || ''
      const isDnd = forcedAction ? forcedAction === 'bed_rest' : coreState === 'dnd' || Boolean(p.dnd)
      const isWorking = forcedAction ? forcedAction === 'desk_work' : coreState === 'working' && !isDnd
      const isWaiting = forcedAction ? forcedAction === 'tilt_listen' : coreState === 'waiting_user' && !isDnd
      const isCoding = forcedAction ? forcedAction === 'desk_work' : isWorking && (p.activity === 'coding' || p.motionSlot === 'working')

      const forcedExpr = dbg?.forceExpression && dbg.forceExpression !== 'auto' ? dbg.forceExpression : null
      const exprKey: ExpressionKey = forcedExpr
        ? forcedExpr
        : cueName === 'alert'
          ? 'angry'
          : cueName === 'celebrate' || cueName === 'ack' || cueName === 'greet' || isWaiting || p.mood === 'happy'
            ? 'curious'
            : p.mood === 'concerned' || p.mood === 'tired'
              ? 'sad'
              : 'rest'
      const isSleepy = forcedAction ? forcedAction === 'bed_rest' : isDnd || p.activity === 'sleeping'

      const speed = isDnd ? 0.65 : isWorking ? 1.3 : 1.0
      sp.t += dt * speed

      sp.blinkTimer -= dt
      if (sp.blinkTimer <= 0) {
        sp.blinkTimer = 3.2 + Math.random() * 2.6
      }
      const isBlinking = sp.blinkTimer < 0.14
      sp.blinkAlpha = lerp(sp.blinkAlpha, isSleepy || isBlinking ? 1 : 0, dt * 24)

      // Smooth damped springs + secondary hair inertia + idle eye micro-saccades
      const targetYaw = Math.max(-1, Math.min(1, ptr.x + (isWaiting ? -0.25 : 0)))
      const targetPitch = Math.max(-1, Math.min(1, ptr.y + (isSleepy ? 0.25 : 0)))
      const prevYaw = sp.yaw
      sp.yaw = lerp(sp.yaw, targetYaw, dt * 10)
      sp.pitch = lerp(sp.pitch, targetPitch, dt * 10)
      const yawVel = (sp.yaw - prevYaw) / dt
      sp.hairLag = lerp(sp.hairLag, Math.max(-22, Math.min(22, -yawVel * 6.5)), dt * 7)

      sp.saccadeTimer -= dt
      if (sp.saccadeTimer <= 0) {
        sp.saccadeTimer = 2.2 + Math.random() * 2.4
        sp.saccadeX = (Math.random() - 0.5) * 6.5
        sp.saccadeY = (Math.random() - 0.5) * 3.5
      }
      const targetIrisX = Math.max(-1, Math.min(1, ptr.x)) * 12.5 + (Math.abs(ptr.x) < 0.05 ? sp.saccadeX : 0)
      const targetIrisY = Math.max(-1, Math.min(1, ptr.y)) * 7.5 + (Math.abs(ptr.y) < 0.05 ? sp.saccadeY : 0)
      sp.irisX = lerp(sp.irisX, targetIrisX, dt * 13)
      sp.irisY = lerp(sp.irisY, targetIrisY, dt * 13)

      // Ahoge spring + ear-fin expressiveness
      const targetAhoge = Math.sin(sp.t * 2.6) * 0.065 + sp.hairLag * 0.014
      sp.ahogeVel += ((targetAhoge - sp.ahogeRot) * 90 - 7 * sp.ahogeVel) * dt
      sp.ahogeRot += sp.ahogeVel * dt

      const earExcited = cueName === 'greet' || cueName === 'celebrate' || exprKey === 'curious'
      const targetEarWiggle = isSleepy
        ? -0.07
        : exprKey === 'sad' || exprKey === 'cry'
          ? -0.09
          : earExcited
            ? Math.sin(sp.t * 8.0) * 0.085 + 0.04
            : Math.sin(sp.t * 1.9) * 0.02
      sp.earWiggle = lerp(sp.earWiggle, targetEarWiggle, dt * 9)

      const targetHeadTilt = (isWaiting ? -0.075 : 0) + (isSleepy ? 0.04 : 0) + sp.yaw * 0.055
      sp.headTilt = lerp(sp.headTilt, targetHeadTilt, dt * 8)

      const targetArmL =
        cueName === 'greet' || cueName === 'celebrate'
          ? -0.78 + Math.sin(sp.t * 7.5) * 0.22
          : isCoding
            ? -0.18 + Math.sin(sp.t * 8) * 0.05
            : -0.04 + Math.sin(sp.t * 1.8) * 0.035
      const targetArmR =
        cueName === 'alert'
          ? 0.56 + Math.sin(sp.t * 5) * 0.06
          : cueName === 'ack'
            ? 0.36
            : isCoding
              ? 0.18 + Math.cos(sp.t * 8) * 0.05
              : 0.04 - Math.sin(sp.t * 1.8) * 0.035
      sp.armL = lerp(sp.armL, targetArmL, dt * 10)
      sp.armR = lerp(sp.armR, targetArmR, dt * 10)

      const targetTailWag = isSleepy
        ? Math.sin(sp.t * 1.1) * 0.04
        : Math.sin(sp.t * (isWorking ? 3.2 : 2.1)) * (exprKey === 'curious' ? 0.14 : 0.08)
      sp.tailWag = lerp(sp.tailWag, targetTailWag, dt * 10)

      sp.dragTilt = lerp(sp.dragTilt, dragging ? Math.sin(now * 0.012) * 0.06 : 0, dt * 10)
      sp.bounceVel += (-180 * sp.bounceY - 16 * sp.bounceVel) * dt
      sp.bounceY += sp.bounceVel * dt

      const breathBob = Math.sin(sp.t * 2.0) * 2.5
      const breathScaleY = 1 + Math.sin(sp.t * 2.0) * 0.011

      const scale = Math.min(targetW / 1200, targetH / 1080)
      const offsetX = (targetW - 1200 * scale) / 2 + 120 * scale
      const offsetY = targetH - 1050 * scale

      glRenderer!.beginFrame(targetW, targetH, scale, scale, offsetX, offsetY)

      // Ground shadow
      const shadowScale = Math.max(0.75, 1 + sp.bounceY * 0.0025 - breathBob * 0.006)
      glRenderer!.draw(imgs._shadow, {
        x: 515 - 240 * shadowScale,
        y: 992,
        w: 480 * shadowScale,
        h: 60 * shadowScale,
      })

      // Optional DND bed
      if (showProps && isSleepy && !cueName) {
        glRenderer!.draw(imgs.prop_bed, {
          x: 175,
          y: 595,
          w: 680,
          h: 470,
          alpha: 0.94,
        })
      }

      // Independent spouting little whale companion
      if (showCompanion) {
        const compBob = Math.sin(sp.t * 2.3 + 0.9) * 11
        glRenderer!.draw(imgs.companion, {
          x: -123,
          y: 745 + compBob,
          w: 230,
          h: 200,
          rot: Math.sin(sp.t * 1.5) * 0.04,
        })
      }

      const rootTy = sp.bounceY

      // 1. Soft-body Whale Tail (GPU vertical ribbon wave)
      const tailSpec = layerMap.tail
      if (!hidden.tail && tailSpec) {
        glRenderer!.draw(imgs.tail, {
          x: 593,
          y: 747,
          w: tailSpec.w,
          h: tailSpec.h,
          pivotX: 615,
          pivotY: 845,
          tx: -sp.yaw * 10,
          ty: rootTy - sp.pitch * 4,
          rot: sp.tailWag * 0.5 + sp.dragTilt,
          scaleY: breathScaleY,
          mode: 4,
          waveAmp: 18,
          wavePhase: sp.t * 2.8,
        })
      }

      // 2. Back hair (crown stays locked to head sphere; tips trail with secondary hair inertia)
      if (!hidden.back_hair) {
        const bh = layerMap.back_hair
        glRenderer!.draw(imgs.back_hair, {
          x: bh.x,
          y: bh.y,
          w: bh.w,
          h: bh.h,
          pivotX: 515,
          pivotY: 390,
          tx: sp.yaw * 4,
          ty: rootTy + breathBob * 0.6 + sp.pitch * 2,
          rot: sp.headTilt * 0.75 + sp.dragTilt,
          scaleY: breathScaleY,
          mode: 3,
          yaw: sp.yaw,
          pitch: sp.pitch,
          waveAmp: 12,
          wavePhase: sp.t * 2.0,
          hairLag: sp.hairLag * 1.15,
        })
      }

      // 3. Grounded legs + 3D Conical Skirt Projection on dress
      for (const k of ['legwear', 'footwear']) {
        const spc = layerMap[k]
        glRenderer!.draw(imgs[k], {
          x: spc.x,
          y: spc.y,
          w: spc.w,
          h: spc.h,
          tx: sp.yaw * 2,
          ty: rootTy + breathBob * 0.25,
          rot: sp.dragTilt * 0.5,
          scaleY: breathScaleY,
        })
      }
      if (!hidden.dress) {
        const dr = layerMap.dress
        glRenderer!.draw(imgs.dress, {
          x: dr.x,
          y: dr.y,
          w: dr.w,
          h: dr.h,
          pivotX: 515,
          pivotY: 575,
          tx: sp.yaw * 4,
          ty: rootTy + breathBob * 0.35,
          rot: sp.dragTilt,
          scaleY: breathScaleY,
          mode: 2,
          yaw: sp.yaw,
          pitch: sp.pitch,
          curve: 36,
          waveAmp: 5,
          wavePhase: sp.t * 2.0,
        })
      }

      const neckSpc = layerMap.neck
      glRenderer!.draw(imgs.neck, {
        x: neckSpc.x,
        y: neckSpc.y,
        w: neckSpc.w,
        h: neckSpc.h,
        pivotX: 516.5,
        pivotY: 575,
        tx: sp.yaw * 4,
        ty: rootTy + breathBob * 0.55,
        rot: sp.headTilt * 0.3 + sp.dragTilt,
        mode: 2,
        yaw: sp.yaw,
        pitch: sp.pitch,
        curve: 36,
      })

      // 4. Right & Left Arms locked to dress cone (mode 2, curve 36)
      if (!hidden.arms) {
        const armR = layerMap.arm_r
        const armRRot = sp.armR - sp.yaw * 0.04 + sp.dragTilt
        glRenderer!.draw(imgs.arm_r, {
          x: armR.x,
          y: armR.y,
          w: armR.w,
          h: armR.h,
          pivotX: 435,
          pivotY: 600,
          tx: sp.yaw * 4,
          ty: rootTy + breathBob * 0.35,
          rot: armRRot,
          scaleY: breathScaleY,
          mode: 2,
          yaw: sp.yaw,
          pitch: sp.pitch,
          curve: 36,
        })
        if (showProps && cueName === 'alert') {
          glRenderer!.draw(imgs.prop_megaphone, {
            x: 260,
            y: 590,
            w: 185,
            h: 138,
            pivotX: 435,
            pivotY: 600,
            tx: sp.yaw * 4,
            ty: rootTy + breathBob * 0.35,
            rot: armRRot,
            mode: 2,
            yaw: sp.yaw,
            pitch: sp.pitch,
            curve: 36,
          })
        } else if (showProps && cueName === 'ack') {
          glRenderer!.draw(imgs.prop_mug, {
            x: 300,
            y: 635,
            w: 128,
            h: 114,
            pivotX: 435,
            pivotY: 600,
            tx: sp.yaw * 4,
            ty: rootTy + breathBob * 0.35,
            rot: armRRot,
            mode: 2,
            yaw: sp.yaw,
            pitch: sp.pitch,
            curve: 36,
          })
        }

        const armL = layerMap.arm_l
        const armLRot = sp.armL - sp.yaw * 0.04 + sp.dragTilt
        glRenderer!.draw(imgs.arm_l, {
          x: armL.x,
          y: armL.y,
          w: armL.w,
          h: armL.h,
          pivotX: 595,
          pivotY: 600,
          tx: sp.yaw * 4,
          ty: rootTy + breathBob * 0.35,
          rot: armLRot,
          scaleY: breathScaleY,
          mode: 2,
          yaw: sp.yaw,
          pitch: sp.pitch,
          curve: 36,
        })
        if (showProps && cueName === 'celebrate') {
          glRenderer!.draw(imgs.prop_baton, {
            x: 630,
            y: 465,
            w: 180,
            h: 180,
            pivotX: 595,
            pivotY: 600,
            tx: sp.yaw * 4,
            ty: rootTy + breathBob * 0.35,
            rot: armLRot,
            mode: 2,
            yaw: sp.yaw,
            pitch: sp.pitch,
            curve: 36,
          })
        }
      }

      // 5. Head & 3D Spherical Cap Projection
      const headPivotX = 516.5
      const headPivotY = 558
      const headTy = rootTy + breathBob
      const headRot = sp.headTilt + sp.dragTilt

      const face = layerMap.face
      glRenderer!.draw(imgs.face, {
        x: face.x,
        y: face.y,
        w: face.w,
        h: face.h,
        pivotX: headPivotX,
        pivotY: headPivotY,
        ty: headTy,
        rot: headRot,
        mode: 1,
        yaw: sp.yaw,
        pitch: sp.pitch,
        curve: 22,
        sheen: 0.14,
      })

      // Facial primitives sit on the EXACT SAME 3D Head Sphere (mode: 1, curve: 22) as face & front_hair
      // so brows, eyes, and bangs stay 100% locked together with zero relative drift!
      const nearScaleR = 1 + Math.max(0, sp.yaw) * 0.04 - Math.max(0, -sp.yaw) * 0.10
      const nearScaleL = 1 + Math.max(0, -sp.yaw) * 0.04 - Math.max(0, sp.yaw) * 0.10

      const drawSymmetricGL = (imgKey: string, r: Rect, dx = 0, dy = 0, rotRad = 0) => {
        const img = imgs[imgKey]
        if (!img) return
        // Right side (viewer's left)
        glRenderer!.draw(img, {
          x: r.x + dx,
          y: r.y + dy,
          w: r.w,
          h: r.h,
          pivotX: headPivotX,
          pivotY: headPivotY,
          ty: headTy,
          rot: headRot + rotRad,
          scaleX: nearScaleR,
          mode: 1,
          yaw: sp.yaw,
          pitch: sp.pitch,
          curve: 22,
        })
        // Left side (viewer's right, mirrored around own center via flipX)
        const lx = 1030 - (r.x + r.w)
        glRenderer!.draw(img, {
          x: lx + dx,
          y: r.y + dy,
          w: r.w,
          h: r.h,
          pivotX: headPivotX,
          pivotY: headPivotY,
          ty: headTy,
          rot: headRot - rotRad,
          scaleX: nearScaleL,
          flipX: true,
          mode: 1,
          yaw: sp.yaw,
          pitch: sp.pitch,
          curve: 22,
        })
      }

      const presetRecipes: Record<ExpressionKey, { brow: BrowShape; eye: EyeShape; mouth: MouthShape; tears: boolean }> = {
        rest: { brow: 'flat_arch', eye: 'bright_open', mouth: 'gentle_smile', tears: false },
        curious: { brow: 'high_arch', eye: 'bright_open', mouth: 'open_oval', tears: false },
        angry: { brow: 'angled_down', eye: 'narrow_open', mouth: 'wide_fang', tears: false },
        sad: { brow: 'outer_drop', eye: 'narrow_open', mouth: 'wavy_closed', tears: false },
        cry: { brow: 'outer_drop', eye: 'closed_line', mouth: 'cry_wide', tears: true },
      }
      const baseRecipe = presetRecipes[exprKey]
      const browShape: BrowShape = dbg?.brow && dbg.brow !== 'auto' ? dbg.brow : baseRecipe.brow
      const eyeShape: EyeShape =
        dbg?.eye && dbg.eye !== 'auto'
          ? dbg.eye
          : isSleepy || sp.blinkAlpha > 0.65
            ? 'closed_line'
            : cueName === 'celebrate' || cueName === 'ack' || cueName === 'happy_bounce'
              ? 'happy_arc'
              : baseRecipe.eye
      const mouthShape: MouthShape = dbg?.mouth && dbg.mouth !== 'auto' ? dbg.mouth : baseRecipe.mouth
      const showTears = typeof dbg?.tears === 'boolean' ? dbg.tears : baseRecipe.tears

      if (eyeShape === 'closed_line') {
        drawSymmetricGL('expr_cry_lash_r', EXPRESSION_META.cry.lash_r)
      } else if (eyeShape === 'happy_arc') {
        drawSymmetricGL('expr_rest_happy_lash_r', { x: 368, y: 416, w: 102, h: 60 })
      } else if (eyeShape === 'narrow_open') {
        drawSymmetricGL('expr_angry_eye_r', EXPRESSION_META.angry.eye_r)
        drawSymmetricGL('expr_angry_iris_r', EXPRESSION_META.angry.iris_r, sp.irisX, sp.irisY)
        drawSymmetricGL('expr_angry_lash_r', EXPRESSION_META.angry.lash_r)
      } else {
        drawSymmetricGL('expr_curious_eye_r', EXPRESSION_META.curious.eye_r)
        drawSymmetricGL('expr_curious_iris_r', EXPRESSION_META.curious.iris_r, sp.irisX, sp.irisY)
        drawSymmetricGL('expr_curious_lash_r', EXPRESSION_META.curious.lash_r)
      }

      if (browShape === 'angled_down') {
        drawSymmetricGL('expr_angry_brow_r', EXPRESSION_META.angry.brow_r, 0, 0, 0.04)
      } else if (browShape === 'outer_drop') {
        drawSymmetricGL('expr_sad_brow_r', EXPRESSION_META.sad.brow_r, 0, 0, -0.05)
      } else {
        drawSymmetricGL('brow_r', layerMap.brow_r, 0, browShape === 'high_arch' ? -8 : 0, 0.08)
      }

      const drawCenteredMouth = (imgKey: string, r: Rect, dy = 0) => {
        glRenderer!.draw(imgs[imgKey], {
          x: 515 - r.w / 2,
          y: r.y + dy,
          w: r.w,
          h: r.h,
          pivotX: headPivotX,
          pivotY: headPivotY,
          ty: headTy,
          rot: headRot,
          mode: 1,
          yaw: sp.yaw,
          pitch: sp.pitch,
          curve: 22,
        })
      }
      if (mouthShape === 'open_oval') {
        drawCenteredMouth('expr_curious_mouth', EXPRESSION_META.curious.mouth)
      } else if (mouthShape === 'wide_fang') {
        drawCenteredMouth('expr_angry_mouth', EXPRESSION_META.angry.mouth)
      } else if (mouthShape === 'cry_wide') {
        drawCenteredMouth('expr_cry_mouth', EXPRESSION_META.cry.mouth)
      } else if (mouthShape === 'wavy_closed') {
        drawCenteredMouth('expr_sad_mouth', EXPRESSION_META.sad.mouth, 2)
      } else {
        drawCenteredMouth('expr_rest_smile_mouth', { x: 478, y: 511, w: 74, h: 15 })
      }

      // Symmetric Whale Ear-Fins from single ear_fin.png (mirrored mathematically around X = 515)
      if (!hidden.ears) {
        const ef = layerMap.ear_fin
        const efMirrorX = 1030 - (ef.x + ef.w)
        glRenderer!.draw(imgs.ear_fin, {
          x: efMirrorX,
          y: ef.y,
          w: ef.w,
          h: ef.h,
          pivotX: 306,
          pivotY: 368,
          ty: headTy,
          rot: headRot - sp.earWiggle,
          scaleX: 1 + Math.max(0, sp.yaw) * 0.04 - Math.max(0, -sp.yaw) * 0.14,
          flipX: true,
          mode: 1,
          yaw: sp.yaw,
          pitch: sp.pitch,
          curve: 22,
        })
        glRenderer!.draw(imgs.ear_fin, {
          x: ef.x,
          y: ef.y,
          w: ef.w,
          h: ef.h,
          pivotX: 724,
          pivotY: 368,
          ty: headTy,
          rot: headRot + sp.earWiggle,
          scaleX: 1 + Math.max(0, -sp.yaw) * 0.04 - Math.max(0, sp.yaw) * 0.14,
          mode: 1,
          yaw: sp.yaw,
          pitch: sp.pitch,
          curve: 22,
        })
      }

      // Headband + Front Hair + Hairpin + Springy Ahoge
      if (!hidden.headwear) {
        const hw = layerMap.headwear
        glRenderer!.draw(imgs.headwear, {
          x: hw.x,
          y: hw.y,
          w: hw.w,
          h: hw.h,
          pivotX: headPivotX,
          pivotY: headPivotY,
          ty: headTy,
          rot: headRot,
          mode: 1,
          yaw: sp.yaw,
          pitch: sp.pitch,
          curve: 22,
        })
      }
      if (!hidden.hairpin) {
        const hp = layerMap.hairpin
        glRenderer!.draw(imgs.hairpin, {
          x: hp.x,
          y: hp.y,
          w: hp.w,
          h: hp.h,
          pivotX: headPivotX,
          pivotY: headPivotY,
          ty: headTy,
          rot: headRot + sp.earWiggle * 0.35,
          mode: 1,
          yaw: sp.yaw,
          pitch: sp.pitch,
          curve: 22,
        })
      }
      if (!hidden.front_hair) {
        const fh = layerMap.front_hair
        glRenderer!.draw(imgs.front_hair, {
          x: fh.x,
          y: fh.y,
          w: fh.w,
          h: fh.h,
          pivotX: headPivotX,
          pivotY: headPivotY,
          ty: headTy,
          rot: headRot,
          mode: 1,
          yaw: sp.yaw,
          pitch: sp.pitch,
          curve: 22,
          waveAmp: 4.5,
          wavePhase: sp.t * 2.2,
          hairLag: sp.hairLag * 0.75,
        })
      }
      if (!hidden.ahoge) {
        const ah = layerMap.ahoge
        glRenderer!.draw(imgs.ahoge, {
          x: ah.x,
          y: ah.y,
          w: ah.w,
          h: ah.h,
          pivotX: 492,
          pivotY: 138,
          ty: headTy,
          rot: headRot + sp.ahogeRot,
          mode: 1,
          yaw: sp.yaw,
          pitch: sp.pitch,
          curve: 22,
        })
      }

      // Tears above front_hair (also locked to head sphere)
      if (showTears) {
        const tRect = EXPRESSION_META.cry.tears
        glRenderer!.draw(imgs.expr_cry_tears, {
          x: tRect.x,
          y: tRect.y,
          w: tRect.w,
          h: tRect.h,
          pivotX: headPivotX,
          pivotY: headPivotY,
          ty: headTy,
          rot: headRot,
          mode: 1,
          yaw: sp.yaw,
          pitch: sp.pitch,
          curve: 22,
        })
      }

      // Foreground desk when coding
      if (showProps && isCoding && !cueName) {
        glRenderer!.draw(imgs.prop_desk, {
          x: 255,
          y: 680,
          w: 520,
          h: 382,
        })
      }

      rafId = requestAnimationFrame(render)
    }

    rafId = requestAnimationFrame(render)
    return () => {
      cancelAnimationFrame(rafId)
      glRenderer?.dispose()
    }
  }, [])

  const getZoneFromPointer = (e: React.PointerEvent<HTMLCanvasElement>): 'head' | 'body' => {
    const rect = e.currentTarget.getBoundingClientRect()
    const relY = (e.clientY - rect.top) / Math.max(1, rect.height)
    return relY < 0.54 ? 'head' : 'body'
  }

  return (
    <div
      className={
        size === 'stage'
          ? 'relative flex h-[320px] w-[350px] select-none items-center justify-center'
          : 'relative flex h-[200px] w-[220px] select-none items-center justify-center'
      }
    >
      <canvas
        ref={canvasRef}
        className="h-full w-full cursor-grab active:cursor-grabbing"
        onPointerDown={(e) => onZoneDown(getZoneFromPointer(e), e)}
        onPointerUp={(e) => onZoneUp(getZoneFromPointer(e), e)}
        onPointerCancel={(e) => onZoneCancel?.(getZoneFromPointer(e), e)}
        onPointerMove={(e) => onZoneMove(getZoneFromPointer(e), e)}
        onDoubleClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect()
          const relY = (e.clientY - rect.top) / Math.max(1, rect.height)
          onZoneDoubleClick(relY < 0.54 ? 'head' : 'body')
        }}
      />
    </div>
  )
}
