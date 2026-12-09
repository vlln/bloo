// Standalone Cordis plugin: plugins/goal (ctx.goals)
// Single-track 2-state (active|done) Goal state machine with max 1-level nesting,
// decoupled local paths, append-only timeline, and goal-owned schedule_* wrappers
// aligned with official dsh-tool-schedule naming (create/list/view/edit).
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { whaleRefToId } from '../../protocol/whale-uri.mjs'

import { createArtifactSource } from '../../lib/artifact-source.mjs'
import { findDelivery, readHeadChain } from '../../lib/head-chain.mjs'
export const name = 'whale-goal'

function defaultGoalsPath(config = {}) {
  if (config.storePath) return config.storePath
  const dshHome = config.dshHome || process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(dshHome, 'goals', 'goals.json')
}

function makeGoalId() {
  return `goal_${randomBytes(6).toString('hex')}`
}

function makeEntryId() {
  return `upd_${randomBytes(4).toString('hex')}`
}

function makeArtifactId() {
  return `art_${randomBytes(5).toString('hex')}`
}

function slugify(title, fallbackId) {
  const base = String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return base || fallbackId
}

function normalizePaths(paths) {
  if (!Array.isArray(paths)) return []
  return [...new Set(paths.map((p) => String(p || '').trim()).filter(Boolean))]
}

function readStore(filePath) {
  if (!filePath || !existsSync(filePath)) return { goals: [], artifacts: [] }
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    return {
      goals: Array.isArray(parsed?.goals) ? parsed.goals : [],
      artifacts: Array.isArray(parsed?.artifacts) ? parsed.artifacts : [],
    }
  } catch {
    // Fallback to empty store if corrupted.
  }
  return { goals: [], artifacts: [] }
}

