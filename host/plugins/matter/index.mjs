// Standalone Cordis plugin: plugins/matter (ctx.matters) — v3 Control Plane
// Model:
//   - Project (pure container for multi-matter goals; never wraps a lone routine/task)
//   - Matter  (sole executable atom: when/deadline, schedule, checklist, notes, refs, entries)
//   - areas: string[] (soft agent-maintained tags on Project or Matter; Archive is status, not a folder)
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { createArtifactSource } from '../../lib/artifact-source.mjs'
import { findDelivery, readHeadChain } from '../../lib/head-chain.mjs'
import { resolveWhaleHome } from '../../protocol/whale-home.mjs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { whaleRefToId } from '../../protocol/whale-uri.mjs'

import { defineDescriptor } from '../../protocol/manifest.mjs'

export const name = 'whale-matter'
export const manifestDescriptor = defineDescriptor({
  id: 'matters',
  category: 'runtime',
  order: 50,
  uri: 'whale://matter',
  summary: '长期事项、项目与归属定时任务（Matters + Schedule）',
  tools: ['matter_create', 'matter_update', 'matter_list', 'matter_get'],
  doc: '跨轮跟进的目标、项目、清点与定时提醒统一归入 [事项](whale://matter)，通过 matter_* 工具读写。定时任务归属在对应事项下，事项完结时自动暂停、重开时自动恢复。',
})
export const MATTER_STATUSES = Object.freeze(['active', 'someday', 'done', 'canceled'])

function defaultMattersPath(config = {}) {
  if (config.storePath) return resolve(config.storePath)
  return join(resolveWhaleHome(config), 'matters', 'matters.json')
}

function makeId(prefix = 'mt') {
  return `${prefix}_${randomBytes(5).toString('hex')}`
}

function normalizeWorkspace(raw) {
  if (raw === null || raw === undefined) return null
  const s = String(raw).trim()
  if (!s) return null
  const expanded = s === '~' ? homedir() : (s.startsWith('~/') ? join(homedir(), s.slice(2)) : s)
  return resolve(expanded)
}

function normalizeStringList(list) {
  if (!Array.isArray(list)) return []
  return [...new Set(list.map((s) => String(s || '').trim()).filter(Boolean))]
}

function normalizeAreas(rawAreas, fallbackArea = null) {
  if (Array.isArray(rawAreas)) return normalizeStringList(rawAreas)
  if (typeof rawAreas === 'string' && rawAreas.trim()) return [rawAreas.trim()]
  if (typeof fallbackArea === 'string' && fallbackArea.trim()) return [fallbackArea.trim()]
  return []
}

function normalizeDelivery(raw, fallbackAt = null) {
  if (!raw || typeof raw !== 'object') return null
  const list = []
  if (Array.isArray(raw.refs)) {
    for (const r of raw.refs) {
      const s = String(r || '').trim()
      if (s && !list.includes(s)) list.push(s)
    }
  }
  // COMPAT(remove-by: 0.13.0): accept single `ref` alongside `refs[]` during v0.12 transition.
  if (typeof raw.ref === 'string' && raw.ref.trim() && !list.includes(raw.ref.trim())) {
    list.push(raw.ref.trim())
  }
  const explicitSummary = String(raw.summary || '').trim()
  const fallbackName = list.length > 0 ? list[0].split(/[\\/]/).filter(Boolean).pop() || list[0] : ''
  const summary = explicitSummary || fallbackName
  if (!summary) return null
  const at = typeof raw.at === 'string' && raw.at.trim() ? raw.at.trim() : (fallbackAt || new Date().toISOString())
  return { summary, at, ...(list.length > 0 ? { refs: list } : {}) }
}

function normalizeChecklist(list) {
  if (!Array.isArray(list)) return []
  return list
    .map((item) => {
      if (typeof item === 'string') {
        const title = item.trim()
        return title ? { id: makeId('chk'), title, done: false } : null
      }
      if (!item || typeof item !== 'object') return null
      const title = String(item.title || '').trim()
      if (!title) return null
      const delivery = normalizeDelivery(item.delivery)
      return {
        id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : makeId('chk'),
        title,
        done: Boolean(item.done),
        ...(delivery ? { delivery } : {}),
      }
    })
    .filter(Boolean)
}

function normalizeDateOnly(raw) {
  if (raw === null || raw === undefined || raw === '') return null
  const s = String(raw).trim()
  if (!s) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  const parsed = Date.parse(s)
  if (Number.isFinite(parsed)) return new Date(parsed).toISOString().slice(0, 10)
  return s
}

/** Normalize `when`: accepts `YYYY-MM-DD` (all-day) or `YYYY-MM-DDTHH:MM` (local date + clock time). */
function normalizeWhen(raw) {
  if (raw === null || raw === undefined || raw === '') return null
  const s = String(raw).trim()
  if (!s) return null
  const dt = s.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::\d{2})?$/)
  if (dt) return `${dt[1]}T${dt[2]}`
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  const parsed = Date.parse(s)
  if (Number.isFinite(parsed)) return new Date(parsed).toISOString().slice(0, 10)
  return s
}

function isoToLocalWhen(isoStr) {
  if (!isoStr || typeof isoStr !== 'string') return null
  const dt = new Date(isoStr)
  if (Number.isNaN(dt.getTime())) return null
  const y = dt.getFullYear()
  const mo = String(dt.getMonth() + 1).padStart(2, '0')
  const d = String(dt.getDate()).padStart(2, '0')
  const hh = String(dt.getHours()).padStart(2, '0')
  const mm = String(dt.getMinutes()).padStart(2, '0')
  return `${y}-${mo}-${d}T${hh}:${mm}`
}

function formatDshRrule(rawRrule, whenStr = null) {
  const s = String(rawRrule || '').trim()
  if (!s) return ''
  if (/^DTSTART/im.test(s) && s.includes('\n')) return s
  const ruleBody = s.replace(/^RRULE:/i, '').trim()
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

  let y, mo, d, hh, mm
  const whenMatch = String(whenStr || '').match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/)
  if (whenMatch) {
    y = whenMatch[1]
    mo = whenMatch[2]
    d = whenMatch[3]
    hh = whenMatch[4] || null
    mm = whenMatch[5] || null
  } else {
    const now = new Date()
    y = String(now.getFullYear())
    mo = String(now.getMonth() + 1).padStart(2, '0')
    d = String(now.getDate()).padStart(2, '0')
  }

  if (!hh) {
    const bh = ruleBody.match(/(?:^|;)BYHOUR=(\d{1,2})/i)
    const bm = ruleBody.match(/(?:^|;)BYMINUTE=(\d{1,2})/i)
    hh = bh ? bh[1].padStart(2, '0') : '09'
    mm = bm ? bm[1].padStart(2, '0') : '00'
  }
  return `DTSTART;TZID=${tz}:${y}${mo}${d}T${hh}${mm}00\nRRULE:${ruleBody}`
}

function buildOneShotAtIso(whenWithTime) {
  const m = String(whenWithTime || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/)
  if (!m) return null
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), 0, 0)
  return Number.isNaN(dt.getTime()) ? null : dt.toISOString()
}

function normalizeSchedule(raw, existing = null) {
  if (raw === null) return null
  if (!raw || typeof raw !== 'object') return existing
  const rrule = raw.rrule !== undefined ? String(raw.rrule || '').trim() : (existing?.rrule || '')
  if (!rrule) return null
  return {
    rrule,
    active: raw.active !== undefined ? Boolean(raw.active) : (existing?.active ?? true),
    schedule_id: raw.schedule_id !== undefined ? raw.schedule_id : (existing?.schedule_id ?? null),
    next_run_at: raw.next_run_at !== undefined ? raw.next_run_at : (existing?.next_run_at ?? null),
    last_run_at: raw.last_run_at !== undefined ? raw.last_run_at : (existing?.last_run_at ?? null),
    last_done_date: raw.last_done_date !== undefined
      ? normalizeDateOnly(raw.last_done_date)
      : (existing?.last_done_date ?? null),
    ...(raw.paused_by_project !== undefined
      ? (raw.paused_by_project ? { paused_by_project: true } : {})
      : (existing?.paused_by_project || existing?.paused_by_parent ? { paused_by_project: true } : {})),
  }
}

