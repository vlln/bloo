import type { BodyCuePayload, BodyInteractionEvent, SurfaceFocusEvent } from '@/lib/pet-gateway'
import { createClientMsgId, detectClientChannelId, getGatewayTransport } from './transport'

export type CoreAgentState = 'idle' | 'working' | 'waiting_user' | 'dnd'

export interface WorkerRunItem {
  worker_id: string
  status: 'running' | 'done' | 'failed' | 'interrupted' | string
  running: boolean
  driver?: string
  owner?: { kind?: string; ref?: string }
  created_at?: string | null
  completed_at?: string | null
  prompt_preview?: string
  result_preview?: string | null
}

/**
 * A transient fact about turns and deliveries, exactly as the host reports it. For
 * `source` `turn` (HEAD), `admission` and `worker`, `kind` is DSH's own verdict — a
 * turn-end reason (`completed`, `error`, `max-tokens`, `aborted`, `blocked`,
 * `interrupted`), `started` for a HEAD turn beginning, or `rejected` for a prompt DSH
 * refused — with DSH's `code`/`message`/`status` verbatim. For `source: 'channel'`,
 * `kind` is `delivered` or `undelivered` for something she addressed to `channel`.
 * Never persisted client-side.
 */
export interface TurnFact {
  seq?: number
  epoch?: string
  source: 'turn' | 'admission' | 'worker' | 'channel'
  kind: string
  at: string
  sessionId?: string
  workerId?: string
  title?: string
  channel?: string
  code?: string
  message?: string
  status?: number
}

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
  pausedAutonomous?: boolean
  workers?: WorkerRunItem[]
}

/** What she is doing right now, as the host reads it off her own session and her Workers. */
export interface DoingNow {
  state: 'tool' | 'thinking' | 'working' | 'waiting' | 'idle'
  since?: string
  cause?: 'talk' | 'trigger' | 'check' | 'notice'
  trigger?: string
  usage?: string
  /** The usage's display name, when the host knows it. */
  usageName?: string
  tool?: string
  subject?: string
  task?: { id?: string; title: string }
  activeTasks: number
  waitingTasks: number
}

export interface ActionItem {
  id: string
  label: string
  style?: 'primary' | 'secondary' | 'danger'
}

export interface OutboundBlock {
  type: 'text' | 'code' | 'image' | 'video' | 'file' | 'action_group'
  text?: string
  language?: string
  code?: string
  pathOrUrl?: string
  /** A gateway-served copy (`/gateway/file/<token>`) or an inline `data:` URL the window can load. */
  url?: string
  caption?: string
  warning?: string
  name?: string
  actions?: ActionItem[]
}

/** The envelope this record answers, by the id the gateway assigned to it. */
export interface ReplyRef {
  envelopeId: string
  excerpt?: string
}

export interface InboundRecord {
  kind: 'inbound'
  id: string
  text: string
  at: string
  replyTo?: ReplyRef
  ref?: { sessionId: string; seq: number }
  /** The channel he typed in (`desktop`, `pet`, `feishu`); live events only. */
  channel?: string
  /** What he attached, as served file/image blocks (history projection). */
  blocks?: OutboundBlock[]
}

/** A system notice on the desktop timeline (e.g. a pet touch). */
export interface SystemRecord {
  kind: 'system'
  id: string
  text: string
  at: string
  ref?: { sessionId: string; seq: number }
}

/** A folded episode of another channel's conversation, as the host projects it. */
export interface TranscriptRecord {
  kind: 'transcript'
  id: string
  channel: string
  startAt: string
  endAt: string
  at: string
  lines: Array<{ who: 'her' | 'owner'; text: string; at: string }>
  ref?: { sessionId: string; seq: number }
}

/** One entry of the host's timeline projection, in stream order. */
export type HistoryItem = InboundRecord | SystemRecord | TranscriptRecord | ({ kind: 'outbound' } & OutboundRecord)

export interface RichCardAction {
  id: string
  label: string
  style?: 'primary' | 'secondary' | 'danger'
  kind: 'open' | 'submit' | 'approve'
  target?: string
  payload?: Record<string, unknown>
}

export interface RichCardItem {
  title: string
  subtitle?: string
  url?: string
  thumbnail?: string
  action?: RichCardAction
}

export interface RichCardStep {
  label: string
  state: 'done' | 'running' | 'pending' | 'failed'
  detail?: string
}

export interface RichCardInput {
  name: string
  label: string
  kind: 'single_select' | 'multi_select' | 'text'
  options?: Array<{ value: string; label: string }>
  default?: string | string[]
  placeholder?: string
}

