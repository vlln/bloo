// Standalone Cordis plugin: plugins/matter (ctx.matters)
// Things 3-aligned user-centric Matters system:
//   Area -> Project (Heading) -> To-Do (Checklist)
// Only To-Do carries execution fields (when/deadline/rrule/active/prompt/notes/checklist/tags).
// Underlying ctx.schedule triggers are synced automatically and kept invisible as a separate entity.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { whaleRefToId } from '../../protocol/whale-uri.mjs'

export const name = 'whale-matter'
export const PROJECT_STATUSES = Object.freeze(['active', 'someday', 'done', 'canceled'])
export const TODO_STATUSES = Object.freeze(['open', 'done', 'canceled'])

function defaultDshHome(config = {}) {
  return resolve(config.dshHome || process.env.DSH_HOME || join(homedir(), '.dsh'))
}

function defaultMattersPath(config = {}) {
  if (config.storePath) return resolve(config.storePath)
  return join(defaultDshHome(config), 'matters', 'matters.json')
}

function makeId(prefix) {
  return `${prefix}_${randomBytes(5).toString('hex')}`
}

function slugify(title, fallbackId) {
  const base = String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return base || fallbackId
}

function normalizeStringList(list) {
  if (!Array.isArray(list)) return []
  return [...new Set(list.map((s) => String(s || '').trim()).filter(Boolean))]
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
      return {
        id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : makeId('chk'),
        title,
        done: Boolean(item.done),
      }
    })
    .filter(Boolean)
}

function normalizeDateOrSomeday(raw) {
  if (raw === null || raw === undefined || raw === '') return null
  const s = String(raw).trim()
  if (!s) return null
  if (s === 'someday') return 'someday'
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  const parsed = Date.parse(s)
  if (Number.isFinite(parsed)) return new Date(parsed).toISOString().slice(0, 10)
  return s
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

function readStore(filePath) {
  if (!filePath || !existsSync(filePath)) return null
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    return {
      version: Number(parsed?.version) || 1,
      areas: Array.isArray(parsed?.areas) ? parsed.areas : [],
      projects: Array.isArray(parsed?.projects) ? parsed.projects : [],
      todos: Array.isArray(parsed?.todos) ? parsed.todos : [],
    }
  } catch {
    return { version: 1, areas: [], projects: [], todos: [] }
  }
}

