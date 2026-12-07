import type { BodyCuePayload, BodyInteractionEvent, SurfaceFocusEvent } from './pet-gateway'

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
  motionSlot: string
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

export type ArtifactEvidence =
  | { kind: 'patch'; files: number; added: number; removed: number }
  | { kind: 'test' | 'recording'; passed: number; failed: number; skipped: number }

export interface TaskSummary {
  id: string
  title: string
  status: string
  assignee?: string
  waitingReason?: string
  handoffSummary?: string
  /** The result in plain words: no host review lines, no machine paths (plugins/task/finished.mjs). */
  summary?: string
  /** What the host checked on the delivery, when it checked anything. */
  checks?: { rerun?: { passed: number; failed: number; skipped: number }; ui?: { completed: number; required: number }; unresolved?: number }
  /** Only on finished tasks: when, and one sentence to look back on. */
  finished?: { at: string; title: string; sentence?: string }
  artifactRefs?: Array<{
    path?: string; url?: string; label?: string; version?: string; evidence?: ArtifactEvidence
    verification?: { status: 'verified' | 'mismatch' | 'unverified'; reason?: 'unsupported' | 'no_snapshot' | 'unavailable' }
    reportedEvidence?: ArtifactEvidence
  }>
  updatedAt?: string
  currentCard?: { id: string; kind: WorkCard['kind']; decision?: WorkDecision }
  promise?: { dueAt: string; status: 'open' | 'delivered' | 'withdrawn'; overdue: boolean }
  deliveryReceipt?: string
  diagnostics?: TaskDiagnostics
}

interface RunIssue {
  code: string
  phase?: string
  attempts?: number
  at: string
  retryAt?: number
}

export interface TaskDiagnostics {
  runId: string
  sessionId: string | null
  target: string | null
  dispatchRef: string
  promptRequestId: string
  phase: string
  phaseAt?: string
  acceptedAt?: string
  finishedAt?: string
  taskDurationMs: number | null
  dispatchIssue?: RunIssue
  dispatchIssues: number
  dispatchTimeouts: number
  pollIssue?: RunIssue
  pollFailures: number
  pollTimeouts: number
  replyIssue?: RunIssue
  running: boolean
  lastCheckedAt?: string
  lastObservation?: string
  lastTurn?: { outcome: string; seq: number; at?: string | number; durationMs: number | null }
  turns: number
  counts: Record<string, number>
  successRate: number | null
  meanTurnDurationMs: number | null
  usage: {
    status: 'available' | 'partial' | 'unavailable'
    meteredSteps?: number
    steps?: number
    tokens?: Record<string, number>
  }
}

export interface WorkDecision {
  actionId: string
  replyStatus?: 'pending' | 'sent'
}

export interface WorkCard {
  id: string
  taskId: string
  kind: 'delivery' | 'question'
  text: string
  answerHint?: string
  at: string
  options?: string[]
  artifactRefs?: TaskSummary['artifactRefs']
  decision?: WorkDecision
}

