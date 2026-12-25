import { fetchWork } from './client'
import { getGatewayTransport, saveDeviceToken, setDiscoveredGatewayBaseUrl, isAllowedGatewayUrl } from './transport'
import type { DoingNow, PresenceState, WorkerRunItem } from './chat'
import type { ArtifactRecord } from './library'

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

export interface GoalDetail extends GoalItem {
  description?: string
  timeline?: GoalTimelineEntry[]
  entries?: GoalTimelineEntry[]
  schedules?: GoalScheduleItem[]
  artifacts?: ArtifactRecord[]
  children?: GoalItem[]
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

export type ModelApiProtocol = 'anthropic-messages' | 'openai-completions' | 'openai-responses'

export interface ModelProviderModel {
  id: string
  name?: string
  contextWindow?: number
  maxTokens?: number
  input: string[]
}

export interface ModelProviderRecord {
  id: string
  kind: 'account' | 'custom'
  displayName: string
  protocol?: ModelApiProtocol
  baseUrl?: string
  apiKeyEnv?: string
  configured: boolean
  preview?: string
  source?: string
  models: ModelProviderModel[]
}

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
  providers?: ModelProviderRecord[]
  selection: {
    provider: string
    model: string
  }
  models: Array<{ id: string; label?: string; provider: string; providerName?: string }>
  agentModels?: Record<string, { provider: string; model: string }>
  /** Reads the host could not complete, verbatim; their fields above are unknown, not "unset". */
  errors?: string[]
}

const feishuSetupPath = '/gateway/channels/feishu/setup'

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