function latestMeaningfulSummary(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return null
  for (const e of entries) {
    const text = String(e?.text || '').trim()
    if (!text || /^Goal created:/i.test(text)) continue
    return text.slice(0, 140)
  }
  return null
}

function writeStore(filePath, data) {
  if (!filePath) return
  mkdirSync(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  renameSync(tmp, filePath)
}

/**
 * One-time upgrade from v2 (single Matter table with parent_id) -> v3 (Project + Matter with checklist & areas[]).
 * Any v2 parent Matter that owns sub-matters is promoted into a Project; standalone Matters stay project_id=null.
 */
export function migrateFromV2(v2, nowIso = () => new Date().toISOString()) {
  const list = Array.isArray(v2?.matters) ? v2.matters : []
  const subsByParent = new Map()
  for (const m of list) {
    if (m.parent_id) {
      const arr = subsByParent.get(m.parent_id) ?? []
      arr.push(m)
      subsByParent.set(m.parent_id, arr)
    }
  }

  const projects = []
  const matters = []
  const parentToProjectId = new Map()

  for (const m of list) {
    if (m.parent_id) continue
    const kids = subsByParent.get(m.id) ?? []
    const ts = m.updated_at || m.created_at || nowIso()
    if (kids.length > 0) {
      const prjId = makeId('prj')
      parentToProjectId.set(m.id, prjId)
      projects.push({
        id: prjId,
        title: m.title || 'Untitled',
        notes: String(m.notes || '').trim(),
        status: MATTER_STATUSES.includes(m.status) ? m.status : 'active',
        areas: normalizeAreas(m.areas, m.area),
        refs: normalizeStringList(m.refs),
        entries: Array.isArray(m.entries) ? m.entries : [],
        order: m.order ?? 10,
        created_at: m.created_at || ts,
        updated_at: ts,
        ...(m.completed_at ? { completed_at: m.completed_at } : {}),
      })
      continue
    }

    matters.push({
      id: m.id || makeId('mt'),
      title: m.title || 'Untitled',
      notes: String(m.notes || '').trim(),
      status: MATTER_STATUSES.includes(m.status) ? m.status : 'active',
      project_id: null,
      areas: normalizeAreas(m.areas, m.area),
      when: normalizeDateOnly(m.when),
      deadline: normalizeDateOnly(m.deadline),
      schedule: normalizeSchedule(m.schedule, null),
      checklist: normalizeChecklist(m.checklist),
      refs: normalizeStringList(m.refs),
      entries: Array.isArray(m.entries) ? m.entries : [],
      order: m.order ?? 10,
      created_at: m.created_at || ts,
      updated_at: ts,
      ...(m.completed_at ? { completed_at: m.completed_at } : {}),
    })
  }

  for (const m of list) {
    if (!m.parent_id) continue
    const ts = m.updated_at || m.created_at || nowIso()
    matters.push({
      id: m.id || makeId('mt'),
      title: m.title || 'Untitled',
      notes: String(m.notes || '').trim(),
      status: MATTER_STATUSES.includes(m.status) ? m.status : 'active',
      project_id: parentToProjectId.get(m.parent_id) ?? null,
      areas: normalizeAreas(m.areas, m.area),
      when: normalizeDateOnly(m.when),
      deadline: normalizeDateOnly(m.deadline),
      schedule: normalizeSchedule(m.schedule, null),
      checklist: normalizeChecklist(m.checklist),
      refs: normalizeStringList(m.refs),
      entries: Array.isArray(m.entries) ? m.entries : [],
      order: m.order ?? 10,
      created_at: m.created_at || ts,
      updated_at: ts,
      ...(m.completed_at ? { completed_at: m.completed_at } : {}),
    })
  }

  return { version: 3, projects, matters }
}

/**
 * One-time upgrade from v1 (areas/projects/todos) -> v3.
 * Single-shell recurring projects flatten into standalone agent routine Matters.
 */
export function migrateFromV1(v1, nowIso = () => new Date().toISOString()) {
  const areas = Array.isArray(v1?.areas) ? v1.areas : []
  const oldProjects = Array.isArray(v1?.projects) ? v1.projects : []
  const oldTodos = Array.isArray(v1?.todos) ? v1.todos : []
  const areaById = new Map(areas.map((a) => [a.id, a.title]))

  const todosByProject = new Map()
  for (const td of oldTodos) {
    if (td.project_id) {
      const list = todosByProject.get(td.project_id) ?? []
      list.push(td)
      todosByProject.set(td.project_id, list)
    }
  }

  const projects = []
  const matters = []
  let pOrder = 0
  let mOrder = 0

  for (const p of oldProjects) {
    const kids = todosByProject.get(p.id) ?? []
    const ts = p.updated_at || p.created_at || nowIso()
    const areaList = p.area_id && areaById.get(p.area_id) ? [areaById.get(p.area_id)] : []
    const entries = Array.isArray(p.entries) ? p.entries : []

    if (kids.length === 1 && (kids[0].rrule || kids[0].prompt || kids[0].schedule_id)) {
      const td = kids[0]
      matters.push({
        id: makeId('mt'),
        title: p.title || td.title || 'Untitled',
        notes: String(p.description || td.notes || '').trim(),
        status: MATTER_STATUSES.includes(p.status) ? p.status : 'active',
        project_id: null,
        areas: areaList,
        when: td.when && td.when !== 'someday' ? normalizeDateOnly(td.when) : null,
        deadline: normalizeDateOnly(td.deadline),
        schedule: td.rrule ? {
          rrule: td.rrule,
          prompt: td.prompt || null,
          active: p.status === 'active' ? Boolean(td.active ?? true) : false,
          schedule_id: td.schedule_id || null,
          next_run_at: td.next_run_at || null,
          last_run_at: entries.find((e) => e?.text && !/^Goal created:/i.test(e.text))?.at || null,
          last_summary: latestMeaningfulSummary(entries),
        } : null,
        checklist: normalizeChecklist(td.checklist),
        refs: normalizeStringList(p.paths),
        entries,
        order: (mOrder += 10),
        created_at: p.created_at || ts,
        updated_at: ts,
        ...(p.completed_at ? { completed_at: p.completed_at } : {}),
      })
      continue
    }

    const prjId = makeId('prj')
    projects.push({
      id: prjId,
      title: p.title || 'Untitled',
      notes: String(p.description || '').trim(),
      status: MATTER_STATUSES.includes(p.status) ? p.status : 'active',
      areas: areaList,
      refs: normalizeStringList(p.paths),
      entries,
      order: (pOrder += 10),
      created_at: p.created_at || ts,
      updated_at: ts,
      ...(p.completed_at ? { completed_at: p.completed_at } : {}),
    })

    for (const td of kids) {
      const cts = td.updated_at || td.created_at || ts
      matters.push({
        id: makeId('mt'),
        title: td.title || 'Untitled',
        notes: String(td.notes || '').trim(),
        status: td.status === 'open' ? (td.when === 'someday' ? 'someday' : 'active') : (MATTER_STATUSES.includes(td.status) ? td.status : 'active'),
        project_id: prjId,
        areas: areaList,
        when: td.when && td.when !== 'someday' ? normalizeDateOnly(td.when) : null,
        deadline: normalizeDateOnly(td.deadline),
        schedule: td.rrule ? {
          rrule: td.rrule,
          prompt: td.prompt || null,
          active: Boolean(td.active ?? true),
          schedule_id: td.schedule_id || null,
          next_run_at: td.next_run_at || null,
          last_run_at: null,
          last_summary: null,
          ...(td.paused_by_project ? { paused_by_project: true } : {}),
        } : null,
        checklist: normalizeChecklist(td.checklist),
        refs: [],
        entries: [],
        order: (mOrder += 10),
        created_at: td.created_at || cts,
        updated_at: cts,
        ...(td.completed_at ? { completed_at: td.completed_at } : {}),
      })
    }
  }

  for (const td of oldTodos) {
    if (td.project_id) continue
    const ts = td.updated_at || td.created_at || nowIso()
    const areaList = td.area_id && areaById.get(td.area_id) ? [areaById.get(td.area_id)] : []
    matters.push({
      id: makeId('mt'),
      title: td.title || 'Untitled',
      notes: String(td.notes || '').trim(),
      status: td.status === 'open' ? (td.when === 'someday' ? 'someday' : 'active') : (MATTER_STATUSES.includes(td.status) ? td.status : 'active'),
      project_id: null,
      areas: areaList,
      when: td.when && td.when !== 'someday' ? normalizeDateOnly(td.when) : null,
      deadline: normalizeDateOnly(td.deadline),
      schedule: td.rrule ? {
        rrule: td.rrule,
        prompt: td.prompt || null,
        active: Boolean(td.active ?? true),
        schedule_id: td.schedule_id || null,
        next_run_at: td.next_run_at || null,
        last_run_at: null,
        last_summary: null,
      } : null,
      checklist: normalizeChecklist(td.checklist),
      refs: [],
      entries: [],
      order: (mOrder += 10),
      created_at: td.created_at || ts,
      updated_at: ts,
      ...(td.completed_at ? { completed_at: td.completed_at } : {}),
    })
  }

  return { version: 3, projects, matters }
}

/**
 * One-time cold-start migration directly from legacy <DSH_HOME>/goals/goals.json -> v3.
 */
export function migrateFromLegacyGoals(legacyGoalsPath, scheduleCatalog = [], nowIso = () => new Date().toISOString()) {
  if (!legacyGoalsPath || !existsSync(legacyGoalsPath)) {
    return { version: 3, projects: [], matters: [] }
  }
  let parsed
  try {
    parsed = JSON.parse(readFileSync(legacyGoalsPath, 'utf8'))
  } catch {
    return { version: 3, projects: [], matters: [] }
  }
  const legacyGoals = Array.isArray(parsed?.goals) ? parsed.goals : []
  const schById = new Map((Array.isArray(scheduleCatalog) ? scheduleCatalog : []).map((s) => [s.id, s]))

  const childrenByParent = new Map()
  for (const g of legacyGoals) {
    if (g.parent_id) {
      const list = childrenByParent.get(g.parent_id) ?? []
      list.push(g)
      childrenByParent.set(g.parent_id, list)
    }
  }

  const projects = []
  const matters = []
  let pOrder = 0
  let mOrder = 0

  for (const g of legacyGoals) {
    if (g.parent_id) continue
    const kids = childrenByParent.get(g.goal_id) ?? []
    const schIds = Array.isArray(g.schedule_ids) ? g.schedule_ids : []
    const entries = Array.isArray(g.entries) ? g.entries : []
    const ts = g.updated_at || g.created_at || nowIso()
    const status = g.status === 'done' ? 'done' : 'active'

    if (kids.length === 0 && schIds.length <= 1) {
      const sch = schIds.length === 1 ? schById.get(schIds[0]) : null
      const hasSchedule = schIds.length === 1
      matters.push({
        id: makeId('mt'),
        title: g.title || sch?.title || g.slug || 'Untitled',
        notes: String(g.description || g.current_state || '').trim(),
        status,
        project_id: null,
        areas: [],
        when: null,
        deadline: null,
        schedule: hasSchedule ? {
          rrule: sch?.rrule || '',
          prompt: sch?.prompt || null,
          active: sch ? Boolean(sch.active ?? sch.enabled ?? true) : status === 'active',
          schedule_id: schIds[0],
          next_run_at: sch?.nextRunAt || sch?.next_run_at || null,
          last_run_at: entries.find((e) => e?.text && !/^Goal created:/i.test(e.text))?.at || null,
          last_summary: latestMeaningfulSummary(entries),
        } : null,
        checklist: [],
        refs: normalizeStringList(g.paths),
        entries,
        order: (mOrder += 10),
        created_at: g.created_at || ts,
        updated_at: ts,
        ...(status === 'done' ? { completed_at: ts } : {}),
      })
      continue
    }

    const prjId = makeId('prj')
    projects.push({
      id: prjId,
      title: g.title || g.slug || 'Untitled',
      notes: String(g.description || '').trim(),
      status,
      areas: [],
      refs: normalizeStringList(g.paths),
      entries,
      order: (pOrder += 10),
      created_at: g.created_at || ts,
      updated_at: ts,
      ...(status === 'done' ? { completed_at: ts } : {}),
    })

    for (const schId of schIds) {
      const sch = schById.get(schId)
      matters.push({
        id: makeId('mt'),
        title: sch?.title || g.title || 'Scheduled task',
        notes: '',
        status,
        project_id: prjId,
        areas: [],
        when: null,
        deadline: null,
        schedule: {
          rrule: sch?.rrule || '',
          prompt: sch?.prompt || null,
          active: sch ? Boolean(sch.active ?? sch.enabled ?? true) : status === 'active',
          schedule_id: schId,
          next_run_at: sch?.nextRunAt || sch?.next_run_at || null,
          last_run_at: null,
          last_summary: null,
        },
        checklist: [],
        refs: [],
        entries: [],
        order: (mOrder += 10),
        created_at: g.created_at || ts,
        updated_at: ts,
      })
    }

    for (const child of kids) {
      const cts = child.updated_at || child.created_at || ts
      matters.push({
        id: makeId('mt'),
        title: child.title || child.slug || 'Matter',
        notes: String(child.current_state || child.description || '').trim(),
        status: child.status === 'done' ? 'done' : 'active',
        project_id: prjId,
        areas: [],
        when: null,
        deadline: null,
        schedule: null,
        checklist: [],
        refs: [],
        entries: [],
        order: (mOrder += 10),
        created_at: child.created_at || cts,
        updated_at: cts,
        ...(child.status === 'done' ? { completed_at: cts } : {}),
      })
    }
  }

  return { version: 3, projects, matters }
}

function readStore(filePath, nowIso) {
  if (!filePath || !existsSync(filePath)) return null
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    if (Number(parsed?.version) === 3 && Array.isArray(parsed?.projects) && Array.isArray(parsed?.matters)) {
      let migrated = false
      // COMPAT(remove-by: 0.13.0): migrate legacy `schedule.prompt` (pre-0.13) into `notes`, lift latest `交付：` entry into `delivery`,
      // lift user check-in date into `schedule.last_done_date`, and strip retired `entries[]`; remove on major version bump.
      const projects = parsed.projects.map((p) => {
        if (p && Object.prototype.hasOwnProperty.call(p, 'entries')) {
          migrated = true
          const { entries: _drop, ...rest } = p
          return rest
        }
        return p
      })
      const matters = parsed.matters.map((m) => {
        let next = m
        if (next?.schedule && Object.prototype.hasOwnProperty.call(next.schedule, 'prompt')) {
          migrated = true
          const { prompt: legacyPrompt, ...restSchedule } = next.schedule
          const notes = String(next.notes || '').trim() || String(legacyPrompt || '').trim()
          next = { ...next, notes, schedule: restSchedule }
        }
        if (next && Object.prototype.hasOwnProperty.call(next, 'entries')) {
          migrated = true
          const legacyEntries = Array.isArray(next.entries) ? next.entries : []
          const { entries: _drop, ...rest } = next
          next = rest
          if (next.delivery === undefined && next.status === 'active') {
            const hit = legacyEntries.find((e) => e?.text && /^交付\s*[:：]/.test(String(e.text).trim()))
            if (hit) {
              const summary = String(hit.text).trim().replace(/^交付\s*[:：]\s*/, '')
              next = {
                ...next,
                delivery: {
                  summary,
                  at: hit.at || next.updated_at || nowIso(),
                  ...(hit.uri ? { refs: [hit.uri] } : {}),
                },
              }
            }
          }
          if (next.schedule && !next.schedule.last_done_date) {
            const userDone = legacyEntries.find((e) => e?.author === 'user' && e?.at)
            if (userDone) {
              next = {
                ...next,
                schedule: { ...next.schedule, last_done_date: String(userDone.at).slice(0, 10) },
              }
            }
          }
        }
        return next
      })
      return { version: 3, projects, matters, migrated }
    }
    // COMPAT(remove-by: 1.0.0): one-time v2 (parent_id) -> v3 (Project + Matter) upgrade.
    // Remove after v0.13 when no v2 matters.json exists on disk.
    if (Number(parsed?.version) === 2 && Array.isArray(parsed?.matters)) {
      return { ...migrateFromV2(parsed, nowIso), migrated: true }
    }
    // COMPAT(remove-by: 1.0.0): one-time v1 (areas/projects/todos) -> v3 upgrade.
    // Remove after v0.13 when no v1 matters.json exists on disk.
    if (Array.isArray(parsed?.projects) || Array.isArray(parsed?.todos) || Array.isArray(parsed?.areas)) {
      return { ...migrateFromV1(parsed, nowIso), migrated: true }
    }
    return { version: 3, projects: [], matters: [], migrated: false }
  } catch {
    try {
      const raw = readFileSync(filePath, 'utf8')
      if (raw.trim()) {
        const backup = `${filePath}.corrupt-${Date.now()}-${randomBytes(3).toString('hex')}`
        renameSync(filePath, backup)
        console.warn(`[whale-matter] quarantined corrupt matters.json -> ${backup}`)
      }
    } catch { /* ignore quarantine error */ }
    return { version: 3, projects: [], matters: [], migrated: false }
  }
}

