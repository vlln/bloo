/**
 * Matters (L1 「事项」) v2 frontend API client (docs/3-architecture/matters.md).
 * Calls the generic `/gateway/host/matters*` pass-through.
 */
import { fetchWork } from '@/lib/gateway'

export type MatterStatus = 'active' | 'someday' | 'done' | 'canceled'
export type MatterAssignee = 'user' | 'agent'
export type MatterTab = 'current' | 'completed'

export interface MatterSchedule {
  rrule: string
  prompt: string | null
  active: boolean
  schedule_id?: string | null
  next_run_at?: string | null
  last_run_at?: string | null
  last_summary?: string | null
  paused_by_parent?: boolean
}

export interface MatterEntry {
  id: string
  at: string
  author: string
  text: string
  uri?: string | null
}

export interface MatterProgress {
  done: number
  total: number
  ratio: number
}

export interface Matter {
  id: string
  title: string
  notes: string
  status: MatterStatus
  assignee: MatterAssignee
  parent_id: string | null
  area: string | null
  when: string | null
  deadline: string | null
  schedule: MatterSchedule | null
  refs: string[]
  entries: MatterEntry[]
  order: number
  created_at: string
  updated_at: string
  completed_at?: string
  progress?: MatterProgress
}

export interface MattersSnapshot {
  ok: boolean
  version: number
  matters: Matter[]
}

export async function fetchMatters(signal?: AbortSignal): Promise<MattersSnapshot> {
  return fetchWork<MattersSnapshot>('/gateway/host/matters', { signal })
}

export async function createMatter(payload: {
  title: string
  assignee?: MatterAssignee
  parent_id?: string | null
  area?: string | null
  notes?: string
  status?: 'active' | 'someday'
  when?: string | null
  deadline?: string | null
  rrule?: string | null
  prompt?: string | null
  active?: boolean
  refs?: string[]
}): Promise<{ ok: boolean; item: Matter }> {
  return fetchWork('/gateway/host/matters/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function updateMatter(payload: {
  id: string
  title?: string
  notes?: string
  status?: MatterStatus
  assignee?: MatterAssignee
  parent_id?: string | null
  area?: string | null
  when?: string | null
  deadline?: string | null
  schedule?: MatterSchedule | null
  rrule?: string | null
  prompt?: string | null
  active?: boolean
  ref?: string
  refs?: string[]
  entry?: string | { text: string; author?: string; uri?: string }
}): Promise<{ ok: boolean; item: Matter }> {
  return fetchWork('/gateway/host/matters/update', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function deleteMatter(payload: {
  id: string
}): Promise<{ ok: boolean; id: string }> {
  return fetchWork('/gateway/host/matters/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}
