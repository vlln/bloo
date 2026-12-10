/**
 * Matters (L1 「事项」) frontend API client (docs/3-architecture/matters.md).
 * Calls the generic `/gateway/host/matters*` pass-through.
 */
import { fetchWork } from '@/lib/gateway'

export type ProjectStatus = 'active' | 'someday' | 'done' | 'canceled'
export type TodoStatus = 'open' | 'done' | 'canceled'
export type MatterView = 'today' | 'upcoming' | 'anytime' | 'logbook'

export interface MatterArea {
  id: string
  title: string
  order: number
  created_at: string
}

export interface MatterHeading {
  id: string
  title: string
  order: number
}

export interface MatterTimelineEntry {
  id: string
  at: string
  author: string
  text: string
}

export interface MatterProjectProgress {
  done: number
  total: number
  ratio: number
}

export interface MatterProject {
  id: string
  slug: string
  title: string
  description: string
  area_id: string | null
  status: ProjectStatus
  paths: string[]
  headings: MatterHeading[]
  entries: MatterTimelineEntry[]
  order: number
  created_at: string
  updated_at: string
  completed_at?: string
  progress: MatterProjectProgress
}

export interface MatterChecklistItem {
  id: string
  title: string
  done: boolean
}

export interface MatterTodo {
  id: string
  title: string
  notes: string
  status: TodoStatus
  project_id: string | null
  heading_id: string | null
  area_id: string | null
  when: string | null
  deadline: string | null
  rrule: string | null
  active: boolean
  prompt: string | null
  schedule_id?: string | null
  next_run_at?: string | null
  checklist: MatterChecklistItem[]
  tags: string[]
  order: number
  created_at: string
  updated_at: string
  completed_at?: string
}

export interface MattersSnapshot {
  ok: boolean
  areas: MatterArea[]
  projects: MatterProject[]
  todos: MatterTodo[]
}

export async function fetchMatters(signal?: AbortSignal): Promise<MattersSnapshot> {
  return fetchWork<MattersSnapshot>('/gateway/host/matters', { signal })
}

export async function createMatter(payload: {
  kind: 'area' | 'project' | 'heading' | 'todo'
  title: string
  parent?: string | null
  project_id?: string | null
  area_id?: string | null
  heading_id?: string | null
  description?: string
  notes?: string
  when?: string | null
  deadline?: string | null
  rrule?: string | null
  prompt?: string | null
  active?: boolean
  checklist?: Array<string | MatterChecklistItem>
  tags?: string[]
  paths?: string[]
}): Promise<{ ok: boolean; kind: string; item: MatterArea | MatterProject | MatterHeading | MatterTodo }> {
  return fetchWork('/gateway/host/matters/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function updateMatter(payload: {
  id: string
  kind?: 'area' | 'project' | 'heading' | 'todo'
  title?: string
  notes?: string
  description?: string
  status?: ProjectStatus | TodoStatus
  project_id?: string | null
  area_id?: string | null
  heading_id?: string | null
  when?: string | null
  deadline?: string | null
  rrule?: string | null
  prompt?: string | null
  active?: boolean
  checklist?: MatterChecklistItem[]
  tags?: string[]
  paths?: string[]
  entry?: string
}): Promise<{ ok: boolean; kind: string; item: MatterArea | MatterProject | MatterTodo }> {
  return fetchWork('/gateway/host/matters/update', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function deleteMatter(payload: {
  id: string
  kind?: 'area' | 'project' | 'heading' | 'todo'
}): Promise<{ ok: boolean; kind: string; id: string }> {
  return fetchWork('/gateway/host/matters/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}