export function createMatterService(options = {}) {
  const storePath = options.storePath ?? defaultMattersPath(options)
  const legacyGoalsPath = options.legacyGoalsPath ?? join(resolveWhaleHome(options), 'goals', 'goals.json')
  const getSchedule = typeof options.getSchedule === 'function' ? options.getSchedule : () => options.schedule || null
  const getTargetSessionId = typeof options.getTargetSessionId === 'function'
    ? options.getTargetSessionId
    : () => options.head?.currentSessionId || null
  const onUpdate = typeof options.onUpdate === 'function' ? options.onUpdate : () => {}
  const now = () => Number(options.now?.() ?? Date.now())
  const iso = (ms = now()) => new Date(ms).toISOString()
  const TRASH_RETENTION_MS = 10 * 24 * 60 * 60 * 1000

  let initial = readStore(storePath, iso)
  if (!initial) {
    let catalog = []
    try {
      const sch = getSchedule()
      if (sch && typeof sch.catalog === 'function') {
        const res = sch.catalog()
        if (Array.isArray(res)) catalog = res
      }
    } catch {
      // Ignore sync catalog error during boot
    }
    const migrated = migrateFromLegacyGoals(legacyGoalsPath, catalog, iso)
    initial = { ...migrated, migrated: migrated.projects.length > 0 || migrated.matters.length > 0 }
  }

  const projects = new Map(initial.projects.map((p) => [p.id, p]))
  const matters = new Map(initial.matters.map((m) => [m.id, m]))
  if (initial.migrated) {
    writeStore(storePath, {
      version: 3,
      projects: [...projects.values()],
      matters: [...matters.values()],
    })
  }

  let opTail = Promise.resolve()
  function serialized(fn) {
    const run = opTail.then(() => fn())
    opTail = run.then(() => undefined, () => undefined)
    return run
  }

  function persist() {
    writeStore(storePath, {
      version: 3,
      projects: [...projects.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
      matters: [...matters.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    })
  }

  function purgeExpiredTrash() {
    const cutoff = now() - TRASH_RETENTION_MS
    let changed = false
    for (const [id, m] of matters) {
      if (!m.deleted_at) continue
      const ts = Date.parse(m.deleted_at)
      if (!Number.isNaN(ts) && ts <= cutoff) {
        matters.delete(id)
        changed = true
      }
    }
    for (const [id, p] of projects) {
      if (!p.deleted_at) continue
      const ts = Date.parse(p.deleted_at)
      if (!Number.isNaN(ts) && ts <= cutoff) {
        for (const m of projectMatters(id)) {
          if (m.deleted_at) matters.delete(m.id)
          else m.project_id = null
        }
        projects.delete(id)
        changed = true
      }
    }
    if (changed) persist()
    return changed
  }

  purgeExpiredTrash()

  function cleanRef(raw) {
    const s = String(raw || '').trim()
    if (!s) return ''
    return whaleRefToId(s, 'matter') || whaleRefToId(s, 'goal') || s
  }

  function resolveIn(map, raw) {
    const q = cleanRef(raw)
    if (!q) return null
    if (map.has(q)) return map.get(q)
    const lower = q.toLowerCase()
    const matches = []
    for (const item of map.values()) {
      if (item.id.toLowerCase().startsWith(lower)) matches.push(item)
    }
    return matches.length === 1 ? matches[0] : null
  }

  function nextOrder(map) {
    let max = 0
    for (const item of map.values()) {
      if ((item.order ?? 0) > max) max = item.order
    }
    return max + 10
  }

  function projectMatters(projectId) {
    return [...matters.values()]
      .filter((m) => m.project_id === projectId)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  }

  function computeProgress(projectId) {
    let done = 0
    let total = 0
    for (const m of matters.values()) {
      if (m.project_id !== projectId || m.deleted_at || m.status === 'canceled') continue
      total += 1
      if (m.status === 'done') done += 1
    }
    return { done, total, ratio: total > 0 ? done / total : 0 }
  }

  function decorateProject(p) {
    return { ...p, progress: computeProgress(p.id) }
  }

  async function schCreate(sch, { title, prompt, timing, sessionId }) {
    if (!sch || typeof sch.create !== 'function') return null
    const target = sessionId ? { kind: 'session', sessionId } : { kind: 'new_once' }
    const created = await sch.create({ title, prompt, timing, target })
    return {
      id: created?.id || null,
      nextRunAt: created?.scheduledAt || created?.nextRunAt || created?.next_run_at || null,
    }
  }

  async function schUpdate(sch, id, { title, prompt, timing, active, sessionId }) {
    if (!sch || !id || typeof sch.edit !== 'function') return null
    const patch = {}
    if (title !== undefined) patch.title = title
    if (prompt !== undefined) patch.prompt = prompt
    if (timing !== undefined) patch.timing = timing
    if (active !== undefined) patch.active = active
    if (sessionId) patch.target = { kind: 'session', sessionId }
    if (Object.keys(patch).length === 0) return null
    const updated = await sch.edit({ id, action: 'update', patch })
    if (updated?.code === 'schedule_not_found') return null
    return {
      id: updated?.id || id,
      nextRunAt: updated?.scheduledAt || updated?.nextRunAt || updated?.next_run_at || null,
    }
  }

  async function schDelete(sch, id) {
    if (!sch || !id || typeof sch.edit !== 'function') return
    await sch.edit({ id, action: 'delete' }).catch(() => {})
  }

  async function syncMatterSchedule(matter) {
    const sch = getSchedule()
    if (!sch) return
    const sc = matter.schedule
    const effectivePrompt = sc?.rrule
      ? (matter.notes
        ? `到点处理事项「${matter.title}」：\n${matter.notes}`
        : `到点提醒用户：「${matter.title}」`)
      : null
    const wantsActive = Boolean(sc && !matter.deleted_at && matter.status === 'active' && sc.active && sc.rrule && effectivePrompt)

    if (wantsActive) {
      const timing = { kind: 'rrule', rrule: formatDshRrule(sc.rrule, matter.when) }
      const sessionId = getTargetSessionId()
      let synced = null
      if (sc.schedule_id) {
        synced = await schUpdate(sch, sc.schedule_id, {
          title: matter.title,
          prompt: effectivePrompt,
          timing,
          active: true,
          sessionId,
        })
      }
      if (!synced) {
        synced = await schCreate(sch, {
          title: matter.title,
          prompt: effectivePrompt,
          timing,
          sessionId,
        })
      }
      if (synced) {
        sc.schedule_id = synced.id || sc.schedule_id || null
        sc.next_run_at = synced.nextRunAt || sc.next_run_at || null
      }
      if (!matter.when && sc.next_run_at) {
        matter.when = isoToLocalWhen(sc.next_run_at)
      }
      if (matter.reminder_schedule_id) {
        await schDelete(sch, matter.reminder_schedule_id)
        delete matter.reminder_schedule_id
      }
      return
    }

    if (sc?.schedule_id) {
      if (!sc.rrule) {
        await schDelete(sch, sc.schedule_id)
        sc.schedule_id = null
        sc.next_run_at = null
      } else {
        await schUpdate(sch, sc.schedule_id, { active: false }).catch(() => {})
        sc.next_run_at = null
      }
    }

    // One-shot timed reminder when `when` carries a clock time (`YYYY-MM-DDTHH:MM`) and no recurring schedule is set.
    const oneShotAtIso = !wantsActive && !matter.deleted_at && matter.status === 'active'
      ? buildOneShotAtIso(matter.when)
      : null
    const whenMs = oneShotAtIso ? Date.parse(oneShotAtIso) : NaN
    const wantsOneShot = Boolean(oneShotAtIso && Number.isFinite(whenMs) && whenMs > Date.now() + 5_000)

    if (wantsOneShot) {
      const reminderPrompt = matter.notes
        ? `到点提醒用户「${matter.title}」：\n${matter.notes}`
        : `到点提醒用户：「${matter.title}」`
      const timing = { kind: 'at', at: oneShotAtIso }
      const sessionId = getTargetSessionId()
      let synced = null
      if (matter.reminder_schedule_id) {
        synced = await schUpdate(sch, matter.reminder_schedule_id, {
          title: matter.title,
          prompt: reminderPrompt,
          timing,
          active: true,
          sessionId,
        })
      }
      if (!synced) {
        synced = await schCreate(sch, {
          title: matter.title,
          prompt: reminderPrompt,
          timing,
          sessionId,
        })
      }
      if (synced?.id) matter.reminder_schedule_id = synced.id
    } else if (matter.reminder_schedule_id) {
      await schDelete(sch, matter.reminder_schedule_id)
      delete matter.reminder_schedule_id
    }
  }

  async function hydrateScheduleTimes() {
    const sch = getSchedule()
    if (!sch || typeof sch.catalog !== 'function') return
    let catalog = []
    try {
      const res = await sch.catalog()
      if (Array.isArray(res)) catalog = res
    } catch {
      return
    }
    const byId = new Map(catalog.map((s) => [s.id, s]))
    for (const m of matters.values()) {
      if (!m.schedule?.schedule_id) continue
      const entry = byId.get(m.schedule.schedule_id)
      if (!entry) continue
      m.schedule.next_run_at = entry.scheduledAt || entry.nextRunAt || entry.next_run_at || m.schedule.next_run_at || null
      if (!m.schedule.rrule && entry.rrule) m.schedule.rrule = entry.rrule
    }
  }

  async function snapshot() {
    purgeExpiredTrash()
    await hydrateScheduleTimes()
    return {
      version: 3,
      projects: [...projects.values()]
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
        .map(decorateProject),
      matters: [...matters.values()]
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    }
  }

  async function create(input = {}) {
    return serialized(async () => {
      const kind = input.kind === 'project' ? 'project' : 'matter'
      const title = String(input.title || '').trim()
      if (!title) throw new Error(`${kind === 'project' ? 'Project' : 'Matter'} title is required`)
      const status = MATTER_STATUSES.includes(input.status) ? input.status : 'active'
      const ts = iso()

      if (kind === 'project') {
        const workspace = normalizeWorkspace(input.workspace)
        const project = {
          id: makeId('prj'),
          title,
          notes: String(input.notes ?? input.description ?? '').trim(),
          status,
          areas: normalizeAreas(input.areas, input.area),
          refs: normalizeStringList(input.refs),
          ...(workspace ? { workspace } : {}),
          order: nextOrder(projects),
          created_at: ts,
          updated_at: ts,
          ...(status === 'done' || status === 'canceled' ? { completed_at: ts } : {}),
        }
        projects.set(project.id, project)
        persist()
        onUpdate({ action: 'create', kind: 'project', id: project.id })
        return { kind: 'project', item: decorateProject(project) }
      }

      let projectId = null
      if (input.project_id) {
        const p = resolveIn(projects, input.project_id)
        if (!p) throw new Error(`Project not found: ${input.project_id}`)
        projectId = p.id
      }

      const rawSchedule = input.schedule !== undefined
        ? input.schedule
        : (input.rrule ? { rrule: input.rrule, active: input.active ?? true } : null)
      const schedule = normalizeSchedule(rawSchedule, null)
      // COMPAT(remove-by: 0.13.0): migrate legacy `prompt` input (pre-0.13) into `notes` when notes is empty.
      const legacyPrompt = input.prompt ?? input.schedule?.prompt
      const notes = String(input.notes || legacyPrompt || '').trim()

      const workspace = normalizeWorkspace(input.workspace)
      const matter = {
        id: makeId('mt'),
        title,
        notes,
        status,
        project_id: projectId,
        areas: normalizeAreas(input.areas, input.area),
        when: normalizeWhen(input.when),
        deadline: normalizeDateOnly(input.deadline),
        schedule,
        checklist: normalizeChecklist(input.checklist),
        refs: normalizeStringList(input.refs),
        ...(workspace ? { workspace } : {}),
        order: nextOrder(matters),
        created_at: ts,
        updated_at: ts,
        ...(status === 'done' || status === 'canceled' ? { completed_at: ts } : {}),
      }

      matters.set(matter.id, matter)
      await syncMatterSchedule(matter)
      persist()
      onUpdate({ action: 'create', kind: 'matter', id: matter.id })
      return { kind: 'matter', item: matter }
    })
  }

  async function update(input = {}) {
    return serialized(async () => {
      const project = input.kind === 'matter' ? null : resolveIn(projects, input.id)
      if (project) {
        const prevStatus = project.status
        if (input.title !== undefined) {
          const t = String(input.title || '').trim()
          if (!t) throw new Error('Project title cannot be empty')
          project.title = t
        }
        if (input.notes !== undefined || input.description !== undefined) {
          project.notes = String(input.notes ?? input.description ?? '').trim()
        }
        if (input.areas !== undefined || input.area !== undefined) {
          project.areas = normalizeAreas(input.areas, input.area)
        }
        if (input.refs !== undefined) project.refs = normalizeStringList(input.refs)
        if (input.workspace !== undefined) {
          const ws = normalizeWorkspace(input.workspace)
          if (ws) project.workspace = ws
          else delete project.workspace
        }
        if (input.ref) {
          const refStr = String(input.ref).trim()
          if (refStr && !project.refs.includes(refStr)) project.refs.push(refStr)
        }
        if (input.status !== undefined) {
          if (!MATTER_STATUSES.includes(input.status)) throw new Error(`Invalid status: ${input.status}`)
          project.status = input.status
          if (input.status === 'done' || input.status === 'canceled') project.completed_at = iso()
          else delete project.completed_at
        }
        if (input.deliver !== undefined) {
        if (input.deliver === null) {
          delete matter.delivery
        } else if (typeof input.deliver === 'object') {
          const deliv = normalizeDelivery(input.deliver, iso())
          if (deliv) {
            const stepId = typeof input.deliver.step_id === 'string' && input.deliver.step_id.trim()
              ? input.deliver.step_id.trim()
              : null
            if (stepId) {
              const steps = Array.isArray(matter.checklist) ? matter.checklist : []
              const idx = steps.findIndex((c) => c.id === stepId)
              if (idx < 0) throw new Error(`Checklist step not found: ${stepId}`)
              steps[idx] = { ...steps[idx], delivery: deliv }
              matter.checklist = steps
            } else {
              matter.delivery = deliv
            }
            for (const r of deliv.refs || []) {
              if (!matter.refs.includes(r)) matter.refs.push(r)
            }
          }
        }
      }

      if (input.entry) {
          const isObj = typeof input.entry === 'object' && input.entry !== null
          const text = String(isObj ? input.entry.text : input.entry).trim()
          if (text) {
            const uri = isObj && input.entry.uri ? String(input.entry.uri).trim() : null
            project.entries = [
              { id: makeId('ent'), at: iso(), author: isObj && input.entry.author ? String(input.entry.author) : 'whale', text, ...(uri ? { uri } : {}) },
              ...(Array.isArray(project.entries) ? project.entries : []),
            ].slice(0, 50)
            if (uri && !project.refs.includes(uri)) project.refs.push(uri)
          }
        }

        // Reversible pause/resume of project-owned recurring matters
        if (prevStatus !== project.status) {
          const kids = projectMatters(project.id)
          if (prevStatus === 'active' && project.status !== 'active') {
            for (const m of kids) {
              if (m.status === 'active' && m.schedule?.active) {
                m.schedule.active = false
                m.schedule.paused_by_project = true
                m.updated_at = iso()
                await syncMatterSchedule(m)
              }
            }
          } else if (prevStatus !== 'active' && project.status === 'active') {
            for (const m of kids) {
              if (m.status === 'active' && m.schedule?.paused_by_project) {
                m.schedule.active = true
                delete m.schedule.paused_by_project
                m.updated_at = iso()
                await syncMatterSchedule(m)
              }
            }
          }
        }

        project.updated_at = iso()
        persist()
        onUpdate({ action: 'update', kind: 'project', id: project.id })
        return { kind: 'project', item: decorateProject(project) }
      }

      const matter = resolveIn(matters, input.id)
      if (!matter) throw new Error(`Matter not found: ${input.id}`)

      if (input.promote === true) {
        const ts = iso()
        const newProj = {
          id: makeId('prj'),
          title: matter.title,
          notes: matter.notes || '',
          status: matter.status === 'someday' ? 'someday' : 'active',
          areas: Array.isArray(matter.areas) ? [...matter.areas] : [],
          refs: Array.isArray(matter.refs) ? [...matter.refs] : [],
          ...(matter.workspace ? { workspace: matter.workspace } : {}),
          order: nextOrder(projects),
          created_at: matter.created_at || ts,
          updated_at: ts,
        }
        projects.set(newProj.id, newProj)

        const steps = Array.isArray(matter.checklist) ? matter.checklist : []
        for (let i = 0; i < steps.length; i += 1) {
          const st = steps[i]
          const child = {
            id: makeId('mt'),
            title: st.title,
            notes: '',
            status: st.done ? 'done' : 'active',
            project_id: newProj.id,
            areas: [],
            when: null,
            deadline: null,
            schedule: null,
            reminder_schedule_id: null,
            checklist: [],
            refs: [],
            order: i,
            created_at: ts,
            updated_at: ts,
            ...(st.done ? { completed_at: ts } : {}),
          }
          matters.set(child.id, child)
        }

        const sch = getSchedule()
        if (matter.schedule?.schedule_id) await schDelete(sch, matter.schedule.schedule_id)
        if (matter.reminder_schedule_id) await schDelete(sch, matter.reminder_schedule_id)
        matters.delete(matter.id)
        persist()
        onUpdate({ action: 'promote', kind: 'project', id: newProj.id })
        return { kind: 'project', item: decorateProject(newProj), promoted_from: matter.id }
      }

      const prevScheduleId = matter.schedule?.schedule_id || null
      if (input.title !== undefined) {
        const t = String(input.title || '').trim()
        if (!t) throw new Error('Matter title cannot be empty')
        matter.title = t
      }
      if (input.notes !== undefined) matter.notes = String(input.notes ?? '').trim()
      if (input.workspace !== undefined) {
        const ws = normalizeWorkspace(input.workspace)
        if (ws) matter.workspace = ws
        else delete matter.workspace
      }
      if (input.areas !== undefined || input.area !== undefined) {
        matter.areas = normalizeAreas(input.areas, input.area)
      }
      if (input.when !== undefined) matter.when = normalizeWhen(input.when)
      if (input.deadline !== undefined) matter.deadline = normalizeDateOnly(input.deadline)
      if (input.project_id !== undefined) {
        if (input.project_id === null || input.project_id === '') {
          matter.project_id = null
        } else {
          const p = resolveIn(projects, input.project_id)
          if (!p) throw new Error(`Project not found: ${input.project_id}`)
          matter.project_id = p.id
        }
      }
      if (input.checklist !== undefined) matter.checklist = normalizeChecklist(input.checklist)
      if (input.refs !== undefined) matter.refs = normalizeStringList(input.refs)
      if (input.ref) {
        const refStr = String(input.ref).trim()
        if (refStr && !matter.refs.includes(refStr)) matter.refs.push(refStr)
      }
      if (input.order !== undefined && Number.isFinite(Number(input.order))) {
        matter.order = Number(input.order)
      }
      if (input.status !== undefined) {
        if (!MATTER_STATUSES.includes(input.status)) throw new Error(`Invalid status: ${input.status}`)
        matter.status = input.status
        if (input.status === 'done' || input.status === 'canceled') matter.completed_at = iso()
        else delete matter.completed_at
      }

      if (input.schedule !== undefined) {
        matter.schedule = normalizeSchedule(input.schedule, matter.schedule)
      } else if (
        input.rrule !== undefined
        || input.active !== undefined
        || input.last_done_date !== undefined
        || input.last_run_at !== undefined
      ) {
        if (input.rrule === null) {
          matter.schedule = null
        } else {
          matter.schedule = normalizeSchedule({
            ...(input.rrule !== undefined ? { rrule: input.rrule } : {}),
            ...(input.active !== undefined ? { active: input.active } : {}),
            ...(input.last_done_date !== undefined ? { last_done_date: input.last_done_date } : {}),
            ...(input.last_run_at !== undefined ? { last_run_at: input.last_run_at } : {}),
          }, matter.schedule)
        }
      }

      if (!matter.schedule && prevScheduleId) {
        await schDelete(getSchedule(), prevScheduleId)
      }

      if (input.deliver !== undefined) {
        if (input.deliver === null) {
          delete matter.delivery
        } else if (typeof input.deliver === 'object') {
          const deliv = normalizeDelivery(input.deliver, iso())
          if (deliv) {
            const stepId = typeof input.deliver.step_id === 'string' && input.deliver.step_id.trim()
              ? input.deliver.step_id.trim()
              : null
            if (stepId) {
              const steps = Array.isArray(matter.checklist) ? matter.checklist : []
              const idx = steps.findIndex((c) => c.id === stepId)
              if (idx < 0) throw new Error(`Checklist step not found: ${stepId}`)
              steps[idx] = { ...steps[idx], delivery: deliv }
              matter.checklist = steps
            } else {
              matter.delivery = deliv
            }
            for (const r of deliv.refs || []) {
              if (!matter.refs.includes(r)) matter.refs.push(r)
            }
          }
        }
      }

      if (input.entry) {
        const isObj = typeof input.entry === 'object' && input.entry !== null
        const text = String(isObj ? input.entry.text : input.entry).trim()
        if (text) {
          const entryAt = iso()
          const author = isObj && input.entry.author ? String(input.entry.author) : 'whale'
          const uri = isObj && input.entry.uri ? String(input.entry.uri).trim() : null
          matter.entries = [
            { id: makeId('ent'), at: entryAt, author, text, ...(uri ? { uri } : {}) },
            ...(Array.isArray(matter.entries) ? matter.entries : []),
          ].slice(0, 50)
          if (matter.schedule) {
            matter.schedule.last_run_at = entryAt
            matter.schedule.last_summary = text.slice(0, 140)
          }
          if (uri && !matter.refs.includes(uri)) matter.refs.push(uri)
        }
      }

      matter.updated_at = iso()
      await syncMatterSchedule(matter)
      persist()
      onUpdate({ action: 'update', kind: 'matter', id: matter.id })
      return { kind: 'matter', item: matter }
    })
  }

  async function remove(input = {}) {
    return serialized(async () => {
      const rawId = typeof input === 'string' ? input : input.id
      const permanent = Boolean(typeof input === 'object' && input?.permanent)
      const sch = getSchedule()
      const ts = iso()

      const project = resolveIn(projects, rawId)
      if (project) {
        if (permanent) {
          for (const m of projectMatters(project.id)) {
            if (m.schedule?.schedule_id) await schDelete(sch, m.schedule.schedule_id)
            if (m.reminder_schedule_id) await schDelete(sch, m.reminder_schedule_id)
            matters.delete(m.id)
          }
          projects.delete(project.id)
          persist()
          onUpdate({ action: 'delete', kind: 'project', id: project.id, permanent: true })
          return { ok: true, kind: 'project', id: project.id, permanent: true }
        }
        project.deleted_at = ts
        project.updated_at = ts
        for (const m of projectMatters(project.id)) {
          if (!m.deleted_at) {
            m.deleted_at = ts
            m.updated_at = ts
          }
          await syncMatterSchedule(m)
        }
        persist()
        onUpdate({ action: 'delete', kind: 'project', id: project.id, soft: true })
        return { ok: true, kind: 'project', id: project.id, soft: true, deleted_at: ts }
      }

      const matter = resolveIn(matters, rawId)
      if (!matter) throw new Error(`Matter not found: ${rawId}`)
      if (permanent) {
        if (matter.schedule?.schedule_id) await schDelete(sch, matter.schedule.schedule_id)
        if (matter.reminder_schedule_id) await schDelete(sch, matter.reminder_schedule_id)
        matters.delete(matter.id)
        persist()
        onUpdate({ action: 'delete', kind: 'matter', id: matter.id, permanent: true })
        return { ok: true, kind: 'matter', id: matter.id, permanent: true }
      }
      matter.deleted_at = ts
      matter.updated_at = ts
      await syncMatterSchedule(matter)
      persist()
      onUpdate({ action: 'delete', kind: 'matter', id: matter.id, soft: true })
      return { ok: true, kind: 'matter', id: matter.id, soft: true, deleted_at: ts }
    })
  }

  async function restore(input = {}) {
    return serialized(async () => {
      const rawId = typeof input === 'string' ? input : input.id
      const ts = iso()

      const project = resolveIn(projects, rawId)
      if (project) {
        const prevDeletedAt = project.deleted_at
        delete project.deleted_at
        project.updated_at = ts
        for (const m of projectMatters(project.id)) {
          if (m.deleted_at && (!prevDeletedAt || m.deleted_at === prevDeletedAt)) {
            delete m.deleted_at
            m.updated_at = ts
            await syncMatterSchedule(m)
          }
        }
        persist()
        onUpdate({ action: 'restore', kind: 'project', id: project.id })
        return { ok: true, kind: 'project', id: project.id, item: decorateProject(project) }
      }

      const matter = resolveIn(matters, rawId)
      if (!matter) throw new Error(`Matter not found: ${rawId}`)
      delete matter.deleted_at
      if (matter.project_id) {
        const owner = projects.get(matter.project_id)
        if (!owner || owner.deleted_at) matter.project_id = null
      }
      matter.updated_at = ts
      await syncMatterSchedule(matter)
      persist()
      onUpdate({ action: 'restore', kind: 'matter', id: matter.id })
      return { ok: true, kind: 'matter', id: matter.id, item: matter }
    })
  }

  async function list({ view = 'active', area, project_id, query } = {}) {
    const snap = await snapshot()
    let pList = snap.projects
    let mList = snap.matters

    if (view === 'trash') {
      pList = pList.filter((p) => Boolean(p.deleted_at))
      mList = mList.filter((m) => Boolean(m.deleted_at))
    } else {
      const matchStatus = (item) => {
        if (item.deleted_at) return false
        const s = item.status
        if (view === 'active') return s === 'active'
        if (view === 'someday') return s === 'someday'
        if (view === 'completed') return s === 'done' || s === 'canceled'
        return true
      }
      pList = pList.filter(matchStatus)
      mList = mList.filter(matchStatus)
    }

    if (area) {
      const q = String(area).trim().toLowerCase()
      pList = pList.filter((p) => (p.areas || []).some((a) => a.toLowerCase() === q))
      mList = mList.filter((m) => (m.areas || []).some((a) => a.toLowerCase() === q))
    }
    if (project_id !== undefined) {
      if (project_id === null || project_id === '') {
        mList = mList.filter((m) => m.project_id === null)
      } else {
        const p = resolveIn(projects, project_id)
        const pid = p ? p.id : project_id
        mList = mList.filter((m) => m.project_id === pid)
      }
    }
    if (query) {
      const needle = String(query).trim().toLowerCase()
      if (needle) {
        const hit = (item) =>
          String(item.title || '').toLowerCase().includes(needle)
          || String(item.notes || '').toLowerCase().includes(needle)
        pList = pList.filter(hit)
        mList = mList.filter(hit)
      }
    }

    return { view, projects: pList, matters: mList }
  }

  async function get(id) {
    await hydrateScheduleTimes()
    const project = resolveIn(projects, id)
    if (project) {
      return {
        kind: 'project',
        project: decorateProject(project),
        matters: projectMatters(project.id),
      }
    }
    const matter = resolveIn(matters, id)
    if (!matter) return null
    const parentProject = matter.project_id ? projects.get(matter.project_id) : null
    const effectiveWorkspace = matter.workspace || parentProject?.workspace || null
    return {
      kind: 'matter',
      matter,
      ...(effectiveWorkspace ? { effective_workspace: effectiveWorkspace } : {}),
    }
  }

  async function rebindHeadSession(sessionId) {
    if (!sessionId) return
    const sch = getSchedule()
    if (!sch || typeof sch.edit !== 'function') return
    // 1. Matter-owned schedules (the normal path).
    for (const m of matters.values()) {
      if (m.schedule?.schedule_id && m.status === 'active' && m.schedule.active) {
        await schUpdate(sch, m.schedule.schedule_id, { sessionId }).catch(() => {})
      }
    }
    // 2. Legacy / externally-created schedules whose target still points at a
    //    HEAD session. plugins/goal used to rebind these before it was retired;
    //    now nothing does, so a Goal-owned reminder stays pinned to an old HEAD
    //    forever. Rebind any active task targeting a whale-* (HEAD) session.
    //    Never touch worker (wrk_*) or other non-HEAD targets.
    if (typeof sch.catalog === 'function') {
      let catalog
      try {
        catalog = await sch.catalog()
      } catch {
        catalog = null
      }
      for (const task of Array.isArray(catalog) ? catalog : []) {
        if (task?.status !== 'active') continue
        const target = task.target
        if (!target || target.kind !== 'session') continue
        const oldId = typeof target.sessionId === 'string' ? target.sessionId : ''
        if (!/^whale-(?:head-)?\d{8}-\d{6}/.test(oldId)) continue
        if (oldId === sessionId) continue
        await sch.edit({
          id: task.id,
          action: 'update',
          patch: { target: { kind: 'session', sessionId } },
        }).catch(() => {})
      }
    }
  }

  function readRefContent(rawPath) {
    const cleanPath = String(rawPath || '').trim()
    if (!cleanPath) throw new Error('Missing file path')
    const absPath = resolve(cleanPath)
    let allowed = false
    for (const m of matters.values()) {
      const refs = [
        ...(m.refs || []),
        ...(m.delivery?.refs || []),
        ...(m.checklist || []).flatMap((c) => c.delivery?.refs || []),
      ]
      if (refs.some((r) => typeof r === 'string' && !r.startsWith('whale://') && resolve(r) === absPath)) {
        allowed = true
        break
      }
    }
    if (!allowed) {
      for (const p of projects.values()) {
        if ((p.refs || []).some((r) => typeof r === 'string' && !r.startsWith('whale://') && resolve(r) === absPath)) {
          allowed = true
          break
        }
      }
    }
    if (!allowed) throw new Error('File is not attached to any matter')
    if (!existsSync(absPath)) throw new Error('File no longer exists on disk')
    const st = statSync(absPath)
    if (st.size > 512 * 1024) throw new Error('File exceeds 512KB inline preview limit')
    const content = readFileSync(absPath, 'utf8')
    const name = basename(absPath)
    return {
      ok: true,
      artifact_id: `matter-ref:${name}`,
      path: absPath,
      name,
      title: name,
      summary: '',
      goal_id: '',
      goal_title: '',
      size: st.size,
      created_at: st.mtime.toISOString(),
      content,
    }
  }

  function listArtifacts({ limit = 30 } = {}) {
    const cap = Math.max(1, Math.min(200, Number(limit) || 30))
    const seen = new Set()
    const items = []
    const pushRef = (rawRef, ownerId, ownerTitle, summary, at) => {
      if (typeof rawRef !== 'string' || !rawRef.trim() || rawRef.startsWith('whale://')) return
      const absPath = resolve(rawRef.trim())
      if (seen.has(absPath) || !existsSync(absPath)) return
      let st
      try { st = statSync(absPath) } catch { return }
      if (!st.isFile()) return
      seen.add(absPath)
      const name = basename(absPath)
      items.push({
        artifact_id: `matter-ref:${ownerId}:${name}`,
        path: absPath,
        name,
        title: name,
        summary: summary || '',
        goal_id: ownerId,
        goal_title: ownerTitle,
        size: st.size,
        created_at: at || st.mtime.toISOString(),
      })
    }
    for (const m of matters.values()) {
      if (m.deleted_at) continue
      for (const r of m.delivery?.refs || []) pushRef(r, m.id, m.title, m.delivery?.summary, m.delivery?.at)
      for (const c of m.checklist || []) {
        for (const r of c.delivery?.refs || []) pushRef(r, m.id, m.title, c.delivery?.summary || c.text, c.delivery?.at)
      }
      for (const r of m.refs || []) pushRef(r, m.id, m.title, '', m.updated_at || m.created_at)
    }
    for (const p of projects.values()) {
      for (const r of p.refs || []) pushRef(r, p.id, p.title, '', p.updated_at || p.created_at)
    }
    items.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    return { artifacts: items.slice(0, cap) }
  }

  async function listSchedules() {
    const snap = await snapshot()
    const out = []
    for (const m of snap.matters || []) {
      if (m.status !== 'active' || !m.schedule) continue
      if (m.schedule.active === false) continue
      out.push({
        id: m.schedule.schedule_id || m.id,
        goal_id: m.id,
        goal_title: m.title,
        active: m.schedule.active !== false,
        rrule: m.schedule.rrule || '',
        next_run_at: m.schedule.next_run_at || null,
      })
    }
    out.sort((a, b) => String(a.next_run_at || '9').localeCompare(String(b.next_run_at || '9')))
    return out
  }

  return {
    snapshot,
    create,
    update,
    remove,
    restore,
    list,
    get,
    rebindHeadSession,
    readRefContent,
    listArtifacts,
    listSchedules,
  }
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  })
  res.end(body)
}

