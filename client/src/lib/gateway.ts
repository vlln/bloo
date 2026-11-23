export type CoreAgentState = 'idle' | 'working' | 'waiting_user' | 'dnd'

export interface PresenceState {
  personaName: string
  coreState?: CoreAgentState
  activity?: string
  mood?: string
  intensity?: number
  dnd?: boolean
  busy: boolean
  running: boolean
  activeTasks: number
  motionSlot: string
  pausedAutonomous?: boolean
}

export interface TaskSummary {
  id: string
  title: string
  status: string
  assignee?: string
  waitingReason?: string
  handoffSummary?: string
  artifactRefs?: Array<{ path?: string; url?: string; label?: string }>
  updatedAt?: string
}

export interface ExtensionSummary {
  id: string
  kind: 'mcp' | 'skill' | 'trigger' | string
  name?: string
  description?: string
  rule?: string
  lastRun?: string
  permission?: 'auto' | 'confirm' | 'readonly'
  enabled?: boolean
  status?: string
}

export interface SurfaceSummary {
  id: string
  name: string
  kind: 'desktop' | 'pet' | 'im' | 'web' | string
  status: 'online' | 'idle' | 'offline'
  detail?: string
  current?: boolean
}

export interface WorkerSummary {
  id: string
  name: string
  kind: string
  status: 'idle' | 'busy' | 'offline'
  currentTask?: string
  enabled: boolean
  isDefault?: boolean
}

export interface WorkModeState {
  tasks: TaskSummary[]
  facts: string[]
  dreams: string[]
  extensions: ExtensionSummary[]
  runtime: {
    channels: Array<{ id: string }>
    surfaces?: SurfaceSummary[]
    workers?: WorkerSummary[]
    presence: PresenceState
    outboxSeq: number
    heldRemaining: number
    pausedAutonomous: boolean
  }
}

export interface ActionItem {
  id: string
  label: string
  style?: 'primary' | 'secondary' | 'danger'
}

export interface OutboundBlock {
  type: 'text' | 'code' | 'image' | 'file' | 'action_group'
  text?: string
  language?: string
  code?: string
  pathOrUrl?: string
  caption?: string
  name?: string
  actions?: ActionItem[]
}

export interface OutboundRecord {
  seq: number
  id: string
  channelId: string
  taskId?: string
  form: 'line' | 'card' | 'question' | 'digest'
  urgency: 'now' | 'when-free' | 'daily'
  text: string
  at: string
  envelope?: {
    id?: string
    taskId?: string
    form?: string
    blocks?: OutboundBlock[]
    refs?: string[]
  }
}

export interface CardActionEvent {
  cardId: string
  actionId: string
  kind: string
  taskId?: string
  label: string
  comment?: string
  at: string
}

let discoveredBaseUrl = ''

export async function initGatewayDiscovery(): Promise<string> {
  if (typeof window === 'undefined') return ''
  const tauri = (window as unknown as {
    __TAURI_INTERNALS__?: { invoke?: (cmd: string) => Promise<string | null> }
  }).__TAURI_INTERNALS__
  if (typeof tauri?.invoke === 'function') {
    try {
      const url = await tauri.invoke('discover_gateway_url')
      if (url) discoveredBaseUrl = url.replace(/\/+$/, '')
    } catch {
      // Fall back to query/localStorage/relative origin.
    }
  }
  return resolveGatewayBaseUrl()
}

export function resolveGatewayBaseUrl(): string {
  if (typeof window === 'undefined') return ''
  const params = new URLSearchParams(window.location.search)
  const fromQuery = params.get('gateway')
  if (fromQuery) return fromQuery.replace(/\/+$/, '')
  const fromStorage = window.localStorage.getItem('whale.gateway.url')
  if (fromStorage) return fromStorage.replace(/\/+$/, '')
  if (discoveredBaseUrl) return discoveredBaseUrl
  return ''
}

function apiUrl(path: string): string {
  const base = resolveGatewayBaseUrl()
  return `${base}${path}`
}

