import { useCallback, useEffect, useRef, useState } from 'react'
import { Eye, Layers, RotateCcw, Sparkles } from 'lucide-react'
import {
  checkGatewayHealth,
  connectGatewayStream,
  initGatewayDiscovery,
  sendBodyCue,
  type BodyCuePayload,
  type PresenceState,
} from '../../lib/gateway'
import { Switch } from '../ui/switch'
import {
  PetBodyCanvas,
  type BaseAction,
  type BrowShape,
  type ExpressionKey,
  type EyeShape,
  type MouthShape,
  type PetDebugOverrides,
} from './PetBodyCanvas'

type StudioTab = 'parts' | 'compose' | 'actions'

const SOLO_PARTS: Array<{ id: string; label: string; group: string }> = [
  { id: 'face', label: '脸底', group: '身体' },
  { id: 'front_hair', label: '前发', group: '身体' },
  { id: 'ahoge', label: '呆毛', group: '身体' },
  { id: 'headwear', label: '发箍', group: '身体' },
  { id: 'ear_fin', label: '耳鳍', group: '身体' },
  { id: 'hairpin', label: '发卡', group: '身体' },
  { id: 'back_hair', label: '后发', group: '身体' },
  { id: 'dress', label: '女仆裙', group: '身体' },
  { id: 'tail', label: '鲸鱼尾', group: '身体' },
  { id: 'companion', label: '小鲸鱼', group: '身体' },
  { id: 'brow_flat_arch', label: '平拱眉', group: '眉形' },
  { id: 'brow_angled_down', label: '内压斜眉', group: '眉形' },
  { id: 'brow_outer_drop', label: '外垂眉', group: '眉形' },
  { id: 'eye_bright_open', label: '亮瞳眼眶', group: '眼型' },
  { id: 'iris_bright_open', label: '亮瞳虹膜', group: '眼型' },
  { id: 'eye_happy_arc', label: '弯月笑眼', group: '眼型' },
  { id: 'lash_closed_line', label: '闭眼睫毛', group: '眼型' },
  { id: 'mouth_gentle_smile', label: '温柔微笑嘴', group: '嘴型' },
  { id: 'mouth_wavy_closed', label: '波浪闭嘴', group: '嘴型' },
  { id: 'mouth_open_oval', label: '圆张嘴', group: '嘴型' },
  { id: 'mouth_wide_fang', label: '虎牙大张', group: '嘴型' },
  { id: 'mouth_cry_wide', label: '哭腔大张', group: '嘴型' },
  { id: 'tears_stream', label: '泪流特效', group: '特效' },
  { id: 'prop_desk', label: '书桌笔记本', group: '道具' },
  { id: 'prop_bed', label: '鲸鱼小床', group: '道具' },
  { id: 'prop_megaphone', label: '大喇叭', group: '道具' },
  { id: 'prop_mug', label: '鲸鱼杯', group: '道具' },
  { id: 'prop_baton', label: '指挥棒', group: '道具' },
]

const TOGGLE_LAYERS: Array<{ id: string; label: string }> = [
  { id: 'ahoge', label: '呆毛 (ahoge)' },
  { id: 'front_hair', label: '前发 (front_hair)' },
  { id: 'headwear', label: '发箍 (headband)' },
  { id: 'ears', label: '耳鳍 (ear_fin)' },
  { id: 'hairpin', label: '发卡 (hairpin)' },
  { id: 'back_hair', label: '后发 (back_hair)' },
  { id: 'dress', label: '女仆裙 (dress)' },
  { id: 'arms', label: '双臂 (arms)' },
  { id: 'tail', label: '鲸鱼尾 (tail)' },
  { id: 'companion', label: '小鲸鱼 (companion)' },
  { id: 'props', label: '道具与场景 (props)' },
]

const EXPRESSION_PRESETS: Array<{ id: ExpressionKey; label: string }> = [
  { id: 'rest', label: '默认 rest' },
  { id: 'curious', label: '好奇 curious' },
  { id: 'angry', label: '生气 angry' },
  { id: 'sad', label: '委屈 sad' },
  { id: 'cry', label: '大哭 cry' },
]

