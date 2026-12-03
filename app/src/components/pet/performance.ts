/**
 * 状态 / cue → 表现 的映射表与解析函数（纯数据 + 纯函数，不碰 WebGL）。
 * 渲染器每帧只调用 resolvePerformance() 读结果；加动作、改表情配方只改这里。
 * cue 名必须与注册给宿主的 supportedCues 一致——PET_SUPPORTED_CUES 就从本表派生。
 */
import type { BodyCuePayload, CueCategory, PresenceState } from '../../lib/pet-gateway'
import type { BaseAction, ExpressionKey, EyeShape } from './rig-data'

export type ArmPose = 'rest' | 'type' | 'wave' | 'raise' | 'hold'
export type HandProp = 'megaphone' | 'mug' | 'baton'
export type Scene = 'desk' | 'bed'

/** 手臂姿势的摆角：angle = base - amp·sin(freq·t + phase)，左臂镜像取负。 */
export const ARM_POSES: Record<ArmPose, { base: number; amp: number; freq: number; phaseR: number }> = {
  rest: { base: 0.04, amp: 0.035, freq: 1.8, phaseR: 0 },
  type: { base: 0.18, amp: 0.05, freq: 8, phaseR: -Math.PI / 2 },
  wave: { base: 0.78, amp: 0.22, freq: 7.5, phaseR: 0 },
  raise: { base: 0.56, amp: 0.06, freq: 5, phaseR: Math.PI },
  hold: { base: 0.36, amp: 0, freq: 0, phaseR: 0 },
}

export function armAngle(pose: ArmPose, side: 'l' | 'r', t: number) {
  const p = ARM_POSES[pose]
  const a = p.base - p.amp * Math.sin(p.freq * t + (side === 'r' ? p.phaseR : 0))
  return side === 'l' ? -a : a
}

interface BaseSpec {
  expression?: ExpressionKey
  armL: ArmPose
  armR: ArmPose
  scene?: Scene
  headTilt: number
  look?: { yaw: number; pitch: number }
  eyesClosed?: boolean
}

export const BASE_ACTIONS: Record<BaseAction, BaseSpec> = {
  idle_breathe: { armL: 'rest', armR: 'rest', headTilt: 0 },
  desk_work: { armL: 'type', armR: 'type', scene: 'desk', headTilt: 0 },
  bed_rest: { armL: 'rest', armR: 'rest', scene: 'bed', headTilt: 0.04, look: { yaw: 0, pitch: 0.25 }, eyesClosed: true },
  tilt_listen: { expression: 'curious', armL: 'rest', armR: 'rest', headTilt: -0.075, look: { yaw: -0.25, pitch: 0 } },
}

export interface CueSpec {
  category: CueCategory
  channel: 'body' | 'face'
  description: string
  expression?: ExpressionKey
  eye?: EyeShape
  armL?: ArmPose
  armR?: ArmPose
  propL?: HandProp
  propR?: HandProp
  earExcited?: boolean
}

export const CUE_PERFORMANCES: Record<string, CueSpec> = {
  wave: { category: 'greet', channel: 'body', description: '轻挥手打招呼', expression: 'curious', armL: 'wave', earExcited: true },
  ack: { category: 'ack', channel: 'body', description: '捧起鲸鱼马克杯回应', expression: 'curious', eye: 'happy_arc', armR: 'hold', propR: 'mug' },
  alert: { category: 'alert', channel: 'body', description: '举起大喇叭轻声提醒', expression: 'angry', armR: 'raise', propR: 'megaphone' },
  celebrate: { category: 'celebrate', channel: 'body', description: '挥动指挥棒庆祝', expression: 'curious', eye: 'happy_arc', armL: 'wave', propL: 'baton', earExcited: true },
  happy_bounce: { category: 'emotion', channel: 'face', description: '开心轻晃与微笑', eye: 'happy_arc' },
}

export const PET_SUPPORTED_CUES = Object.entries(CUE_PERFORMANCES).map(([name, { category, channel, description }]) => ({
  name,
  category,
  channel,
  description,
}))

export const MOOD_EXPRESSIONS: Record<string, ExpressionKey> = {
  calm: 'rest',
  happy: 'curious',
  concerned: 'sad',
  tired: 'sad',
}

export interface Performance {
  baseAction: BaseAction
  expression: ExpressionKey
  eye?: EyeShape
  armL: ArmPose
  armR: ArmPose
  propL?: HandProp
  propR?: HandProp
  scene?: Scene
  headTilt: number
  look: { yaw: number; pitch: number }
  eyesClosed: boolean
  earExcited: boolean
  working: boolean
  speed: number
}

function coreStateOf(p: PresenceState) {
  return p.coreState || (p.dnd ? 'dnd' : p.busy ? 'working' : 'idle')
}

export function resolveBaseAction(p: PresenceState): BaseAction {
  const coreState = coreStateOf(p)
  if (coreState === 'dnd' || p.dnd || p.activity === 'sleeping') return 'bed_rest'
  if (coreState === 'working' && (p.activity === 'coding' || p.motionSlot === 'working')) return 'desk_work'
  if (coreState === 'waiting_user') return 'tilt_listen'
  return 'idle_breathe'
}

/** 有可演的 cue 时，cue 覆盖手臂/道具/表情，并收起场景道具（桌子、床）；播完回基础动作。 */
export function resolvePerformance(p: PresenceState, cue: BodyCuePayload | null, forcedAction?: BaseAction | null): Performance {
  const natural = resolveBaseAction(p)
  const baseAction = forcedAction || natural
  const base = BASE_ACTIONS[baseAction]
  const cueName = cue ? (cue.resolvedCue ?? null) : null
  const spec = cueName ? CUE_PERFORMANCES[cueName] : undefined
  const cueMood = typeof cue?.params?.mood === 'string' ? cue.params.mood : undefined
  const expression =
    spec?.expression ??
    (cueMood ? MOOD_EXPRESSIONS[cueMood] : undefined) ??
    base.expression ??
    (p.mood ? MOOD_EXPRESSIONS[p.mood] : undefined) ??
    'rest'
  const working = forcedAction ? forcedAction === 'desk_work' : natural !== 'bed_rest' && coreStateOf(p) === 'working'
  return {
    baseAction,
    expression,
    eye: spec?.eye,
    armL: spec?.armL ?? base.armL,
    armR: spec?.armR ?? base.armR,
    propL: spec?.propL,
    propR: spec?.propR,
    scene: spec ? undefined : base.scene,
    headTilt: base.headTilt,
    look: base.look ?? { yaw: 0, pitch: 0 },
    eyesClosed: Boolean(base.eyesClosed),
    earExcited: Boolean(spec?.earExcited) || expression === 'curious',
    working,
    speed: baseAction === 'bed_rest' ? 0.65 : working ? 1.3 : 1.0,
  }
}