export function submitGatewayApproval(approvalId: string, approve: boolean) {
  return fetchWork<{ ok: boolean; approvalId: string; decision: string }>(`/gateway/approval/${encodeURIComponent(approvalId)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ decision: approve ? 'allowed-once' : 'rejected' }),
  }, true)
}

export async function fetchUsages(signal?: AbortSignal) {
  return (await fetchWork<{ usages: UsageRecord[] }>('/gateway/work/usages', { signal })).usages
}

export async function changeUsage(input: { id: string; action: 'enable' | 'disable' } | { id: string; action: 'rollback'; version: number }) {
  return (await fetchWork<{ usage: UsageRecord | null }>('/gateway/work/usages', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
  }, true)).usage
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
  const res = await getGatewayTransport().request('/gateway/health')
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

export async function fetchWorkModeState(): Promise<WorkModeState> {
  const res = await getGatewayTransport().request('/gateway/state')
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

export async function setPausedAutonomous(paused: boolean): Promise<{ ok: boolean; pausedAutonomous: boolean }> {
  const res = await getGatewayTransport().request('/gateway/pause', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ paused }),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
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

export async function readSkill(name: string, signal?: AbortSignal): Promise<SkillContentResponse> {
  return fetchWork<SkillContentResponse>(`/gateway/skills/read?name=${encodeURIComponent(name)}`, { signal })
}

export interface WorkerPresetItem {
  id: string
  name: string
  description: string
}

export async function fetchAgents(signal?: AbortSignal): Promise<{ ok: boolean; agents: AgentItem[]; workerPresets?: WorkerPresetItem[] }> {
  return fetchWork<{ ok: boolean; agents: AgentItem[]; workerPresets?: WorkerPresetItem[] }>('/gateway/agents', { signal })
}

export async function fetchAgentDetail(id: string, signal?: AbortSignal): Promise<AgentDetail> {
  return fetchWork<AgentDetail>(`/gateway/agents/detail?id=${encodeURIComponent(id)}`, { signal })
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

export async function fetchModelAuth(signal?: AbortSignal): Promise<ModelAuthSnapshot> {
  return fetchWork<ModelAuthSnapshot>('/gateway/model-auth', { signal })
}

export async function updateModelAuth(
  input:
    | { action: 'sign_in' }
    | { action: 'cancel_sign_in'; attemptId: string }
    | { action: 'sign_out' }
    | { action: 'fetch_models'; protocol: ModelApiProtocol; baseUrl?: string; apiKey?: string; providerId?: string }
    | { action: 'save_provider'; providerId?: string; displayName: string; protocol: ModelApiProtocol; baseUrl: string; apiKey?: string; models: Array<{ id: string; name?: string; contextWindow?: number; maxTokens?: number; input?: string[] }>; selectModel?: string }
    | { action: 'delete_provider'; providerId: string }
    | { action: 'set_api_key'; protocol?: ModelApiProtocol; apiKey?: string; baseUrl?: string; model?: string; contextWindow?: number; maxTokens?: number; inputModalities?: string[] }
    | { action: 'clear_api_key' }
    | { action: 'select_model'; provider: string; model: string }
    | { action: 'select_agent_model'; agentId: string; provider?: string; model?: string },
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

export async function fetchGatewayStatus(signal?: AbortSignal): Promise<GatewayStatusSnapshot> {
  const res = await getGatewayTransport().request('/gateway/status', { signal })
  if (!res.ok) throw new Error(`Gateway status failed (${res.status})`)
  return res.json()
}

export interface PairedDeviceRecord {
  deviceId: string
  name: string
  platform: 'android' | 'ios' | 'web'
  hasE2ee?: boolean
  fingerprint?: string
  pairedAt: string
  lastSeenAt: string
  revokedAt: string | null
}

export interface DevicePairTicket {
  ok: boolean
  pairCode: string
  pairToken?: string
  expiresAt: string
  brainId: string
  brainPub?: string
  brainFingerprint?: string
  relayUrl?: string
  relayEnabled?: boolean
  relayConnected?: boolean
  lanEnabled?: boolean
  lanPort?: number
  lanUrls?: string[]
}

export async function issueDevicePairTicket(): Promise<DevicePairTicket> {
  return fetchWork<DevicePairTicket>('/gateway/devices/pair-ticket', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
}

export async function fetchPairedDevices(signal?: AbortSignal): Promise<{
  ok: boolean
  brainId: string
  brainFingerprint?: string
  devices: PairedDeviceRecord[]
  lanEnabled?: boolean
  lanPort?: number
  lanUrls?: string[]
  relayEnabled?: boolean
  relayConnected?: boolean
  relayUrl?: string
}> {
  return fetchWork('/gateway/devices', { signal })
}

export async function setMobileRelayEnabled(enabled: boolean, relayUrl?: string): Promise<{
  ok: boolean
  relayEnabled: boolean
  relayConnected: boolean
  relayUrl: string
}> {
  return fetchWork('/gateway/devices/relay', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled, ...(relayUrl ? { relayUrl } : {}) }),
  })
}

export async function setMobileLanEnabled(enabled: boolean): Promise<{
  ok: boolean
  lanEnabled: boolean
  lanPort: number
  lanUrls: string[]
}> {
  return fetchWork('/gateway/devices/lan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled }),
  })
}

export async function revokePairedDevice(deviceId: string): Promise<{ ok: boolean; devices: PairedDeviceRecord[] }> {
  return fetchWork<{ ok: boolean; devices: PairedDeviceRecord[] }>('/gateway/devices/revoke', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceId }),
  })
}

export async function redeemDevicePairCode(input: {
  gatewayUrl?: string
  pairCode: string
  name?: string
  platform?: 'android' | 'ios' | 'web'
}): Promise<{ ok: boolean; deviceId: string; deviceToken: string; brainId: string; device: PairedDeviceRecord }> {
  const rawBase = (input.gatewayUrl || '').trim().replace(/\/+$/, '')
  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost'
  const url = new URL(`${rawBase}/gateway/devices/pair`, origin)
  if (!isAllowedGatewayUrl(url)) {
    throw new Error('工作面板需要 HTTPS 或本机连接')
  }
  const res = await getGatewayTransport().request(url.toString(), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      pairCode: input.pairCode.trim(),
      name: input.name || 'Android Device',
      platform: input.platform || 'android',
    }),
  })
  const body = await res.json().catch(() => null)
  if (!res.ok || !body?.deviceToken) {
    const fallback = !body
      ? '未识别到有效配对口令或主机地址，请检查后重试'
      : `HTTP ${res.status}`
    throw Object.assign(new Error(body?.error || fallback), {
      status: res.status,
      ...(body?.code ? { code: body.code } : {}),
    })
  }
  const effectiveBase = rawBase || (typeof window !== 'undefined' ? window.location.origin : '')
  if (rawBase && typeof window !== 'undefined') {
    try { window.localStorage?.setItem('whale.gateway.url', rawBase) } catch { /* ignore */ }
    setDiscoveredGatewayBaseUrl(rawBase)
  }
  saveDeviceToken(body.deviceToken, effectiveBase)
  return body
}