function writeStore(filePath, data) {
  if (!filePath) return
  mkdirSync(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  renameSync(tmp, filePath)
}

export function createGoalService(options = {}) {
  const storePath = options.storePath ?? defaultGoalsPath(options)
  const schedule = options.schedule || null
  const getTargetSessionId = options.getTargetSessionId || (() => options.head?.currentSessionId || null)
  const onPathsChange = typeof options.onPathsChange === 'function' ? options.onPathsChange : () => {}
  const onArtifactDelivered = typeof options.onArtifactDelivered === 'function' ? options.onArtifactDelivered : () => {}
  const onGoalCreated = typeof options.onGoalCreated === 'function' ? options.onGoalCreated : () => {}
  const onScheduleCreated = typeof options.onScheduleCreated === 'function' ? options.onScheduleCreated : () => {}
  const now = () => Number(options.now?.() ?? Date.now())
  const iso = (ms = now()) => new Date(ms).toISOString()

  const store = readStore(storePath)
  const goals = new Map(store.goals.map((g) => [g.goal_id, g]))
  const artifacts = [...store.artifacts]

  // Serialize mutations inside coordinator to guarantee consistent state transitions.
  let opTail = Promise.resolve()
  function serialized(fn) {
    const run = opTail.then(() => fn())
    opTail = run.then(() => undefined, () => undefined)
    return run
  }

  function persist() {
    writeStore(storePath, { goals: [...goals.values()], artifacts })
  }

  function summarize(g) {
    return {
      goal_id: g.goal_id,
      ...(g.parent_id ? { parent_id: g.parent_id } : {}),
      slug: g.slug,
      title: g.title,
      status: g.status,
      current_state: g.current_state,
      schedule_count: Array.isArray(g.schedule_ids) ? g.schedule_ids.length : 0,
      paths: g.paths || [],
      updated_at: g.updated_at,
    }
  }

  function formatGoalCandidates(list, max = 6) {
    if (!list.length) return 'none'
    return list.slice(0, max).map((g) => `${g.slug} (${g.goal_id})`).join(', ')
  }

  function resolveGoal(ref, { field = 'id' } = {}) {
    const raw = String(whaleRefToId(ref, 'goal') || '').trim()
    if (!raw) {
      const active = [...goals.values()].filter((g) => g.status === 'active')
      throw new Error(`Missing required ${field}. Active goals: ${formatGoalCandidates(active)}`)
    }
    if (goals.has(raw)) return goals.get(raw)
    const lower = raw.toLowerCase()
    const all = [...goals.values()]
    const exactSlug = all.filter((g) => String(g.slug || '').toLowerCase() === lower)
    if (exactSlug.length === 1) return exactSlug[0]
    const prefixMatches = all.filter(
      (g) => g.goal_id.toLowerCase().startsWith(lower) || String(g.slug || '').toLowerCase().startsWith(lower),
    )
    if (prefixMatches.length === 1) return prefixMatches[0]
    if (prefixMatches.length > 1) {
      throw new Error(`Ambiguous ${field}="${raw}". Matching goals: ${formatGoalCandidates(prefixMatches)}`)
    }
    const active = all.filter((g) => g.status === 'active')
    throw new Error(`Goal not found for ${field}="${raw}". Active goals: ${formatGoalCandidates(active)}`)
  }

  function findGoalByScheduleId(scheduleId) {
    for (const g of goals.values()) {
      if (Array.isArray(g.schedule_ids) && g.schedule_ids.includes(scheduleId)) return g
    }
    return null
  }

  function resolveSchedule(ref) {
    const raw = String(whaleRefToId(ref, 'schedule') || '').trim()
    const owned = []
    for (const g of goals.values()) {
      for (const sid of Array.isArray(g.schedule_ids) ? g.schedule_ids : []) {
        owned.push({ sid, owner: g })
      }
    }
    if (!raw) {
      const list = owned.slice(0, 6).map((x) => x.sid).join(', ') || 'none'
      throw new Error(`Missing required id. Owned schedules: ${list}`)
    }
    const exact = owned.find((x) => x.sid === raw)
    if (exact) return exact
    const lower = raw.toLowerCase()
    const matches = owned.filter((x) => x.sid.toLowerCase().startsWith(lower))
    if (matches.length === 1) return matches[0]
    if (matches.length > 1) {
      throw new Error(`Ambiguous schedule id="${raw}". Matching schedules: ${matches.slice(0, 6).map((x) => x.sid).join(', ')}`)
    }
    const list = owned.slice(0, 6).map((x) => x.sid).join(', ') || 'none'
    throw new Error(`Schedule not found for id="${raw}". Owned schedules: ${list}`)
  }

  async function readScheduleActiveMap() {
    const map = new Map()
    if (!schedule) return map
    try {
      const catalog = typeof schedule.catalog === 'function'
        ? await schedule.catalog()
        : typeof schedule.list === 'function'
          ? await schedule.list()
          : []
      const items = Array.isArray(catalog) ? catalog : (catalog?.items || catalog?.tasks || catalog?.schedules || [])
      for (const item of items) {
        if (item?.id) map.set(item.id, item.active ?? item.status !== 'paused')
      }
    } catch {
      // Best-effort read; fallback assumes owned schedules are active.
    }
    return map
  }

  async function pauseSchedulesOf(g) {
    if (!Array.isArray(g.schedule_ids) || g.schedule_ids.length === 0) return []
    const activeMap = await readScheduleActiveMap()
    const paused = new Set(Array.isArray(g.paused_by_done_schedule_ids) ? g.paused_by_done_schedule_ids : [])
    const newlyPaused = []
    for (const sid of [...g.schedule_ids]) {
      // Only pause schedules that are currently active; preserve manually paused ones.
      if (activeMap.has(sid) && activeMap.get(sid) === false) continue
      if (schedule?.edit) {
        try {
          await schedule.edit({ id: sid, action: 'update', patch: { active: false }, active: false })
          paused.add(sid)
          newlyPaused.push(sid)
        } catch {
          // Best-effort pause if schedule was already removed upstream.
        }
      }
    }
    g.paused_by_done_schedule_ids = [...paused].filter((sid) => g.schedule_ids.includes(sid))
    return newlyPaused
  }

  async function resumePausedSchedulesOf(g) {
    const toResume = Array.isArray(g.paused_by_done_schedule_ids) ? [...g.paused_by_done_schedule_ids] : []
    if (toResume.length === 0) return []
    const owned = new Set(Array.isArray(g.schedule_ids) ? g.schedule_ids : [])
    const resumed = []
    for (const sid of toResume) {
      if (!owned.has(sid)) continue
      if (schedule?.edit) {
        try {
          await schedule.edit({ id: sid, action: 'update', patch: { active: true }, active: true })
          resumed.push(sid)
        } catch {
          // Skip schedules that cannot be resumed upstream.
        }
      }
    }
    g.paused_by_done_schedule_ids = []
    return resumed
  }

  const service = {
    async create({ title, description, parent, parent_id, paths } = {}) {
      return serialized(async () => {
        const cleanTitle = String(title || '').trim()
        const cleanDesc = String(description || '').trim()
        if (!cleanTitle) throw new Error('goal_create requires a non-empty title')
        if (!cleanDesc) throw new Error('goal_create requires a non-empty description')

        let parentId = null
        const parentRef = parent ?? parent_id
        if (parentRef) {
          const parentGoal = resolveGoal(parentRef, { field: 'parent' })
          if (parentGoal.parent_id) throw new Error(`Goal nesting is limited to 1 level; "${parentGoal.slug}" is already a child goal`)
          parentId = parentGoal.goal_id
        }

        const goalId = makeGoalId()
        const at = iso()
        const goal = {
          goal_id: goalId,
          ...(parentId ? { parent_id: parentId } : {}),
          slug: slugify(cleanTitle, goalId),
          title: cleanTitle,
          description: cleanDesc,
          status: 'active',
          current_state: cleanDesc,
          paths: normalizePaths(paths),
          schedule_ids: [],
          entries: [{ id: makeEntryId(), at, author: 'system', text: `Goal created: ${cleanTitle}` }],
          created_at: at,
          updated_at: at,
        }
        goals.set(goalId, goal)
        persist()
        if (goal.paths.length) onPathsChange(goal.paths)
        try { onGoalCreated({ goal_id: goal.goal_id, title: goal.title, slug: goal.slug, created_at: at }) } catch {}
        return { goal_id: goal.goal_id, slug: goal.slug, paths: goal.paths, status: goal.status }
      })
    },

    async update({ id, goal_id, entry, current_state, paths, status } = {}) {
      return serialized(async () => {
        const goal = resolveGoal(id ?? goal_id, { field: 'id' })
        const at = iso()

        if (typeof entry === 'string' && entry.trim()) {
          goal.entries.push({ id: makeEntryId(), at, author: 'agent', text: entry.trim() })
        }
        if (typeof current_state === 'string' && current_state.trim()) {
          goal.current_state = current_state.trim()
        }
        if (paths !== undefined) {
          goal.paths = normalizePaths(paths)
          if (goal.paths.length && goal.status === 'active') onPathsChange(goal.paths)
        }
        if (status && status !== goal.status) {
          if (status !== 'active' && status !== 'done') {
            throw new Error(`Invalid status="${status}". Expected "active" or "done"`)
          }
          const prev = goal.status
          goal.status = status
          goal.entries.push({ id: makeEntryId(), at, author: 'system', text: `Status changed: ${prev} -> ${status}` })
          if (status === 'done') {
            await pauseSchedulesOf(goal)
            // Cascade close child goals and pause their active schedules (reversible).
            for (const child of goals.values()) {
              if (child.parent_id === goal.goal_id) {
                if (child.status !== 'done') {
                  child.status = 'done'
                  child.entries.push({ id: makeEntryId(), at, author: 'system', text: `Closed with parent goal ${goal.goal_id}` })
                  child.updated_at = at
                }
                await pauseSchedulesOf(child)
              }
            }
          } else if (status === 'active') {
            await resumePausedSchedulesOf(goal)
            if (goal.paths.length) onPathsChange(goal.paths)
          }
        }
        goal.updated_at = at
        persist()
        return { goal_id: goal.goal_id, status: goal.status, current_state: goal.current_state }
      })
    },

    async log({ id, goal_id, entry, current_state } = {}) {
      return serialized(async () => {
        const goal = resolveGoal(id ?? goal_id, { field: 'id' })
        const cleanEntry = String(entry || '').trim()
        if (!cleanEntry) throw new Error('goal_log requires a non-empty entry')
        const at = iso()
        const entryId = makeEntryId()
        goal.entries.push({ id: entryId, at, author: 'worker', text: cleanEntry })
        if (typeof current_state === 'string' && current_state.trim()) {
          goal.current_state = current_state.trim()
        }
        goal.updated_at = at
        persist()
        return { goal_id: goal.goal_id, entry_id: entryId }
      })
    },

    list({ status = 'active' } = {}) {
      const items = [...goals.values()]
        .filter((g) => status === 'all' || g.status === status)
        .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
        .map(summarize)
      return { goals: items }
    },

    async get({ id, goal_id } = {}) {
      const goal = resolveGoal(id ?? goal_id, { field: 'id' })
      const children = [...goals.values()]
        .filter((c) => c.parent_id === goal.goal_id)
        .map(summarize)
      const schedules = (await service.scheduleList({ goal: goal.goal_id })).schedules
      const goalArtifacts = artifacts.filter((a) => a.goal_id === goal.goal_id)
      return {
        goal_id: goal.goal_id,
        ...(goal.parent_id ? { parent_id: goal.parent_id } : {}),
        slug: goal.slug,
        title: goal.title,
        description: goal.description,
        status: goal.status,
        current_state: goal.current_state,
        paths: goal.paths || [],
        schedules,
        ...(goalArtifacts.length ? { artifacts: goalArtifacts } : {}),
        ...(children.length ? { children } : {}),
        entries: goal.entries.map((e) => ({ ...e })),
      }
    },

    // --- Structured artifact delivery (goal-owned or standalone) ---

    async deliverArtifact({ path: rawPath, title, summary, goal: goalRef, goal_id } = {}) {
      return serialized(async () => {
        const cleanPath = String(rawPath || '').trim()
        if (!cleanPath) throw new Error('artifact_deliver requires a non-empty file path')
        const absPath = resolve(cleanPath)
        if (!existsSync(absPath)) throw new Error(`Artifact file does not exist: ${absPath}`)
        const st = statSync(absPath)
        if (!st.isFile()) throw new Error(`Artifact path must be a regular file: ${absPath}`)

        let ownerGoal = null
        const ref = goalRef ?? goal_id
        if (ref) ownerGoal = resolveGoal(ref, { field: 'goal' })

        const at = iso()
        const fileName = basename(absPath)
        const cleanTitle = String(title || '').trim() || fileName
        const cleanSummary = String(summary || '').trim()
        const record = {
          artifact_id: makeArtifactId(),
          path: absPath,
          name: fileName,
          title: cleanTitle,
          ...(cleanSummary ? { summary: cleanSummary } : {}),
          ...(ownerGoal ? { goal_id: ownerGoal.goal_id, goal_title: ownerGoal.title } : {}),
          size: st.size,
          created_at: at,
        }
        artifacts.unshift(record)
        if (artifacts.length > 200) artifacts.length = 200

        if (ownerGoal) {
          ownerGoal.entries.push({
            id: makeEntryId(),
            at,
            author: 'agent',
            text: `交付产物：${cleanTitle}${cleanSummary ? ` — ${cleanSummary}` : ''}`,
          })
          ownerGoal.updated_at = at
        }
        persist()
        try {
          onArtifactDelivered(record)
        } catch {
          // Best-effort delivery notification.
        }
        return record
      })
    },

    listArtifacts({ goal: goalRef, goal_id, limit = 30 } = {}) {
      let targetGoalId = null
      const ref = goalRef ?? goal_id
      if (ref) {
        const g = resolveGoal(ref, { field: 'goal' })
        targetGoalId = g.goal_id
      }
      const items = targetGoalId
        ? artifacts.filter((a) => a.goal_id === targetGoalId)
        : artifacts
      return { artifacts: items.slice(0, Math.max(1, Math.min(200, Number(limit) || 30))) }
    },

    readArtifactContent(rawPath) {
      const cleanPath = String(rawPath || '').trim()
      if (!cleanPath) throw new Error('Missing artifact path')
      const absPath = resolve(cleanPath)
      const record = artifacts.find((a) => resolve(a.path) === absPath)
      if (!record) throw new Error('Artifact is not registered')
      if (!existsSync(absPath)) throw new Error('Artifact file no longer exists on disk')
      const st = statSync(absPath)
      if (st.size > 512 * 1024) throw new Error('Artifact exceeds 512KB inline preview limit')
      const content = readFileSync(absPath, 'utf8')
      return {
        ok: true,
        artifact_id: record.artifact_id,
        path: record.path,
        name: record.name,
        title: record.title,
        summary: record.summary || '',
        goal_id: record.goal_id,
        goal_title: record.goal_title,
        size: st.size,
        created_at: record.created_at,
        content,
      }
    },

    /** Compact active top-level Goal lines for dynamic context injection (<= 15 lines). */
    activeSummaryLines(limit = 15) {
      return [...goals.values()]
        .filter((g) => g.status === 'active' && !g.parent_id)
        .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
        .slice(0, limit)
        .map((g) => `- [${g.slug} | ${g.goal_id}] ${g.title} — ${g.current_state} (schedules: ${g.schedule_ids?.length || 0})`)
    },

    // --- Goal-owned schedule_* wrappers aligned with official dsh-tool-schedule ---

    async scheduleCreate({ goal: goalRef, goal_id, title, rrule, prompt } = {}) {
      return serialized(async () => {
        if (!schedule?.create) throw new Error('dsh-schedule service is unavailable')
        const goal = resolveGoal(goalRef ?? goal_id, { field: 'goal' })
        if (goal.status !== 'active') throw new Error(`Goal "${goal.slug}" (${goal.goal_id}) is done; reopen it before attaching a schedule`)
        const sessionId = getTargetSessionId()
        const target = sessionId ? { kind: 'session', sessionId } : { kind: 'new_once' }
        const rruleText = String(rrule || '').trim()
        const created = await schedule.create({
          title: String(title || '').trim(),
          timing: { kind: 'rrule', rrule: rruleText },
          rrule: rruleText,
          prompt: String(prompt || '').trim(),
          target,
        })
        const sid = created.id
        if (!goal.schedule_ids.includes(sid)) goal.schedule_ids.push(sid)
        goal.updated_at = iso()
        persist()
        try { onScheduleCreated({ id: sid, title: String(title || '').trim(), rrule: rruleText, goal_id: goal.goal_id, goal_title: goal.title }) } catch {}
        return {
          id: sid,
          goal_id: goal.goal_id,
          active: created.active ?? true,
          next_run_at: created.nextRunAt ?? created.next_run_at ?? null,
          updatedAt: created.updatedAt ?? iso(),
        }
      })
    },

    async scheduleList({ goal: goalRef, goal_id, active } = {}) {
      if (!schedule) return { schedules: [] }
      const catalog = typeof schedule.catalog === 'function'
        ? await schedule.catalog()
        : typeof schedule.list === 'function'
          ? await schedule.list()
          : []
      const items = Array.isArray(catalog) ? catalog : (catalog?.items || catalog?.tasks || catalog?.schedules || [])
      const ref = goalRef ?? goal_id
      let targetIds = null
      if (ref) {
        try {
          targetIds = new Set(resolveGoal(ref, { field: 'goal' }).schedule_ids || [])
        } catch {
          targetIds = new Set()
        }
      }
      const out = []
      for (const item of items) {
        const sid = item.id
        const owner = findGoalByScheduleId(sid)
        if (!owner) continue
        if (targetIds && !targetIds.has(sid)) continue
        const isActive = item.active ?? item.status !== 'paused'
        if (typeof active === 'boolean' && isActive !== active) continue
        out.push({
          id: sid,
          goal_id: owner.goal_id,
          title: item.title,
          rrule: item.rrule,
          active: isActive,
          next_run_at: item.nextRunAt ?? item.next_run_at ?? null,
          ...(item.lastDelivery ? { last_delivery: item.lastDelivery } : {}),
          updatedAt: item.updatedAt,
        })
      }
      return { schedules: out }
    },

    async scheduleView({ id } = {}) {
      if (!schedule?.view) throw new Error('dsh-schedule service is unavailable')
      const { sid, owner } = resolveSchedule(id)
      const detail = await schedule.view({ id: sid })
      return {
        id: detail.id ?? sid,
        goal_id: owner.goal_id,
        title: detail.title,
        rrule: detail.rrule,
        prompt: detail.prompt,
        active: detail.active ?? (detail.status ? detail.status === 'active' : true),
        next_run_at: detail.nextRunAt ?? detail.next_run_at ?? null,
        deliveries: detail.deliveries ?? detail.deliveryHistory?.records ?? [],
        updatedAt: detail.updatedAt,
      }
    },

    async scheduleEdit({ id, action, title, prompt, rrule, active, expectedUpdatedAt } = {}) {
      return serialized(async () => {
        if (!schedule?.edit) throw new Error('dsh-schedule service is unavailable')
        const { sid, owner } = resolveSchedule(id)
        if (action !== 'update' && action !== 'delete') {
          throw new Error(`Invalid action="${action}". Expected "update" or "delete"`)
        }
        const patch = {
          ...(title !== undefined ? { title } : {}),
          ...(prompt !== undefined ? { prompt } : {}),
          ...(rrule !== undefined ? { timing: { kind: 'rrule', rrule }, rrule } : {}),
          ...(active !== undefined ? { active } : {}),
        }
        const req = action === 'delete'
          ? { id: sid, action: 'delete', ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}) }
          : {
              id: sid,
              action: 'update',
              patch,
              ...patch,
              ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}),
            }
        const res = await schedule.edit(req)
        if (action === 'delete') {
          owner.schedule_ids = owner.schedule_ids.filter((x) => x !== sid)
          if (Array.isArray(owner.paused_by_done_schedule_ids)) {
            owner.paused_by_done_schedule_ids = owner.paused_by_done_schedule_ids.filter((x) => x !== sid)
          }
          owner.updated_at = iso()
          persist()
          return { id: sid, action: 'delete', deleted: true }
        }
        if (typeof active === 'boolean' && Array.isArray(owner.paused_by_done_schedule_ids)) {
          owner.paused_by_done_schedule_ids = owner.paused_by_done_schedule_ids.filter((x) => x !== sid)
          persist()
        }
        return {
          id: sid,
          action: 'update',
          active: res?.active ?? active,
          updatedAt: res?.updatedAt ?? iso(),
        }
      })
    },

    /** Reconcile goal.schedule_ids against live dsh-schedule catalog on startup. */
    async reconcileSchedules() {
      return serialized(async () => {
        if (!schedule) return { cleaned: 0 }
        const catalog = typeof schedule.catalog === 'function' ? await schedule.catalog() : []
        const liveIds = new Set((Array.isArray(catalog) ? catalog : catalog?.tasks || []).map((t) => t.id))
        let cleaned = 0
        for (const g of goals.values()) {
          if (!Array.isArray(g.schedule_ids)) continue
          const before = g.schedule_ids.length
          g.schedule_ids = g.schedule_ids.filter((sid) => liveIds.has(sid))
          if (Array.isArray(g.paused_by_done_schedule_ids)) {
            g.paused_by_done_schedule_ids = g.paused_by_done_schedule_ids.filter((sid) => liveIds.has(sid) && g.schedule_ids.includes(sid))
          }
          cleaned += before - g.schedule_ids.length
        }
        if (cleaned > 0) persist()
        return { cleaned }
      })
    },

    /** Rebind all active goal-owned schedules to the rotated HEAD session. */
    async rebindSession(nextSessionId) {
      if (!schedule?.edit || !nextSessionId) return { rebound: 0 }
      // Read upstream schedule catalog so we only rebind truly active schedules
      // whose target does not already point at `nextSessionId` (avoids spurious
      // `[SCHEDULE CHANGE]` notices for ended or already-bound schedules).
      const liveById = new Map()
      try {
        const catalog = typeof schedule.catalog === 'function'
          ? await schedule.catalog()
          : typeof schedule.list === 'function'
            ? await schedule.list()
            : null
        const items = Array.isArray(catalog) ? catalog : (catalog?.items || catalog?.tasks || catalog?.schedules || [])
        for (const item of items) {
          const id = item?.id || item?.record?.id
          if (id) liveById.set(id, item)
        }
      } catch {
        // Best-effort catalog read.
      }
      let rebound = 0
      for (const g of goals.values()) {
        if (g.status !== 'active' || !Array.isArray(g.schedule_ids)) continue
        for (const sid of g.schedule_ids) {
          const live = liveById.get(sid)
          if (live) {
            const status = live.status || (live.active === false ? 'paused' : 'active')
            if (status === 'ended') continue
            if (live.target?.kind === 'session' && live.target?.sessionId === nextSessionId) continue
          }
          try {
            await schedule.edit({
              id: sid,
              action: 'update',
              patch: { target: { kind: 'session', sessionId: nextSessionId } },
            }, nextSessionId)
            rebound += 1
          } catch {
            // Skip schedules that cannot be updated (e.g. already expired).
          }
        }
      }
      return { rebound }
    },
  }

  return service
}

