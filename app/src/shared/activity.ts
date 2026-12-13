import { formatElapsed } from '@/lib/format-time'
import { fetchAgents, type AgentItem } from '@/lib/gateway'
import { fetchMatters } from '@/lib/matters-api'

export interface ActivityRecord {
  id: string
  kind: 'worker' | 'matter' | 'system'
  title: string
  summary: string
  status: 'running' | 'done' | 'failed' | 'interrupted'
  at: string
  createdAt?: string
  agentId?: string
  workerKey?: string
  matterId?: string
}

export interface ActivityLabels {
  workerFallback: string
  done: string
  failed: string
}

export function cleanActivityTitle(raw: string, fallback: string): string {
  const firstLine = String(raw || '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find(Boolean) || ''
  const stripped = firstLine
    .replace(/^(?:任务|Task)\s*[:：]\s*/i, '')
    .replace(/\s*(?:要求|Requirements?)\s*[:：][\s\S]*$/i, '')
    .trim()
  return stripped || fallback
}

export function mapAgentStatus(status: AgentItem['status']): ActivityRecord['status'] {
  if (status === 'running') return 'running'
  if (status === 'failed') return 'failed'
  if (status === 'interrupted') return 'interrupted'
  return 'done'
}

export async function loadActivityRecords(
  labels: ActivityLabels,
  opts: { limit?: number; signal?: AbortSignal } = {},
): Promise<ActivityRecord[]> {
  const { limit = 80, signal } = opts
  const [agentsRes, mattersRes] = await Promise.all([
    fetchAgents(signal).catch(() => ({ ok: false, agents: [] as AgentItem[] })),
    fetchMatters(signal).catch(() => ({ ok: false, version: 2, matters: [] })),
  ])

  const records: ActivityRecord[] = []

  for (const a of agentsRes.agents || []) {
    if (a.kind === 'worker') {
      const at = a.lastActiveAt || a.createdAt || ''
      if (!at) continue
      const elapsed = formatElapsed(a.createdAt, a.status === 'running' ? null : a.lastActiveAt)
      records.push({
        id: `wrk:${a.id}`,
        kind: 'worker',
        title: cleanActivityTitle(a.title || '', labels.workerFallback),
        summary: elapsed || '',
        status: mapAgentStatus(a.status),
        at,
        createdAt: a.createdAt || undefined,
        agentId: a.id,
        workerKey: a.key || a.id.replace(/^worker:/, ''),
      })
    } else if (a.kind === 'system' && a.lastActiveAt) {
      records.push({
        id: `sys:${a.id}:${a.lastActiveAt}`,
        kind: 'system',
        title: a.title,
        summary: a.status === 'failed' ? labels.failed : labels.done,
        status: mapAgentStatus(a.status),
        at: a.lastActiveAt,
        agentId: a.id,
      })
    }
  }

  for (const m of mattersRes.matters || []) {
    if (m.delivery?.summary && m.delivery.at) {
      records.push({
        id: `mt:${m.id}:delivery:${m.delivery.at}`,
        kind: 'matter',
        title: m.title,
        summary: m.delivery.summary,
        status: 'done',
        at: m.delivery.at,
        matterId: m.id,
      })
    }
    for (const step of m.checklist || []) {
      if (step.delivery?.summary && step.delivery.at) {
        records.push({
          id: `mt:${m.id}:step:${step.id}:${step.delivery.at}`,
          kind: 'matter',
          title: `${m.title} · ${step.title}`,
          summary: step.delivery.summary,
          status: 'done',
          at: step.delivery.at,
          matterId: m.id,
        })
      }
    }
  }

  records.sort((a, b) => {
    if (a.status === 'running' && b.status !== 'running') return -1
    if (b.status === 'running' && a.status !== 'running') return 1
    return Date.parse(b.at) - Date.parse(a.at)
  })

  return records.slice(0, limit)
}
