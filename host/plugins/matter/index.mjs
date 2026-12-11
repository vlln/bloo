// Standalone Cordis plugin: plugins/matter (ctx.matters) — v2 Agent-Native Matters
// Single atom `Matter` × two orthogonal axes:
//   - assignee: 'user' | 'agent'  (sole criterion: who can close/complete it)
//   - schedule: optional recurring trigger (synced transparently to ctx.schedule)
// Plus max 1 level of sub-matters (parent_id) and agent-maintained soft `area`.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { whaleRefToId } from '../../protocol/whale-uri.mjs'

export const name = 'whale-matter'
export const MATTER_STATUSES = Object.freeze(['active', 'someday', 'done', 'canceled'])
export const MATTER_ASSIGNEES = Object.freeze(['user', 'agent'])

function defaultDshHome(config = {}) {
  return resolve(config.dshHome || process.env.DSH_HOME || join(homedir(), '.dsh'))
}

function defaultMattersPath(config = {}) {
  if (config.storePath) return resolve(config.storePath)
  return join(defaultDshHome(config), 'matters', 'matters.json')
}

function makeId(prefix = 'mt') {
  return `${prefix}_${randomBytes(5).toString('hex')}`
}

function normalizeStringList(list) {
  if (!Array.isArray(list)) return []
  return [...new Set(list.map((s) => String(s || '').trim()).filter(Boolean))]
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

function normalizeArea(raw) {
  if (raw === null || raw === undefined) return null
  const s = String(raw).trim()
  return s || null
}

function normalizeSchedule(raw, existing = null) {
  if (raw === null) return null
  if (!raw || typeof raw !== 'object') return existing
  const rrule = raw.rrule !== undefined ? String(raw.rrule || '').trim() : (existing?.rrule || '')
  if (!rrule) return null
  return {
    rrule,
    prompt: raw.prompt !== undefined
      ? (raw.prompt === null ? null : (String(raw.prompt).trim() || null))
      : (existing?.prompt ?? null),
    active: raw.active !== undefined ? Boolean(raw.active) : (existing?.active ?? true),
    schedule_id: raw.schedule_id !== undefined ? raw.schedule_id : (existing?.schedule_id ?? null),
    next_run_at: raw.next_run_at !== undefined ? raw.next_run_at : (existing?.next_run_at ?? null),
    last_run_at: raw.last_run_at !== undefined ? raw.last_run_at : (existing?.last_run_at ?? null),
    last_summary: raw.last_summary !== undefined
      ? (raw.last_summary === null ? null : (String(raw.last_summary).trim() || null))
      : (existing?.last_summary ?? null),
    ...(raw.paused_by_parent !== undefined
      ? (raw.paused_by_parent ? { paused_by_parent: true } : {})
      : (existing?.paused_by_parent ? { paused_by_parent: true } : {})),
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
 * One-time migration from v1 (areas/projects/todos) -> v2 (single Matter atom).
 */
export function migrateFromV1(v1, nowIso = () => new Date().toISOString()) {
  const areas = Array.isArray(v1?.areas) ? v1.areas : []
  const projects = Array.isArray(v1?.projects) ? v1.projects : []
  const todos = Array.isArray(v1?.todos) ? v1.todos : []
  const areaById = new Map(areas.map((a) => [a.id, a.title]))

  const todosByProject = new Map()
  for (const td of todos) {
    if (td.project_id) {
      const list = todosByProject.get(td.project_id) ?? []
      list.push(td)
      todosByProject.set(td.project_id, list)
    }
  }

  const matters = []
  let order = 0

  for (const p of projects) {
    const kids = todosByProject.get(p.id) ?? []
    const ts = p.updated_at || p.created_at || nowIso()
    const areaName = p.area_id ? (areaById.get(p.area_id) || null) : null
    const entries = Array.isArray(p.entries) ? p.entries : []

    // Single-shell recurring project (e.g. "每日热点快讯" with 1 recurring todo) -> flatten into 1 agent routine Matter
    if (kids.length === 1 && (kids[0].rrule || kids[0].prompt || kids[0].schedule_id)) {
      const td = kids[0]
      const lastSummary = latestMeaningfulSummary(entries)
      const lastRunAt = entries.find((e) => e?.text && !/^Goal created:/i.test(e.text))?.at || null
      matters.push({
        id: makeId('mt'),
        title: p.title || td.title || 'Untitled',
        notes: String(p.description || td.notes || '').trim(),
        status: MATTER_STATUSES.includes(p.status) ? p.status : 'active',
        assignee: 'agent',
        parent_id: null,
        area: areaName,
        when: td.when && td.when !== 'someday' ? normalizeDateOnly(td.when) : null,
        deadline: normalizeDateOnly(td.deadline),
        schedule: td.rrule ? {
          rrule: td.rrule,
          prompt: td.prompt || null,
          active: p.status === 'active' ? Boolean(td.active ?? true) : false,
          schedule_id: td.schedule_id || null,
          next_run_at: td.next_run_at || null,
          last_run_at: lastRunAt,
          last_summary: lastSummary,
        } : null,
        refs: normalizeStringList(p.paths),
        entries,
        order: (order += 10),
        created_at: p.created_at || ts,
        updated_at: ts,
        ...(p.completed_at ? { completed_at: p.completed_at } : {}),
      })
      continue
    }

    const parentId = makeId('mt')
    matters.push({
      id: parentId,
      title: p.title || 'Untitled',
      notes: String(p.description || '').trim(),
      status: MATTER_STATUSES.includes(p.status) ? p.status : 'active',
      assignee: 'user',
      parent_id: null,
      area: areaName,
      when: null,
      deadline: null,
      schedule: null,
      refs: normalizeStringList(p.paths),
      entries,
      order: (order += 10),
      created_at: p.created_at || ts,
      updated_at: ts,
      ...(p.completed_at ? { completed_at: p.completed_at } : {}),
    })

    for (const td of kids) {
      const cts = td.updated_at || td.created_at || ts
      const isAgent = Boolean(td.rrule || td.prompt || td.schedule_id)
      const checklistText = Array.isArray(td.checklist) && td.checklist.length > 0
        ? td.checklist.map((c) => `- [${c.done ? 'x' : ' '}] ${c.title}`).join('\n')
        : ''
      const notes = [String(td.notes || '').trim(), checklistText].filter(Boolean).join('\n\n')
      matters.push({
        id: makeId('mt'),
        title: td.title || 'Untitled',
        notes,
        status: td.status === 'open' ? (td.when === 'someday' ? 'someday' : 'active') : (MATTER_STATUSES.includes(td.status) ? td.status : 'active'),
        assignee: isAgent ? 'agent' : 'user',
        parent_id: parentId,
        area: areaName,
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
          ...(td.paused_by_project ? { paused_by_parent: true } : {}),
        } : null,
        refs: [],
        entries: [],
        order: (order += 10),
        created_at: td.created_at || cts,
        updated_at: cts,
        ...(td.completed_at ? { completed_at: td.completed_at } : {}),
      })
    }
  }

  for (const td of todos) {
    if (td.project_id) continue
    const ts = td.updated_at || td.created_at || nowIso()
    const isAgent = Boolean(td.rrule || td.prompt || td.schedule_id)
    const checklistText = Array.isArray(td.checklist) && td.checklist.length > 0
      ? td.checklist.map((c) => `- [${c.done ? 'x' : ' '}] ${c.title}`).join('\n')
      : ''
    const notes = [String(td.notes || '').trim(), checklistText].filter(Boolean).join('\n\n')
    matters.push({
      id: makeId('mt'),
      title: td.title || 'Untitled',
      notes,
      status: td.status === 'open' ? (td.when === 'someday' ? 'someday' : 'active') : (MATTER_STATUSES.includes(td.status) ? td.status : 'active'),
      assignee: isAgent ? 'agent' : 'user',
      parent_id: null,
      area: td.area_id ? (areaById.get(td.area_id) || null) : null,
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
      refs: [],
      entries: [],
      order: (order += 10),
      created_at: td.created_at || ts,
      updated_at: ts,
      ...(td.completed_at ? { completed_at: td.completed_at } : {}),
    })
  }

  return { version: 2, matters }
}

/**
 * One-time cold-start migration directly from legacy <DSH_HOME>/goals/goals.json -> v2 matters.json.
 */
export function migrateFromLegacyGoals(legacyGoalsPath, scheduleCatalog = [], nowIso = () => new Date().toISOString()) {
  if (!legacyGoalsPath || !existsSync(legacyGoalsPath)) {
    return { version: 2, matters: [] }
  }
  let parsed
  try {
    parsed = JSON.parse(readFileSync(legacyGoalsPath, 'utf8'))
  } catch {
    return { version: 2, matters: [] }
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

  const matters = []
  let order = 0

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
        assignee: hasSchedule ? 'agent' : 'user',
        parent_id: null,
        area: null,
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
        refs: normalizeStringList(g.paths),
        entries,
        order: (order += 10),
        created_at: g.created_at || ts,
        updated_at: ts,
        ...(status === 'done' ? { completed_at: ts } : {}),
      })
      continue
    }

    const parentId = makeId('mt')
    matters.push({
      id: parentId,
      title: g.title || g.slug || 'Untitled',
      notes: String(g.description || '').trim(),
      status,
      assignee: 'user',
      parent_id: null,
      area: null,
      when: null,
      deadline: null,
      schedule: null,
      refs: normalizeStringList(g.paths),
      entries,
      order: (order += 10),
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
        assignee: 'agent',
        parent_id: parentId,
        area: null,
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
        refs: [],
        entries: [],
        order: (order += 10),
        created_at: g.created_at || ts,
        updated_at: ts,
      })
    }

    for (const child of kids) {
      const cts = child.updated_at || child.created_at || ts
      matters.push({
        id: makeId('mt'),
        title: child.title || child.slug || 'Sub-matter',
        notes: String(child.current_state || child.description || '').trim(),
        status: child.status === 'done' ? 'done' : 'active',
        assignee: 'user',
        parent_id: parentId,
        area: null,
        when: null,
        deadline: null,
        schedule: null,
        refs: [],
        entries: [],
        order: (order += 10),
        created_at: child.created_at || cts,
        updated_at: cts,
        ...(child.status === 'done' ? { completed_at: cts } : {}),
      })
    }
  }

  return { version: 2, matters }
}