export interface ExtensionSummary {
  id: string
  kind: 'mcp' | 'skill' | 'trigger' | string
  name?: string
  description?: string
  rule?: string
  transport?: string
  schedule?: string
  eventType?: string
  lastRun?: string
  permission?: 'auto' | 'confirm' | 'readonly'
  enabled?: boolean
  status?: string
  riskLevel?: string
  scope?: { type: 'global' | 'task'; taskId?: string }
  expiresAt?: string | null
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

export interface WorkerLimits {
  maxConcurrent: number
  dispatchTimeoutMs: number
}

export interface WorkSettings {
  workerLimits?: WorkerLimits | null
  drivers: string[]
  pairedHosts: string[]
  extensions?: ExtensionSummary[]
  confirmations?: Record<ConfirmationCategory, boolean>
}

export type ConfirmationCategory = 'work_stop' | 'send_message' | 'promise.withdraw' | 'remember.revoke'
export interface ConfirmationCard { cardId: string; tool: string; detail: string; summary?: { key: string; text: string }; raisedAt?: string }
/** A card the host already settled; it survives page reloads and host restarts. */
export interface DecidedConfirmation { card: ConfirmationCard; status: 'approved' | 'rejected' | 'gone'; raisedAt?: string; decidedAt?: string }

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

let discoveredBaseUrl = ''

export function isTauriRuntime(): boolean {
  if (typeof window === 'undefined') return false
  const tauri = (window as unknown as {
    __TAURI_INTERNALS__?: { invoke?: unknown }
  }).__TAURI_INTERNALS__
  return typeof tauri?.invoke === 'function'
}

export function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T | null> {
  const tauri = (window as unknown as {
    __TAURI_INTERNALS__?: { invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> }
  }).__TAURI_INTERNALS__
  if (typeof tauri?.invoke !== 'function') return Promise.resolve(null)
  return tauri.invoke(cmd, args) as Promise<T | null>
}

export type BootStage = 'dsh' | 'plugin' | 'host' | 'gateway'

export interface BootStatus {
  state: 'not_started' | 'starting' | 'ready' | 'error'
  stage: BootStage | null
  gatewayUrl: string | null
  workKey: string | null
  hostOrigin: string | null
  /** ui.json.url: the bare origin plus its auth token — the link to open in a browser. */
  hostUrl: string | null
  error: string | null
  dshPath: string | null
}

export function bootStatus(): Promise<BootStatus | null> {
  return tauriInvoke<BootStatus>('boot_status')
}

export function syncTrayDnd(dnd: boolean): Promise<void> {
  return tauriInvoke<void>('set_tray_dnd', { dnd }).then(() => undefined, () => undefined)
}

export function retryBoot(): Promise<BootStatus | null> {
  return tauriInvoke<BootStatus>('retry_boot')
}

export async function initGatewayDiscovery(): Promise<string> {
  if (typeof window === 'undefined') return ''
  if (isTauriRuntime()) {
    try {
      const url = await tauriInvoke<string>('discover_gateway_url')
      if (url) discoveredBaseUrl = url.replace(/\/+$/, '')
    } catch {
      // Fall back to query/localStorage/relative origin.
    }
    try {
      const status = await bootStatus()
      const reported = status?.gatewayUrl?.replace(/\/+$/, '') ?? null
      if (reported && !resolveGatewayBaseUrl()) {
        discoveredBaseUrl = reported
      }
      // The host hands us the work panel key, so the user never types it. Only
      // bind it to the gateway it was issued for (ignore ?gateway= overrides).
      if (status?.workKey && reported && resolveGatewayBaseUrl() === reported) {
        saveWorkKey(status.workKey)
      }
    } catch {
      // Older builds without boot_status just skip auto-provisioning.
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

export function apiUrl(path: string): string {
  const base = resolveGatewayBaseUrl()
  return `${base}${path}`
}

export function workKey(): string {
  if (typeof window === 'undefined') return ''
  const scoped = window.sessionStorage.getItem(`whale.work.key:${resolveGatewayBaseUrl()}`)
  if (scoped) return scoped
  // Fallback: the managed gateway may have restarted on a new port, orphaning the
  // key stored under the old URL. There is only ever one managed key per app run,
  // so accept any whale.work.key:* entry rather than stranding the UI keyless.
  for (let i = 0; i < window.sessionStorage.length; i += 1) {
    const k = window.sessionStorage.key(i)
    if (k?.startsWith('whale.work.key:')) {
      const v = window.sessionStorage.getItem(k)
      if (v) return v
    }
  }
  return ''
}

export function saveWorkKey(key: string) {
  const storageKey = `whale.work.key:${resolveGatewayBaseUrl()}`
  const value = key.trim()
  if (value) window.sessionStorage.setItem(storageKey, value)
  else window.sessionStorage.removeItem(storageKey)
}

async function fetchWork<T>(path: string, init: RequestInit = {}, _showServerError = false): Promise<T> {
  const key = workKey()
  if (!key) throw new Error('未配置工作面板访问密钥')
  const url = new URL(apiUrl(path), window.location.origin)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname))) {
    throw new Error('工作面板需要 HTTPS 或本机连接')
  }
  const res = await fetch(url, {
    ...init,
    headers: { authorization: `Bearer ${key}`, ...init.headers },
    redirect: 'error',
  })
  if (!res.ok) {
    const body = await res.json().catch(() => null)
    const code = typeof body?.code === 'string' ? body.code
      : typeof body?.error?.code === 'string' ? body.error.code
      : undefined
    if (typeof body?.error === 'string' && body.error.trim()) {
      throw Object.assign(new Error(body.error.trim()), { status: res.status, ...(code ? { code } : {}) })
    }
    throw Object.assign(new Error(res.status === 409 ? '状态已变更，请重试'
      : res.status === 403 ? '访问密钥无效'
      : res.status === 400 ? '请求参数无效'
      : res.status === 502 ? '后台宿主未连接（dsh 未响应）'
      : res.status === 503 ? '后台服务正在启动…' : '服务暂不可用'), { status: res.status })
  }
  return res.json()
}

export interface FeishuSetupStatus {
  configured: boolean
  connecting: boolean
  connection: 'idle' | 'waiting' | 'connected' | 'failed'
  identityAuthorized: boolean
  botUrl?: string
  consoleUrl?: string
  messageReceived: boolean
  pairExpiresAt: number | null
  scan: {
    phase: 'idle' | 'starting' | 'waiting' | 'saving' | 'authorized' | 'expired' | 'cancelled' | 'denied' | 'failed'
    url?: string
    expiresAt?: number
    /** 服务端透出的失败原因（feishu-setup.mjs status().scan.error）。 */
    error?: string
  }
}

const feishuSetupPath = '/gateway/channels/feishu/setup'
/** Error text the Gateway returns when the work key is wrong (host/gateway/index.mjs). */
export const HOST_INVALID_KEY_ERROR = '工作面板访问密钥无效'

export function fetchFeishuSetup(signal?: AbortSignal) {
  return fetchWork<FeishuSetupStatus>(feishuSetupPath, { signal }, true)
}

export function updateFeishuSetup<T>(input: { op: 'reconnect' | 'pair' | 'cancel_scan' }
  | { op: 'connect'; appId: string; appSecret: string } | { op: 'scan'; mode: 'create' | 'existing'; appId?: string }) {
  return fetchWork<T>(feishuSetupPath, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
  }, true)
}

