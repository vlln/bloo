import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { agentDetail, collectAgents } from './agents.mjs'
import { handleModelAuthHttp } from './model-auth.mjs'


const BUILTIN_SKILLS_DIR = fileURLToPath(new URL('../skills', import.meta.url))

export function listInstalledSkills(extraDir) {
  const seen = new Map()
  for (const base of [BUILTIN_SKILLS_DIR, extraDir].filter(Boolean)) {
    if (!existsSync(base)) continue
    let entries = []
    try { entries = readdirSync(base, { withFileTypes: true }) } catch { continue }
    for (const ent of entries) {
      let skillFile = null
      let fallbackId = ent.name
      if (ent.isDirectory() || ent.isSymbolicLink()) {
        const nested = join(base, ent.name, 'SKILL.md')
        if (existsSync(nested)) skillFile = nested
      } else if (ent.isFile() && ent.name.endsWith('.md')) {
        skillFile = join(base, ent.name)
        fallbackId = ent.name.slice(0, -3)
      }
      if (!skillFile) continue
      try {
        const raw = readFileSync(skillFile, 'utf8')
        const fm = raw.match(/^---\n([\s\S]*?)\n---/)?.[1] || ''
        const name = fm.match(/^name:\s*(.+)$/m)?.[1]?.trim()?.replace(/^["']|["']$/g, '') || fallbackId
        const description = fm.match(/^description:\s*(.+)$/m)?.[1]?.trim()?.replace(/^["']|["']$/g, '') || ''
        seen.set(name, { id: fallbackId, name, description, path: skillFile })
      } catch {
        // Skip unreadable skill file.
      }
    }
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** Loaded skills: the live dsh catalog when available, else a scan of bundled + WHALE_HOME skill folders. */
async function resolveSkills({ listLiveSkills, personaDir }) {
  if (typeof listLiveSkills === 'function') {
    try {
      const live = await listLiveSkills()
      if (Array.isArray(live) && live.length > 0) return live
    } catch {
      // Fall back to filesystem scan below.
    }
  }
  return listInstalledSkills(personaDir ? join(dirname(personaDir), 'skills') : null)
}

export async function handleWorkHttp(req, res, url, { tasks, workers, localWorkers, extensions, memory, matters, routines, personaDir, listLiveSkills, readHeadContext, headState, doing, usages, readBody, modelAuth }) {
  const reading = req.method === 'GET' && url.pathname === '/whale/work'
  const settings = url.pathname === '/whale/work/settings' && req.method === 'GET'
  const acting = req.method === 'POST' && url.pathname === '/whale/work/actions'
  const receiving = req.method === 'POST' && url.pathname === '/whale/work/receipts'
  const evidence = req.method === 'GET' && url.pathname === '/whale/work/evidence'
  const artifactsPath = req.method === 'GET' && url.pathname === '/whale/artifacts'
  const artifactReadPath = req.method === 'GET' && url.pathname === '/whale/artifacts/read'
  const modelAuthPath = url.pathname === '/whale/model-auth' && ['GET', 'POST'].includes(req.method)
  const schedulesPath = req.method === 'GET' && url.pathname === '/whale/schedules'
  const workersListPath = req.method === 'GET' && url.pathname === '/whale/workers'
  const workerCancelPath = req.method === 'POST' && url.pathname === '/whale/workers/cancel'
  const routineTogglePath = req.method === 'POST' && url.pathname === '/whale/routines/toggle'
  const headContextPath = req.method === 'GET' && url.pathname === '/whale/head/context'
  const agentsPath = req.method === 'GET' && url.pathname === '/whale/agents'
  const agentDetailPath = req.method === 'GET' && url.pathname === '/whale/agents/detail'
  const skillReadPath = req.method === 'GET' && url.pathname === '/whale/skills/read'
  const systemSummaryPath = req.method === 'GET' && url.pathname === '/whale/system-summary'
  const files = url.pathname === '/whale/work/files' && ['GET', 'POST'].includes(req.method)
  if (!reading && !settings && !acting && !receiving && !evidence && !artifactsPath && !artifactReadPath && !modelAuthPath && !schedulesPath && !workersListPath && !workerCancelPath && !routineTogglePath && !headContextPath && !agentsPath && !agentDetailPath && !skillReadPath && !systemSummaryPath && !files) return false

  const reply = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
    return true
  }
  if (files && !memory?.files) return reply(503, { ok: false, error: 'Memory service unavailable' })
  if (!artifactsPath && !artifactReadPath && !modelAuthPath && !schedulesPath && !workersListPath && !workerCancelPath && !routineTogglePath && !headContextPath && !agentsPath && !agentDetailPath && !skillReadPath && !systemSummaryPath && !files && !settings && !tasks) return reply(503, { ok: false, error: 'Task service unavailable' })
  try {
    if (modelAuthPath) {
      return await handleModelAuthHttp(req, res, { modelAuth, readBody, reply })
    }
    if (schedulesPath) {
      if (!matters?.listSchedules) return reply(503, { ok: false, error: 'Matter service unavailable' })
      return reply(200, { ok: true, schedules: await matters.listSchedules() })
    }
    if (skillReadPath) {
      const name = String(url.searchParams.get('name') || '').trim()
      if (!name) return reply(400, { ok: false, error: 'Missing skill name' })
      const skills = await resolveSkills({ listLiveSkills, personaDir })
      const skill = skills.find((s) => s.name === name)
      if (!skill) return reply(404, { ok: false, error: `Skill "${name}" is not loaded. Loaded: ${skills.map((s) => s.name).join(', ') || '(none)'}` })
      if (!skill.path) return reply(404, { ok: false, error: `Skill "${name}" has no instruction file (virtual skill)` })
      if (!existsSync(skill.path)) return reply(404, { ok: false, error: `Skill file no longer exists: ${skill.path}` })
      if (statSync(skill.path).size > 512 * 1024) return reply(413, { ok: false, error: 'Skill file exceeds 512KB inline preview limit' })
      const raw = readFileSync(skill.path, 'utf8')
      return reply(200, {
        ok: true,
        name: skill.name,
        description: skill.description || '',
        path: skill.path,
        content: raw.replace(/^---\n[\s\S]*?\n---\n?/, '').trimStart(),
      })
    }
    if (agentsPath || agentDetailPath || workersListPath || workerCancelPath || systemSummaryPath) {
      try {
        await localWorkers?.ensureHydrated?.()
      } catch (error) {
        return reply(503, { ok: false, error: `Worker recovery failed: ${error.message}` })
      }
    }
    if (agentsPath) {
      const workerPresets = typeof localWorkers?.types === 'function'
        ? await localWorkers.types().catch(() => localWorkers?.knownTypes?.() ?? [])
        : (localWorkers?.knownTypes?.() ?? [])
      return reply(200, { ok: true, agents: collectAgents({ routines, localWorkers, headState }), workerPresets })
    }
    if (agentDetailPath) {
      const id = String(url.searchParams.get('id') || '').trim()
      if (!id) return reply(400, { ok: false, error: 'Missing agent id' })
      try {
        const detail = await agentDetail(id, { routines, matters, localWorkers, headState })
        return detail ? reply(200, { ok: true, ...detail }) : reply(404, { ok: false, error: `No agent "${id}"` })
      } catch (err) {
        return reply(502, { ok: false, error: `Agent detail read failed: ${err instanceof Error ? err.message : String(err)}` })
      }
    }
    if (workersListPath) {
      const limit = Math.max(1, Math.min(50, Number(url.searchParams.get('limit') || 20)))
      const items = localWorkers?.list
        ? localWorkers.list({ limit }).map((w) => ({
            worker_id: w.worker_id || w.id,
            status: w.status || (w.running ? 'running' : 'done'),
            running: Boolean(w.running || w.status === 'running'),
            driver: w.driver || 'local',
            owner: w.owner || { kind: 'chat', ref: 'desktop' },
            created_at: w.created_at || w.started_at || null,
            completed_at: w.completed_at || null,
            prompt_preview: w.prompt_preview || w.task || w.summary || '',
            result_preview: w.result_preview || null,
          }))
        : []
      return reply(200, { ok: true, workers: items })
    }
    if (headContextPath) {
      if (typeof readHeadContext !== 'function') return reply(503, { ok: false, error: 'HEAD context unavailable' })
      try {
        return reply(200, { ok: true, ...(await readHeadContext()) })
      } catch (err) {
        return reply(502, { ok: false, error: `HEAD context read failed: ${err instanceof Error ? err.message : String(err)}` })
      }
    }
    if (routineTogglePath) {
      if (!routines?.setEnabled) return reply(503, { ok: false, error: 'Routine service unavailable' })
      const input = await readBody(req, 4 * 1024)
      const key = String(input?.key || '').trim()
      if (!key || typeof input?.enabled !== 'boolean') return reply(400, { ok: false, error: 'Missing routine key or boolean enabled flag' })
      try {
        return reply(200, { ok: true, ...routines.setEnabled(key, input.enabled) })
      } catch (err) {
        return reply(404, { ok: false, error: err instanceof Error ? err.message : String(err) })
      }
    }
    if (workerCancelPath) {
      if (!localWorkers?.stop) return reply(503, { ok: false, error: 'Worker runtime unavailable' })
      const input = await readBody(req, 16 * 1024)
      const workerId = String(input?.worker_id || input?.id || '').trim()
      if (!workerId) return reply(400, { ok: false, error: 'Missing worker_id' })
      try {
        const result = await localWorkers.stop({ id: workerId })
        return reply(200, { ok: true, ...result })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        return reply(/not found/i.test(msg) ? 404 : 400, { ok: false, error: msg })
      }
    }
    if (systemSummaryPath) {
      let routineList = []
      if (routines?.list) {
        const recent = routines.ledger ? routines.ledger(50) : []
        const latestByKey = new Map()
        for (const entry of recent) {
          if (entry?.key && entry.status !== 'disabled' && !latestByKey.has(entry.key)) latestByKey.set(entry.key, entry)
        }
        routineList = routines.list().map((item) => {
          const last = latestByKey.get(item.key)
          return {
            name: item.key,
            enabled: item.enabled !== false,
            running: Boolean(item.running),
            queued: Boolean(item.queued),
            lastStatus: last?.status || 'idle',
            lastRunAt: last?.finishedAt || last?.startedAt || null,
          }
        })
      } else if (routines?.snapshot) {
        const snap = routines.snapshot()
        routineList = Array.isArray(snap?.routines) ? snap.routines : Array.isArray(snap) ? snap : []
      }
      const workerList = localWorkers?.list
        ? localWorkers.list({ limit: 20 }).map((w) => ({
            id: w.worker_id || w.id,
            name: w.label || w.name || w.worker_id || w.id,
            driver: w.driver || 'local',
            status: w.status || (w.running ? 'running' : 'idle'),
            currentTask: w.prompt_preview || w.task || w.summary || w.currentTask || '',
            startedAt: w.created_at || w.started_at || w.startedAt || null,
          }))
        : []
      const skills = await resolveSkills({ listLiveSkills, personaDir })
      return reply(200, { ok: true, routines: routineList, workers: workerList, skills })
    }
    if (artifactsPath) {
      if (!matters?.listArtifacts) return reply(503, { ok: false, error: 'Artifacts service unavailable' })
      const limit = Number(url.searchParams.get('limit') || 30)
      return reply(200, { ok: true, ...matters.listArtifacts({ limit }) })
    }
    if (artifactReadPath) {
      if (!matters?.readRefContent) return reply(503, { ok: false, error: 'Artifacts service unavailable' })
      const targetPath = url.searchParams.get('path') || ''
      try {
        return reply(200, matters.readRefContent(targetPath))
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const status = /not attached|not registered/i.test(msg) ? 403 : /no longer exists/i.test(msg) ? 404 : 400
        return reply(status, { ok: false, error: msg })
      }
    }
    if (settings && req.method === 'GET') {
      const drivers = workers?.listDrivers().map(({ kind }) => kind) ?? []
      const [registered, paired] = await Promise.all([
        extensions?.list(),
        drivers.includes('dsh') ? workers.listTargets('dsh') : [],
      ])
      return reply(200, {
        ok: true,
        workerLimits: workers && { maxConcurrent: workers.maxConcurrent, dispatchTimeoutMs: workers.dispatchTimeoutMs },
        drivers,
        pairedHosts: paired.map(({ label }) => label),
        extensions: registered?.map(({ id, name, kind, transport, description, schedule, eventType, status, riskLevel, expiresAt, scope, source }) => ({
          id, name, kind, transport, description, schedule, eventType, status, riskLevel, expiresAt, scope, source,
        })),
      })
    }
    if (files) {
      if (req.method === 'GET') return reply(200, { ok: true, files: await memory.files.list(), changes: await memory.files.changes?.() ?? [] })
      // His own edit: memory lines go back into the ledger as his word, persona files are written as he left them.
      const input = await readBody(req, 512 * 1024)
      // His one-click undo of a persona change of hers: the text it replaced is back in effect.
      if (Number.isInteger(input?.undo)) {
        if (!memory.files.undo) return reply(503, { ok: false, error: 'Memory service unavailable' })
        return reply(200, { ok: true, ...await memory.files.undo(input.undo) })
      }
      if (typeof input?.id !== 'string' || typeof input.content !== 'string' || typeof input.revision !== 'string') {
        return reply(400, { ok: false, error: 'Invalid file edit' })
      }
      return reply(200, { ok: true, file: await memory.files.write(input, { kind: 'user', ref: 'web:files' }) })
    }
    if (evidence) {
      const taskId = url.searchParams.get('taskId')
      const cardId = url.searchParams.get('cardId')
      const index = url.searchParams.get('index')
      if (!taskId || !cardId || !/^\d{1,4}$/.test(index ?? '')) {
        return reply(400, { ok: false, error: 'Invalid delivery evidence reference' })
      }
      const bytes = await tasks.readWorkEvidence(taskId, cardId, Number(index))
      if (!bytes) return reply(404, { ok: false, error: 'Delivery evidence unavailable' })
      return reply(200, { ok: true, content: bytes.toString('base64') })
    }
    if (reading) {
      const after = Number(url.searchParams.get('after') ?? 0)
      if (!Number.isSafeInteger(after) || after < 0) return reply(400, { ok: false, error: 'Invalid work cursor' })
      const works = await workers?.store?.list().catch(() => [])
      const page = await tasks.readWork(after, works)
      for (const task of page.tasks) {
        task.runs = (works ?? []).filter((work) => work.taskId === task.id).map((work) => ({
          runId: work.id,
        }))
      }
      // The same poll carries what she is doing right now, so the page needs no second request for it.
      const now = doing?.snapshot({ tasks: page.tasks, works: works ?? [] })
      // The wake text carries the usage's id; the page shows the name he knows it by in the usage list.
      const usageName = now?.usage && (await usages?.list().catch(() => []))?.find(({ id }) => id === now.usage)?.name
      return reply(200, { ok: true, ...page, ...(now ? { now: { ...now, ...(usageName ? { usageName } : {}) } } : {}) })
    }
    const input = await readBody(req, 64 * 1024).catch((error) => {
      if (error.statusCode) throw error
      throw Object.assign(new Error('Invalid action body'), { statusCode: 400 })
    })
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return reply(400, { ok: false, error: 'Invalid action body' })
    }
    if (receiving) return reply(200, { ok: true, fulfilled: await tasks.receiveDeliveries(input.receipts) })
    return reply(200, { ok: true, decision: await tasks.actOnWorkCard(input) })
  } catch (error) {
    const status = error.statusCode || 500
    return reply(status, { ok: false, error: status >= 500 ? (files ? 'Memory service unavailable' : 'Task service unavailable') : error.message })
  }
}