function readStore(filePath, nowIso) {
  if (!filePath || !existsSync(filePath)) return null
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    if (Number(parsed?.version) === 2 && Array.isArray(parsed?.matters)) {
      return { version: 2, matters: parsed.matters, migrated: false }
    }
    // COMPAT: one-time v1 (areas/projects/todos) -> v2 (single Matter atom) upgrade.
    // Remove after v0.13 when no v1 matters.json exists on disk.
    if (Array.isArray(parsed?.projects) || Array.isArray(parsed?.todos) || Array.isArray(parsed?.areas)) {
      const upgraded = migrateFromV1(parsed, nowIso)
      return { ...upgraded, migrated: true }
    }
    return { version: 2, matters: [], migrated: false }
  } catch {
    return { version: 2, matters: [], migrated: false }
  }
}

export function createMatterService(options = {}) {
  const storePath = options.storePath ?? defaultMattersPath(options)
  const legacyGoalsPath = options.legacyGoalsPath ?? join(defaultDshHome(options), 'goals', 'goals.json')
  const getSchedule = typeof options.getSchedule === 'function' ? options.getSchedule : () => options.schedule || null
  const getTargetSessionId = typeof options.getTargetSessionId === 'function'
    ? options.getTargetSessionId
    : () => options.head?.currentSessionId || null
  const onUpdate = typeof options.onUpdate === 'function' ? options.onUpdate : () => {}
  const now = () => Number(options.now?.() ?? Date.now())
  const iso = (ms = now()) => new Date(ms).toISOString()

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
    initial = { ...migrated, migrated: migrated.matters.length > 0 }
  }

  const matters = new Map(initial.matters.map((m) => [m.id, m]))
  if (initial.migrated) {
    writeStore(storePath, { version: 2, matters: [...matters.values()] })
  }

  let opTail = Promise.resolve()
  function serialized(fn) {
    const run = opTail.then(() => fn())
    opTail = run.then(() => undefined, () => undefined)
    return run
  }

  function persist() {
    writeStore(storePath, {
      version: 2,
      matters: [...matters.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    })
  }

  function cleanRef(raw) {
    const s = String(raw || '').trim()
    if (!s) return ''
    return whaleRefToId(s, 'matter') || whaleRefToId(s, 'goal') || s
  }

  function resolveMatter(raw) {
    const q = cleanRef(raw)
    if (!q) return null
    if (matters.has(q)) return matters.get(q)
    const lower = q.toLowerCase()
    const matches = []
    for (const item of matters.values()) {
      if (item.id.toLowerCase().startsWith(lower)) matches.push(item)
    }
    return matches.length === 1 ? matches[0] : null
  }

  function nextOrder() {
    let max = 0
    for (const item of matters.values()) {
      if ((item.order ?? 0) > max) max = item.order
    }
    return max + 10
  }

  function submattersOf(parentId) {
    return [...matters.values()]
      .filter((m) => m.parent_id === parentId)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  }

  function computeProgress(parentId) {
    const subs = submattersOf(parentId)
    if (subs.length === 0) return null
    let done = 0
    let total = 0
    for (const s of subs) {
      if (s.status === 'canceled') continue
      total += 1
      if (s.status === 'done') done += 1
    }
    return { done, total, ratio: total > 0 ? done / total : 0 }
  }

  async function syncMatterSchedule(matter) {
    const sch = getSchedule()
    if (!sch) return
    const sc = matter.schedule
    const wantsActive = Boolean(sc && matter.status === 'active' && sc.active && sc.rrule && sc.prompt)

    if (wantsActive) {
      if (!sc.schedule_id && typeof sch.create === 'function') {
        const sessionId = getTargetSessionId()
        const created = await sch.create({
          title: matter.title,
          rrule: sc.rrule,
          prompt: sc.prompt,
          ...(sessionId ? { targetSessionId: sessionId } : {}),
        })
        sc.schedule_id = created?.id || null
        sc.next_run_at = created?.nextRunAt || created?.next_run_at || null
      } else if (sc.schedule_id && typeof sch.update === 'function') {
        const sessionId = getTargetSessionId()
        const updated = await sch.update(sc.schedule_id, {
          title: matter.title,
          rrule: sc.rrule,
          prompt: sc.prompt,
          active: true,
          enabled: true,
          ...(sessionId ? { targetSessionId: sessionId } : {}),
        })
        if (updated) {
          sc.next_run_at = updated.nextRunAt || updated.next_run_at || sc.next_run_at || null
        }
      }
      return
    }

    if (sc?.schedule_id) {
      if (!sc.rrule || !sc.prompt) {
        if (typeof sch.remove === 'function') {
          await sch.remove(sc.schedule_id).catch(() => {})
        }
        sc.schedule_id = null
        sc.next_run_at = null
      } else if (typeof sch.update === 'function') {
        await sch.update(sc.schedule_id, { active: false, enabled: false }).catch(() => {})
        sc.next_run_at = null
      }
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
      m.schedule.next_run_at = entry.nextRunAt || entry.next_run_at || m.schedule.next_run_at || null
      if (!m.schedule.rrule && entry.rrule) m.schedule.rrule = entry.rrule
      if (!m.schedule.prompt && entry.prompt) m.schedule.prompt = entry.prompt
    }
  }

  function decorate(m) {
    const progress = m.parent_id === null ? computeProgress(m.id) : null
    return {
      ...m,
      ...(progress ? { progress } : {}),
    }
  }

  async function snapshot() {
    await hydrateScheduleTimes()
    const list = [...matters.values()]
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map(decorate)
    return { version: 2, matters: list }
  }

  async function create(input = {}) {
    return serialized(async () => {
      const title = String(input.title || '').trim()
      if (!title) throw new Error('Matter title is required')

      let parentId = null
      if (input.parent_id) {
        const parent = resolveMatter(input.parent_id)
        if (!parent) throw new Error(`Parent matter not found: ${input.parent_id}`)
        if (parent.parent_id) {
          throw new Error('Sub-matters cannot be nested more than 1 level deep')
        }
        parentId = parent.id
      }

      const status = MATTER_STATUSES.includes(input.status) ? input.status : 'active'
      const rawSchedule = input.schedule !== undefined
        ? input.schedule
        : (input.rrule ? { rrule: input.rrule, prompt: input.prompt ?? null, active: input.active ?? true } : null)
      const schedule = normalizeSchedule(rawSchedule, null)

      const assignee = MATTER_ASSIGNEES.includes(input.assignee)
        ? input.assignee
        : (schedule && schedule.prompt ? 'agent' : 'user')

      const ts = iso()
      const matter = {
        id: makeId('mt'),
        title,
        notes: String(input.notes || '').trim(),
        status,
        assignee,
        parent_id: parentId,
        area: normalizeArea(input.area),
        when: normalizeDateOnly(input.when),
        deadline: normalizeDateOnly(input.deadline),
        schedule,
        refs: normalizeStringList(input.refs),
        entries: [],
        order: nextOrder(),
        created_at: ts,
        updated_at: ts,
        ...(status === 'done' || status === 'canceled' ? { completed_at: ts } : {}),
      }

      matters.set(matter.id, matter)
      await syncMatterSchedule(matter)
      persist()
      onUpdate({ action: 'create', id: matter.id })
      return { item: decorate(matter) }
    })
  }

  async function update(input = {}) {
    return serialized(async () => {
      const matter = resolveMatter(input.id)
      if (!matter) throw new Error(`Matter not found: ${input.id}`)

      const prevStatus = matter.status
      const prevScheduleId = matter.schedule?.schedule_id || null

      if (input.title !== undefined) {
        const t = String(input.title || '').trim()
        if (!t) throw new Error('Matter title cannot be empty')
        matter.title = t
      }
      if (input.notes !== undefined) matter.notes = String(input.notes ?? '').trim()
      if (input.area !== undefined) matter.area = normalizeArea(input.area)
      if (input.when !== undefined) matter.when = normalizeDateOnly(input.when)
      if (input.deadline !== undefined) matter.deadline = normalizeDateOnly(input.deadline)
      if (input.assignee !== undefined) {
        if (!MATTER_ASSIGNEES.includes(input.assignee)) {
          throw new Error(`Invalid assignee: ${input.assignee}`)
        }
        matter.assignee = input.assignee
      }
      if (input.parent_id !== undefined) {
        if (input.parent_id === null || input.parent_id === '') {
          matter.parent_id = null
        } else {
          const parent = resolveMatter(input.parent_id)
          if (!parent) throw new Error(`Parent matter not found: ${input.parent_id}`)
          if (parent.id === matter.id) throw new Error('Matter cannot be its own parent')
          if (parent.parent_id) throw new Error('Sub-matters cannot be nested more than 1 level deep')
          if (submattersOf(matter.id).length > 0) {
            throw new Error('A parent matter with sub-matters cannot become a sub-matter')
          }
          matter.parent_id = parent.id
        }
      }
      if (input.refs !== undefined) matter.refs = normalizeStringList(input.refs)
      if (input.ref) {
        const refStr = String(input.ref).trim()
        if (refStr && !matter.refs.includes(refStr)) matter.refs.push(refStr)
      }
      if (input.order !== undefined && Number.isFinite(Number(input.order))) {
        matter.order = Number(input.order)
      }

      if (input.status !== undefined) {
        if (!MATTER_STATUSES.includes(input.status)) {
          throw new Error(`Invalid status: ${input.status}`)
        }
        matter.status = input.status
        if (input.status === 'done' || input.status === 'canceled') {
          matter.completed_at = iso()
        } else {
          delete matter.completed_at
        }
      }

      if (input.schedule !== undefined) {
        matter.schedule = normalizeSchedule(input.schedule, matter.schedule)
      } else if (
        input.rrule !== undefined
        || input.prompt !== undefined
        || input.active !== undefined
        || input.last_summary !== undefined
        || input.last_run_at !== undefined
      ) {
        if (input.rrule === null) {
          matter.schedule = null
        } else {
          matter.schedule = normalizeSchedule({
            ...(input.rrule !== undefined ? { rrule: input.rrule } : {}),
            ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
            ...(input.active !== undefined ? { active: input.active } : {}),
            ...(input.last_summary !== undefined ? { last_summary: input.last_summary } : {}),
            ...(input.last_run_at !== undefined ? { last_run_at: input.last_run_at } : {}),
          }, matter.schedule)
        }
      }

      // If schedule was cleared, remove any old managed trigger
      if (!matter.schedule && prevScheduleId) {
        const sch = getSchedule()
        if (sch && typeof sch.remove === 'function') {
          await sch.remove(prevScheduleId).catch(() => {})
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
          if (uri && !matter.refs.includes(uri)) {
            matter.refs.push(uri)
          }
        }
      }

      // Reversible pause/resume of sub-matter schedules when parent leaves/returns to active
      if (matter.parent_id === null && prevStatus !== matter.status) {
        const subs = submattersOf(matter.id)
        if (prevStatus === 'active' && matter.status !== 'active') {
          for (const sub of subs) {
            if (sub.status === 'active' && sub.schedule?.active) {
              sub.schedule.active = false
              sub.schedule.paused_by_parent = true
              sub.updated_at = iso()
              await syncMatterSchedule(sub)
            }
          }
        } else if (prevStatus !== 'active' && matter.status === 'active') {
          for (const sub of subs) {
            if (sub.status === 'active' && sub.schedule?.paused_by_parent) {
              sub.schedule.active = true
              delete sub.schedule.paused_by_parent
              sub.updated_at = iso()
              await syncMatterSchedule(sub)
            }
          }
        }
      }

      matter.updated_at = iso()
      await syncMatterSchedule(matter)
      persist()
      onUpdate({ action: 'update', id: matter.id })
      return { item: decorate(matter) }
    })
  }

  async function remove(input = {}) {
    return serialized(async () => {
      const target = resolveMatter(typeof input === 'string' ? input : input.id)
      if (!target) throw new Error(`Matter not found: ${typeof input === 'string' ? input : input.id}`)

      const sch = getSchedule()
      const toDelete = [target, ...submattersOf(target.id)]
      for (const m of toDelete) {
        if (m.schedule?.schedule_id && sch && typeof sch.remove === 'function') {
          await sch.remove(m.schedule.schedule_id).catch(() => {})
        }
        matters.delete(m.id)
      }
      persist()
      onUpdate({ action: 'delete', id: target.id })
      return { ok: true, id: target.id }
    })
  }

  async function list({ view = 'active', assignee, area, parent_id } = {}) {
    const snap = await snapshot()
    let items = snap.matters
    if (view === 'active') {
      items = items.filter((m) => m.status === 'active')
    } else if (view === 'someday') {
      items = items.filter((m) => m.status === 'someday')
    } else if (view === 'completed') {
      items = items.filter((m) => m.status === 'done' || m.status === 'canceled')
    }
    if (assignee && MATTER_ASSIGNEES.includes(assignee)) {
      items = items.filter((m) => m.assignee === assignee)
    }
    if (area) {
      const q = String(area).trim().toLowerCase()
      items = items.filter((m) => (m.area || '').toLowerCase() === q)
    }
    if (parent_id !== undefined) {
      if (parent_id === null || parent_id === '') {
        items = items.filter((m) => m.parent_id === null)
      } else {
        const parent = resolveMatter(parent_id)
        const pid = parent ? parent.id : parent_id
        items = items.filter((m) => m.parent_id === pid)
      }
    }
    return { view, matters: items }
  }

  async function get(id) {
    await hydrateScheduleTimes()
    const matter = resolveMatter(id)
    if (!matter) return null
    return {
      matter: decorate(matter),
      submatters: submattersOf(matter.id).map(decorate),
    }
  }

  async function rebindHeadSession(sessionId) {
    if (!sessionId) return
    const sch = getSchedule()
    if (!sch || typeof sch.update !== 'function') return
    for (const m of matters.values()) {
      if (m.schedule?.schedule_id && m.status === 'active' && m.schedule.active) {
        await sch.update(m.schedule.schedule_id, { targetSessionId: sessionId }).catch(() => {})
      }
    }
  }

  return {
    snapshot,
    create,
    update,
    remove,
    list,
    get,
    rebindHeadSession,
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
  return false
}

export function apply(ctx, config = {}) {
  let scheduleSvc = typeof ctx.get === 'function' ? ctx.get('schedule') : ctx.schedule
  let headSvc = typeof ctx.get === 'function' ? ctx.get('head') : ctx.head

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
      return () => { headSvc = null }
    })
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
          total: snap.matters.length,
          active: snap.matters.filter((m) => m.status === 'active').length,
          browser: {
            title: `Matters (${snap.matters.length})`,
            empty: 'No matters yet.',
            items: snap.matters.map((m) => ({
              key: m.id,
              label: `[${m.assignee} · ${m.status}] ${m.title}`,
              meta: [m.area, m.when, m.schedule?.rrule].filter(Boolean).join(' · '),
              content: [m.notes, m.schedule?.prompt ? `Prompt: ${m.schedule.prompt}` : ''].filter(Boolean).join('\n\n') || m.title,
            })),
          },
        }
      },
    }))
  }

  return service
}