export function fetchWorkActivity(after: number, signal?: AbortSignal) {
  return fetchWork<{ after: number; events: WorkCard[]; tasks: TaskSummary[]; now?: DoingNow }>(
    `/gateway/work?after=${after}`, { signal },
  )
}

export function fetchWorkSettings(signal?: AbortSignal) {
  return fetchWork<WorkSettings>('/gateway/work/settings', { signal })
}

export function setConfirmationPreference(category: ConfirmationCategory, skip: boolean) {
  return fetchWork<{ confirmations: Record<ConfirmationCategory, boolean> }>('/gateway/work/settings', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ category, skip }),
  }, true)
}

export function fetchConfirmations(signal?: AbortSignal) {
  return fetchWork<{ cards: ConfirmationCard[]; history?: DecidedConfirmation[] }>('/gateway/work/confirmations', { signal })
}

export function submitConfirmation(cardId: string, approve: boolean) {
  return fetchWork('/gateway/work/confirmations', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cardId, approve }),
  }, true)
}

export function submitGatewayApproval(approvalId: string, approve: boolean) {
  return fetchWork<{ ok: boolean; approvalId: string; decision: string }>(`/gateway/approval/${encodeURIComponent(approvalId)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ decision: approve ? 'allowed-once' : 'rejected' }),
  }, true)
}

/** One routine as the host lists it: a skill file plus its trigger, whoever wrote it. */
export interface UsageRecord {
  id: string
  name?: string
  source: 'built-in' | 'self' | string
  status: 'draft' | 'trial' | 'active' | 'disabled' | string
  version: number | null
  versions?: number[]
  rollbackTo?: number[]
  trigger: {
    id: string
    status: string
    schedule?: string
    eventType?: string
    state?: 'enabled' | 'paused' | 'invalid' | string
    nextRunAt?: string
    lastRun?: { at: string; fired?: boolean; error?: string; skipped?: string }
  } | null
  acceptance?: {
    cases: number
    gate?: { version: number; state: string; reason?: string }
    lastEval?: { passed?: boolean; version?: number; report?: { summary?: string } }
  }
}

export async function fetchUsages(signal?: AbortSignal) {
  return (await fetchWork<{ usages: UsageRecord[] }>('/gateway/work/usages', { signal })).usages
}

export async function changeUsage(input: { id: string; action: 'enable' | 'disable' } | { id: string; action: 'rollback'; version: number }) {
  return (await fetchWork<{ usage: UsageRecord | null }>('/gateway/work/usages', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
  }, true)).usage
}

/** One file he reads and edits directly: a view of her memory ledger, or one of her persona files. */
export interface EditableFile {
  id: string
  kind: 'memory' | 'persona'
  content: string
  /** Names the content this copy was read at; a save is refused when the host's copy has moved on. */
  revision: string
  changes?: { created: number; corrected: number; revoked: number }
}

/** One change she made to a persona file herself. It is in effect at once unless it fails a cheap check; he can undo it. */
export interface PersonaChange {
  id: number
  file: string
  /** `pending` / `blocked` only come from records an earlier release left behind. */
  state: 'pending' | 'blocked' | 'accepted' | 'rejected' | 'superseded' | 'reverted'
  /** The file still stands on this change, so one click puts back what it replaced. */
  undoable?: boolean
  /** `tool`: her write or edit of the file; `direct`: the file was changed some other way (a Worker, a shell command). */
  origin?: 'tool' | 'direct'
  createdAt: string
  settledAt?: string
  diff?: { added: string[]; removed: string[]; addedCount: number; removedCount: number }
  report?: { summary?: string; reason?: string; baseline?: { cases?: number; regressed?: string[] } }
}

export async function fetchFiles(signal?: AbortSignal) {
  const body = await fetchWork<{ files: EditableFile[]; changes?: PersonaChange[] }>('/gateway/work/files', { signal })
  return { files: body.files, changes: body.changes ?? [] }
}

export async function saveFile(input: Pick<EditableFile, 'id' | 'content' | 'revision'>) {
  return (await fetchWork<{ file: EditableFile }>('/gateway/work/files', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
  }, true)).file
}

/** His one-click undo of a persona change of hers; answers with the file as it stands again. */
export function undoPersonaChange(id: number) {
  return fetchWork<{ change: PersonaChange; file: EditableFile }>('/gateway/work/files', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ undo: id }),
  }, true)
}

export function submitWorkAction(payload: { taskId: string; cardId: string; actionId: string; comment?: string }) {
  return fetchWork<{ decision: WorkDecision }>('/gateway/work/actions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export function acknowledgeWorkDeliveries(receipts: Array<{ taskId: string; cardId: string }>) {
  return fetchWork<{ fulfilled: number }>('/gateway/work/receipts', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ receipts }),
  })
}

/** Contract B: kick off a dsh pairing; the host lands in `pairedHosts` of work settings. */
export function pairDshHost(url: string) {
  return fetchWork<{ ok: boolean }>('/gateway/work/connections', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'pair', url }),
  }, true)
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

export async function fetchGatewayHistory(cursor?: string | null): Promise<{
  ok: boolean
  items: HistoryItem[]
  outboxSeq: number
  hasMore?: boolean
  nextCursor?: string | null
}> {
  const res = await fetch(apiUrl(`/gateway/history${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`))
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

export async function fetchReactions(): Promise<Record<string, { target: string; emoji: string; at: string }>> {
  try {
    const res = await fetch(apiUrl('/gateway/reactions'))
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
}): Promise<{ ok: boolean }> {
  const res = await fetch(apiUrl('/gateway/react'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

/** One attachment as sent: a real path the host reads, or bytes for pasted content. */
export type OutgoingAttachment = { name: string; path: string } | { name: string; mediaType: string; data: string }

/** Speaking as the owner needs the work key (the gateway rejects anonymous callers). */
export function ownerHeaders(): Record<string, string> {
  const key = workKey()
  return key ? { authorization: `Bearer ${key}` } : {}
}

/** Bytes of a pasted or browser-picked file, base64-encoded for the wire. */
export async function fileToAttachment(file: File): Promise<OutgoingAttachment> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return { name: file.name || 'pasted', mediaType: file.type || 'application/octet-stream', data: btoa(binary) }
}

export async function sendInboundMessage(payload: {
  text: string
  attachments?: OutgoingAttachment[]
  replyTo?: ReplyRef
}): Promise<{ ok: boolean; envelopeId?: string; factSeq?: number; factEpoch?: string; reply?: unknown }> {
  const { attachments = [], ...rest } = payload
  const files = attachments.map((a) => ('path' in a ? { name: a.name, pathOrUrl: a.path } : { name: a.name, mediaType: a.mediaType, data: a.data }))
  const res = await fetch(apiUrl('/gateway/inbound'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...ownerHeaders() },
    body: JSON.stringify({
      channelId: 'web',
      senderId: 'owner',
      target: { kind: 'hyperagent' },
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
}): Promise<{ ok: boolean; action: CardActionEvent }> {
  const res = await fetch(apiUrl('/gateway/actions'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ channelId: 'web', senderId: 'owner', ...payload }),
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
}): Promise<{ ok: boolean; card?: RichCardRecord; alreadySettled?: boolean; error?: string; reason?: string }> {
  const res = await fetch(apiUrl('/gateway/card-action'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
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
  const res = await fetch(apiUrl('/gateway/card-state'), {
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
   *  服务端用它计数在线状态，缺省 'web' 会让桌面表面显示离线。 */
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
  const channelQuery = handlers.channelId
    ? `&channelId=${encodeURIComponent(handlers.channelId)}`
    : ''
  const es = new EventSource(apiUrl(`/gateway/stream?after=${after}${channelQuery}`))

  es.addEventListener('ready', (ev) => {
    try {
      handlers.onReady?.(JSON.parse((ev as MessageEvent).data))
    } catch {
      // Ignore malformed ready frame.
    }
  })

  es.addEventListener('inbound', (ev) => {
    try {
      handlers.onInbound?.(JSON.parse((ev as MessageEvent).data))
    } catch {
      // Ignore malformed inbound frame.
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

  es.addEventListener('card_upsert', (ev) => {
    try {
      const parsed = JSON.parse((ev as MessageEvent).data) as { card?: RichCardRecord }
      if (parsed?.card?.card_id) handlers.onCardUpsert?.(parsed.card)
    } catch {
      // Ignore malformed card_upsert frame.
    }
  })

  es.addEventListener('approval_request', (ev) => {
    try {
      handlers.onApprovalRequest?.(JSON.parse((ev as MessageEvent).data))
    } catch {
      // Ignore malformed approval_request frame.
    }
  })

  es.addEventListener('approval_resolved', (ev) => {
    try {
      handlers.onApprovalResolved?.(JSON.parse((ev as MessageEvent).data))
    } catch {
      // Ignore malformed approval_resolved frame.
    }
  })

  es.addEventListener('body_cue', (ev) => {
    try {
      handlers.onBodyCue?.(JSON.parse((ev as MessageEvent).data))
    } catch {
      // Ignore malformed body_cue frame.
    }
  })

  es.addEventListener('turn_fact', (ev) => {
    try {
      handlers.onTurnFact?.(JSON.parse((ev as MessageEvent).data))
    } catch {
      // Ignore malformed turn_fact frame.
    }
  })

  es.addEventListener('turn_facts_reset', () => {
    handlers.onTurnFactsReset?.()
  })

  es.addEventListener('reaction', (ev) => {
    try {
      handlers.onReaction?.(JSON.parse((ev as MessageEvent).data))
    } catch {
      // Ignore malformed reaction frame.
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
  if (isTauriRuntime()) {
    try {
      await tauriInvoke('open_path', { path: pathOrUrl })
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

/** URLs and paths alike through the OS handler — the system browser opens links. */
export async function openExternalTarget(pathOrUrl: string): Promise<'opened' | 'copied'> {
  if (isTauriRuntime()) {
    try {
      await tauriInvoke('open_path', { path: pathOrUrl })
      return 'opened'
    } catch {
      // Fall back to the generic opener below.
    }
  }
  return openPathWithSystem(pathOrUrl)
}


export async function focusMainWindow(): Promise<boolean> {
  try {
    await tauriInvoke('focus_main_window')
    return true
  } catch {
    return false
  }
}

/**
 * Attachments ride with the message into DSH's own attachment store. The paperclip asks
 * the native chooser for real paths (the webview's file input only exposes names) and a
 * drag-in comes with paths from the window; the host reads those files. Pasted content
 * has no file behind it and is sent as bytes.
 */
export async function pickFiles(): Promise<string[] | null> {
  if (!isTauriRuntime()) return null
  return (await tauriInvoke<string[]>('pick_files')) ?? []
}

/** Settings' note-library picker: one folder's real path, null when cancelled or outside the desktop shell. */
export async function pickFolder(): Promise<string | null> {
  if (!isTauriRuntime()) return null
  return (await tauriInvoke<string | null>('pick_folder')) ?? null
}

/** A served preview of a local image file (before it is sent), or null for non-images. */
export async function localImagePreview(path: string): Promise<string | null> {
  if (!/\.(png|jpe?g|webp|gif)$/i.test(path)) return null
  const res = await fetchWork<{ url: string }>('/gateway/preview', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path }),
  }).catch(() => null)
  return res?.url ? apiUrl(res.url) : null
}

/** Files dragged onto the main window, with their real paths; `over` tracks the hover. */
export function onWindowFileDrop(handlers: { over: (active: boolean) => void; drop: (paths: string[]) => void }): () => void {
  if (!isTauriRuntime()) return () => {}
  let unlisten: (() => void) | null = null
  let cancelled = false
  void import('@tauri-apps/api/webview')
    .then(({ getCurrentWebview }) => getCurrentWebview().onDragDropEvent((ev) => {
      const p = ev.payload
      if (p.type === 'over' || p.type === 'enter') handlers.over(true)
      else if (p.type === 'leave') handlers.over(false)
      else if (p.type === 'drop') {
        handlers.over(false)
        if (p.paths.length) handlers.drop(p.paths)
      }
    }))
    .then((off) => { if (cancelled) off(); else unlisten = off })
    .catch(() => {})
  return () => { cancelled = true; unlisten?.() }
}

/** The pet window's saved visibility (what the next launch restores), or null outside Tauri. */
export async function getPetWindowVisible(): Promise<boolean | null> {
  const state = await tauriInvoke<{ pet?: { visible?: boolean } | null }>('get_shell_state').catch(() => null)
  if (!state) return null
  return state.pet?.visible ?? true
}

/** Follows visibility changes from anywhere (settings, tray, the pet's own menu). */
export function onPetWindowVisibility(handler: (visible: boolean) => void): () => void {
  let unlisten: (() => void) | null = null
  let cancelled = false
  void import('@tauri-apps/api/event')
    .then(({ listen }) => listen<{ visible: boolean }>('pet://visibility', (ev) => handler(Boolean(ev.payload?.visible))))
    .then((off) => { if (cancelled) off(); else unlisten = off })
    .catch(() => {})
  return () => { cancelled = true; unlisten?.() }
}

export async function togglePetWindow(visible?: boolean): Promise<boolean> {
  try {
    return Boolean(await tauriInvoke('toggle_pet_window', { visible: visible ?? null }))
  } catch {
    return false
  }
}




export async function openPetStudio(): Promise<void> {
  try {
    await tauriInvoke('open_pet_studio')
    return
  } catch {
    // Fall back to browser window below.
  }
  window.open('?surface=pet-studio', '_blank', 'noopener,noreferrer')
}

export interface GoalItem {
  goal_id: string
  parent_id?: string
  slug: string
  title: string
  status: 'active' | 'done'
  current_state: string
  schedule_count: number
  paths: string[]
  updated_at: string
}

export interface MemoryCqrsSnapshot {
  ok: boolean
  hot: { rootDir: string; path: string; content: string; lines: number; overLimit: boolean; hash: string }
  notes: Array<{ name: string; path: string }>
  topics: Array<{ slug: string; name: string; path: string }>
}

export interface GoalTimelineEntry {
  at: string
  note?: string
  text?: string
  entry?: string
  state?: string
  current_state?: string
}

export interface GoalScheduleItem {
  id: string
  title?: string
  name?: string
  rrule?: string
  cron?: string
  expr?: string
  active?: boolean
  enabled?: boolean
  nextRunAt?: string | null
  next_run_at?: string | null
  updatedAt?: string
}

export interface ArtifactRecord {
  artifact_id: string
  path: string
  name: string
  title: string
  summary?: string
  goal_id?: string
  goal_title?: string
  size?: number
  created_at: string
}

export interface ArtifactContentResponse extends ArtifactRecord {
  ok: boolean
  content: string
}

export interface GoalDetail extends GoalItem {
  description?: string
  timeline?: GoalTimelineEntry[]
  entries?: GoalTimelineEntry[]
  schedules?: GoalScheduleItem[]
  artifacts?: ArtifactRecord[]
  children?: GoalItem[]
}

export interface MemoryCqrsFileResponse {
  ok: boolean
  path: string
  content: string
  lines: number
  hash: string
}

export type PersonaFileName = 'IDENTITY.md' | 'WORLD.md' | 'VALUES.md' | 'SOUL.md'

export interface PersonaFilesSnapshot {
  ok: boolean
  identity: string
  world?: string
  values?: string
  soul: string
  summary: string
}

export interface GlobalScheduleItem extends GoalScheduleItem {
  goal_id: string
  goal_title: string
}

export interface RoutineSummary {
  name: string
  enabled?: boolean
  running?: boolean
  lastStatus?: string
  lastRunAt?: string
  runs?: number
}

export interface SkillSummary {
  id: string
  name: string
  description: string
  /** Absolute SKILL.md path when the provider supplies one; absent for virtual skills. */
  path?: string
}

export interface GatewayStatusSnapshot {
  ok: boolean
  channels: Array<{ id: string; rawId?: string; kind: string; status: string; focused?: boolean; capabilities?: string[] }>
  workers: Array<{ id: string; name?: string; driver?: string; kind?: string; status: string; currentTask?: string; startedAt?: string }>
  routines?: RoutineSummary[]
  skills?: SkillSummary[]
  hostUrl?: string
}

export async function fetchPersonaFiles(signal?: AbortSignal): Promise<PersonaFilesSnapshot> {
  return fetchWork<PersonaFilesSnapshot>('/gateway/persona', { signal })
}

export async function savePersonaFile(file: PersonaFileName, content: string): Promise<{ ok: boolean; file: string; content: string }> {
  return fetchWork<{ ok: boolean; file: string; content: string }>('/gateway/persona', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ file, content }),
  })
}

export async function fetchGlobalSchedules(signal?: AbortSignal): Promise<{ ok: boolean; schedules: GlobalScheduleItem[] }> {
  return fetchWork<{ ok: boolean; schedules: GlobalScheduleItem[] }>('/gateway/schedules', { signal })
}

export async function actOnSchedule(input: { id: string; action: 'toggle'; active: boolean } | { id: string; action: 'delete' }): Promise<{ ok: boolean; id: string; action: string }> {
  return fetchWork<{ ok: boolean; id: string; action: string }>('/gateway/schedules/action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
}

export async function fetchWorkers(limit = 20, signal?: AbortSignal): Promise<{ ok: boolean; workers: WorkerRunItem[] }> {
  return fetchWork<{ ok: boolean; workers: WorkerRunItem[] }>(`/gateway/workers?limit=${encodeURIComponent(String(limit))}`, { signal })
}

export async function cancelWorker(workerId: string): Promise<{ ok: boolean; worker_id: string; status: string }> {
  return fetchWork<{ ok: boolean; worker_id: string; status: string }>('/gateway/workers/cancel', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ worker_id: workerId }),
  })
}

/** One Agent in 「后台」 (GET /gateway/agents): HEAD, a routine-declared system Agent, or a Worker. */
export interface AgentItem {
  id: string
  kind: 'head' | 'system' | 'worker'
  /** Worker id for Workers. */
  key?: string
  /** Host-given name for system Agents and the task preview for Workers; empty for HEAD (the App names her). */
  title: string
  /** Worker type: the `worker-*` preset id and its declared name. */
  type?: string
  typeName?: string
  status: string
  enabled?: boolean
  createdAt?: string | null
  lastActiveAt: string | null
  summary?: string
}

/** What can wake an Agent; only routines carry a switch. */
export type AgentWakeup =
  | { id: string; kind: 'messages' }
  | { id: string; kind: 'worker-reports' }
  | { id: string; kind: 'dispatch' }
  | { id: string; kind: 'schedules'; count: number; nextRunAt: string | null }
  | {
      id: string
      kind: 'routine'
      key: string
      title: string
      description: string
      enabled: boolean
      toggle: 'routine'
      status: string
      lastRunAt: string | null
      error?: string
    }

export interface AgentRun {
  key: string
  trigger: string
  status: string
  startedAt: string
  finishedAt: string
  durationMs: number
  error?: string
}

export interface WorkerTranscriptEntry {
  kind: 'task' | 'assistant' | 'tool' | 'end'
  text?: string
  name?: string
  reason?: string
  at: string | null
}

export interface AgentDetail {
  ok: boolean
  agent: AgentItem
  wakeups: AgentWakeup[]
  runs?: AgentRun[]
  worker?: { prompt: string; result: string; sessionId: string | null; completedAt: string | null; transcript: WorkerTranscriptEntry[] }
}

export interface SkillContentResponse {
  ok: boolean
  name: string
  description: string
  path: string
  /** SKILL.md body with its frontmatter removed. */
  content: string
}

export async function readSkill(name: string, signal?: AbortSignal): Promise<SkillContentResponse> {
  return fetchWork<SkillContentResponse>(`/gateway/skills/read?name=${encodeURIComponent(name)}`, { signal })
}

export async function fetchAgents(signal?: AbortSignal): Promise<{ ok: boolean; agents: AgentItem[] }> {
  return fetchWork<{ ok: boolean; agents: AgentItem[] }>('/gateway/agents', { signal })
}

export async function fetchAgentDetail(id: string, signal?: AbortSignal): Promise<AgentDetail> {
  return fetchWork<AgentDetail>(`/gateway/agents/detail?id=${encodeURIComponent(id)}`, { signal })
}

/** HEAD window token accounting from dsh's token meter (approximate composition; provider-anchored pressure). */
export interface HeadContextSnapshot {
  ok: boolean
  sessionId: string | null
  lastActiveAt: string | null
  rotatedAt: string | null
  windows: number
  tokenUsage: { uncachedInputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number } | null
  contextPressure: { pressureTokens?: number; projectedTokens?: number; contextWindow?: number } | null
  contextBreakdown: { systemTokens: number; toolsTokens: number; messageTokens: number } | null
}

export async function fetchHeadContext(signal?: AbortSignal): Promise<HeadContextSnapshot> {
  return fetchWork<HeadContextSnapshot>('/gateway/head/context', { signal })
}

export async function toggleRoutine(key: string, enabled: boolean): Promise<{ ok: boolean; key: string; enabled: boolean }> {
  return fetchWork<{ ok: boolean; key: string; enabled: boolean }>('/gateway/routines/toggle', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key, enabled }),
  })
}

export async function fetchArtifacts(goal?: string, limit = 30, signal?: AbortSignal): Promise<{ ok: boolean; artifacts: ArtifactRecord[] }> {
  const qs = new URLSearchParams({ limit: String(limit), ...(goal ? { goal } : {}) })
  return fetchWork<{ ok: boolean; artifacts: ArtifactRecord[] }>(`/gateway/artifacts?${qs}`, { signal })
}

export async function readArtifactContent(path: string, signal?: AbortSignal): Promise<ArtifactContentResponse> {
  return fetchWork<ArtifactContentResponse>(`/gateway/artifacts/read?path=${encodeURIComponent(path)}`, { signal })
}

export type ModelApiProtocol = 'anthropic-messages' | 'openai-completions' | 'openai-responses'

export interface ModelAuthSnapshot {
  ok: boolean
  ready: boolean
  account: {
    available: boolean
    status: 'signed-out' | 'credential-stored'
    attempt: {
      id: string
      phase: string
      authorizeUrl?: string
      errorCode?: string
    } | null
  }
  apiKey: {
    configured: boolean
    preview?: string
    source?: string
    baseUrl?: string
    protocol?: ModelApiProtocol
    /** Capacities and input kinds the owner declared for each custom model. */
    models?: Array<{ id: string; contextWindow?: number; maxTokens?: number; input: string[] }>
  }
  selection: {
    provider: string
    model: string
  }
  models: Array<{ id: string; label?: string; provider: string }>
  /** Reads the host could not complete, verbatim; their fields above are unknown, not "unset". */
  errors?: string[]
}

export async function fetchModelAuth(signal?: AbortSignal): Promise<ModelAuthSnapshot> {
  return fetchWork<ModelAuthSnapshot>('/gateway/model-auth', { signal })
}

export async function updateModelAuth(
  input:
    | { action: 'sign_in' }
    | { action: 'cancel_sign_in'; attemptId: string }
    | { action: 'sign_out' }
    | { action: 'fetch_models'; protocol: ModelApiProtocol; baseUrl?: string; apiKey?: string }
    | { action: 'set_api_key'; protocol?: ModelApiProtocol; apiKey?: string; baseUrl?: string; model?: string; contextWindow?: number; maxTokens?: number; inputModalities?: string[] }
    | { action: 'clear_api_key' }
    | { action: 'select_model'; provider: string; model: string },
): Promise<ModelAuthSnapshot> {
  return fetchWork<ModelAuthSnapshot>('/gateway/model-auth', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
}

export async function fetchGoals(status: 'active' | 'done' | 'all' = 'all', signal?: AbortSignal): Promise<{ ok: boolean; goals: GoalItem[] }> {
  return fetchWork<{ ok: boolean; goals: GoalItem[] }>(`/gateway/goals?status=${encodeURIComponent(status)}`, { signal })
}

export async function fetchGoalDetail(goalId: string, signal?: AbortSignal): Promise<{ ok: boolean; goal: GoalDetail }> {
  return fetchWork<{ ok: boolean; goal: GoalDetail }>(`/gateway/goals/detail?id=${encodeURIComponent(goalId)}`, { signal })
}

export async function updateGoalStatus(goalId: string, status: 'active' | 'done'): Promise<{ ok: boolean; goal: GoalDetail }> {
  return fetchWork<{ ok: boolean; goal: GoalDetail }>('/gateway/goals/status', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ goal_id: goalId, status }),
  })
}

export async function fetchMemoryCqrs(signal?: AbortSignal): Promise<MemoryCqrsSnapshot> {
  return fetchWork<MemoryCqrsSnapshot>('/gateway/memory/cqrs', { signal })
}

export async function fetchMemoryCqrsFile(relPath: string, signal?: AbortSignal): Promise<MemoryCqrsFileResponse> {
  return fetchWork<MemoryCqrsFileResponse>(`/gateway/memory/cqrs/file?path=${encodeURIComponent(relPath)}`, { signal })
}

/** `baseHash` makes the host refuse (409) a save over content she changed since it was loaded. */
export async function saveMemoryCqrsFile(relPath: string, content: string, baseHash?: string): Promise<MemoryCqrsFileResponse> {
  return fetchWork<MemoryCqrsFileResponse>('/gateway/memory/cqrs/file', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: relPath, content, ...(baseHash ? { baseHash } : {}) }),
  })
}

export async function fetchGatewayStatus(signal?: AbortSignal): Promise<GatewayStatusSnapshot> {
  const res = await fetch(apiUrl('/gateway/status'), { signal })
  if (!res.ok) throw new Error(`Gateway status failed (${res.status})`)
  return res.json()
}

/** One registered 资源库 data source (a mounted note library; later the attachments view). */
export interface LibrarySource {
  id: string
  title: string
  /** Which L1 view shows it: 「文件」 (work inputs and outputs) or 「笔记」 (note libraries). */
  section: 'files' | 'notes'
  root?: string
}

export interface LibraryEntry {
  name: string
  /** Relative to the source root, `/`-separated. */
  path: string
  kind: 'dir' | 'file'
  size?: number
  mtime: string
}

/** Where a file came from: a receipt (attachments) or a delivery (artifacts). */
export interface LibraryFileOrigin {
  at: string | null
  channel?: string
  ref?: { sessionId: string; seq: number }
  goal?: { id: string; title: string }
}

/** A 「文件」 entry: one file of a file source, with what its card shows. */
export interface LibraryFileEntry extends LibraryEntry {
  kind: 'file'
  type: 'image' | 'text' | 'other'
  absPath: string
  title?: string
  excerpt?: string
  origin?: 'received' | 'delivered'
  addedAt?: string | null
  goal?: { id: string; title: string }
}

export type LibraryFile = {
  path: string
  absPath: string
  size: number
  mtime: string
  name?: string
  title?: string
  origin?: 'received' | 'delivered'
  goal?: { id: string; title: string }
  summary?: string
  origins?: LibraryFileOrigin[]
} & (
  | { kind: 'text'; content: string }
  | { kind: 'image'; dataUrl: string }
  | { kind: 'other' }
)

export interface LibrarySearchHit extends LibraryEntry {
  source: string
  absPath: string
}

const libraryQuery = (route: string, params: Record<string, string>) => `/gateway/library/${route}?${new URLSearchParams(params)}`

export async function fetchLibrarySources(signal?: AbortSignal): Promise<LibrarySource[]> {
  return (await fetchWork<{ ok: boolean; sources: LibrarySource[] }>('/gateway/library/sources', { signal })).sources ?? []
}

export async function fetchLibraryList(source: string, dir: string, signal?: AbortSignal): Promise<LibraryEntry[]> {
  return (await fetchWork<{ ok: boolean; entries: LibraryEntry[] }>(libraryQuery('list', { source, dir }), { signal })).entries ?? []
}

export async function readLibraryFile(source: string, path: string, signal?: AbortSignal): Promise<LibraryFile> {
  return fetchWork<LibraryFile & { ok: boolean }>(libraryQuery('read', { source, path }), { signal })
}

/**
 * A served address for a library image's card picture. Only files a registered source names
 * are served, with the media type the store verified (copies may have no extension).
 */
export async function libraryThumb(source: string, path: string): Promise<string | null> {
  const res = await fetchWork<{ url: string }>('/gateway/library/thumb', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ source, path }),
  })
  return res?.url ? apiUrl(res.url) : null
}

export async function searchLibrary(q: string, signal?: AbortSignal): Promise<LibrarySearchHit[]> {
  return (await fetchWork<{ ok: boolean; results: LibrarySearchHit[] }>(libraryQuery('search', { q }), { signal })).results ?? []
}

/** The mounted note library as the host checked it; `error` when the folder no longer holds up. */
export interface VaultMount {
  name: string
  path: string
  root?: string
  writable?: string
  writableDir?: string | null
  error?: string
}

export async function fetchVault(signal?: AbortSignal): Promise<VaultMount | null> {
  return (await fetchWork<{ ok: boolean; vault: VaultMount | null }>('/gateway/vault', { signal })).vault ?? null
}

export async function updateVault(input: { path: string; writable?: string } | { remove: true }): Promise<VaultMount | null> {
  return (await fetchWork<{ ok: boolean; vault: VaultMount | null }>('/gateway/vault', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })).vault ?? null
}