export async function checkGatewayHealth(): Promise<{
  ok: boolean
  presence?: PresenceState
  outboxSeq?: number
}> {
  const res = await fetch(apiUrl('/gateway/health'))
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

export async function fetchGatewayHistory(): Promise<{
  ok: boolean
  items: Array<
    | { kind: 'inbound'; id: string; text: string; at: string }
    | ({ kind: 'outbound' } & OutboundRecord)
  >
  outboxSeq: number
}> {
  const res = await fetch(apiUrl('/gateway/history'))
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

export async function fetchWorkModeState(): Promise<WorkModeState> {
  const res = await fetch(apiUrl('/gateway/state'))
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

export async function setPausedAutonomous(paused: boolean): Promise<{ ok: boolean; pausedAutonomous: boolean }> {
  const res = await fetch(apiUrl('/gateway/pause'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ paused }),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

export async function updateGatewayPresence(
  patch: Partial<PresenceState>,
): Promise<{ ok: boolean; presence: PresenceState }> {
  const res = await fetch(apiUrl('/gateway/presence'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

export async function sendInboundMessage(payload: {
  text: string
  files?: Array<{ name: string; pathOrUrl: string }>
  images?: Array<{ name?: string; mediaType?: string; urlOrBase64: string }>
}): Promise<{ ok: boolean; reply?: unknown }> {
  const res = await fetch(apiUrl('/gateway/inbound'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      channelId: 'web',
      senderId: 'owner',
      target: { kind: 'hyperagent' },
      ...payload,
    }),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

export async function submitCardAction(payload: {
  cardId: string
  actionId: string
  kind: 'approval' | 'acceptance'
  taskId?: string
  label: string
  comment?: string
}): Promise<{ ok: boolean; action: CardActionEvent }> {
  const res = await fetch(apiUrl('/gateway/actions'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ channelId: 'web', senderId: 'owner', ...payload }),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

export type CueCategory = 'greet' | 'ack' | 'alert' | 'celebrate' | 'emotion'

export interface BodyCapabilities {
  coreStates: CoreAgentState[]
  extendedActivities?: string[]
  supportedMoods?: string[]
  supportsWhisper?: boolean
  supportedCues?: Array<{
    name: string
    category: CueCategory
    channel?: string
    description?: string
  }>
  supportedInteractions?: string[]
  interactionZones?: string[]
}

export interface BodyCuePayload {
  id?: string
  cue: string
  resolvedCue?: string | null
  category: CueCategory
  fallbackCue?: string
  whisper?: string
  taskId?: string
  priority?: 'low' | 'normal' | 'high'
  durationMs?: number
  params?: Record<string, unknown>
  at?: string
}

export interface BodyInteractionEvent {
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

export async function registerBodySurface(
  surfaceId: string,
  capabilities: BodyCapabilities,
): Promise<{ ok: boolean }> {
  const res = await fetch(apiUrl('/gateway/body/register'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ surfaceId, capabilities }),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

export async function sendBodyCue(cue: BodyCuePayload): Promise<{ ok: boolean; cue: BodyCuePayload }> {
  const res = await fetch(apiUrl('/gateway/body/cue'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(cue),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

export async function sendBodyInteraction(event: BodyInteractionEvent): Promise<{ ok: boolean; handled?: string }> {
  const res = await fetch(apiUrl('/gateway/body/interaction'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(event),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

export function connectGatewayStream(handlers: {
  afterSeq?: number
  onReady?: (data: { presence?: PresenceState; outboxSeq?: number }) => void
  onOutbound?: (record: OutboundRecord) => void
  onPresence?: (presence: PresenceState) => void
  onCardAction?: (action: CardActionEvent) => void
  onBodyCue?: (cue: BodyCuePayload) => void
  onBodyInteraction?: (interaction: BodyInteractionEvent) => void
  onSurfaceFocus?: (focus: SurfaceFocusEvent) => void
  onError?: () => void
}): () => void {
  const after = handlers.afterSeq ?? 0
  const es = new EventSource(apiUrl(`/gateway/stream?after=${after}`))

  es.addEventListener('ready', (ev) => {
    try {
      handlers.onReady?.(JSON.parse((ev as MessageEvent).data))
    } catch {
      // Ignore malformed ready frame.
    }
  })

  es.addEventListener('outbound', (ev) => {
    try {
      handlers.onOutbound?.(JSON.parse((ev as MessageEvent).data))
    } catch {
      // Ignore malformed outbound frame.
    }
  })

  es.addEventListener('presence', (ev) => {
    try {
      handlers.onPresence?.(JSON.parse((ev as MessageEvent).data))
    } catch {
      // Ignore malformed presence frame.
    }
  })

  es.addEventListener('card_action', (ev) => {
    try {
      handlers.onCardAction?.(JSON.parse((ev as MessageEvent).data))
    } catch {
      // Ignore malformed card_action frame.
    }
  })

  es.addEventListener('body_cue', (ev) => {
    try {
      handlers.onBodyCue?.(JSON.parse((ev as MessageEvent).data))
    } catch {
      // Ignore malformed body_cue frame.
    }
  })

  es.addEventListener('body_interaction', (ev) => {
    try {
      handlers.onBodyInteraction?.(JSON.parse((ev as MessageEvent).data))
    } catch {
      // Ignore malformed body_interaction frame.
    }
  })

  es.addEventListener('surface_focus', (ev) => {
    try {
      handlers.onSurfaceFocus?.(JSON.parse((ev as MessageEvent).data))
    } catch {
      // Ignore malformed surface_focus frame.
    }
  })

  es.onerror = () => {
    handlers.onError?.()
  }

  return () => es.close()
}

export async function openPathWithSystem(pathOrUrl: string): Promise<'opened' | 'copied'> {
  if (/^https?:\/\//i.test(pathOrUrl)) {
    window.open(pathOrUrl, '_blank', 'noopener,noreferrer')
    return 'opened'
  }
  const tauri = (window as unknown as {
    __TAURI_INTERNALS__?: { invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> }
  }).__TAURI_INTERNALS__
  if (typeof tauri?.invoke === 'function') {
    try {
      await tauri.invoke('open_path', { path: pathOrUrl })
      return 'opened'
    } catch {
      // Fall back to clipboard copy below.
    }
  }
  try {
    await navigator.clipboard.writeText(pathOrUrl)
  } catch {
    // Ignore clipboard permission errors.
  }
  return 'copied'
}

export async function startWindowDragging(): Promise<boolean> {
  const tauri = (window as unknown as {
    __TAURI_INTERNALS__?: { invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> }
  }).__TAURI_INTERNALS__
  if (typeof tauri?.invoke === 'function') {
    try {
      await tauri.invoke('start_dragging')
      return true
    } catch {
      return false
    }
  }
  return false
}

export async function focusMainWindow(): Promise<boolean> {
  const tauri = (window as unknown as {
    __TAURI_INTERNALS__?: { invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> }
  }).__TAURI_INTERNALS__
  if (typeof tauri?.invoke === 'function') {
    try {
      await tauri.invoke('focus_main_window')
      return true
    } catch {
      return false
    }
  }
  return false
}

export async function togglePetWindow(visible?: boolean): Promise<boolean> {
  const tauri = (window as unknown as {
    __TAURI_INTERNALS__?: { invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> }
  }).__TAURI_INTERNALS__
  if (typeof tauri?.invoke === 'function') {
    try {
      return Boolean(await tauri.invoke('toggle_pet_window', { visible: visible ?? null }))
    } catch {
      return false
    }
  }
  return false
}

export async function openPetStudio(): Promise<void> {
  const tauri = (window as unknown as {
    __TAURI_INTERNALS__?: { invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> }
  }).__TAURI_INTERNALS__
  if (typeof tauri?.invoke === 'function') {
    try {
      await tauri.invoke('open_pet_studio')
      return
    } catch {
      // Fall back to browser window below.
    }
  }
  window.open('?surface=pet-studio', '_blank', 'noopener,noreferrer')
}