export interface RichCardRecord {
  card_id: string
  mode: 'structured' | 'html'
  title: string
  summary: string
  status: 'active' | 'pending' | 'resolved' | 'expired' | 'cancelled'
  channel_id?: string
  fields?: Array<{ label: string; value: string }>
  markdown?: string
  items?: RichCardItem[]
  steps?: RichCardStep[]
  file?: { path: string; name?: string; mime?: string }
  inputs?: RichCardInput[]
  actions?: RichCardAction[]
  html?: string
  html_path?: string
  height?: number
  state?: Record<string, unknown>
  resolved_summary?: string
  resolved_payload?: Record<string, unknown>
  created_at: string
  updated_at: string
}

export interface OutboundRecord {
  /** Source event in the HEAD session chain (history projection only). */
  ref?: { sessionId: string; seq: number }
  seq: number
  id: string
  channelId: string
  targetChannel?: string
  taskId?: string
  form: 'line' | 'card' | 'question' | 'digest'
  urgency: 'now' | 'when-free' | 'daily'
  text: string
  at: string
  replyTo?: ReplyRef
  proactive?: boolean
  turnId?: string
  card?: RichCardRecord
  envelope?: {
    id?: string
    taskId?: string
    form?: string
    blocks?: OutboundBlock[]
    card?: RichCardRecord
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

/** One attachment as sent: a real path the host reads, or bytes for pasted content. */
export type OutgoingAttachment = { name: string; path: string } | { name: string; mediaType: string; data: string }

/** Bytes of a pasted or browser-picked file, base64-encoded for the wire. */
export async function fileToAttachment(file: File): Promise<OutgoingAttachment> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return { name: file.name || 'pasted', mediaType: file.type || 'application/octet-stream', data: btoa(binary) }
}

export async function fetchGatewayHistory(cursor?: string | null): Promise<{
  ok: boolean
  items: HistoryItem[]
  outboxSeq: number
  hasMore?: boolean
  nextCursor?: string | null
}> {
  const res = await getGatewayTransport().request(`/gateway/history${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

export async function updateGatewayPresence(
  patch: Partial<PresenceState>,
): Promise<{ ok: boolean; presence: PresenceState }> {
  const res = await getGatewayTransport().request('/gateway/presence', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(6000),
    body: JSON.stringify(patch),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const result = await res.json()
  if (result?.ok !== true || !result.presence || (patch.dnd !== undefined && result.presence.dnd !== patch.dnd))
    throw new Error('Presence update unconfirmed')
  return result
}

export async function fetchReactions(): Promise<Record<string, { target: string; emoji: string; at: string }>> {
  try {
    const res = await getGatewayTransport().request('/gateway/reactions')
    if (!res.ok) return {}
    const body = await res.json()
    return body?.reactions && typeof body.reactions === 'object' ? body.reactions : {}
  } catch {
    return {}
  }
}

export async function postReaction(payload: {
  emoji: string
  excerpt?: string
  role?: 'user' | 'assistant'
  target?: string
  clientMsgId?: string
}): Promise<{ ok: boolean }> {
  const res = await getGatewayTransport().request('/gateway/react', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      channelId: detectClientChannelId(),
      clientMsgId: payload.clientMsgId || createClientMsgId(),
      ...payload,
    }),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

export async function sendInboundMessage(payload: {
  text: string
  attachments?: OutgoingAttachment[]
  replyTo?: ReplyRef
  clientMsgId?: string
}): Promise<{ ok: boolean; envelopeId?: string; clientMsgId?: string; deduplicated?: boolean; queuedOffline?: boolean; factSeq?: number; factEpoch?: string; reply?: unknown }> {
  const { attachments = [], clientMsgId, ...rest } = payload
  const files = attachments.map((a) => ('path' in a ? { name: a.name, pathOrUrl: a.path } : { name: a.name, mediaType: a.mediaType, data: a.data }))
  const res = await getGatewayTransport().request('/gateway/inbound', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      channelId: detectClientChannelId(),
      senderId: 'owner',
      target: { kind: 'hyperagent' },
      clientMsgId: clientMsgId || createClientMsgId(),
      ...rest,
      ...(files.length ? { files } : {}),
    }),
  })
  if (!res.ok) {
    const body = await res.json().catch(() => null)
    throw Object.assign(new Error(body?.error || `HTTP ${res.status}`), { status: res.status, ...(body?.code ? { code: body.code } : {}) })
  }
  return res.json()
}

export async function submitCardAction(payload: {
  cardId: string
  actionId: string
  kind: 'approval' | 'acceptance'
  taskId?: string
  label: string
  comment?: string
  clientMsgId?: string
}): Promise<{ ok: boolean; action: CardActionEvent }> {
  const res = await getGatewayTransport().request('/gateway/actions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      channelId: detectClientChannelId(),
      senderId: 'owner',
      clientMsgId: payload.clientMsgId || createClientMsgId(),
      ...payload,
    }),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

export async function submitRichCardAction(payload: {
  card_id: string
  action_id?: string
  label?: string
  values?: Record<string, unknown>
  summary?: string
  clientMsgId?: string
}): Promise<{ ok: boolean; card?: RichCardRecord; alreadySettled?: boolean; error?: string; reason?: string }> {
  const res = await getGatewayTransport().request('/gateway/card-action', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      ...payload,
      clientMsgId: payload.clientMsgId || createClientMsgId(),
    }),
  })
  const body = (await res.json().catch(() => ({}))) as {
    ok?: boolean
    card?: RichCardRecord
    alreadySettled?: boolean
    error?: string
    reason?: string
  }
  return {
    ok: Boolean(res.ok && body.ok),
    card: body.card,
    alreadySettled: body.alreadySettled,
    error: body.error || body.reason,
    reason: body.reason,
  }
}

export async function saveRichCardState(
  cardId: string,
  state: Record<string, unknown>,
): Promise<{ ok: boolean; card?: RichCardRecord; error?: string }> {
  const res = await getGatewayTransport().request('/gateway/card-state', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ card_id: cardId, state }),
  })
  const body = (await res.json().catch(() => ({}))) as {
    ok?: boolean
    card?: RichCardRecord
    error?: string
  }
  return {
    ok: Boolean(res.ok && body.ok),
    card: body.card,
    error: body.error,
  }
}

export function connectGatewayStream(handlers: {
  afterSeq?: number
  /** SSE 报的身份；桌面端必须传自己的 channelId（如 'desktop:pet'），
   *  服务端用它计数在线状态，缺省按当前客户端形态推断（'web' / 'mobile'）。 */
  channelId?: string
  onReady?: (data: { presence?: PresenceState; outboxSeq?: number }) => void
  onInbound?: (record: InboundRecord) => void
  onOutbound?: (record: OutboundRecord) => void
  onPresence?: (presence: PresenceState) => void
  onCardAction?: (action: CardActionEvent) => void
  onCardUpsert?: (card: RichCardRecord) => void
  onBodyCue?: (cue: BodyCuePayload) => void
  onBodyInteraction?: (interaction: BodyInteractionEvent) => void
  onSurfaceFocus?: (focus: SurfaceFocusEvent) => void
  onApprovalRequest?: (req: { id: string; tool?: string; summary?: string; reason?: string; createdAt?: string }) => void
  onApprovalResolved?: (res: { id: string; decision?: string }) => void
  onReaction?: (reaction: { target: string; emoji: string; action: string; actor?: string }) => void
  onTurnFact?: (fact: TurnFact) => void
  onTurnFactsReset?: () => void
  onError?: () => void
}): () => void {
  const after = handlers.afterSeq ?? 0
  const resolvedChannel = handlers.channelId ?? (detectClientChannelId() === 'mobile' ? 'mobile' : '')
  const channelQuery = resolvedChannel
    ? `&channelId=${encodeURIComponent(resolvedChannel)}`
    : ''
  return getGatewayTransport().subscribe(`/gateway/stream?after=${after}${channelQuery}`, {
    onEvent(event, data) {
      switch (event) {
        case 'ready':
          handlers.onReady?.(data as { presence?: PresenceState; outboxSeq?: number })
          break
        case 'inbound':
          handlers.onInbound?.(data as InboundRecord)
          break
        case 'outbound':
          handlers.onOutbound?.(data as OutboundRecord)
          break
        case 'presence':
          handlers.onPresence?.(data as PresenceState)
          break
        case 'card_action':
          handlers.onCardAction?.(data as CardActionEvent)
          break
        case 'card_upsert': {
          const parsed = data as { card?: RichCardRecord }
          if (parsed?.card?.card_id) handlers.onCardUpsert?.(parsed.card)
          break
        }
        case 'approval_request':
          handlers.onApprovalRequest?.(data as { id: string; tool?: string; summary?: string; reason?: string; createdAt?: string })
          break
        case 'approval_resolved':
          handlers.onApprovalResolved?.(data as { id: string; decision?: string })
          break
        case 'body_cue':
          try {
            handlers.onBodyCue?.(data as BodyCuePayload)
          } catch (error) {
            console.warn('[gateway] body cue handling failed', error)
          }
          break
        case 'turn_fact':
          handlers.onTurnFact?.(data as TurnFact)
          break
        case 'turn_facts_reset':
          handlers.onTurnFactsReset?.()
          break
        case 'reaction':
          handlers.onReaction?.(data as { target: string; emoji: string; action: string; actor?: string })
          break
        case 'body_interaction':
          handlers.onBodyInteraction?.(data as BodyInteractionEvent)
          break
        case 'surface_focus':
          handlers.onSurfaceFocus?.(data as SurfaceFocusEvent)
          break
        default:
          break
      }
    },
    onError: handlers.onError,
  })
}
