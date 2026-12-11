/**
 * Matters (L1 「事项」) v3 frontend API client (docs/3-architecture/matters.md).
 * Project (pure container for multi-matter goals) + Matter (sole executable atom with Checklist).
 */
import { fetchWork } from '@/lib/gateway'

export type MatterStatus = 'active' | 'someday' | 'done' | 'canceled'
export type MatterAssignee = 'user' | 'agent'
export type MatterTab = 'current' | 'completed'

export interface ChecklistItem {
  id: string
  title: string
  done: boolean
}

export interface MatterSchedule {
  rrule: string
  prompt: string | null
  active: boolean
  schedule_id?: string | null
  next_run_at?: string | null
  last_run_at?: string | null
  last_summary?: string | null
  paused_by_project?: boolean
}

export interface MatterEntry {
  id: string
  at: string
  author: string
  text: string
  uri?: string | null
}

export interface ProjectProgress {
  done: number
  total: number
  ratio: number
}

export interface MatterProject {
  id: string
  title: string
  notes: string
  status: MatterStatus
  areas: string[]
  refs: string[]
  entries: MatterEntry[]
  order: number
  created_at: string
  updated_at: string
  completed_at?: string
  progress: ProjectProgress
}

export interface Matter {
  id: string
  title: string
  notes: string
  status: MatterStatus
  assignee: MatterAssignee
  project_id: string | null
  areas: string[]
  when: string | null
  deadline: string | null
  schedule: MatterSchedule | null
  checklist: ChecklistItem[]
  refs: string[]
  entries: MatterEntry[]
  order: number
  created_at: string
  updated_at: string
  completed_at?: string
}

export interface MattersSnapshot {
  ok: boolean
  version: number
  projects: MatterProject[]
  matters: Matter[]
}

export async function fetchMatters(signal?: AbortSignal): Promise<MattersSnapshot> {
  return fetchWork<MattersSnapshot>('/gateway/host/matters', { signal })
}

export async function createMatter(payload: {
  kind?: 'matter' | 'project'
  title: string
  assignee?: MatterAssignee
  project_id?: string | null
  areas?: string[]
  notes?: string
  status?: 'active' | 'someday'
  when?: string | null
  deadline?: string | null
  rrule?: string | null
  prompt?: string | null
  active?: boolean
  checklist?: Array<string | ChecklistItem>
  refs?: string[]
}): Promise<{ ok: boolean; kind: 'matter' | 'project'; item: Matter | MatterProject }> {
  return fetchWork('/gateway/host/matters/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function updateMatter(payload: {
  id: string
  kind?: 'matter' | 'project'
  title?: string
  notes?: string
  status?: MatterStatus
  assignee?: MatterAssignee
  project_id?: string | null
  areas?: string[]
  when?: string | null
  deadline?: string | null
  schedule?: MatterSchedule | null
  rrule?: string | null
  prompt?: string | null
  active?: boolean
  checklist?: ChecklistItem[]
  ref?: string
  refs?: string[]
  entry?: string | { text: string; author?: string; uri?: string }
}): Promise<{ ok: boolean; kind: 'matter' | 'project'; item: Matter | MatterProject }> {
  return fetchWork('/gateway/host/matters/update', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function deleteMatter(payload: {
  id: string
}): Promise<{ ok: boolean; kind: string; id: string }> {
  return fetchWork('/gateway/host/matters/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}
