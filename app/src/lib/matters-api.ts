/**
 * Matters (L1 「事项」) v3 frontend API client (docs/3-architecture/matters.md).
 * Project (pure container for multi-matter goals) + Matter (sole executable atom with Checklist).
 */
import { fetchWork } from '@/lib/gateway'

export type MatterStatus = 'active' | 'someday' | 'done' | 'canceled'
export type MatterTab = 'today' | 'schedule' | 'projects' | 'completed'

export interface MatterDelivery {
  summary: string
  at: string
  refs?: string[]
}

export interface ChecklistItem {
  id: string
  title: string
  done: boolean
  delivery?: MatterDelivery | null
}

export interface MatterSchedule {
  rrule: string
  active: boolean
  schedule_id?: string | null
  next_run_at?: string | null
  last_run_at?: string | null
  last_done_date?: string | null
  paused_by_project?: boolean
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
  order: number
  created_at: string
  updated_at: string
  completed_at?: string
  deleted_at?: string | null
  progress: ProjectProgress
}

export interface Matter {
  id: string
  title: string
  notes: string
  status: MatterStatus
  project_id: string | null
  areas: string[]
  when: string | null
  deadline: string | null
  schedule: MatterSchedule | null
  delivery?: MatterDelivery | null
  checklist: ChecklistItem[]
  refs: string[]
  order: number
  created_at: string
  updated_at: string
  completed_at?: string
  deleted_at?: string | null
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
  project_id?: string | null
  areas?: string[]
  notes?: string
  status?: 'active' | 'someday'
  when?: string | null
  deadline?: string | null
  rrule?: string | null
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
  project_id?: string | null
  areas?: string[]
  when?: string | null
  deadline?: string | null
  order?: number
  schedule?: MatterSchedule | null
  rrule?: string | null
  active?: boolean
  last_done_date?: string | null
  checklist?: ChecklistItem[]
  deliver?: { summary: string; refs?: string[]; step_id?: string | null } | null
  ref?: string
  refs?: string[]
  promote?: boolean
}): Promise<{ ok: boolean; kind: 'matter' | 'project'; item: Matter | MatterProject }> {
  return fetchWork('/gateway/host/matters/update', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function deleteMatter(payload: {
  id: string
  permanent?: boolean
}): Promise<{ ok: boolean; kind: string; id: string; soft?: boolean; permanent?: boolean }> {
  return fetchWork('/gateway/host/matters/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function restoreMatter(payload: {
  id: string
}): Promise<{ ok: boolean; kind: string; id: string; item: Matter | MatterProject }> {
  return fetchWork('/gateway/host/matters/restore', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function readMatterRefContent(
  path: string,
  signal?: AbortSignal,
): Promise<{
  ok: boolean
  artifact_id: string
  path: string
  name: string
  title: string
  summary: string
  goal_id: string
  goal_title: string
  size: number
  created_at: string
  content: string
}> {
  return fetchWork(`/gateway/host/matters/file?path=${encodeURIComponent(path)}`, { signal })
}
