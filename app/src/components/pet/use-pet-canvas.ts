import { useEffect, useRef, useState, type RefObject } from 'react'
import { listen } from '@tauri-apps/api/event'
import { invoke } from '@tauri-apps/api/core'
import {
  focusMainWindow, isTauriRuntime, setPetHit, type PresenceState,
} from '../../lib/pet-gateway'
import { createWhale, type PetDrawFn } from './engine/whale.js'
import { Pet } from './engine/pet.js'
import { createTouchReporter, isQuiet, nowSec } from './pet-runtime'
import { createWindowMotion } from './pet-window'

function hitElement(el: HTMLElement | null, cursor: { x: number; y: number }): boolean {
  if (!el) return false
  const r = el.getBoundingClientRect()
  if (r.width <= 0 || r.height <= 0) return false
  return cursor.x >= r.left && cursor.x <= r.right && cursor.y >= r.top && cursor.y <= r.bottom
}

export function usePetCanvas(
  petRef: RefObject<Pet | null>,
  presenceRef: RefObject<PresenceState>,
  gazeEnabled: boolean,
  reportGeometry: () => void,
) {
  const [cursorHit, setCursorHit] = useState(false)
  const [canvasReady, setCanvasReady] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const [hitFailed, setHitFailed] = useState(false)
  const statusRef = useRef<HTMLDivElement | null>(null)
  const retryRef = useRef<HTMLButtonElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const bubbleRef = useRef<HTMLButtonElement | null>(null)
  const pillRef = useRef<HTMLFormElement | null>(null)
  const drawRef = useRef<PetDrawFn | null>(null)
  const gazeRef = useRef(gazeEnabled)
  gazeRef.current = gazeEnabled
  const cursorRef = useRef({ x: -1000, y: -1000 })
  const hasGlobalCursorRef = useRef(false)
  const [report] = useState(createTouchReporter)

  // 全局光标流（macOS CGEventTap / 轮询回退）：Rust 直接换算为窗口本地逻辑坐标 (lx, ly)。
  useEffect(() => {
    if (!isTauriRuntime()) return
    let disposed = false
    let unlisten: (() => void) | undefined
    let retryHit: boolean | undefined
    void listen<{ x: number; y: number; lx?: number; ly?: number }>('pet://cursor', (event) => {
      hasGlobalCursorRef.current = true
      if (typeof event.payload.lx === 'number' && typeof event.payload.ly === 'number') {
        cursorRef.current = { x: event.payload.lx, y: event.payload.ly }
        if (retryRef.current) {
          const hit = hitElement(retryRef.current, cursorRef.current)
          if (retryHit !== hit) void setPetHit(hit, setHitFailed)
          retryHit = hit
        } else retryHit = undefined
      }
    }).then((fn) => {
      if (disposed) fn()
      else unlisten = fn
    })
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])

  useEffect(() => {
    if (!loadFailed) return
    if (isTauriRuntime()) {
      void invoke('pet_surface_ready').catch(error => console.error('[pet] reveal failed', error))
    }
    retryRef.current?.focus()
    if (isTauriRuntime()) void setPetHit(!hasGlobalCursorRef.current ||
      hitElement(retryRef.current, cursorRef.current), setHitFailed)
  }, [loadFailed])

  // 唯一 3D 渲染、物理、像素级命中穿透、分区手势与窗口走位/拖拽循环。
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || loadFailed) return
    let disposed = false
    let rafId = 0
    const pet = new Pet()
    petRef.current = pet
    setCursorHit(false)
    pet.setQuiet(isQuiet(presenceRef.current), nowSec())
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const syncMotion = () => { pet.reducedMotion = motion.matches }
    syncMotion()
    motion.addEventListener('change', syncMotion)

    let draw: PetDrawFn | null = null
    let clickable: boolean | undefined
    let lastHoverHit = false
    let lastCursor = { x: -1000, y: -1000 }
    let lastMotion = nowSec()
    let nextDraw = 0
    let previousInterval = 0
    let prevMode = pet.mode
    const native = isTauriRuntime()
    const windowMotion = native ? createWindowMotion(pet, reportGeometry) : null

    const onBlur = () => pet.up(nowSec(), true)
    window.addEventListener('blur', onBlur)
    const onLost = () => setLoadFailed(true)
    canvas.addEventListener('webglcontextlost', onLost)

    const boot = async () => {
      try {
        const created = await createWhale(canvas)
        if (disposed) {
          created.dispose()
          return
        }
        draw = created
        drawRef.current = created
        const neutral = pet.tick(nowSec(), 0, 0)
        created(neutral, { x: canvas.clientWidth / 2, y: canvas.clientHeight / 2 }, false)
        setCanvasReady(true)
        if (native) {
          void invoke('pet_surface_ready').catch(error => console.error('[pet] reveal failed', error))
          windowMotion?.start()
        }
      } catch (err) {
        if (disposed) return
        console.error('[pet] failed to initialize 3D whale', err)
        setLoadFailed(true)
        return
      }

      const tick = (timestamp: number) => {
        if (disposed || !draw) return
        const time = timestamp / 1000
        if (nextDraw && time - nextDraw > 2) {
          pet.up(time, true)
          windowMotion?.refresh()
          clickable = undefined
        }
        const width = canvas.clientWidth
        const height = canvas.clientHeight
        if (width > 0 && height > 0) {
          const cursor = cursorRef.current
          if (Math.hypot(cursor.x - lastCursor.x, cursor.y - lastCursor.y) > 0.5) {
            lastMotion = time
            lastCursor = { ...cursor }
          }
          const near = Math.hypot(cursor.x / width - 0.5, cursor.y / height - 0.5) < 3.2
          const interval = 1 / pet.drawRate(time, near && time - lastMotion < 0.8)
          const due = interval !== previousInterval || time + 0.002 >= nextDraw
          if (due) {
            if (interval !== previousInterval || time - nextDraw > interval) nextDraw = time
            nextDraw += interval
            previousInterval = interval

            const gazeX = gazeRef.current ? (cursor.x / width - 0.5) * 2 : 0
            const gazeY = gazeRef.current ? (0.47 - cursor.y / height) * 2 : 0
            const pose = pet.tick(Math.max(time, pet.since), gazeX, gazeY)
            const pixelHit = draw(pose, cursor, false)
            pet.present()
            const point = pixelHit && !pet.press ? draw.hitCursor : cursor
            const region = pixelHit && !pet.press ? draw.region(point, true) : null
            const stroke = pet.pointer(point.x, point.y, pixelHit, time, width, height, region)
            if (stroke) report.stroke(stroke, time)

            const pill = pillRef.current
            const pillVisible = pill?.dataset.visible === 'true' || pill?.matches(':focus-within')
            const domHit = hitElement(bubbleRef.current, cursor) || hitElement(statusRef.current, cursor) ||
              (pillVisible && hitElement(pill, cursor))
            const hoverHit = pixelHit || domHit || Boolean(pet.press)
            if (hoverHit !== lastHoverHit) {
              lastHoverHit = hoverHit
              setCursorHit(hoverHit)
            }

            const canClick = hoverHit || !hasGlobalCursorRef.current
            if (native && canClick !== clickable) {
              clickable = canClick
              void setPetHit(canClick, setHitFailed)
            }
            canvas.style.cursor = pet.mode === 'drag' ? 'grabbing' : pixelHit ? 'grab' : 'default'

            windowMotion?.update(time, prevMode)
            prevMode = pet.mode
          }
        }
        rafId = requestAnimationFrame(tick)
      }
      rafId = requestAnimationFrame(tick)
    }

    void boot()

    return () => {
      disposed = true
      windowMotion?.dispose()
      window.removeEventListener('blur', onBlur)
      motion.removeEventListener('change', syncMotion)
      canvas.removeEventListener('webglcontextlost', onLost)
      cancelAnimationFrame(rafId)
      pet.stopWalking(nowSec())
      pet.cancelPending()
      draw?.dispose()
      drawRef.current = null
      setCanvasReady(false)
      petRef.current = null
    }
  }, [loadFailed, petRef, presenceRef, report, reportGeometry])

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!e.isPrimary || e.button !== 0) return
    const pet = petRef.current
    const draw = drawRef.current
    const canvas = canvasRef.current
    if (!pet || !draw || !canvas) return
    const rect = canvas.getBoundingClientRect()
    const pt = { x: e.clientX - rect.left, y: e.clientY - rect.top }
    cursorRef.current = pt
    const time = nowSec()
    const region = draw.pick(pet.tick(time, 0, 0), pt)
    if (!region) return
    pet.down(pt.x, pt.y, time, region)
    pet.trackDrag(e.screenX, e.screenY, time)
    canvas.setPointerCapture(e.pointerId)
  }

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pet = petRef.current
    const canvas = canvasRef.current
    if (!canvas) return
    const rect = canvas.getBoundingClientRect()
    const pt = { x: e.clientX - rect.left, y: e.clientY - rect.top }
    cursorRef.current = pt
    if (pet?.press) {
      const time = nowSec()
      if ((e.buttons & 1) === 0) {
        report.tap(pet.up(time), time)
        return
      }
      pet.trackDrag(e.screenX, e.screenY, time)
      pet.pointer(pt.x, pt.y, true, time, canvas.clientWidth, canvas.clientHeight)
    }
  }

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return
    const pet = petRef.current
    if (!pet) return
    const time = nowSec()
    report.tap(pet.up(time), time)
  }

  const handleCanvasCancel = () => {
    petRef.current?.up(nowSec(), true)
  }

  const handleCanvasDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const pet = petRef.current
    const draw = drawRef.current
    const canvas = canvasRef.current
    if (!pet || !draw || !canvas) return
    const rect = canvas.getBoundingClientRect()
    const pt = { x: e.clientX - rect.left, y: e.clientY - rect.top }
    const region = draw.pick(pet.tick(nowSec(), 0, 0), pt)
    if (!region) return
    report.activate(region)
    void focusMainWindow()
  }

  return {
    canvasRef, bubbleRef, pillRef, statusRef, retryRef,
    cursorHit, canvasReady, loadFailed, hitFailed,
    retry: () => setLoadFailed(false),
    pointerHandlers: {
      onPointerDown: handleCanvasPointerDown,
      onPointerMove: handleCanvasPointerMove,
      onPointerUp: handleCanvasPointerUp,
      onPointerCancel: handleCanvasCancel,
      onLostPointerCapture: handleCanvasCancel,
      onDoubleClick: handleCanvasDoubleClick,
    },
  }
}