const DEFAULT_OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
}

export function goalToolSpecs(service, { role = 'hyperagent' } = {}) {
  const withOutput = (spec) => ({ ...spec, output: DEFAULT_OUTPUT })
  const goalGet = withOutput({
    name: 'goal_get',
    description: 'Read a Goal with timeline entries, linked local paths, child goals, and owned schedules. Accepts full id, unique prefix, or slug.',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Goal id, unique prefix, or slug.' } },
      required: ['id'],
      additionalProperties: false,
    },
    execute: (args) => service.get(args),
  })

  if (role === 'worker') {
    return [
      goalGet,
      withOutput({
        name: 'goal_log',
        description: 'Append a worker progress entry to a Goal. Accepts full id, unique prefix, or slug.',
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'Goal id, unique prefix, or slug.' },
            entry: { type: 'string' },
            current_state: { type: 'string' },
          },
          required: ['id', 'entry'],
          additionalProperties: false,
        },
        execute: (args) => service.log(args),
      }),
    ]
  }

  return [
    {
      name: 'goal_create',
      description: 'Create a persistent Goal (active/done, optional top-level parent, optional local paths).',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          description: { type: 'string' },
          parent: { type: 'string', description: 'Optional top-level parent Goal id, unique prefix, or slug.' },
          paths: { type: 'array', items: { type: 'string' } },
        },
        required: ['title', 'description'],
        additionalProperties: false,
      },
      execute: (args) => service.create(args),
    },
    {
      name: 'goal_update',
      description: 'Update a Goal: append timeline entry, refresh current_state, update paths, or switch status (done pauses owned schedules; reopening resumes them).',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Goal id, unique prefix, or slug.' },
          entry: { type: 'string' },
          current_state: { type: 'string' },
          paths: { type: 'array', items: { type: 'string' } },
          status: { type: 'string', enum: ['active', 'done'] },
        },
        required: ['id'],
        additionalProperties: false,
      },
      execute: (args) => service.update(args),
    },
    {
      name: 'goal_list',
      description: 'List persistent Goals (default status: "active").',
      parameters: {
        type: 'object',
        properties: { status: { type: 'string', enum: ['active', 'done', 'all'] } },
        additionalProperties: false,
      },
      execute: (args) => service.list(args),
    },
    goalGet,
    {
      name: 'schedule_create',
      description: 'Create a schedule owned by an active Goal.',
      parameters: {
        type: 'object',
        properties: {
          goal: { type: 'string', description: 'Owner Goal id, unique prefix, or slug.' },
          title: { type: 'string' },
          rrule: { type: 'string' },
          prompt: { type: 'string' },
        },
        required: ['goal', 'title', 'rrule', 'prompt'],
        additionalProperties: false,
      },
      execute: (args) => service.scheduleCreate(args),
    },
    {
      name: 'schedule_list',
      description: 'List Goal-owned schedules globally or filtered by goal.',
      parameters: {
        type: 'object',
        properties: {
          goal: { type: 'string', description: 'Optional owner Goal id, unique prefix, or slug.' },
          active: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      execute: (args) => service.scheduleList(args),
    },
    {
      name: 'schedule_view',
      description: 'Inspect a schedule full prompt, delivery history, and updatedAt before editing.',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string', description: 'Schedule id or unique prefix.' } },
        required: ['id'],
        additionalProperties: false,
      },
      execute: (args) => service.scheduleView(args),
    },
    {
      name: 'schedule_edit',
      description: 'Update, pause/resume (active=false/true), or delete (action="delete") a Goal-owned schedule.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Schedule id or unique prefix.' },
          action: { type: 'string', enum: ['update', 'delete'] },
          title: { type: 'string' },
          prompt: { type: 'string' },
          rrule: { type: 'string' },
          active: { type: 'boolean' },
          expectedUpdatedAt: { type: 'string' },
        },
        required: ['id', 'action'],
        additionalProperties: false,
      },
      execute: (args) => service.scheduleEdit(args),
    },
    {
      name: 'artifact_deliver',
      description: 'Deliver a finished local file (such as a Markdown report, daily brief, or spec) to the user as an inline card and archive it under its owner Goal. Prefer writing long outputs to a Markdown file first, then calling artifact_deliver and replying with 1-2 short sentences.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Absolute or workspace path to the existing local file.' },
          title: { type: 'string', description: 'Optional human-readable title shown on the artifact card.' },
          summary: { type: 'string', description: 'Optional one-sentence summary of the artifact.' },
          goal: { type: 'string', description: 'Optional owner Goal id, unique prefix, or slug.' },
        },
        required: ['path'],
        additionalProperties: false,
      },
      execute: (args) => service.deliverArtifact(args),
    },
  ].map(withOutput)
}