const BASE_ACTIONS: Array<{ id: BaseAction; label: string; desc: string }> = [
  { id: 'idle_breathe', label: 'idle_breathe', desc: '待机呼吸与轻摆尾' },
  { id: 'desk_work', label: 'desk_work', desc: '伏案敲击桌面' },
  { id: 'bed_rest', label: 'bed_rest', desc: '卧床闭眼休息' },
  { id: 'tilt_listen', label: 'tilt_listen', desc: '歪头注视倾听' },
]

const OVERLAY_CUES: Array<{ cue: string; category: BodyCuePayload['category']; label: string; whisper: string }> = [
  { cue: 'wave', category: 'greet', label: 'wave · 挥手', whisper: '早安呀~' },
  { cue: 'ack', category: 'ack', label: 'ack · 捧杯点头', whisper: '收到啦' },
  { cue: 'alert', category: 'alert', label: 'alert · 举大喇叭', whisper: '注意这里！' },
  { cue: 'celebrate', category: 'celebrate', label: 'celebrate · 挥指挥棒', whisper: '搞定啦！' },
]

export function PetStudioApp() {
  const [tab, setTab] = useState<StudioTab>('parts')
  const [presence, setPresence] = useState<PresenceState>({
    personaName: '鲸鱼娘',
    coreState: 'idle',
    busy: false,
    running: false,
    dnd: false,
    activeTasks: 0,
    motionSlot: 'idle',
    mood: 'calm',
  })
  const [activeCue, setActiveCue] = useState<BodyCuePayload | null>(null)
  const [pointerOffset, setPointerOffset] = useState({ x: 0, y: 0 })
  const [reflexPulse, setReflexPulse] = useState(0)
  const [showGrid, setShowGrid] = useState(true)
  const [syncGateway, setSyncGateway] = useState(false)
  const [connected, setConnected] = useState(false)
  const [debugOverrides, setDebugOverrides] = useState<PetDebugOverrides>({
    showCompanion: true,
    showProps: true,
    forceExpression: 'rest',
    brow: 'auto',
    eye: 'auto',
    mouth: 'auto',
    tears: 'auto',
    baseAction: 'idle_breathe',
    soloPart: null,
    hiddenLayers: {},
  })

  const cueTimerRef = useRef<number | null>(null)

  const triggerPreviewCue = useCallback((payload: BodyCuePayload) => {
    setActiveCue(payload)
    if (cueTimerRef.current) window.clearTimeout(cueTimerRef.current)
    cueTimerRef.current = window.setTimeout(() => {
      setActiveCue(null)
    }, payload.durationMs ?? 2800)
  }, [])

  useEffect(() => {
    let stop: (() => void) | undefined
    let disposed = false
    const init = async () => {
      await initGatewayDiscovery()
      if (disposed) return
      try {
        const health = await checkGatewayHealth()
        if (!disposed) {
          setConnected(true)
          if (health.presence) setPresence(health.presence)
        }
      } catch {
        setConnected(false)
      }
      stop = connectGatewayStream({
        onReady: () => setConnected(true),
        onBodyCue: (cue) => triggerPreviewCue(cue),
        onError: () => setConnected(false),
      })
    }
    void init()
    return () => {
      disposed = true
      stop?.()
      if (cueTimerRef.current) window.clearTimeout(cueTimerRef.current)
    }
  }, [triggerPreviewCue])

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden p-4 text-[var(--text-primary)] select-none">
      {/* Header */}
      <header className="mb-3 flex shrink-0 items-center justify-between px-1">
        <div className="flex items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface-solid)] text-[var(--accent-primary)] shadow-xs">
            <Sparkles className="h-3.5 w-3.5" />
          </span>
          <div>
            <h1 className="text-[14px] font-semibold tracking-tight">Pet Studio · 三层检视台</h1>
            <p className="text-[11px] text-[var(--text-secondary)]">
              底层部件 → 形状组合 → 身体动作 {connected ? '· Gateway 在线' : '· 离线预览'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            setActiveCue(null)
            setDebugOverrides({
              showCompanion: true,
              showProps: true,
              forceExpression: 'rest',
              brow: 'auto',
              eye: 'auto',
              mouth: 'auto',
              tears: 'auto',
              baseAction: 'idle_breathe',
              soloPart: null,
              hiddenLayers: {},
            })
          }}
          className="btn-glass-surface inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
        >
          <RotateCcw className="h-3 w-3" />
          <span>重置总装</span>
        </button>
      </header>

      {/* Main Split Body */}
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(300px,1fr)_360px] gap-4">
        {/* Left: Live Stage */}
        <div
          onPointerMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect()
            setPointerOffset({
              x: ((e.clientX - rect.left) / Math.max(1, rect.width) - 0.5) * 2,
              y: ((e.clientY - rect.top) / Math.max(1, rect.height) - 0.5) * 2,
            })
          }}
          onPointerLeave={() => setPointerOffset({ x: 0, y: 0 })}
          className="glass-surface relative flex flex-col items-center justify-center overflow-hidden rounded-[22px] p-5"
          style={
            showGrid
              ? {
                  backgroundImage: 'radial-gradient(rgba(53, 104, 171, 0.14) 1px, transparent 1px)',
                  backgroundSize: '18px 18px',
                }
              : undefined
          }
        >
          {debugOverrides.soloPart && (
            <div className="absolute top-3 left-3 flex items-center gap-2 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface-solid)]/90 px-3 py-1 text-[11px]">
              <Eye className="h-3 w-3 text-[var(--accent-primary)]" />
              <span>隔离检视: {debugOverrides.soloPart}</span>
              <button
                type="button"
                onClick={() => setDebugOverrides((d) => ({ ...d, soloPart: null }))}
                className="cursor-pointer font-medium text-[var(--accent-primary)] hover:underline"
              >
                返回总装
              </button>
            </div>
          )}

          <PetBodyCanvas
            size="stage"
            presence={presence}
            activeCue={activeCue}
            pointerOffset={pointerOffset}
            reflexPulse={reflexPulse}
            debugOverrides={debugOverrides}
            onZoneDown={() => setReflexPulse((n) => n + 1)}
            onZoneUp={() => {}}
            onZoneMove={() => {}}
            onZoneDoubleClick={() => setReflexPulse((n) => n + 1)}
          />
        </div>

        {/* Right: 3-Layer Tabbed Inspector */}
        <aside className="glass-surface flex min-h-0 flex-col overflow-hidden rounded-[22px]">
          <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-3 py-2.5">
            <div className="inline-flex rounded-[10px] bg-[var(--bg-track)] p-1">
              {(
                [
                  ['parts', '1. 部件'],
                  ['compose', '2. 组合'],
                  ['actions', '3. 动作'],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setTab(k)}
                  className={
                    tab === k
                      ? 'control-white-surface h-7 cursor-pointer rounded-[7px] px-3 text-[12px] font-medium'
                      : 'h-7 cursor-pointer rounded-[7px] px-3 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }
                >
                  {lbl}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setShowGrid((v) => !v)}
              title="参考网格"
              className={`flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border border-[var(--border-hairline)] ${
                showGrid ? 'bg-[var(--accent-soft)] text-[var(--accent-primary)]' : 'text-[var(--text-secondary)]'
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="scroll-hover flex-1 space-y-4 overflow-y-auto p-3.5">
            {tab === 'parts' && (
              <>
                <section className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                      单件隔离检视（无遮挡看原图）
                    </span>
                    {debugOverrides.soloPart && (
                      <button
                        type="button"
                        onClick={() => setDebugOverrides((d) => ({ ...d, soloPart: null }))}
                        className="cursor-pointer text-[11px] text-[var(--accent-primary)]"
                      >
                        退出隔离
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {SOLO_PARTS.map((part) => {
                      const active = debugOverrides.soloPart === part.id
                      return (
                        <button
                          key={part.id}
                          type="button"
                          onClick={() =>
                            setDebugOverrides((d) => ({
                              ...d,
                              soloPart: d.soloPart === part.id ? null : part.id,
                            }))
                          }
                          className={
                            active
                              ? 'h-7 cursor-pointer rounded-[8px] bg-[var(--accent-primary)] px-2 text-[11px] font-medium text-white'
                              : 'list-row-surface h-7 cursor-pointer rounded-[8px] px-2 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-pill)]'
                          }
                        >
                          {part.label}
                        </button>
                      )
                    })}
                  </div>
                </section>

                <section className="space-y-2">
                  <div className="text-[11px] font-medium text-[var(--text-secondary)]">
                    总装图层显隐（关闭前发可检查眉眼对齐）
                  </div>
                  <div className="space-y-1.5">
                    {TOGGLE_LAYERS.map((layer) => {
                      const visible = !debugOverrides.hiddenLayers?.[layer.id]
                      return (
                        <div
                          key={layer.id}
                          className="list-row-surface flex items-center justify-between rounded-[11px] px-3 py-1.5 text-[12px]"
                        >
                          <span>{layer.label}</span>
                          <Switch
                            checked={visible}
                            onCheckedChange={(checked) =>
                              setDebugOverrides((d) => ({
                                ...d,
                                soloPart: null,
                                hiddenLayers: { ...(d.hiddenLayers || {}), [layer.id]: !checked },
                              }))
                            }
                          />
                        </div>
                      )
                    })}
                  </div>
                </section>
              </>
            )}

            {tab === 'compose' && (
              <>
                <section className="space-y-2">
                  <div className="text-[11px] font-medium text-[var(--text-secondary)]">
                    几何形状拼装（纯形状，不含状态）
                  </div>
                  <div className="space-y-2">
                    <div className="space-y-1">
                      <span className="text-[11px] text-[var(--text-secondary)]">眉形</span>
                      <div className="grid grid-cols-2 gap-1.5">
                        {(
                          [
                            ['flat_arch', '平拱眉'],
                            ['high_arch', '高挑眉'],
                            ['angled_down', '内压斜眉'],
                            ['outer_drop', '外垂眉'],
                          ] as Array<[BrowShape, string]>
                        ).map(([id, lbl]) => (
                          <button
                            key={id}
                            type="button"
                            onClick={() => setDebugOverrides((d) => ({ ...d, soloPart: null, brow: id }))}
                            className={
                              debugOverrides.brow === id
                                ? 'h-7 cursor-pointer rounded-[8px] bg-[var(--accent-primary)] px-2 text-[11px] font-medium text-white'
                                : 'list-row-surface h-7 cursor-pointer rounded-[8px] px-2 text-[11px]'
                            }
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1">
                      <span className="text-[11px] text-[var(--text-secondary)]">眼型</span>
                      <div className="grid grid-cols-2 gap-1.5">
                        {(
                          [
                            ['bright_open', '亮瞳睁眼'],
                            ['narrow_open', '窄瞳睁眼'],
                            ['happy_arc', '弯月笑眼'],
                            ['closed_line', '闭眼线'],
                          ] as Array<[EyeShape, string]>
                        ).map(([id, lbl]) => (
                          <button
                            key={id}
                            type="button"
                            onClick={() => setDebugOverrides((d) => ({ ...d, soloPart: null, eye: id }))}
                            className={
                              debugOverrides.eye === id
                                ? 'h-7 cursor-pointer rounded-[8px] bg-[var(--accent-primary)] px-2 text-[11px] font-medium text-white'
                                : 'list-row-surface h-7 cursor-pointer rounded-[8px] px-2 text-[11px]'
                            }
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1">
                      <span className="text-[11px] text-[var(--text-secondary)]">嘴型</span>
                      <div className="grid grid-cols-2 gap-1.5">
                        {(
                          [
                            ['gentle_smile', '温柔微笑嘴'],
                            ['wavy_closed', '波浪闭嘴'],
                            ['open_oval', '圆张嘴'],
                            ['wide_fang', '虎牙大张'],
                            ['cry_wide', '哭腔大张'],
                          ] as Array<[MouthShape, string]>
                        ).map(([id, lbl]) => (
                          <button
                            key={id}
                            type="button"
                            onClick={() => setDebugOverrides((d) => ({ ...d, soloPart: null, mouth: id }))}
                            className={
                              debugOverrides.mouth === id
                                ? 'h-7 cursor-pointer rounded-[8px] bg-[var(--accent-primary)] px-2 text-[11px] font-medium text-white'
                                : 'list-row-surface h-7 cursor-pointer rounded-[8px] px-2 text-[11px]'
                            }
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="list-row-surface flex items-center justify-between rounded-[11px] px-3 py-1.5 text-[12px]">
                      <span>泪流特效 (tears_stream)</span>
                      <Switch
                        checked={debugOverrides.tears === true}
                        onCheckedChange={(checked) =>
                          setDebugOverrides((d) => ({ ...d, soloPart: null, tears: checked }))
                        }
                      />
                    </div>
                  </div>
                </section>

                <section className="space-y-2">
                  <div className="text-[11px] font-medium text-[var(--text-secondary)]">表情组合配方</div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {EXPRESSION_PRESETS.map((ex) => {
                      const active = debugOverrides.forceExpression === ex.id && debugOverrides.brow === 'auto'
                      return (
                        <button
                          key={ex.id}
                          type="button"
                          onClick={() =>
                            setDebugOverrides((d) => ({
                              ...d,
                              soloPart: null,
                              forceExpression: ex.id,
                              brow: 'auto',
                              eye: 'auto',
                              mouth: 'auto',
                              tears: 'auto',
                            }))
                          }
                          className={
                            active
                              ? 'h-7 cursor-pointer rounded-[8px] bg-[var(--accent-primary)] px-2 text-[11px] font-medium text-white'
                              : 'list-row-surface h-7 cursor-pointer rounded-[8px] px-2 text-[11px]'
                          }
                        >
                          {ex.label}
                        </button>
                      )
                    })}
                  </div>
                </section>
              </>
            )}

            {tab === 'actions' && (
              <>
                <section className="space-y-2">
                  <div className="text-[11px] font-medium text-[var(--text-secondary)]">
                    持续底座动作（Base Loop）
                  </div>
                  <div className="space-y-1.5">
                    {BASE_ACTIONS.map((act) => {
                      const active = (debugOverrides.baseAction || 'idle_breathe') === act.id
                      return (
                        <button
                          key={act.id}
                          type="button"
                          onClick={() =>
                            setDebugOverrides((d) => ({ ...d, soloPart: null, baseAction: act.id }))
                          }
                          className={
                            active
                              ? 'flex w-full cursor-pointer items-center justify-between rounded-[11px] bg-[var(--accent-primary)] px-3 py-2 text-left text-[12px] text-white'
                              : 'list-row-surface flex w-full cursor-pointer items-center justify-between rounded-[11px] px-3 py-2 text-left text-[12px] hover:bg-[var(--bg-pill)]'
                          }
                        >
                          <span className="font-medium">{act.label}</span>
                          <span className={active ? 'text-[11px] text-white/85' : 'text-[11px] text-[var(--text-secondary)]'}>
                            {act.desc}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </section>

                <section className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                      一次性叠播动作（Overlay Cue）
                    </span>
                    <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                      <input
                        type="checkbox"
                        checked={syncGateway}
                        onChange={(e) => setSyncGateway(e.target.checked)}
                      />
                      <span>同步发往桌面桌宠</span>
                    </label>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {OVERLAY_CUES.map((c) => (
                      <button
                        key={c.cue}
                        type="button"
                        onClick={() => {
                          setDebugOverrides((d) => ({ ...d, soloPart: null }))
                          const payload: BodyCuePayload = {
                            cue: c.cue,
                            category: c.category,
                            whisper: c.whisper,
                            durationMs: 2800,
                          }
                          triggerPreviewCue(payload)
                          if (syncGateway) {
                            void sendBodyCue(payload).catch(() => {})
                          }
                        }}
                        className="list-row-surface h-9 cursor-pointer rounded-[10px] px-2.5 text-left text-[12px] font-medium hover:bg-[var(--bg-pill)]"
                      >
                        {c.label}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => {
                        setDebugOverrides((d) => ({ ...d, soloPart: null }))
                        setReflexPulse((n) => n + 1)
                      }}
                      className="list-row-surface col-span-2 h-8 cursor-pointer rounded-[10px] px-2.5 text-[12px] font-medium hover:bg-[var(--bg-pill)]"
                    >
                      bounce · 轻跳弹回
                    </button>
                  </div>
                </section>
              </>
            )}
          </div>
        </aside>
      </div>
    </div>
  )
}
