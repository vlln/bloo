import { useCallback, useEffect, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { EyeOff, MessageSquare, Moon, Send } from 'lucide-react'
import {
  checkGatewayHealth,
  connectGatewayStream,
  focusMainWindow,
  initGatewayDiscovery,
  registerBodySurface,
  sendBodyInteraction,
  startWindowDragging,
  togglePetWindow,
  updateGatewayPresence,
  type BodyCapabilities,
  type BodyCuePayload,
  type PresenceState,
} from '../../lib/gateway'
import { PetBodyCanvas } from './PetBodyCanvas'

const PET_BODY_CAPABILITIES: BodyCapabilities = {
  coreStates: ['idle', 'working', 'waiting_user', 'dnd'],
  extendedActivities: ['thinking', 'coding', 'browsing', 'sleeping'],
  supportedMoods: ['calm', 'happy', 'concerned', 'tired'],
  supportsWhisper: true,
  supportedCues: [
    { name: 'wave', category: 'greet', channel: 'body', description: '轻挥手打招呼' },
    { name: 'ack', category: 'ack', channel: 'body', description: '捧起鲸鱼马克杯回应' },
    { name: 'alert', category: 'alert', channel: 'body', description: '举起大喇叭轻声提醒' },
    { name: 'celebrate', category: 'celebrate', channel: 'body', description: '挥动指挥棒庆祝' },
    { name: 'happy_bounce', category: 'emotion', channel: 'face', description: '开心轻晃与微笑' },
  ],
  supportedInteractions: ['activate', 'bubble_click', 'file_drop', 'utterance', 'tap', 'pet', 'poke'],
  interactionZones: ['head', 'body', 'bubble'],
}

export function PetSurfaceApp() {
  const [presence, setPresence] = useState<PresenceState>({
    personaName: '鲸鱼娘',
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
  const [reflexPulse, setReflexPulse] = useState(0)
  const [hovering, setHovering] = useState(false)
  const [quickText, setQuickText] = useState('')
  const [dragOver, setDragOver] = useState(false)

  const cueTimerRef = useRef<number | null>(null)
  const whisperTimerRef = useRef<number | null>(null)
  const tapTimesRef = useRef<number[]>([])
  const dragOriginRef = useRef<{ x: number; y: number; started: boolean } | null>(null)
  const petStrokeRef = useRef<{ startAt: number; distance: number; lastCooldownAt: number }>({
    startAt: 0,
    distance: 0,
    lastCooldownAt: 0,
  })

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

      registerBodySurface('desktop:pet', PET_BODY_CAPABILITIES).catch(() => {})

      stopStream = connectGatewayStream({
        onReady: (data) => {
          if (data.presence) setPresence(data.presence)
        },
        onPresence: (next) => {
          setPresence(next)
          if (next.coreState === 'waiting_user' && !next.dnd) {
            showWhisper('有需要你确认的进展哦', undefined, 5000)
          }
        },
        onBodyCue: (cue) => {
          triggerCue(cue)
        },
        onOutbound: (record) => {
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
        showWhisper(`收到 ${files.length} 个文件，我来看看`, undefined, 3200)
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
    }
  }, [showWhisper, triggerCue])

  const handlePointerMoveRoot = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const nx = ((e.clientX - rect.left) / Math.max(1, rect.width) - 0.5) * 2
    const ny = ((e.clientY - rect.top) / Math.max(1, rect.height) - 0.5) * 2
    setPointerOffset({ x: nx, y: ny })
  }

  const handleZoneDown = (_zone: 'head' | 'body', e: React.PointerEvent) => {
    if (e.button !== 0) return
    dragOriginRef.current = { x: e.clientX, y: e.clientY, started: false }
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
      showWhisper('唔，怎么啦？', undefined, 2800)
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
    if (origin && !origin.started && e.buttons === 1) {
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
      showWhisper('呼呼~ 谢谢摸头', undefined, 2600)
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
    showWhisper(`收到 ${files.length} 个文件，我来看看`, undefined, 3200)
    void sendBodyInteraction({
      kind: 'file_drop',
      tier: 'agent',
      surfaceId: 'desktop:pet',
      payload: { files },
    }).catch(() => {})
  }

  const handleQuickUtterance = async (e: React.FormEvent) => {
    e.preventDefault()
    const text = quickText.trim()
    if (!text) return
    setQuickText('')
    setReflexPulse((n) => n + 1)
    showWhisper('收到，这就去处理', undefined, 2600)
    await sendBodyInteraction({
      kind: 'utterance',
      tier: 'agent',
      surfaceId: 'desktop:pet',
      payload: { text },
    }).catch(() => {})
  }

  return (
    <div
      data-tauri-drag-region="deep"
      onPointerEnter={() => setHovering(true)}
      onPointerLeave={() => {
        setHovering(false)
        setPointerOffset({ x: 0, y: 0 })
        dragOriginRef.current = null
      }}
      onPointerMove={handlePointerMoveRoot}
      onDragOver={(e) => {
        e.preventDefault()
        setDragOver(true)
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDropFiles}
      className="relative flex h-screen w-screen flex-col items-center justify-end overflow-hidden bg-transparent pb-2 select-none"
    >
      {/* Hover quick controls (Focus main / DND / Hide pet) */}
      <div
        className={`absolute top-2 right-2 z-20 flex items-center gap-1 rounded-full border border-white/75 bg-white/82 px-1.5 py-1 shadow-[0_6px_14px_rgba(24,44,72,0.12),inset_0_1px_0_rgba(255,255,255,0.9)] backdrop-blur-md transition-opacity duration-200 ${
          hovering ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        <button
          type="button"
          onClick={() => void focusMainWindow()}
          title="打开主窗口"
          className="flex h-5 w-5 items-center justify-center rounded-full text-[#334b6b] transition hover:bg-[#e8f0fa]"
        >
          <MessageSquare className="h-3 w-3" />
        </button>
        <button
          type="button"
          onClick={() => void updateGatewayPresence({ dnd: !presence.dnd })}
          title={presence.dnd ? '退出勿扰' : '开启勿扰'}
          className={`flex h-5 w-5 items-center justify-center rounded-full transition ${
            presence.dnd ? 'bg-[#3d78c2] text-white' : 'text-[#334b6b] hover:bg-[#e8f0fa]'
          }`}
        >
          <Moon className="h-3 w-3" />
        </button>
        <button
          type="button"
          onClick={() => void togglePetWindow(false)}
          title="隐藏桌宠"
          className="flex h-5 w-5 items-center justify-center rounded-full text-[#334b6b] transition hover:bg-[#e8f0fa]"
        >
          <EyeOff className="h-3 w-3" />
        </button>
      </div>

      {/* Porcelain Glass Whisper Bubble */}
      {whisper && (
        <button
          type="button"
          onClick={handleBubbleClick}
          className="mb-1.5 max-w-[208px] cursor-pointer rounded-2xl border border-white/75 bg-white/82 px-3 py-1.5 text-left text-[12px] leading-snug text-[#1c2b40] shadow-[0_8px_20px_rgba(24,44,72,0.14),inset_0_1px_0_rgba(255,255,255,0.9)] backdrop-blur-md transition hover:bg-white/95"
          title="点击回到主窗口"
        >
          <p className="line-clamp-2">{whisper.text}</p>
        </button>
      )}

      {/* Drag-drop indicator halo */}
      {dragOver && (
        <div className="pointer-events-none absolute inset-4 rounded-3xl border-2 border-dashed border-[#4e8fd9]/70 bg-[#e8f2fc]/35 backdrop-blur-xs" />
      )}

      {/* Body Renderer */}
      <PetBodyCanvas
        presence={presence}
        activeCue={activeCue}
        pointerOffset={pointerOffset}
        reflexPulse={reflexPulse}
        onZoneDown={handleZoneDown}
        onZoneUp={handleZoneUp}
        onZoneMove={handleZoneMove}
        onZoneDoubleClick={handleZoneDoubleClick}
      />

      {/* Subtle hover quick-say pill */}
      <form
        onSubmit={handleQuickUtterance}
        className={`mt-0.5 flex w-[184px] items-center gap-1 rounded-full border border-white/75 bg-white/82 px-2.5 py-1 shadow-[0_6px_16px_rgba(24,44,72,0.12),inset_0_1px_0_rgba(255,255,255,0.9)] backdrop-blur-md transition-opacity duration-200 ${
          hovering || quickText ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        <input
          type="text"
          value={quickText}
          onChange={(e) => setQuickText(e.target.value)}
          placeholder="轻声说一句…"
          className="min-w-0 flex-1 bg-transparent text-[11px] text-[#1c2b40] placeholder:text-[#7c8ca3] focus:outline-none"
        />
        <button
          type="submit"
          aria-label="发送"
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#3d78c2] text-white transition hover:bg-[#2f66ab]"
        >
          <Send className="h-2.5 w-2.5" />
        </button>
      </form>
    </div>
  )
}