function writeStore(filePath, data) {
  if (!filePath) return
  mkdirSync(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  renameSync(tmp, filePath)
}

/**
 * One-time cold-start migration from legacy <DSH_HOME>/goals/goals.json -> matters.json.
 * Legacy goals.json is left untouched as backup.
 */
export function migrateFromLegacyGoals(legacyGoalsPath, scheduleCatalog = [], nowIso = () => new Date().toISOString()) {
  if (!legacyGoalsPath || !existsSync(legacyGoalsPath)) {
    return { version: 1, areas: [], projects: [], todos: [] }
  }
  let parsed
  try {
    parsed = JSON.parse(readFileSync(legacyGoalsPath, 'utf8'))
  } catch {
    return { version: 1, areas: [], projects: [], todos: [] }
  }
  const legacyGoals = Array.isArray(parsed?.goals) ? parsed.goals : []
  const legacyArtifacts = Array.isArray(parsed?.artifacts) ? parsed.artifacts : []
  const schById = new Map((Array.isArray(scheduleCatalog) ? scheduleCatalog : []).map((s) => [s.id, s]))

  const childrenByParent = new Map()
  for (const g of legacyGoals) {
    if (g.parent_id) {
      const list = childrenByParent.get(g.parent_id) ?? []
      list.push(g)
      childrenByParent.set(g.parent_id, list)
    }
  }
  const artifactsByGoal = new Map()
  for (const a of legacyArtifacts) {
    if (a.goal_id) {
      artifactsByGoal.set(a.goal_id, (artifactsByGoal.get(a.goal_id) ?? 0) + 1)
    }
  }

  const projects = []
  const todos = []
  let prjOrder = 0
  let tdOrder = 0

  for (const g of legacyGoals) {
    if (g.parent_id) continue
    const kids = childrenByParent.get(g.goal_id) ?? []
    const schIds = Array.isArray(g.schedule_ids) ? g.schedule_ids : []
    const artCount = artifactsByGoal.get(g.goal_id) ?? 0
    const ts = g.updated_at || g.created_at || nowIso()

    // Lightweight single-schedule goal with no children/artifacts -> standalone recurring To-Do
    if (kids.length === 0 && artCount === 0 && schIds.length === 1) {
      const sch = schById.get(schIds[0])
      todos.push({
        id: makeId('td'),
        title: g.title || sch?.title || g.slug || 'Untitled',
        notes: String(g.current_state || g.description || '').trim(),
        status: g.status === 'done' ? 'done' : 'open',
        project_id: null,
        heading_id: null,
        area_id: null,
        when: null,
        deadline: null,
        rrule: sch?.rrule || null,
        active: sch ? Boolean(sch.active ?? sch.enabled ?? true) : g.status !== 'done',
        prompt: sch?.prompt || null,
        schedule_id: schIds[0],
        next_run_at: sch?.nextRunAt || sch?.next_run_at || null,
        checklist: [],
        tags: [],
        order: (tdOrder += 10),
        created_at: g.created_at || ts,
        updated_at: ts,
        ...(g.status === 'done' ? { completed_at: ts } : {}),
      })
      continue
    }

    const prjId = makeId('prj')
    projects.push({
      id: prjId,
      slug: g.slug || slugify(g.title, prjId),
      title: g.title || g.slug || 'Untitled',
      description: String(g.description || '').trim(),
      area_id: null,
      status: g.status === 'done' ? 'done' : 'active',
      paths: normalizeStringList(g.paths),
      headings: [],
      entries: Array.isArray(g.entries) ? g.entries : [],
      order: (prjOrder += 10),
      created_at: g.created_at || ts,
      updated_at: ts,
      ...(g.status === 'done' ? { completed_at: ts } : {}),
    })

    for (const schId of schIds) {
      const sch = schById.get(schId)
      todos.push({
        id: makeId('td'),
        title: sch?.title || g.title || 'Scheduled task',
        notes: '',
        status: g.status === 'done' ? 'done' : 'open',
        project_id: prjId,
        heading_id: null,
        area_id: null,
        when: null,
        deadline: null,
        rrule: sch?.rrule || null,
        active: sch ? Boolean(sch.active ?? sch.enabled ?? true) : g.status !== 'done',
        prompt: sch?.prompt || null,
        schedule_id: schId,
        next_run_at: sch?.nextRunAt || sch?.next_run_at || null,
        checklist: [],
        tags: [],
        order: (tdOrder += 10),
        created_at: g.created_at || ts,
        updated_at: ts,
      })
    }

    for (const child of kids) {
      const cts = child.updated_at || child.created_at || ts
      todos.push({
        id: makeId('td'),
        title: child.title || child.slug || 'Subtask',
        notes: String(child.current_state || child.description || '').trim(),
        status: child.status === 'done' ? 'done' : 'open',
        project_id: prjId,
        heading_id: null,
        area_id: null,
        when: null,
        deadline: null,
        rrule: null,
        active: true,
        prompt: null,
        schedule_id: null,
        next_run_at: null,
        checklist: [],
        tags: [],
        order: (tdOrder += 10),
        created_at: child.created_at || cts,
        updated_at: cts,
        ...(child.status === 'done' ? { completed_at: cts } : {}),
      })
    }
  }

  return { version: 1, areas: [], projects, todos }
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

  let initial = readStore(storePath)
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
    initial = migrateFromLegacyGoals(legacyGoalsPath, catalog, iso)
    if (initial.areas.length || initial.projects.length || initial.todos.length) {
      writeStore(storePath, initial)
    }
  }

  const areas = new Map(initial.areas.map((a) => [a.id, a]))
  const projects = new Map(initial.projects.map((p) => [p.id, p]))
  const todos = new Map(initial.todos.map((t) => [t.id, t]))

  let opTail = Promise.resolve()
  function serialized(fn) {
    const run = opTail.then(() => fn())
    opTail = run.then(() => undefined, () => undefined)
    return run
  }

  function persist() {
    writeStore(storePath, {
      version: 1,
      areas: [...areas.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
      projects: [...projects.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
      todos: [...todos.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    })
  }

  function cleanRef(raw) {
    const s = String(raw || '').trim()
    if (!s) return ''
    return whaleRefToId(s, 'matter') || whaleRefToId(s, 'goal') || s
  }

  function resolveFromMap(map, raw, { allowSlug = false } = {}) {
    const q = cleanRef(raw)
    if (!q) return null
    if (map.has(q)) return map.get(q)
    const lower = q.toLowerCase()
    const matches = []
    for (const item of map.values()) {
      if (item.id.toLowerCase().startsWith(lower)) matches.push(item)
      else if (allowSlug && item.slug && item.slug.toLowerCase() === lower) matches.push(item)
    }
    return matches.length === 1 ? matches[0] : null
  }

  function resolveAny(raw) {
    return (
      resolveFromMap(todos, raw)
      || resolveFromMap(projects, raw, { allowSlug: true })
      || resolveFromMap(areas, raw)
    )
  }

  function computeProjectProgress(projectId) {
    let done = 0
    let total = 0
    for (const td of todos.values()) {
      if (td.project_id !== projectId || td.status === 'canceled') continue
      total += 1
      if (td.status === 'done') done += 1
    }
    return { done, total, ratio: total > 0 ? done / total : 0 }
  }

  async function syncTodoSchedule(todo) {
    const sch = getSchedule()
    if (!sch) return
    const wantsActive = todo.status === 'open' && Boolean(todo.active) && Boolean(todo.rrule) && Boolean(todo.prompt)

    if (wantsActive) {
      if (!todo.schedule_id && typeof sch.create === 'function') {
        const sessionId = getTargetSessionId()
        const created = await sch.create({
          title: todo.title,
          rrule: todo.rrule,
          prompt: todo.prompt,
          ...(sessionId ? { target: { sessionId } } : {}),
        })
        if (created?.id) {
          todo.schedule_id = created.id
          todo.next_run_at = created.nextRunAt || created.next_run_at || null
        }
      } else if (todo.schedule_id && typeof sch.update === 'function') {
        const updated = await sch.update(todo.schedule_id, {
          title: todo.title,
          rrule: todo.rrule,
          prompt: todo.prompt,
          active: true,
        }).catch(() => null)
        if (updated) {
          todo.next_run_at = updated.nextRunAt || updated.next_run_at || todo.next_run_at || null
        }
      }
      return
    }

    if (todo.schedule_id && typeof sch.update === 'function') {
      await sch.update(todo.schedule_id, { active: false }).catch(() => null)
    }
  }

  async function deleteTodoSchedule(todo) {
    const sch = getSchedule()
    if (!sch || !todo?.schedule_id) return
    if (typeof sch.delete === 'function') {
      await sch.delete(todo.schedule_id).catch(() => null)
    } else if (typeof sch.remove === 'function') {
      await sch.remove(todo.schedule_id).catch(() => null)
    }
    todo.schedule_id = null
    todo.next_run_at = null
  }

  async function hydrateSchedules() {
    const sch = getSchedule()
    if (!sch || typeof sch.catalog !== 'function') return
    try {
      const list = await sch.catalog()
      if (!Array.isArray(list)) return
      const byId = new Map(list.map((s) => [s.id, s]))
      let dirty = false
      for (const td of todos.values()) {
        if (!td.schedule_id) continue
        const rec = byId.get(td.schedule_id)
        if (!rec) continue
        const nextAt = rec.nextRunAt || rec.next_run_at || null
        if (td.next_run_at !== nextAt) {
          td.next_run_at = nextAt
          dirty = true
        }
        if (!td.rrule && rec.rrule) {
          td.rrule = rec.rrule
          dirty = true
        }
        if (!td.prompt && rec.prompt) {
          td.prompt = rec.prompt
          dirty = true
        }
      }
      if (dirty) persist()
    } catch {
      // Ignore transient catalog error
    }
  }

  async function snapshot() {
    await hydrateSchedules()
    return {
      areas: [...areas.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
      projects: [...projects.values()]
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
        .map((p) => ({ ...p, progress: computeProjectProgress(p.id) })),
      todos: [...todos.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    }
  }

  async function create(input = {}) {
    return serialized(async () => {
      const kind = String(input.kind || 'todo').trim().toLowerCase()
      const ts = iso()

      if (kind === 'area') {
        const title = String(input.title || '').trim()
        if (!title) throw new Error('Area title is required')
        const area = {
          id: makeId('area'),
          title,
          order: (areas.size + 1) * 10,
          created_at: ts,
        }
        areas.set(area.id, area)
        persist()
        onUpdate({ type: 'created', kind: 'area', item: area })
        return { kind: 'area', item: area }
      }

      if (kind === 'heading') {
        const prj = resolveFromMap(projects, input.project_id || input.parent, { allowSlug: true })
        if (!prj) throw new Error('Heading requires a valid parent project')
        const title = String(input.title || '').trim()
        if (!title) throw new Error('Heading title is required')
        const heading = {
          id: makeId('hdg'),
          title,
          order: (prj.headings.length + 1) * 10,
        }
        prj.headings = [...prj.headings, heading]
        prj.updated_at = ts
        persist()
        onUpdate({ type: 'updated', kind: 'project', item: prj })
        return { kind: 'heading', item: heading, project_id: prj.id }
      }

      if (kind === 'project') {
        const title = String(input.title || '').trim()
        if (!title) throw new Error('Project title is required')
        const area = input.area_id || input.parent ? resolveFromMap(areas, input.area_id || input.parent) : null
        const status = PROJECT_STATUSES.includes(input.status) ? input.status : 'active'
        const id = makeId('prj')
        const project = {
          id,
          slug: slugify(title, id),
          title,
          description: String(input.description || '').trim(),
          area_id: area ? area.id : null,
          status,
          paths: normalizeStringList(input.paths),
          headings: [],
          entries: [],
          order: (projects.size + 1) * 10,
          created_at: ts,
          updated_at: ts,
          ...(status === 'done' || status === 'canceled' ? { completed_at: ts } : {}),
        }
        projects.set(project.id, project)
        persist()
        onUpdate({ type: 'created', kind: 'project', item: project })
        return { kind: 'project', item: { ...project, progress: computeProjectProgress(project.id) } }
      }

      if (kind === 'todo') {
        const title = String(input.title || '').trim()
        if (!title) throw new Error('To-Do title is required')
        let projectId = null
        let headingId = null
        let areaId = null

        if (input.project_id) {
          const prj = resolveFromMap(projects, input.project_id, { allowSlug: true })
          if (!prj) throw new Error(`Project not found: ${input.project_id}`)
          projectId = prj.id
        } else if (input.area_id) {
          const area = resolveFromMap(areas, input.area_id)
          if (!area) throw new Error(`Area not found: ${input.area_id}`)
          areaId = area.id
        } else if (input.parent) {
          const prj = resolveFromMap(projects, input.parent, { allowSlug: true })
          if (prj) {
            projectId = prj.id
          } else {
            const area = resolveFromMap(areas, input.parent)
            if (area) areaId = area.id
            else throw new Error(`Parent project or area not found: ${input.parent}`)
          }
        }

        if (projectId && input.heading_id) {
          const prj = projects.get(projectId)
          if (prj?.headings.some((h) => h.id === input.heading_id)) {
            headingId = input.heading_id
          }
        }

        const todo = {
          id: makeId('td'),
          title,
          notes: String(input.notes || '').trim(),
          status: TODO_STATUSES.includes(input.status) ? input.status : 'open',
          project_id: projectId,
          heading_id: headingId,
          area_id: projectId ? null : areaId,
          when: normalizeDateOrSomeday(input.when),
          deadline: normalizeDateOnly(input.deadline),
          rrule: input.rrule ? String(input.rrule).trim() : null,
          active: input.active === undefined ? true : Boolean(input.active),
          prompt: input.prompt ? String(input.prompt).trim() : null,
          schedule_id: null,
          next_run_at: null,
          checklist: normalizeChecklist(input.checklist),
          tags: normalizeStringList(input.tags),
          order: (todos.size + 1) * 10,
          created_at: ts,
          updated_at: ts,
        }
        await syncTodoSchedule(todo)
        todos.set(todo.id, todo)
        persist()
        onUpdate({ type: 'created', kind: 'todo', item: todo })
        return { kind: 'todo', item: todo }
      }

      throw new Error(`Unsupported matter kind: ${kind}`)
    })
  }

  async function update(input = {}) {
    return serialized(async () => {
      const ts = iso()
      const ref = input.id
      if (!ref) throw new Error('Matter id is required')

      const requestedKind = input.kind ? String(input.kind).toLowerCase() : ''
      const todo = (!requestedKind || requestedKind === 'todo') ? resolveFromMap(todos, ref) : null
      if (todo) {
        if (input.title !== undefined) {
          const t = String(input.title).trim()
          if (!t) throw new Error('To-Do title cannot be empty')
          todo.title = t
        }
        if (input.notes !== undefined) todo.notes = String(input.notes ?? '').trim()
        if (input.status !== undefined) {
          if (!TODO_STATUSES.includes(input.status)) throw new Error(`Invalid todo status: ${input.status}`)
          todo.status = input.status
          if (input.status === 'done' || input.status === 'canceled') todo.completed_at = ts
          else delete todo.completed_at
        }
        if (input.project_id !== undefined) {
          if (input.project_id === null || input.project_id === '') {
            todo.project_id = null
            todo.heading_id = null
          } else {
            const prj = resolveFromMap(projects, input.project_id, { allowSlug: true })
            if (!prj) throw new Error(`Project not found: ${input.project_id}`)
            todo.project_id = prj.id
            todo.area_id = null
          }
        }
        if (input.area_id !== undefined && !todo.project_id) {
          if (input.area_id === null || input.area_id === '') {
            todo.area_id = null
          } else {
            const area = resolveFromMap(areas, input.area_id)
            if (!area) throw new Error(`Area not found: ${input.area_id}`)
            todo.area_id = area.id
          }
        }
        if (input.heading_id !== undefined) {
          todo.heading_id = input.heading_id || null
        }
        if (input.when !== undefined) todo.when = normalizeDateOrSomeday(input.when)
        if (input.deadline !== undefined) todo.deadline = normalizeDateOnly(input.deadline)
        if (input.rrule !== undefined) todo.rrule = input.rrule ? String(input.rrule).trim() : null
        if (input.prompt !== undefined) todo.prompt = input.prompt ? String(input.prompt).trim() : null
        if (input.active !== undefined) {
          todo.active = Boolean(input.active)
          delete todo.paused_by_project
        }
        if (input.checklist !== undefined) todo.checklist = normalizeChecklist(input.checklist)
        if (input.tags !== undefined) todo.tags = normalizeStringList(input.tags)
        todo.updated_at = ts

        if (!todo.rrule || !todo.prompt) {
          await deleteTodoSchedule(todo)
        } else {
          await syncTodoSchedule(todo)
        }
        persist()
        onUpdate({ type: 'updated', kind: 'todo', item: todo })
        return { kind: 'todo', item: todo }
      }

      const project = (!requestedKind || requestedKind === 'project') ? resolveFromMap(projects, ref, { allowSlug: true }) : null
      if (project) {
        const prevStatus = project.status
        if (input.title !== undefined) {
          const t = String(input.title).trim()
          if (!t) throw new Error('Project title cannot be empty')
          project.title = t
        }
        if (input.description !== undefined) project.description = String(input.description ?? '').trim()
        if (input.area_id !== undefined) {
          if (input.area_id === null || input.area_id === '') {
            project.area_id = null
          } else {
            const area = resolveFromMap(areas, input.area_id)
            if (!area) throw new Error(`Area not found: ${input.area_id}`)
            project.area_id = area.id
          }
        }
        if (input.paths !== undefined) project.paths = normalizeStringList(input.paths)
        if (input.entry) {
          const text = String(input.entry).trim()
          if (text) {
            project.entries = [
              ...project.entries,
              { id: makeId('upd'), at: ts, author: String(input.author || 'whale'), text },
            ]
          }
        }
        if (input.status !== undefined) {
          if (!PROJECT_STATUSES.includes(input.status)) throw new Error(`Invalid project status: ${input.status}`)
          project.status = input.status
          if (input.status === 'done' || input.status === 'canceled') project.completed_at = ts
          else delete project.completed_at
        }
        project.updated_at = ts

        // Reversible pause/resume of project-owned recurring To-Dos on lifecycle transitions
        if (prevStatus === 'active' && project.status !== 'active') {
          for (const td of todos.values()) {
            if (td.project_id === project.id && td.status === 'open' && td.rrule && td.active) {
              td.active = false
              td.paused_by_project = true
              td.updated_at = ts
              await syncTodoSchedule(td)
            }
          }
        } else if (prevStatus !== 'active' && project.status === 'active') {
          for (const td of todos.values()) {
            if (td.project_id === project.id && td.status === 'open' && td.paused_by_project) {
              td.active = true
              delete td.paused_by_project
              td.updated_at = ts
              await syncTodoSchedule(td)
            }
          }
        }

        persist()
        const hydrated = { ...project, progress: computeProjectProgress(project.id) }
        onUpdate({ type: 'updated', kind: 'project', item: hydrated })
        return { kind: 'project', item: hydrated }
      }

      const area = (!requestedKind || requestedKind === 'area') ? resolveFromMap(areas, ref) : null
      if (area) {
        if (input.title !== undefined) {
          const t = String(input.title).trim()
          if (!t) throw new Error('Area title cannot be empty')
          area.title = t
        }
        persist()
        onUpdate({ type: 'updated', kind: 'area', item: area })
        return { kind: 'area', item: area }
      }

      throw new Error(`Matter not found: ${ref}`)
    })
  }

  async function remove(input = {}) {
    return serialized(async () => {
      const ref = input.id
      if (!ref) throw new Error('Matter id is required')
      const requestedKind = input.kind ? String(input.kind).toLowerCase() : ''

      if (requestedKind === 'heading' || String(ref).startsWith('hdg_')) {
        for (const prj of projects.values()) {
          const idx = prj.headings.findIndex((h) => h.id === ref)
          if (idx >= 0) {
            prj.headings = prj.headings.filter((h) => h.id !== ref)
            for (const td of todos.values()) {
              if (td.heading_id === ref) td.heading_id = null
            }
            prj.updated_at = iso()
            persist()
            onUpdate({ type: 'deleted', kind: 'heading', id: ref })
            return { ok: true, kind: 'heading', id: ref }
          }
        }
      }

      const todo = (!requestedKind || requestedKind === 'todo') ? resolveFromMap(todos, ref) : null
      if (todo) {
        await deleteTodoSchedule(todo)
        todos.delete(todo.id)
        persist()
        onUpdate({ type: 'deleted', kind: 'todo', id: todo.id })
        return { ok: true, kind: 'todo', id: todo.id }
      }

      const project = (!requestedKind || requestedKind === 'project') ? resolveFromMap(projects, ref, { allowSlug: true }) : null
      if (project) {
        for (const td of todos.values()) {
          if (td.project_id === project.id) {
            await deleteTodoSchedule(td)
            todos.delete(td.id)
          }
        }
        projects.delete(project.id)
        persist()
        onUpdate({ type: 'deleted', kind: 'project', id: project.id })
        return { ok: true, kind: 'project', id: project.id }
      }

      const area = (!requestedKind || requestedKind === 'area') ? resolveFromMap(areas, ref) : null
      if (area) {
        for (const prj of projects.values()) {
          if (prj.area_id === area.id) prj.area_id = null
        }
        for (const td of todos.values()) {
          if (td.area_id === area.id) td.area_id = null
        }
        areas.delete(area.id)
        persist()
        onUpdate({ type: 'deleted', kind: 'area', id: area.id })
        return { ok: true, kind: 'area', id: area.id }
      }

      throw new Error(`Matter not found: ${ref}`)
    })
  }

  async function get(ref) {
    await hydrateSchedules()
    const td = resolveFromMap(todos, ref)
    if (td) return { kind: 'todo', item: td }
    const prj = resolveFromMap(projects, ref, { allowSlug: true })
    if (prj) {
      const childTodos = [...todos.values()]
        .filter((t) => t.project_id === prj.id)
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      return {
        kind: 'project',
        item: { ...prj, progress: computeProjectProgress(prj.id) },
        todos: childTodos,
      }
    }
    const area = resolveFromMap(areas, ref)
    if (area) {
      return {
        kind: 'area',
        item: area,
        projects: [...projects.values()]
          .filter((p) => p.area_id === area.id)
          .map((p) => ({ ...p, progress: computeProjectProgress(p.id) })),
        todos: [...todos.values()].filter((t) => t.area_id === area.id && !t.project_id),
      }
    }
    return null
  }

  async function list(opts = {}) {
    const snap = await snapshot()
    const todayStr = new Date(now()).toISOString().slice(0, 10)
    const view = String(opts.view || 'anytime').toLowerCase()
    const tag = opts.tag ? String(opts.tag).trim() : ''

    const matchesTag = (td) => !tag || (Array.isArray(td.tags) && td.tags.includes(tag))
    const isToday = (td) => {
      if (td.status !== 'open') return false
      if (td.when && td.when !== 'someday' && td.when <= todayStr) return true
      if (td.deadline && td.deadline <= todayStr) return true
      if (td.rrule && td.active && td.next_run_at && String(td.next_run_at).slice(0, 10) <= todayStr) return true
      return false
    }
    const isUpcoming = (td) => {
      if (td.status !== 'open') return false
      if (td.when && td.when !== 'someday' && td.when > todayStr) return true
      if (td.deadline && td.deadline > todayStr) return true
      if (td.rrule && td.active) return true
      return false
    }

    if (view === 'today') {
      return { view, todos: snap.todos.filter((t) => isToday(t) && matchesTag(t)), projects: [], areas: snap.areas }
    }
    if (view === 'upcoming') {
      return { view, todos: snap.todos.filter((t) => isUpcoming(t) && matchesTag(t)), projects: [], areas: snap.areas }
    }
    if (view === 'logbook') {
      return {
        view,
        todos: snap.todos.filter((t) => t.status !== 'open' && matchesTag(t)),
        projects: snap.projects.filter((p) => p.status === 'done' || p.status === 'canceled'),
        areas: snap.areas,
      }
    }
    return {
      view: 'anytime',
      areas: snap.areas,
      projects: snap.projects.filter((p) => p.status === 'active' || p.status === 'someday'),
      todos: snap.todos.filter((t) => t.status === 'open' && matchesTag(t)),
    }
  }

  async function rebindHeadSession(newSessionId) {
    const sch = getSchedule()
    if (!sch || !newSessionId || typeof sch.update !== 'function') return
    for (const td of todos.values()) {
      if (td.status === 'open' && td.active && td.schedule_id) {
        await sch.update(td.schedule_id, { target: { sessionId: newSessionId } }).catch(() => null)
      }
    }
  }

  return {
    storePath,
    snapshot,
    create,
    update,
    remove,
    get,
    list,
    resolveAny,
    computeProjectProgress,
    rebindHeadSession,
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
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
          areas: snap.areas.length,
          projects: snap.projects.length,
          todos: snap.todos.length,
          browser: {
            title: `Matters (${snap.projects.length} projects · ${snap.todos.length} todos)`,
            empty: 'No matters yet.',
            items: [
              ...snap.projects.map((p) => ({
                key: p.id,
                label: `[Project · ${p.status}] ${p.title}`,
                meta: `${p.progress.done}/${p.progress.total}`,
                content: p.description || p.title,
              })),
              ...snap.todos.map((t) => ({
                key: t.id,
                label: `[To-Do · ${t.status}] ${t.title}`,
                meta: [t.when, t.rrule].filter(Boolean).join(' · '),
                content: [t.notes, t.prompt ? `Prompt: ${t.prompt}` : ''].filter(Boolean).join('\n\n') || t.title,
              })),
            ],
          },
        }
      },
    }))
  }

  return service
}
