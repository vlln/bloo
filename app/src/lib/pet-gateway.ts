/**
 * 桌宠（pet surface）专用的 gateway 接口：body surface 注册/动作/交互上报，
 * 以及 pet 窗口的 Tauri 侧控制（拖动、命中区域、右键菜单）。
 * 共享通道（发现、presence、SSE 流）留在 gateway.ts，这里只 re-export
 * pet surface 用到的部分，让 pet 组件只依赖本文件一个入口。
 * 协议语义（字段、cue 解析、tier 行为）以 pet/docs/protocol.md 为唯一权威。
 */
import { getGatewayTransport, tauriInvoke, type CoreAgentState } from './gateway'

// —— re-export：pet 组件需要的共享通道与类型 ——
export {
  connectGatewayStream,
  focusMainWindow,
  initGatewayDiscovery,
  isTauriRuntime,
  updateGatewayPresence,
} from './gateway'
export type { PresenceState } from './gateway'

// —— body surface 协议类型 ——

export type CueCategory =
  | 'greet'
  | 'ack'
  | 'alert'
  | 'celebrate'
  | 'emotion'
  | 'move'
  | 'point'
  | 'gaze'
  | 'reject'
  | 'body'

export interface BodyCapabilities {
  coreStates: readonly CoreAgentState[]
  extendedActivities?: readonly string[]
  supportedMoods?: readonly string[]
  supportsWhisper?: boolean
  supportedCues?: ReadonlyArray<{
    name: string
    category: CueCategory
    channel?: string
    description?: string
  }>
  supportedInteractions?: readonly string[]
  interactionZones?: readonly string[]
}

export interface BodyCuePayload {
  id?: string
  cue: string
  resolvedCue?: string | null
  category: CueCategory
  fallbackCue?: string
  whisper?: string
  taskId?: string
  durationMs?: number
  params?: Record<string, unknown>
  at?: string
}

export interface BodyInteractionEvent {
  operationId?: string
  kind: 'activate' | 'bubble_click' | 'file_drop' | 'utterance' | 'tap' | 'pet' | 'poke' | string
  tier: 'reflex' | 'surface' | 'agent'
  surfaceId?: string
  zone?: 'head' | 'body' | 'bubble' | string
  count?: number
  durationMs?: number
  payload?: {
    files?: string[]
    text?: string
    taskId?: string
    ext?: Record<string, unknown>
  }
}

export interface SurfaceFocusEvent {
  target: string
  taskId?: string | null
  source?: string
}

// —— body surface API ——

export interface PetGeometry {
  displayPx: { width: number; height: number }
  workAreaPx: { left: number; top: number; width: number; height: number }
  scale: number
  petFootPx: { x: number; y: number }
}

// Matches SOLE_HEIGHT in app/src-tauri/src/pet_window.rs (317 / 336).
const SOLE_HEIGHT_RATIO = 317 / 336

export function laneToPetGeometry(lane: PetLane): PetGeometry {
  const scale = lane.scale > 0 ? lane.scale : 1
  const winW = lane.foot_x * 2
  const winH = lane.foot_y / SOLE_HEIGHT_RATIO
  return {
    displayPx: {
      width: Math.round(lane.width * scale),
      height: Math.round(lane.height * scale),
    },
    workAreaPx: {
      left: Math.round(lane.left * scale),
      top: Math.round(lane.top * scale),
      width: Math.round((lane.right - lane.left + winW) * scale),
      height: Math.round((lane.bottom - lane.top + winH) * scale),
    },
    scale,
    petFootPx: {
      x: Math.round((lane.x + lane.foot_x) * scale),
      y: Math.round((lane.y + lane.foot_y) * scale),
    },
  }
}

export async function registerBodySurface(
  surfaceId: string,
  capabilities: BodyCapabilities,
  geometry?: PetGeometry | null,
): Promise<{ ok: boolean }> {
  const res = await getGatewayTransport().request('/gateway/body/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(6000),
    body: JSON.stringify({ surfaceId, capabilities, ...(geometry ? { geometry } : {}) }),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const result = await res.json()
  if (result?.ok !== true) throw new Error('Surface registration unconfirmed')
  return result
}

export async function sendBodyCue(cue: BodyCuePayload): Promise<{ ok: boolean; cue: BodyCuePayload }> {
  const res = await getGatewayTransport().request('/gateway/body/cue', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(cue),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

export async function sendBodyInteraction(event: BodyInteractionEvent): Promise<{ ok: boolean; handled?: string }> {
  const needsReceipt = event.kind === 'utterance' || event.kind === 'file_drop'
  const res = await getGatewayTransport().request('/gateway/body/interaction', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: needsReceipt ? AbortSignal.timeout(30000) : undefined,
    body: JSON.stringify(event),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const result = await res.json()
  if (needsReceipt && (result?.ok !== true || result.handled !== 'agent_inbound')) {
    throw new Error('Missing agent inbound receipt')
  }
  return result
}

// —— pet 窗口的 Tauri 侧控制 ——

/** 当前显示器可移动范围与脚底参考点（逻辑坐标，原点在显示器左上角）。 */
export interface PetLane {
  left: number
  right: number
  top: number
  bottom: number
  x: number
  y: number
  scale: number
  width: number
  height: number
  foot_x: number
  foot_y: number
}

// Only one native write in flight per Pet window. A retry must apply the
// latest cursor position, even if the cursor moved during the failed write.
let desiredHit = false
let syncingHit = false
let hitFailed = false

export async function setPetHit(hit: boolean, onFailureChange: (failed: boolean) => void): Promise<void> {
  desiredHit = hit
  if (syncingHit) return
  syncingHit = true
  let failures = 0
  try {
    while (true) {
      const target = desiredHit
      try {
        await tauriInvoke('pet_set_hit', { hit: target })
        if (target === desiredHit) {
          if (hitFailed) onFailureChange(false)
          hitFailed = false
          return
        }
      } catch (error) {
        if (!hitFailed) {
          hitFailed = true
          console.warn('[pet] retrying click-through', error)
          onFailureChange(true)
        }
        // After a persistent failure, resume on the next hit transition.
        if (++failures >= 6 && target === desiredHit) return
        const delay = Math.min(100 * 2 ** (failures - 1), 1000)
        await new Promise(resolve => setTimeout(resolve, delay))
      }
    }
  } finally {
    syncingHit = false
  }
}

/** 统一窗口移动与范围查询：拖拽跟随（anchor）、桌面走位（destination）或仅查 Lane。 */
export async function movePetWindow(args: {
  anchor?: [number, number] | null
  destination?: [number, number] | null
  horizontalOnly?: boolean
} = {}): Promise<PetLane | null> {
  try {
    return (await tauriInvoke('pet_move_window', {
      anchor: args.anchor ?? null,
      destination: args.destination ?? null,
      horizontalOnly: args.horizontalOnly ?? false,
    })) as PetLane | null
  } catch (err) {
    console.warn('[pet] pet_move_window failed:', err)
    return null
  }
}

/** 在 pet 窗口当前光标处弹原生右键菜单；`dnd`/`gaze` 仅用于刷新菜单项文案。 */
export async function openPetContextMenu(dnd: boolean, gaze: boolean): Promise<void> {
  try {
    await tauriInvoke('pet_context_menu', { dnd, gaze })
  } catch {
    // 非 Tauri 环境静默跳过。
  }
}
