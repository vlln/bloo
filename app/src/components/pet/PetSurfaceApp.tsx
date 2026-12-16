import { useCallback, useEffect, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { invoke } from '@tauri-apps/api/core'
import { PaperPlaneRight as Send } from '@phosphor-icons/react'
import {
  checkGatewayHealth,
  connectGatewayStream,
  focusMainWindow,
  initGatewayDiscovery,
  isTauriRuntime,
  laneToPetGeometry,
  movePetWindow,
  openPetContextMenu,
  registerBodySurface,
  sendBodyInteraction,
  setPetHit,
  updateGatewayPresence,
  type BodyCapabilities,
  type BodyCuePayload,
  type PetLane,
  type PresenceState,
} from '../../lib/pet-gateway'
import { createWhale, type PetDrawFn, type PetZone } from './engine/whale.js'
import { Pet } from './engine/pet.js'
import { queryFullscreenSpace } from '../../lib/notifications'
import { DESKTOP_PET_BODY_CAPABILITIES } from '../../../../host/protocol/body-surface.mjs'
import { applyThemeSelection, readDarkTheme, readLightTheme } from '../../lib/theme'
import { readUiPrefs } from '../../lib/ui-prefs'
import { petLocale, petMessages } from './pet-text'

const EXPRESSION_PRESETS = new Set(['smile', 'happy', 'curious', 'shy', 'sad', 'focused'])

const PET_BODY_CAPABILITIES: BodyCapabilities = DESKTOP_PET_BODY_CAPABILITIES

function nowSec() {
  return performance.now() / 1000
}

function hitElement(el: HTMLElement | null, cursor: { x: number; y: number }): boolean {
  if (!el) return false
  const r = el.getBoundingClientRect()
  if (r.width <= 0 || r.height <= 0) return false
  return cursor.x >= r.left && cursor.x <= r.right && cursor.y >= r.top && cursor.y <= r.bottom
}

export function PetSurfaceApp() {
  const t = petMessages[petLocale()]
  const [presence, setPresence] = useState<PresenceState>({
    personaName: t.defaultPersonaName,
    coreState: 'idle',
    busy: false,
    running: false,
    dnd: false,
    activeTasks: 0,
  })
  const [whisper, setWhisper] = useState<{ text: string; taskId?: string } | null>(null)
  const [gazeEnabled, setGazeEnabled] = useState(() => {
    try { return window.localStorage.getItem('whale.pet.gaze') !== 'off' } catch { return true }
  })
  const [cursorHit, setCursorHit] = useState(false)
  const [quickText, setQuickText] = useState('')
  const [dragOver, setDragOver] = useState(false)

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const bubbleRef = useRef<HTMLButtonElement | null>(null)
  const pillRef = useRef<HTMLFormElement | null>(null)
  const petRef = useRef<Pet | null>(null)
  const drawRef = useRef<PetDrawFn | null>(null)
  const reqIdRef = useRef(1)

  const gazeRef = useRef(gazeEnabled)
  gazeRef.current = gazeEnabled
  const presenceRef = useRef(presence)
  presenceRef.current = presence
  const quickTextRef = useRef(quickText)
  quickTextRef.current = quickText
  const whisperRef = useRef(whisper)
  whisperRef.current = whisper

  const cursorRef = useRef({ x: -1000, y: -1000 })
  const hasGlobalCursorRef = useRef(false)
  const whisperTimerRef = useRef<number | null>(null)
  const regTimerRef = useRef<number | null>(null)
  const tapTimesRef = useRef<number[]>([])
  const lastPetReportRef = useRef(0)
  const composingRef = useRef(false)
  const compositionEndAtRef = useRef(0)

  useEffect(() => {
    const syncTheme = () => {
      const mode = readUiPrefs().colorMode
      const sysDark = typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches
      const isDark = mode === 'dark' || (mode === 'system' && sysDark)
      document.documentElement.classList.toggle('dark', isDark)
      applyThemeSelection(isDark, readLightTheme(), readDarkTheme())
    }
    syncTheme()
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)')
    mq?.addEventListener?.('change', syncTheme)
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === 'whale.pet.gaze') setGazeEnabled(ev.newValue !== 'off')
      if (!ev.key || ev.key.startsWith('whale.theme') || ev.key === 'whale.ui.prefs') syncTheme()
    }
    window.addEventListener('storage', onStorage)
    return () => {
      mq?.removeEventListener?.('change', syncTheme)
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  const showWhisper = useCallback((text: string, taskId?: string, durationMs = 5200) => {
    const trimmed = text.trim()
    if (!trimmed) return
    void queryFullscreenSpace().then((fullscreen) => {
      if (fullscreen) return
      setWhisper({ text: trimmed.slice(0, 48), taskId })
      if (whisperTimerRef.current) window.clearTimeout(whisperTimerRef.current)
      whisperTimerRef.current = window.setTimeout(() => setWhisper(null), durationMs)
    })
  }, [])

  const applyCue = useCallback((cue: BodyCuePayload) => {
    if (cue.whisper) {
      showWhisper(cue.whisper, cue.taskId, (cue.durationMs ?? 2600) + 2600)
    }
    const pet = petRef.current
    if (!pet) return
    const action = cue.resolvedCue
    if (!action) return
    const params = (cue.params && typeof cue.params === 'object' ? cue.params : {}) as Record<string, unknown>
    const time = nowSec()
    const durationMs = typeof cue.durationMs === 'number' && cue.durationMs > 0 ? cue.durationMs : undefined

    if (action === 'expression') {
      const preset = typeof params.preset === 'string' && EXPRESSION_PRESETS.has(params.preset)
        ? params.preset
        : typeof params.mood === 'string' && EXPRESSION_PRESETS.has(params.mood)
          ? params.mood
          : 'smile'
      const weight = typeof params.weight === 'number' ? params.weight : 1
      pet.request('expression', time, reqIdRef.current++, {
        preset,
        weight,
        duration_ms: durationMs ?? 5000,
      })
      return
    }

    if (action === 'set_energy') {
      const value = typeof params.value === 'number' ? params.value : 0.5
      pet.request('set_energy', time, reqIdRef.current++, {
        value,
        duration_ms: durationMs ?? 5000,
      })
      return
    }

    pet.request(action, time, reqIdRef.current++, {
      ...params,
      ...(durationMs !== undefined ? { duration_ms: durationMs } : {}),
    })

    if (typeof params.mood === 'string' && EXPRESSION_PRESETS.has(params.mood)) {
      pet.request('expression', time, reqIdRef.current++, {
        preset: params.mood,
        weight: 0.75,
        duration_ms: durationMs ?? 3500,
      })
    }
  }, [showWhisper])

  const applyPresence = useCallback((next: PresenceState) => {
    setPresence(next)
    const pet = petRef.current
    if (!pet) return
    const time = nowSec()
    const core = next.coreState || (next.dnd ? 'dnd' : next.busy ? 'working' : 'idle')

    if (core === 'dnd' || next.dnd || next.activity === 'sleeping') {
      pet.rest.lastActive = time - 120
      pet.request('set_energy', time, reqIdRef.current++, { value: 0.25, duration_ms: 15000 })
      return
    }

    if (core === 'working') {
      pet.rest.wakeUp(time)
      pet.request('expression', time, reqIdRef.current++, { preset: 'focused', weight: 0.7, duration_ms: 15000 })
      pet.request('set_energy', time, reqIdRef.current++, { value: 0.55, duration_ms: 15000 })
      return
    }

    if (core === 'waiting_user') {
      pet.rest.wakeUp(time)
      pet.request('expression', time, reqIdRef.current++, { preset: 'curious', weight: 0.7, duration_ms: 8000 })
      pet.request('tilt_head', time, reqIdRef.current++, { side: 'left', duration_ms: 2400 })
      return
    }

    if (next.mood && EXPRESSION_PRESETS.has(next.mood)) {
      pet.request('expression', time, reqIdRef.current++, { preset: next.mood, weight: 0.65, duration_ms: 6000 })
    }
  }, [])

  // 全局光标流（macOS CGEventTap / 轮询回退）：Rust 直接换算为窗口本地逻辑坐标 (lx, ly)。
  useEffect(() => {
    if (!isTauriRuntime()) return
    let disposed = false
    let unlisten: (() => void) | undefined
    void listen<{ x: number; y: number; lx?: number; ly?: number }>('pet://cursor', (event) => {
      hasGlobalCursorRef.current = true
      if (typeof event.payload.lx === 'number' && typeof event.payload.ly === 'number') {
        cursorRef.current = { x: event.payload.lx, y: event.payload.ly }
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

  // 原生右键菜单动作（勿扰 / 注视开关）。
  useEffect(() => {
    if (!isTauriRuntime()) return
    let disposed = false
    let unlisten: (() => void) | undefined
    void listen<{ id: string }>('pet://menu-action', (event) => {
      if (event.payload?.id === 'pet:toggle_dnd') {
        void updateGatewayPresence({ dnd: !presenceRef.current.dnd })
      } else if (event.payload?.id === 'pet:toggle_gaze') {
        setGazeEnabled((prev) => {
          const next = !prev
          try { window.localStorage.setItem('whale.pet.gaze', next ? 'on' : 'off') } catch {}
          return next
        })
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

  // Gateway 注册 + SSE 连接。
  useEffect(() => {
    let disposed = false
    let disconnect: (() => void) | null = null
    let lastRegistered = false

    const ensureRegistered = async () => {
      if (disposed) return
      try {
        const lane = petRef.current?.lane as PetLane | null | undefined
        await registerBodySurface(
          'desktop:pet',
          PET_BODY_CAPABILITIES,
          lane ? laneToPetGeometry(lane) : undefined,
        )
        lastRegistered = true
      } catch {
        lastRegistered = false
      }
    }

    const start = async () => {
      await initGatewayDiscovery()
      if (disposed) return
      await ensureRegistered()
      disconnect = connectGatewayStream({
        channelId: 'desktop:pet',
        onReady: (p) => {
          if (!disposed) {
            if (p.presence) applyPresence(p.presence)
            void ensureRegistered()
          }
        },
        onPresence: (p) => {
          if (!disposed) applyPresence(p)
        },
        onBodyCue: (cue) => {
          if (!disposed) applyCue(cue)
        },
        onOutbound: (record) => {
          if (disposed) return
          const target = record.targetChannel || record.channelId
          if (target && target !== 'desktop:pet' && target !== 'pet') return
          if (presenceRef.current.dnd) return
          if (record.text) {
            showWhisper(record.text, record.taskId, 4800)
          }
        },
        onSurfaceFocus: (ev) => {
          if (!disposed && ev.target === 'main') void focusMainWindow()
        },
        onError: () => {
          lastRegistered = false
        },
      })

      regTimerRef.current = window.setInterval(async () => {
        if (disposed || lastRegistered) return
        const h = await checkGatewayHealth()
        if (h.ok) await ensureRegistered()
      }, 6000)
    }

    void start()

    let unlistenDrop: (() => void) | undefined
    if (isTauriRuntime()) {
      void listen<string[]>('pet://file-drop', (event) => {
        const files = event.payload || []
        if (files.length === 0) return
        petRef.current?.request('nod', nowSec(), reqIdRef.current++)
        void sendBodyInteraction({
          kind: 'file_drop',
          tier: 'agent',
          surfaceId: 'desktop:pet',
          payload: { files },
        }).catch(() => {})
      }).then((fn) => {
        if (disposed) fn()
        else unlistenDrop = fn
      })
    }

    return () => {
      disposed = true
      disconnect?.()
      unlistenDrop?.()
      if (regTimerRef.current) window.clearInterval(regTimerRef.current)
      if (whisperTimerRef.current) window.clearTimeout(whisperTimerRef.current)
    }
  }, [applyCue, applyPresence, showWhisper])

  // 唯一 3D 渲染、物理、像素级命中穿透、6 分区手势与窗口走位/拖拽循环。
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    let disposed = false
    let rafId = 0
    const pet = new Pet()
    petRef.current = pet

    let draw: PetDrawFn | null = null
    let clickable = false
    let lastHoverHit = false
    let lastCursor = { x: -1000, y: -1000 }
    let lastMotion = nowSec()
    let nextDraw = 0
    let previousInterval = 0
    let prevMode = pet.mode
    let moving = false
    const native = isTauriRuntime()

    const reportInteraction = (kind: string, tier: 'reflex' | 'surface' | 'agent', zone: PetZone, count?: number) => {
      void sendBodyInteraction({
        kind,
        tier,
        surfaceId: 'desktop:pet',
        zone,
        ...(count ? { count } : {}),
      }).catch(() => {})
    }

    let lastGeometryKey = ''
    let geometryTimer: number | null = null
    const reportLaneGeometry = (lane: PetLane, immediate = false) => {
      const geo = laneToPetGeometry(lane)
      const key = `${geo.displayPx.width}x${geo.displayPx.height}:${geo.workAreaPx.left},${geo.workAreaPx.top},${geo.workAreaPx.width}x${geo.workAreaPx.height}:${geo.scale}:${geo.petFootPx.x},${geo.petFootPx.y}`
      if (key === lastGeometryKey) return
      const flush = () => {
        if (disposed) return
        lastGeometryKey = key
        void registerBodySurface('desktop:pet', PET_BODY_CAPABILITIES, geo).catch(() => {
          lastGeometryKey = ''
        })
      }
      if (geometryTimer) window.clearTimeout(geometryTimer)
      if (immediate) {
        geometryTimer = null
        flush()
      } else {
        geometryTimer = window.setTimeout(flush, 280)
      }
    }

    const syncWindowMove = (anchor: [number, number] | null, destination: [number, number] | null, horizontalOnly: boolean) => {
      if (!native || moving) return
      moving = true
      void movePetWindow({ anchor, destination, horizontalOnly })
        .then((lane) => {
          if (disposed) return
          if (lane) {
            pet.lane = lane
            // Report immediately on first lane query, debounced after drags/walks settle.
            reportLaneGeometry(lane, destination === null && anchor === null && !lastGeometryKey)
          }
        })
        .finally(() => {
          moving = false
        })
    }

    const onBlur = () => pet.up(nowSec(), true)
    window.addEventListener('blur', onBlur)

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
        if (native) {
          void invoke('pet_surface_ready').catch(() => {})
          syncWindowMove(null, null, false)
        }
      } catch (err) {
        console.error('[pet] failed to initialize 3D whale', err)
        return
      }

      const tick = (timestamp: number) => {
        if (disposed || !draw) return
        const time = timestamp / 1000
        const width = canvas.clientWidth
        const height = canvas.clientHeight
        if (width > 0 && height > 0) {
          const cursor = cursorRef.current
          if (Math.hypot(cursor.x - lastCursor.x, cursor.y - lastCursor.y) > 0.5) {
            lastMotion = time
            lastCursor = { ...cursor }
          }
          const near = Math.hypot(cursor.x / width - 0.5, cursor.y / height - 0.5) < 3.2
          const blink = time >= pet.nextBlink - 0.08 && time <= pet.nextBlink + 0.32
          const active =
            pet.mode !== 'idle' ||
            Boolean(pet.gestures.head) ||
            Boolean(pet.rest.wake) ||
            Boolean(pet.press) ||
            (near && time - lastMotion < 0.8) ||
            blink
          const interval = 1 / (active ? 60 : 30)
          const due = interval !== previousInterval || time + 0.002 >= nextDraw
          if (due) {
            if (interval !== previousInterval || time - nextDraw > interval) nextDraw = time
            nextDraw += interval
            previousInterval = interval

            const gazeX = gazeRef.current ? (cursor.x / width - 0.5) * 2 : 0
            const gazeY = gazeRef.current ? (0.47 - cursor.y / height) * 2 : 0
            const pose = pet.tick(Math.max(time, pet.since), gazeX, gazeY)
            const pixelHit = draw(pose, cursor, false)
            const point = pixelHit && !pet.press ? draw.hitCursor : cursor
            const region = pixelHit && !pet.press ? draw.region(point) : null
            pet.pointer(point.x, point.y, pixelHit, time, width, height, region)

            const domHit =
              (Boolean(whisperRef.current) && hitElement(bubbleRef.current, cursor)) ||
              ((lastHoverHit || Boolean(quickTextRef.current)) && hitElement(pillRef.current, cursor))
            const hoverHit = pixelHit || domHit || Boolean(pet.press)
            if (hoverHit !== lastHoverHit) {
              lastHoverHit = hoverHit
              setCursorHit(hoverHit)
            }

            const canClick = hoverHit || !hasGlobalCursorRef.current
            if (native && canClick !== clickable) {
              clickable = canClick
              void setPetHit(canClick)
            }
            canvas.style.cursor = pet.mode === 'drag' ? 'grabbing' : pixelHit ? 'grab' : 'default'

            // 将 Blueberry 原生识别出的抚摸（pat）直接桥接为 Body Surface 交互事件。
            if (pet.mode === 'pat' && prevMode !== 'pat') {
              const nowMs = Date.now()
              if (nowMs - lastPetReportRef.current > 6000) {
                lastPetReportRef.current = nowMs
                reportInteraction('pet', 'agent', pet.region)
              }
            }
            prevMode = pet.mode

            // 单一窗口移动通道：拖拽跟随或走位。
            if (pet.mode === 'drag' && pet.press) {
              syncWindowMove([pet.press.x, pet.press.y], null, false)
            } else if (pet.walk) {
              syncWindowMove(null, [pet.walk.x, pet.walk.y], pet.walk.horizontalOnly)
            }
          }
        }
        rafId = requestAnimationFrame(tick)
      }
      rafId = requestAnimationFrame(tick)
    }

    void boot()

    return () => {
      disposed = true
      if (geometryTimer) window.clearTimeout(geometryTimer)
      window.removeEventListener('blur', onBlur)
      cancelAnimationFrame(rafId)
      draw?.dispose()
      drawRef.current = null
      petRef.current = null
    }
  }, [])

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
    if (!draw(pet.tick(time, 0, 0), pt, true)) return
    const region = draw.region(pt)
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
        pet.up(time, false)
        return
      }
      pet.trackDrag(e.screenX, e.screenY, time)
      pet.pointer(pt.x, pt.y, true, time, canvas.clientWidth, canvas.clientHeight)
    }
  }

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return
    const pet = petRef.current
    if (!pet?.press) return
    const wasDrag = pet.mode === 'drag'
    const region = pet.press.region
    const short = nowSec() - pet.press.now < 0.6
    pet.up(nowSec(), false)
    if (!wasDrag && short) {
      const nowMs = Date.now()
      tapTimesRef.current = [...tapTimesRef.current.filter((ts) => nowMs - ts < 900), nowMs]
      if (tapTimesRef.current.length >= 3) {
        tapTimesRef.current = []
        void sendBodyInteraction({
          kind: 'poke',
          tier: 'agent',
          surfaceId: 'desktop:pet',
          zone: region,
          count: 3,
        }).catch(() => {})
      } else {
        void sendBodyInteraction({
          kind: 'tap',
          tier: 'reflex',
          surfaceId: 'desktop:pet',
          zone: region,
          count: 1,
        }).catch(() => {})
      }
    }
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
    if (!draw(pet.tick(nowSec(), 0, 0), pt, true)) return
    const region = draw.region(pt)
    void sendBodyInteraction({
      kind: 'activate',
      tier: 'surface',
      surfaceId: 'desktop:pet',
      zone: region,
    }).catch(() => {})
    void focusMainWindow()
  }

  const handleBubbleClick = () => {
    const taskId = whisper?.taskId
    setWhisper(null)
    void sendBodyInteraction({
      kind: 'bubble_click',
      tier: 'surface',
      surfaceId: 'desktop:pet',
      zone: 'bubble',
      payload: taskId ? { taskId } : undefined,
    }).catch(() => {})
    void focusMainWindow()
  }

  const handleDropFiles = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setDragOver(false)
    const files = Array.from(e.dataTransfer.files || []).map((f) => f.name).filter(Boolean)
    if (files.length === 0) return
    petRef.current?.request('nod', nowSec(), reqIdRef.current++)
    void sendBodyInteraction({
      kind: 'file_drop',
      tier: 'agent',
      surfaceId: 'desktop:pet',
      payload: { files },
    }).catch(() => {})
  }

  const handleQuickUtterance = async (e: React.FormEvent) => {
    e.preventDefault()
    if (composingRef.current || Date.now() - compositionEndAtRef.current < 80) return
    const text = quickText.trim()
    if (!text) return
    setQuickText('')
    petRef.current?.request('nod', nowSec(), reqIdRef.current++)
    await sendBodyInteraction({
      kind: 'utterance',
      tier: 'agent',
      surfaceId: 'desktop:pet',
      payload: { text },
    }).catch(() => {})
  }

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault()
        setDragOver(true)
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDropFiles}
      onContextMenu={(e) => {
        e.preventDefault()
        void openPetContextMenu(Boolean(presence.dnd), gazeEnabled)
      }}
      className="relative h-screen w-screen overflow-hidden bg-transparent select-none"
    >
      {dragOver && (
        <div className="pointer-events-none absolute inset-4 z-30 rounded-3xl border-2 border-dashed border-[#4e8fd9]/70 bg-[#e8f2fc]/35 backdrop-blur-xs" />
      )}

      {/* 3D VRM 身体画布：占满 252×336 参考视口，像素级穿透 */}
      <canvas
        ref={canvasRef}
        onPointerDown={handleCanvasPointerDown}
        onPointerMove={handleCanvasPointerMove}
        onPointerUp={handleCanvasPointerUp}
        onPointerCancel={handleCanvasCancel}
        onLostPointerCapture={handleCanvasCancel}
        onDoubleClick={handleCanvasDoubleClick}
        className="block h-full w-full"
      />

      {/* Liquid Glass Whisper Bubble */}
      {whisper && (
        <button
          ref={bubbleRef}
          type="button"
          onClick={handleBubbleClick}
          className="liquid-glass-menu absolute top-1.5 left-1/2 z-20 w-[calc(100%-10px)] max-w-[200px] -translate-x-1/2 cursor-pointer rounded-[14px] px-2.5 py-1.5 text-left text-[11.5px] leading-snug text-[var(--text-primary)] transition hover:brightness-[1.03]"
        >
          <p className="line-clamp-2">{whisper.text}</p>
        </button>
      )}

      {/* Hover quick-say pill */}
      <form
        ref={pillRef}
        onSubmit={handleQuickUtterance}
        className={`liquid-glass-menu absolute bottom-1.5 left-1/2 z-20 flex w-[calc(100%-12px)] max-w-[184px] -translate-x-1/2 items-center gap-1.5 rounded-full py-1 pl-2.5 pr-1 transition-opacity duration-200 ${
          cursorHit || quickText ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        <input
          type="text"
          value={quickText}
          onChange={(e) => setQuickText(e.target.value)}
          onCompositionStart={() => {
            composingRef.current = true
          }}
          onCompositionEnd={() => {
            composingRef.current = false
            compositionEndAtRef.current = Date.now()
          }}
          onKeyDown={(e) => {
            if (
              e.key === 'Enter' &&
              (e.nativeEvent.isComposing || e.keyCode === 229 || composingRef.current || Date.now() - compositionEndAtRef.current < 80)
            ) {
              e.preventDefault()
            }
          }}
          placeholder={t.inputPlaceholder}
          className="min-w-0 flex-1 bg-transparent text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
        />
        <button
          type="submit"
          aria-label={t.send}
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary)] text-white transition hover:brightness-110 cursor-pointer"
        >
          <Send className="h-2.5 w-2.5" />
        </button>
      </form>
    </div>
  )
}