export async function handleMatterHttp(req, res, url, { matters, readBody }) {
  if (!matters) return false
  if (req.method === 'GET' && url.pathname === '/whale/matters') {
    const view = url.searchParams.get('view')
    if (view) {
      sendJson(res, 200, { ok: true, ...(await matters.list({ view })) })
    } else {
      sendJson(res, 200, { ok: true, ...(await matters.snapshot()) })
    }
    return true
  }
  if (req.method === 'GET' && url.pathname === '/whale/matters/file') {
    try {
      const filePath = url.searchParams.get('path') || ''
      const data = matters.readRefContent(filePath)
      sendJson(res, 200, data)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      const status = /not attached|no longer exists/i.test(msg) ? 404 : 400
      sendJson(res, status, { ok: false, error: msg })
    }
    return true
  }
  if (req.method === 'POST' && url.pathname === '/whale/matters/create') {
    try {
      const body = (await readBody(req)) || {}
      const result = await matters.create(body)
      sendJson(res, 200, { ok: true, ...result })
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
    return true
  }
  if (req.method === 'POST' && url.pathname === '/whale/matters/update') {
    try {
      const body = (await readBody(req)) || {}
      const result = await matters.update(body)
      sendJson(res, 200, { ok: true, ...result })
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
    return true
  }
  if (req.method === 'POST' && url.pathname === '/whale/matters/delete') {
    try {
      const body = (await readBody(req)) || {}
      const result = await matters.remove(body)
      sendJson(res, 200, result)
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
    return true
  }
  if (req.method === 'POST' && url.pathname === '/whale/matters/restore') {
    try {
      const body = (await readBody(req)) || {}
      const result = await matters.restore(body)
      sendJson(res, 200, result)
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
    return true
  }
  return false
}

export function apply(ctx, config = {}) {
  let scheduleSvc = typeof ctx.get === 'function' ? ctx.get('schedule') : ctx.schedule
  let headSvc = typeof ctx.get === 'function' ? ctx.get('head') : ctx.head
  let controllerSvc = typeof ctx.get === 'function' ? ctx.get('sessionController') : ctx.sessionController

  const service = createMatterService({
    ...config,
    getSchedule: () => scheduleSvc,
    getTargetSessionId: () => headSvc?.currentSessionId || null,
    onUpdate: (detail) => {
      ctx.emit?.('whale/matters-updated', detail)
    },
  })

  if (typeof ctx.provide === 'function') ctx.provide('matters', service)
  else ctx.matters = service

  if (typeof ctx.on === 'function') {
    ctx.on('head/rotated', (ev) => {
      const nextId = ev?.sessionId || headSvc?.currentSessionId
      if (nextId) void service.rebindHeadSession(nextId)
    })
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['schedule'], (scoped) => {
      scheduleSvc = scoped.schedule
      return () => { scheduleSvc = null }
    })
    ctx.inject(['head'], (scoped) => {
      headSvc = scoped.head
      // Self-heal legacy schedules pinned to an old HEAD session. Before
      // plugins/goal was retired these followed head/rotated; any left behind
      // stay stuck for a whole rotation cycle otherwise. Defer one tick so the
      // schedule inject above has resolved before rebind runs.
      const current = headSvc?.currentSessionId
      if (current) setTimeout(() => void service.rebindHeadSession(current), 0)
      return () => { headSvc = null }
    })
    ctx.inject(['sessionController'], (scoped) => {
      controllerSvc = scoped.sessionController
      return () => { controllerSvc = null }
    })
    ctx.inject(['librarySources'], (scoped) => scoped.librarySources.register(createArtifactSource(
      () => service.listArtifacts({ limit: 200 }).artifacts,
      async (artifactId) => findDelivery(await readHeadChain(headSvc, controllerSvc), artifactId),
    )))
    ctx.inject(['whaleHttp'], (scoped) => scoped.whaleHttp.register(
      (req, res, url, { readBody }) => handleMatterHttp(req, res, url, { matters: service, readBody }),
    ))
    ctx.inject(['debugRegistry'], (scoped) => scoped.debugRegistry.register({
      id: 'matters',
      title: 'Matters',
      order: 45,
      snapshot: async () => {
        const snap = await service.snapshot()
        return {
          projects: snap.projects.length,
          matters: snap.matters.length,
          browser: {
            title: `Matters (${snap.projects.length} projects · ${snap.matters.length} matters)`,
            empty: 'No matters yet.',
            items: [
              ...snap.projects.map((p) => ({
                key: p.id,
                label: `[Project · ${p.status}] ${p.title}`,
                meta: `${p.progress.done}/${p.progress.total}`,
                content: p.notes || p.title,
              })),
              ...snap.matters.map((m) => ({
                key: m.id,
                label: `[${m.schedule ? 'Routine' : 'Matter'} · ${m.status}] ${m.title}`,
                meta: [...(m.areas || []), m.when, m.schedule?.rrule].filter(Boolean).join(' · '),
                content: [m.notes, m.schedule?.prompt ? `Prompt: ${m.schedule.prompt}` : ''].filter(Boolean).join('\n\n') || m.title,
              })),
            ],
          },
        }
      },
    }))
    ctx.inject(['manifest'], (scoped) => scoped.manifest.register({
      ...manifestDescriptor,
      state: () => {
        const snap = service.snapshot()
        return {
          activeMatters: (snap.matters || []).filter((m) => m.status === 'active').length,
          projects: (snap.projects || []).filter((p) => p.status === 'active').length,
          activeSchedules: (snap.matters || []).filter((m) => m.schedule?.active).length,
        }
      },
    }))
  }

  return service
}
