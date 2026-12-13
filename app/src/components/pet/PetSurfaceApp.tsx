import { useCallback, useEffect, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { PaperPlaneRight as Send } from '@phosphor-icons/react'
import {
  checkGatewayHealth,
  connectGatewayStream,
  focusMainWindow,
  initGatewayDiscovery,
  isTauriRuntime,
  openPetContextMenu,
  registerBodySurface,
  sendBodyInteraction,
  startWindowDragging,
  updateGatewayPresence,
  updatePetHitRegions,
  type BodyCapabilities,
  type BodyCuePayload,
  type PetHitRect,
  type PresenceState,
} from '../../lib/pet-gateway'
import { PetBodyCanvas } from './PetBodyCanvas'
import { MOOD_EXPRESSIONS, PET_SUPPORTED_CUES } from './performance'
import { petLocale, petMessages } from './pet-text'

const PET_BODY_CAPABILITIES: BodyCapabilities = {
  coreStates: ['idle', 'working', 'waiting_user', 'dnd'],
  extendedActivities: ['thinking', 'coding', 'browsing', 'sleeping'],
  supportedMoods: Object.keys(MOOD_EXPRESSIONS),
  supportsWhisper: true,
  supportedCues: PET_SUPPORTED_CUES,
  supportedInteractions: ['activate', 'bubble_click', 'file_drop', 'utterance', 'tap', 'pet', 'poke'],
  interactionZones: ['head', 'body', 'bubble'],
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
    motionSlot: 'idle',
  })
  const [activeCue, setActiveCue] = useState<BodyCuePayload | null>(null)
  const [whisper, setWhisper] = useState<{ text: string; taskId?: string } | null>(null)
  const [pointerOffset, setPointerOffset] = useState({ x: 0, y: 0 })
  // 注视跟踪开关：右键菜单可关（状态持久化到 localStorage）；关闭时眼球/头部回正。
  const [gazeEnabled, setGazeEnabled] = useState(() => {
    try { return window.localStorage.getItem('whale.pet.gaze') !== 'off' } catch { return true }
  })
  const gazeRef = useRef(gazeEnabled)
  gazeRef.current = gazeEnabled
  useEffect(() => {
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === 'whale.pet.gaze') {
        const next = ev.newValue !== 'off'
        setGazeEnabled(next)
        if (!next) setPointerOffset({ x: 0, y: 0 })
      }
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])
  const [reflexPulse, setReflexPulse] = useState(0)
  const [cursorHit, setCursorHit] = useState(false)
  const [quickText, setQuickText] = useState('')
  const [dragOver, setDragOver] = useState(false)

  const cueTimerRef = useRef<number | null>(null)
  const whisperTimerRef = useRef<number | null>(null)
  const regTimerRef = useRef<number | null>(null)
  const tapTimesRef = useRef<number[]>([])
  const dragOriginRef = useRef<{ x: number; y: number; started: boolean } | null>(null)
  const petStrokeRef = useRef<{ startAt: number; distance: number; lastCooldownAt: number }>({
    startAt: 0,
    distance: 0,
    lastCooldownAt: 0,
  })
  const charRef = useRef<HTMLDivElement | null>(null)
  const bubbleRef = useRef<HTMLButtonElement | null>(null)
  const pillRef = useRef<HTMLFormElement | null>(null)
  /** 窗口在屏幕上的逻辑坐标（innerPosition / sf），onMoved + 慢速轮询刷新。 */
  const winPosRef = useRef({ x: 0, y: 0 })
  /** 最近一次全局光标 → hit 计算用的区域快照（与 Rust 侧同一套矩形）。 */
  const hitRegionsRef = useRef<PetHitRect[]>([])
  const composingRef = useRef(false)
  const compositionEndAtRef = useRef(0)
  const presenceRef = useRef(presence)
  presenceRef.current = presence

  const showWhisper = useCallback((text: string, taskId?: string, durationMs = 5200) => {
    const trimmed = text.trim()
    if (!trimmed) return
    setWhisper({ text: trimmed.slice(0, 48), taskId })
    if (whisperTimerRef.current) window.clearTimeout(whisperTimerRef.current)
    whisperTimerRef.current = window.setTimeout(() => {
      setWhisper(null)
    }, durationMs)
  }, [])

  const triggerCue = useCallback(
    (cue: BodyCuePayload) => {
      setActiveCue(cue)
      if (cue.whisper) {
        showWhisper(cue.whisper, cue.taskId, (cue.durationMs ?? 2600) + 2600)
      }
      if (cueTimerRef.current) window.clearTimeout(cueTimerRef.current)
      cueTimerRef.current = window.setTimeout(() => {
        setActiveCue(null)
      }, cue.durationMs ?? 2600)
    },
    [showWhisper],
  )

  /**
   * 角色本体命中区域 = canvas 包围盒按比例内缩（可调参数）。
   * canvas 是角色贴图的外接矩形，四周透明边大概各 13% 宽 / 6% 高；
   * 内缩量刻意偏小：宁可多一点可点空白，也不要点她头发却穿透过去。
   */
  const CHARACTER_INSET_X = 0.13
  const CHARACTER_INSET_TOP = 0.05
  const CHARACTER_INSET_BOTTOM = 0.02

  const computeRegions = useCallback((): PetHitRect[] => {
    const regions: PetHitRect[] = []
    const char = charRef.current?.getBoundingClientRect()
    if (char) {
      regions.push({
        x: char.x + char.width * CHARACTER_INSET_X,
        y: char.y + char.height * CHARACTER_INSET_TOP,
        w: char.width * (1 - CHARACTER_INSET_X * 2),
        h: char.height * (1 - CHARACTER_INSET_TOP - CHARACTER_INSET_BOTTOM),
      })
    }
    // 气泡出现时整块可点（点开回主窗口）；输入条常亮在底部，常驻可点。
    const bubble = whisper ? bubbleRef.current?.getBoundingClientRect() : null
    if (bubble) regions.push({ x: bubble.x, y: bubble.y, w: bubble.width, h: bubble.height })
    const pill = pillRef.current?.getBoundingClientRect()
    if (pill) regions.push({ x: pill.x, y: pill.y, w: pill.width, h: pill.height })
    return regions
  }, [whisper])

  // 可交互区域变化 → 同步给 Rust 做全局 hit-test（也保留本地快照供 hover 判断）。
  useEffect(() => {
    const regions = computeRegions()
    hitRegionsRef.current = regions
    void updatePetHitRegions(regions)
    // 首帧 DOM 尺寸可能还没就位，下一帧再校正一次。
    const raf = requestAnimationFrame(() => {
      const again = computeRegions()
      hitRegionsRef.current = again
      void updatePetHitRegions(again)
    })
    return () => cancelAnimationFrame(raf)
  }, [computeRegions])

  // 窗口屏幕位置缓存：innerPosition 是物理像素，除以 scaleFactor 得逻辑坐标，
  // 与 Rust 下发的 pet://cursor 逻辑坐标对齐。onMoved 刷新 + 慢速轮询兜底
  // （部分移动路径不触发 onMoved，如 macOS 空格切换吸附）。
  useEffect(() => {
    if (!isTauriRuntime()) return
    let disposed = false
    let unlistenMoved: (() => void) | undefined
    const win = getCurrentWindow()
    const refresh = async () => {
      try {
        const [pos, sf] = await Promise.all([win.innerPosition(), win.scaleFactor()])
        if (!disposed) winPosRef.current = { x: pos.x / sf, y: pos.y / sf }
      } catch {
        // 窗口还没建好，下一轮再试。
      }
    }
    void refresh()
    void win.onMoved(() => void refresh()).then((fn) => {
      if (disposed) fn()
      else unlistenMoved = fn
    })
    const poll = window.setInterval(refresh, 500)
    return () => {
      disposed = true
      unlistenMoved?.()
      window.clearInterval(poll)
    }
  }, [])

  // 全局光标 → 眼球/头部跟踪 + 可交互 hover。Rust 侧 rdev 事件驱动
  // （macOS 无「输入监控」权限时自动退到 ~40ms 轮询，接口一致）。
  // onPointerMove 的本地路径仍保留作低延迟补充；指针出窗靠这条全局流复位。
  useEffect(() => {
    if (!isTauriRuntime()) return
    let disposed = false
    let unlisten: (() => void) | undefined
    void listen<{ x: number; y: number }>('pet://cursor', (event) => {
      if (!gazeRef.current) {
        // 注视关闭：不做眼球跟踪，但仍要更新 hover 命中（穿透开关依赖它）。
        const dx0 = event.payload.x - winPosRef.current.x
        const dy0 = event.payload.y - winPosRef.current.y
        setCursorHit(hitRegionsRef.current.some(
          (r) => dx0 >= r.x && dx0 <= r.x + r.w && dy0 >= r.y && dy0 <= r.y + r.h,
        ))
        return
      }
      const dx = event.payload.x - winPosRef.current.x
      const dy = event.payload.y - winPosRef.current.y
      // 跟踪以窗口中心为原点归一化到 [-1,1]；光标远离时自动饱和回中。
      const nx = Math.max(-1, Math.min(1, (dx / Math.max(1, window.innerWidth) - 0.5) * 2))
      const ny = Math.max(-1, Math.min(1, (dy / Math.max(1, window.innerHeight) - 0.5) * 2))
      setPointerOffset((prev) => (Math.abs(prev.x - nx) > 0.004 || Math.abs(prev.y - ny) > 0.004 ? { x: nx, y: ny } : prev))
      const hit = hitRegionsRef.current.some(
        (r) => dx >= r.x && dx <= r.x + r.w && dy >= r.y && dy <= r.y + r.h,
      )
      setCursorHit(hit)
    }).then((fn) => {
      if (disposed) fn()
      else unlisten = fn
    })
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])

  // 右键原生菜单的 "toggle_dnd" 项经 Rust emit 回来（窗口类操作 Rust 侧已直接处理）。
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
        setPointerOffset({ x: 0, y: 0 })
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
    let stopStream: (() => void) | undefined
    let disposed = false

    const init = async () => {
      await initGatewayDiscovery()
      if (disposed) return

      try {
        const health = await checkGatewayHealth()
        if (!disposed && health.presence) {
          setPresence(health.presence)
        }
      } catch {
        // Offline tolerance: Gateway SSE will reconnect when available.
      }

      // body surface 注册：失败不能静默吞——注册只上报身体能力，不上报则
      // 服务端只有隐式注册的空壳能力记录。指数退避重试，成功后停止。
      let regAttempt = 0
      const scheduleRegister = (delayMs: number) => {
        if (disposed) return
        if (regTimerRef.current) window.clearTimeout(regTimerRef.current)
        regTimerRef.current = window.setTimeout(runRegister, delayMs)
      }
      const runRegister = async () => {
        if (disposed) return
        try {
          await registerBodySurface('desktop:pet', PET_BODY_CAPABILITIES)
          regAttempt = 0
        } catch (err) {
          regAttempt += 1
          console.warn('[pet] body surface register failed, retrying', { attempt: regAttempt, error: err })
          scheduleRegister(Math.min(30_000, 1000 * 2 ** Math.min(regAttempt, 5)))
        }
      }
      void runRegister()
      if (disposed) return

      stopStream = connectGatewayStream({
        // desktop:pet 身份计数在线状态；缺省 'web' 会让桌宠显示离线。
        channelId: 'desktop:pet',
        onError: () => {
          // 事件流断开后重连成功时服务端 bodySurfaces 可能已被重启清空；
          // 借 onReady 重新上报能力。这里 onError 触发时先排一次注册尝试，
          // 失败会自行退避重试。
          console.warn('[pet] gateway stream error, re-registering body surface')
          void runRegister()
        },
        onReady: (data) => {
          // 每次（重）连成功后补一次能力上报：隐式注册只有空壳能力，
          // 不覆盖则 supportedCues 等恒为空，cue 解析退化为无动作。
          void runRegister()
          if (data.presence) setPresence(data.presence)
        },
        onPresence: (next) => {
          setPresence(next)
        },
        onBodyCue: (cue) => {
          triggerCue(cue)
        },
        onOutbound: (record) => {
          const target = record.targetChannel || record.channelId
          if (target && target !== 'desktop:pet' && target !== 'pet') return
          if (presenceRef.current.dnd) return
          if (record.text) {
            showWhisper(record.text, record.taskId, 4800)
          }
        },
      })
    }

    void init()
    let unlistenDrop: (() => void) | undefined
    if ('__TAURI_INTERNALS__' in window) {
      void listen<string[]>('pet://file-drop', (event) => {
        const files = event.payload || []
        if (files.length === 0) return
        setReflexPulse((n) => n + 1)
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
      stopStream?.()
      unlistenDrop?.()
      if (cueTimerRef.current) window.clearTimeout(cueTimerRef.current)
      if (whisperTimerRef.current) window.clearTimeout(whisperTimerRef.current)
      if (regTimerRef.current) window.clearTimeout(regTimerRef.current)
    }
  }, [showWhisper, triggerCue])

  const handlePointerMoveRoot = (e: React.PointerEvent<HTMLDivElement>) => {
    // 窗口内的低延迟跟踪路径；窗口外的跟踪由 pet://cursor 全局流驱动。
    if (!gazeRef.current) return
    const rect = e.currentTarget.getBoundingClientRect()
    const nx = ((e.clientX - rect.left) / Math.max(1, rect.width) - 0.5) * 2
    const ny = ((e.clientY - rect.top) / Math.max(1, rect.height) - 0.5) * 2
    setPointerOffset({ x: nx, y: ny })
  }

  const handleZoneDown = (_zone: 'head' | 'body', e: React.PointerEvent) => {
    if (e.button !== 0) return
    // 隐式 setPointerCapture：保证 pointerup/pointercancel 一定回到 canvas，
    // dragOrigin 不会因松键发生在窗外而残留。
    e.currentTarget.setPointerCapture?.(e.pointerId)
    dragOriginRef.current = { x: e.clientX, y: e.clientY, started: false }
  }

  const handleZoneCancel = () => {
    dragOriginRef.current = null
  }

  const handleZoneUp = (zone: 'head' | 'body', e: React.PointerEvent) => {
    const origin = dragOriginRef.current
    dragOriginRef.current = null
    if (origin?.started || e.button !== 0) return

    // Layer 1: immediate local reflex
    setReflexPulse((n) => n + 1)

    // Layer 3 aggregation: 3+ rapid taps -> poke
    const now = Date.now()
    const recent = tapTimesRef.current.filter((t) => now - t < 2500)
    recent.push(now)
    tapTimesRef.current = recent
    if (recent.length >= 3) {
      tapTimesRef.current = []
      void sendBodyInteraction({
        kind: 'poke',
        tier: 'agent',
        surfaceId: 'desktop:pet',
        zone,
        count: 3,
      }).catch(() => {})
    }
  }

  const handleZoneMove = (zone: 'head' | 'body', e: React.PointerEvent) => {
    const origin = dragOriginRef.current
    // 不再要求 e.buttons===1：合成事件流（CGEvent 等自动化注入）常带
    // buttons:0 的 pointermove；origin 只可能由主键 pointerdown 建立，
    // 且 pointerup/cancel 经 capture 保证到达，足以区分「悬停移动」。
    if (origin && !origin.started) {
      const dist = Math.hypot(e.clientX - origin.x, e.clientY - origin.y)
      if (dist > 4) {
        origin.started = true
        dragOriginRef.current = null
        void startWindowDragging()
        return
      }
    }

    if (zone !== 'head' || e.buttons !== 0) return
    const now = Date.now()
    const st = petStrokeRef.current
    if (now - st.lastCooldownAt < 6000) return
    if (!st.startAt || now - st.startAt > 2400) {
      st.startAt = now
      st.distance = 0
    }
    st.distance += Math.hypot(e.movementX, e.movementY)
    if (st.distance >= 180 && now - st.startAt >= 900) {
      st.lastCooldownAt = now
      st.startAt = 0
      st.distance = 0
      setReflexPulse((n) => n + 1)
      void sendBodyInteraction({
        kind: 'pet',
        tier: 'agent',
        surfaceId: 'desktop:pet',
        zone: 'head',
        durationMs: 1400,
      }).catch(() => {})
    }
  }

  const handleZoneDoubleClick = () => {
    void sendBodyInteraction({
      kind: 'activate',
      tier: 'surface',
      surfaceId: 'desktop:pet',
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
    setReflexPulse((n) => n + 1)
    void sendBodyInteraction({
      kind: 'file_drop',
      tier: 'agent',
      surfaceId: 'desktop:pet',
      payload: { files },
    }).catch(() => {})
  }

  const handleQuickUtterance = async (e: React.FormEvent) => {
    e.preventDefault()
    // IME 组词中（或 compositionend 后 80ms 内）的 Enter 是确认候选词，不是发送。
    if (composingRef.current || Date.now() - compositionEndAtRef.current < 80) return
    const text = quickText.trim()
    if (!text) return
    setQuickText('')
    setReflexPulse((n) => n + 1)
    await sendBodyInteraction({
      kind: 'utterance',
      tier: 'agent',
      surfaceId: 'desktop:pet',
      payload: { text },
    }).catch(() => {})
  }

  return (
    <div
      onPointerMove={handlePointerMoveRoot}
      onDragOver={(e) => {
        e.preventDefault()
        setDragOver(true)
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDropFiles}
      className="relative flex h-screen w-screen flex-col items-center justify-end overflow-hidden bg-transparent pb-2 select-none"
    >
      {/* Drag-drop indicator halo */}
      {dragOver && (
        <div className="pointer-events-none absolute inset-4 rounded-3xl border-2 border-dashed border-[#4e8fd9]/70 bg-[#e8f2fc]/35 backdrop-blur-xs" />
      )}

      {/* Body Renderer：拖拽改成 JS 手动（zone down 超 4px 位移后 startDragging），
          右键弹原生菜单；点击穿透由全局 hit-test 驱动，窗口整体不设 drag-region。 */}
      <div
        ref={charRef}
        className="relative"
        onContextMenu={(e) => {
          e.preventDefault()
          void openPetContextMenu(Boolean(presence.dnd), gazeEnabled)
        }}
      >
        {/* Porcelain Glass Whisper Bubble：紧贴角色头顶，不再悬空在窗口顶部。 */}
        {whisper && (
          <button
            ref={bubbleRef}
            type="button"
            onClick={handleBubbleClick}
            className="absolute bottom-[90%] left-1/2 z-20 w-[204px] -translate-x-1/2 cursor-pointer rounded-2xl border border-white/75 bg-white/86 px-3 py-1.5 text-left text-[12px] leading-snug text-[#1c2b40] shadow-[0_8px_20px_rgba(24,44,72,0.14),inset_0_1px_0_rgba(255,255,255,0.9)] backdrop-blur-md transition hover:bg-white/95"
            title={t.bubbleHint}
          >
            <p className="line-clamp-2">{whisper.text}</p>
          </button>
        )}
        <PetBodyCanvas
          presence={presence}
          activeCue={activeCue}
          pointerOffset={pointerOffset}
          reflexPulse={reflexPulse}
          onZoneDown={handleZoneDown}
          onZoneUp={handleZoneUp}
          onZoneMove={handleZoneMove}
          onZoneCancel={handleZoneCancel}
          onZoneDoubleClick={handleZoneDoubleClick}
          onFirstFrame={() => {
            // Reveal happens only when real pixels exist — the white-rectangle flash was
            // the window showing before the first composited rig frame.
            void invoke('pet_surface_ready').catch(() => {})
          }}
        />
      </div>

      {/* Subtle hover quick-say pill：光标进入任一可交互区域时浮现
          （穿透模式下 enter/leave 不可靠，hover 由全局光标流计算）。 */}
      <form
        ref={pillRef}
        onSubmit={handleQuickUtterance}
        className={`mt-0.5 flex w-[184px] items-center gap-1 rounded-full border border-white/75 bg-white/82 px-2.5 py-1 shadow-[0_6px_16px_rgba(24,44,72,0.12),inset_0_1px_0_rgba(255,255,255,0.9)] backdrop-blur-md transition-opacity duration-200 ${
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
            // 中文输入法确认候选词的 Enter 不能触发 form submit。
            if (
              e.key === 'Enter' &&
              (e.nativeEvent.isComposing || e.keyCode === 229 || composingRef.current || Date.now() - compositionEndAtRef.current < 80)
            ) {
              e.preventDefault()
            }
          }}
          placeholder={t.inputPlaceholder}
          className="min-w-0 flex-1 bg-transparent text-[11px] text-[#1c2b40] placeholder:text-[#7c8ca3] focus:outline-none"
        />
        <button
          type="submit"
          aria-label={t.send}
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#3d78c2] text-white transition hover:bg-[#2f66ab]"
        >
          <Send className="h-2.5 w-2.5" />
        </button>
      </form>
    </div>
  )
}