export function apply(ctx, config = {}) {
  let scheduleSvc = typeof ctx.get === 'function' ? ctx.get('schedule') : ctx.schedule
  let headSvc = typeof ctx.get === 'function' ? ctx.get('head') : ctx.head
  let sandboxPolicySvc = typeof ctx.get === 'function' ? ctx.get('sandboxPolicy') : ctx.sandboxPolicy
  let sessionsSvc = typeof ctx.get === 'function' ? ctx.get('sessions') : ctx.sessions
  let agentsSvc = typeof ctx.get === 'function' ? ctx.get('agents') : ctx.agents
  let controllerSvc = null
  const grantedBySession = new WeakMap()

  const resolveHeadSession = (sessionId = headSvc?.currentSessionId) => {
    if (!sessionId) return null
    return sessionsSvc?.get?.(sessionId) ?? agentsSvc?.get?.(sessionId)?.session ?? null
  }

  const grantPaths = (paths, sessionId) => {
    if (!sandboxPolicySvc?.registerWritableRoot) return
    const liveSession = resolveHeadSession(sessionId)
    if (!liveSession) return
    let granted = grantedBySession.get(liveSession)
    if (!granted) {
      granted = new Set()
      grantedBySession.set(liveSession, granted)
    }
    for (const p of Array.isArray(paths) ? paths : []) {
      const clean = String(p || '').trim()
      if (!clean) continue
      const abs = resolve(clean)
      if (granted.has(abs)) continue
      try {
        sandboxPolicySvc.registerWritableRoot(liveSession, abs)
        granted.add(abs)
      } catch {
        // Best-effort writable root grant.
      }
    }
  }
  const grantAllActiveGoalPaths = (sessionId) => {
    for (const g of service.list({ status: 'active' }).goals) grantPaths(g.paths, sessionId)
  }
  const scheduleProxy = {
    create: (...args) => scheduleSvc?.create(...args),
    catalog: (...args) => (scheduleSvc?.catalog ? scheduleSvc.catalog(...args) : scheduleSvc?.list ? scheduleSvc.list(...args) : []),
    list: (...args) => (scheduleSvc?.list ? scheduleSvc.list(...args) : []),
    view: (...args) => scheduleSvc?.view(...args),
    edit: (...args) => scheduleSvc?.edit(...args),
  }
  const service = createGoalService({
    ...config,
    schedule: scheduleProxy,
    getTargetSessionId: () => headSvc?.currentSessionId || null,
    onPathsChange: (paths) => grantPaths(paths),
    onArtifactDelivered: (record) => ctx.emit?.('artifact/delivered', record),
    onGoalCreated: (record) => ctx.emit?.('goal/created', record),
    onScheduleCreated: (record) => ctx.emit?.('schedule/created', record),
  })
  service.listGrantedPaths = () => {
    const liveSession = resolveHeadSession()
    const set = liveSession ? grantedBySession.get(liveSession) : null
    return set ? [...set] : []
  }
  if (typeof ctx.provide === 'function') ctx.provide('whaleGoals', service)
  else ctx.whaleGoals = service

  if (typeof ctx.inject === 'function') {
    ctx.inject(['schedule'], (scoped) => {
      scheduleSvc = scoped.schedule
      void service.reconcileSchedules().catch(() => {})
      return () => { scheduleSvc = null }
    })
    ctx.inject(['head'], (scoped) => {
      headSvc = scoped.head
      grantAllActiveGoalPaths()
      return () => { headSvc = null }
    })
    ctx.inject(['sessions'], (scoped) => {
      sessionsSvc = scoped.sessions
      grantAllActiveGoalPaths()
      return () => { sessionsSvc = null }
    })
    ctx.inject(['agents'], (scoped) => {
      agentsSvc = scoped.agents
      grantAllActiveGoalPaths()
      return () => { agentsSvc = null }
    })
    ctx.inject(['sandboxPolicy'], (scoped) => {
      sandboxPolicySvc = scoped.sandboxPolicy
      grantAllActiveGoalPaths()
      return () => { sandboxPolicySvc = null }
    })
    ctx.inject(['sessionController'], (scoped) => {
      controllerSvc = scoped.sessionController
      return () => { controllerSvc = null }
    })
    ctx.inject(['librarySources'], (scoped) => scoped.librarySources.register(createArtifactSource(
      () => service.listArtifacts({ limit: 200 }).artifacts,
      async (artifactId) => findDelivery(await readHeadChain(headSvc, controllerSvc), artifactId),
    )))
  }
  ctx.on?.('head/rotated', async ({ nextSessionId } = {}) => {
    if (nextSessionId) {
      await service.rebindSession(nextSessionId)
      grantAllActiveGoalPaths(nextSessionId)
    }
  })
  return service
}
