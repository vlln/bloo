import { fetchWork } from './client'

export interface McpServerEntry {
  transport: 'stdio' | 'streamable-http'
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  url?: string
  headers?: Record<string, string>
}

export interface McpServerRecord {
  name: string
  source: string
  entry: McpServerEntry | null
  configHash: string | null
  approvalStatus: 'pending' | 'approved'
  approved: boolean
  enabled: boolean
  tampered: boolean
  approvedAt: string | null
  status: string
  liveStatus: { state?: string; lastError?: string } | null
  lastError: string | null
}

export interface ManagedChannelRecord {
  id: string
  adapter: 'feishu' | 'webhook' | string
  name: string
  source: string
  config: Record<string, unknown> | null
  secretRefs: Record<string, string>
  missingSecrets: string[]
  configHash: string | null
  approvalStatus: 'pending' | 'approved'
  approved: boolean
  enabled: boolean
  tampered: boolean
  approvedAt: string | null
  status: string
  lastError: string | null
}

export async function fetchMcps(signal?: AbortSignal): Promise<McpServerRecord[]> {
  return (await fetchWork<{ ok: boolean; servers: McpServerRecord[] }>('/gateway/mcps', { signal })).servers ?? []
}

export async function saveMcp(name: string, entry: McpServerEntry): Promise<McpServerRecord | null> {
  return (await fetchWork<{ ok: boolean; server: McpServerRecord | null }>('/gateway/mcps', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, entry }),
  })).server ?? null
}

export async function approveMcp(name: string, approved: boolean): Promise<McpServerRecord | null> {
  return (await fetchWork<{ ok: boolean; server: McpServerRecord | null }>('/gateway/mcps/approve', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, approved }),
  })).server ?? null
}

export async function toggleMcp(name: string, enabled: boolean): Promise<McpServerRecord | null> {
  return (await fetchWork<{ ok: boolean; server: McpServerRecord | null }>('/gateway/mcps/toggle', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, enabled }),
  })).server ?? null
}

export async function probeMcp(name: string): Promise<{ ok: boolean; probe?: unknown }> {
  return fetchWork<{ ok: boolean; probe?: unknown }>('/gateway/mcps/probe', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name }),
  })
}

export async function removeMcp(name: string): Promise<void> {
  await fetchWork('/gateway/mcps/remove', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name }),
  })
}

export async function fetchManagedChannels(signal?: AbortSignal): Promise<ManagedChannelRecord[]> {
  return (await fetchWork<{ ok: boolean; managed?: ManagedChannelRecord[] }>('/gateway/channels', { signal })).managed ?? []
}

export async function saveManagedChannel(input: {
  id: string
  adapter: 'webhook' | 'feishu'
  name: string
  config: Record<string, unknown>
  secretRefs?: Record<string, string>
  secrets?: Record<string, string>
}): Promise<ManagedChannelRecord | null> {
  const { secrets, ...channel } = input
  return (await fetchWork<{ ok: boolean; channel: ManagedChannelRecord | null }>('/gateway/channels/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ channel, ...(secrets ? { secrets } : {}) }),
  })).channel ?? null
}

export async function approveManagedChannel(id: string, approved: boolean): Promise<ManagedChannelRecord | null> {
  return (await fetchWork<{ ok: boolean; channel: ManagedChannelRecord | null }>('/gateway/channels/approve', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id, approved }),
  })).channel ?? null
}

export async function toggleManagedChannel(id: string, enabled: boolean): Promise<ManagedChannelRecord | null> {
  return (await fetchWork<{ ok: boolean; channel: ManagedChannelRecord | null }>('/gateway/channels/toggle', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id, enabled }),
  })).channel ?? null
}

export interface WorkerDriverRecord {
  id: string
  name: string
  description: string
  command: string
  args: string[]
  env: Record<string, string>
  builtin: boolean
  binPath: string | null
  status: 'ready' | 'pending' | 'disabled' | 'unavailable' | 'error' | string
  approvalStatus: 'pending' | 'approved'
  approved: boolean
  enabled: boolean
  tampered: boolean
  canActivate: boolean
  approvedAt: string | null
  error: string | null
  /** Model the owner prefers for new sessions of this Worker; empty = the Worker's own default. */
  defaultModel?: string
}

export interface WorkerProbeResult {
  ok: boolean
  agentInfo?: { name?: string; version?: string } | null
  models?: Array<{ value: string; name: string; group?: string }>
  error?: string
}

export async function fetchWorkerDrivers(signal?: AbortSignal): Promise<WorkerDriverRecord[]> {
  return (await fetchWork<{ ok: boolean; workers?: WorkerDriverRecord[] }>('/gateway/worker-drivers', { signal })).workers ?? []
}

export async function saveWorkerDriver(input: {
  id: string
  name?: string
  description?: string
  command: string
  args?: string[]
  env?: Record<string, string>
}): Promise<WorkerDriverRecord | null> {
  return (await fetchWork<{ ok: boolean; worker?: WorkerDriverRecord | null }>('/gateway/worker-drivers', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  })).worker ?? null
}

export async function approveWorkerDriver(id: string, approved: boolean): Promise<WorkerDriverRecord | null> {
  return (await fetchWork<{ ok: boolean; worker?: WorkerDriverRecord | null }>('/gateway/worker-drivers/approve', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id, approved }),
  })).worker ?? null
}

export async function toggleWorkerDriver(id: string, enabled: boolean): Promise<WorkerDriverRecord | null> {
  return (await fetchWork<{ ok: boolean; worker?: WorkerDriverRecord | null }>('/gateway/worker-drivers/toggle', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id, enabled }),
  })).worker ?? null
}

export async function probeWorkerDriver(id: string): Promise<{ ok: boolean; result?: WorkerProbeResult }> {
  return fetchWork('/gateway/worker-drivers/probe', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id }),
  })
}

export async function setWorkerDriverModel(id: string, model: string): Promise<WorkerDriverRecord | null> {
  return (await fetchWork<{ ok: boolean; worker?: WorkerDriverRecord | null }>('/gateway/worker-drivers/model', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id, model }),
  })).worker ?? null
}

export async function removeWorkerDriver(id: string): Promise<void> {
  await fetchWork('/gateway/worker-drivers/remove', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id }),
  })
}

export async function testManagedChannel(id: string): Promise<{ ok: boolean; result?: unknown }> {
  return fetchWork<{ ok: boolean; result?: unknown }>('/gateway/channels/test', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id }),
  })
}

export async function removeManagedChannel(id: string): Promise<void> {
  await fetchWork('/gateway/channels/remove', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id }),
  })
}
