import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { confirmationSettings, decideConfirmation, decidedConfirmations, pendingConfirmations, setConfirmationSetting } from '../protocol/confirmation.mjs'
import { isConfirmationRule, prepareMemoryChange } from '../protocol/memory.mjs'
import { activityId, activityPage } from '../protocol/activity.mjs'
import { readActivityImage } from './work-artifact.mjs'


const BUILTIN_SKILLS_DIR = fileURLToPath(new URL('../skills', import.meta.url))
const BUILTIN_PERSONAS_DIR = fileURLToPath(new URL('../personas', import.meta.url))

function listInstalledSkills(extraDir) {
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

/** Loaded skills: the live dsh catalog when available, else a scan of bundled + DSH_HOME skill folders. */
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

/** Schedules owned by active goals, soonest first. */
async function collectSchedules(goals) {
  const items = []
  for (const g of goals.list({ status: 'active' }).goals || []) {
    try {
      const detail = await goals.get({ goal_id: g.goal_id })
      for (const sch of detail?.schedules || []) items.push({ ...sch, goal_id: g.goal_id, goal_title: g.title || g.slug })
    } catch {
      // Skip unavailable goal detail.
    }
  }
  return items.sort((a, b) => String(a.nextRunAt || a.next_run_at || '9999').localeCompare(String(b.nextRunAt || b.next_run_at || '9999')))
}

/**
 * The single background-activity list (docs/3-architecture/hyperagent-runtime.md §2.2): routines, goal
 * schedules and workers in one shape, so Settings and /activity never assemble their own partial views.
 */
export async function collectActivities({ routines, goals, localWorkers }) {
  const out = []
  if (routines?.list) {
    const lastRun = new Map()
    for (const entry of routines.ledger ? routines.ledger(100) : []) {
      if (entry?.key && entry.status !== 'disabled' && !lastRun.has(entry.key)) lastRun.set(entry.key, entry)
    }
    for (const r of routines.list()) {
      const last = lastRun.get(r.key)
      out.push({
        id: `routine:${r.key}`, kind: 'routine', key: r.key, owner: { kind: 'system' },
        title: r.title || r.key, description: r.description || '',
        enabled: r.enabled !== false, toggle: 'routine',
        status: r.running ? 'running' : (last?.status || 'idle'),
        lastRunAt: last?.finishedAt || last?.startedAt || null, nextRunAt: null,
      })
    }
  }
  if (goals?.list && goals?.get) {
    for (const s of await collectSchedules(goals)) {
      out.push({
        id: `schedule:${s.id}`, kind: 'schedule', key: s.id, owner: { kind: 'goal', id: s.goal_id, title: s.goal_title },
        title: s.title || s.name || s.id, description: s.rrule || s.cron || s.expr || '',
        enabled: (s.active ?? s.enabled ?? true) !== false, toggle: 'schedule',
        status: 'idle', lastRunAt: null, nextRunAt: s.nextRunAt || s.next_run_at || null,
      })
    }
  }
  if (localWorkers?.list) {
    for (const w of localWorkers.list({ limit: 20 })) {
      const running = Boolean(w.running || w.status === 'running')
      out.push({
        id: `worker:${w.worker_id || w.id}`, kind: 'worker', key: w.worker_id || w.id, owner: { kind: 'head' },
        title: w.label || w.prompt_preview || w.task || w.worker_id || w.id, description: w.result_preview || '',
        enabled: true, toggle: running ? 'stop' : null,
        status: running ? 'running' : (w.status || 'done'),
        lastRunAt: w.completed_at || w.created_at || null, nextRunAt: null,
      })
    }
  }
  return out
}

export async function handleWorkHttp(req, res, url, { tasks, workers, localWorkers, extensions, memory, memoryCqrs, goals, routines, personaDir, listLiveSkills, readHeadContext, doing, usages, readBody, modelAuth }) {
  const reading = req.method === 'GET' && url.pathname === '/whale/work'
  const settings = url.pathname === '/whale/work/settings' && ['GET', 'POST'].includes(req.method)
  const confirmations = url.pathname === '/whale/work/confirmations' && ['GET', 'POST'].includes(req.method)
  const acting = req.method === 'POST' && url.pathname === '/whale/work/actions'
  const receiving = req.method === 'POST' && url.pathname === '/whale/work/receipts'
  const evidence = req.method === 'GET' && url.pathname === '/whale/work/evidence'
  const activity = req.method === 'GET' && ['/whale/work/activity', '/whale/work/activity/artifact'].includes(url.pathname)
  const memoryPath = url.pathname === '/whale/work/memory'
  const memoryCqrsPath = req.method === 'GET' && url.pathname === '/whale/memory/cqrs'
  const memoryCqrsFilePath = url.pathname === '/whale/memory/cqrs/file' && ['GET', 'POST'].includes(req.method)
  const personaPath = url.pathname === '/whale/persona' && ['GET', 'POST'].includes(req.method)
  const goalsPath = req.method === 'GET' && url.pathname === '/whale/goals'
  const goalDetailPath = req.method === 'GET' && url.pathname === '/whale/goals/detail'
  const goalStatusPath = req.method === 'POST' && url.pathname === '/whale/goals/status'
  const artifactsPath = req.method === 'GET' && url.pathname === '/whale/artifacts'
  const artifactReadPath = req.method === 'GET' && url.pathname === '/whale/artifacts/read'
  const modelAuthPath = url.pathname === '/whale/model-auth' && ['GET', 'POST'].includes(req.method)
  const schedulesPath = req.method === 'GET' && url.pathname === '/whale/schedules'
  const scheduleActionPath = req.method === 'POST' && url.pathname === '/whale/schedules/action'
  const workersListPath = req.method === 'GET' && url.pathname === '/whale/workers'
  const workerCancelPath = req.method === 'POST' && url.pathname === '/whale/workers/cancel'
  const routineTogglePath = req.method === 'POST' && url.pathname === '/whale/routines/toggle'
  const headContextPath = req.method === 'GET' && url.pathname === '/whale/head/context'
  const activitiesPath = req.method === 'GET' && url.pathname === '/whale/activities'
  const skillReadPath = req.method === 'GET' && url.pathname === '/whale/skills/read'
  const systemSummaryPath = req.method === 'GET' && url.pathname === '/whale/system-summary'
  const files = url.pathname === '/whale/work/files' && ['GET', 'POST'].includes(req.method)
  if (!reading && !settings && !confirmations && !acting && !receiving && !evidence && !activity && !memoryPath && !memoryCqrsPath && !memoryCqrsFilePath && !personaPath && !goalsPath && !goalDetailPath && !goalStatusPath && !artifactsPath && !artifactReadPath && !modelAuthPath && !schedulesPath && !scheduleActionPath && !workersListPath && !workerCancelPath && !routineTogglePath && !headContextPath && !activitiesPath && !skillReadPath && !systemSummaryPath && !files) return false

  const reply = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
    return true
  }
  if (memoryPath && !memory?.facts) return reply(503, { ok: false, error: 'Memory service unavailable' })
  if (files && !memory?.files) return reply(503, { ok: false, error: 'Memory service unavailable' })
  if ((confirmations || (settings && req.method === 'POST')) && !memory?.facts) return reply(503, { ok: false, error: 'Confirmation service unavailable' })
  if (!memoryPath && !memoryCqrsPath && !memoryCqrsFilePath && !personaPath && !goalsPath && !goalDetailPath && !goalStatusPath && !artifactsPath && !artifactReadPath && !modelAuthPath && !schedulesPath && !scheduleActionPath && !workersListPath && !workerCancelPath && !routineTogglePath && !headContextPath && !activitiesPath && !skillReadPath && !systemSummaryPath && !files && !settings && !confirmations && !tasks) return reply(503, { ok: false, error: 'Task service unavailable' })
  try {
    if (personaPath) {
      if (!personaDir) return reply(503, { ok: false, error: 'Persona directory unavailable' })
      const readPersonaFile = (name) => {
        const overridePath = join(personaDir, name)
        if (existsSync(overridePath)) {
          const raw = readFileSync(overridePath, 'utf8')
          if (raw.trim()) return raw
        }
        const builtinPath = join(BUILTIN_PERSONAS_DIR, name)
        return existsSync(builtinPath) ? readFileSync(builtinPath, 'utf8') : ''
      }
      if (req.method === 'GET') {
        const identity = readPersonaFile('IDENTITY.md')
        const world = readPersonaFile('WORLD.md')
        const values = readPersonaFile('VALUES.md')
        const soul = readPersonaFile('SOUL.md')
        const summary = identity
          .replace(/^---\n[\s\S]*?\n---\n?/, '')
          .split('\n')
          .map((l) => l.trim())
          .find((l) => l && !l.startsWith('#') && !l.startsWith('>') && !/^[-*_]{3,}$/.test(l))
          ?.replace(/^[-*]\s+/, '') || ''
        return reply(200, { ok: true, identity, world, values, soul, summary })
      }
      const input = await readBody(req, 256 * 1024)
      const file = String(input?.file || '').trim()
      if (!['IDENTITY.md', 'WORLD.md', 'VALUES.md', 'SOUL.md'].includes(file) || typeof input?.content !== 'string') {
        return reply(400, { ok: false, error: 'Invalid persona file write' })
      }
      mkdirSync(personaDir, { recursive: true })
      const abs = join(personaDir, file)
      const tmp = `${abs}.tmp.${process.pid}.${Date.now()}`
      writeFileSync(tmp, input.content, 'utf8')
      renameSync(tmp, abs)
      return reply(200, { ok: true, file, content: input.content })
    }
    if (modelAuthPath) {
      const dsAccount = modelAuth?.deepseekAccount
      const creds = modelAuth?.credentials
      const defaultModel = modelAuth?.agentDefaultModel
      const llm = modelAuth?.llm
      const configEditor = modelAuth?.configEditor
      const clientMeta = { version: '0.1.0', locale: 'zh-CN', timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60 }
      const findConfigEntry = (matchFn) => {
        if (!configEditor?.configuration) return null
        try {
          return configEditor.configuration().find(matchFn) || null
        } catch {
          return null
        }
      }
      const findDeepSeekApiEntry = () => findConfigEntry((c) => {
        const id = String(c?.entry?.id || '')
        const pkg = String(c?.entry?.options?.name || c?.entry?.name || '')
        return id === 'llm-deepseek-api-key' || pkg.includes('dsh-llm-deepseek-api-key')
      })
      const findPiAiEntry = () => findConfigEntry((c) => {
        const id = String(c?.entry?.id || '')
        const pkg = String(c?.entry?.options?.name || c?.entry?.name || '')
        return id === 'llm-pi-ai' || pkg.includes('dsh-llm-pi-ai')
      })
      const fetchRemoteModels = async ({ baseUrl, apiKey, protocol }) => {
        const root = String(baseUrl || '').trim()
          || (protocol === 'anthropic-messages' ? 'https://api.deepseek.com/anthropic' : 'https://api.deepseek.com/v1')
        const cleanRoot = root.replace(/\/+$/, '')
        const candidates = cleanRoot.endsWith('/v1')
          ? [`${cleanRoot}/models`]
          : [`${cleanRoot}/models`, `${new URL(cleanRoot).origin}/models`, `${new URL(cleanRoot).origin}/v1/models`]
        const headers = { accept: 'application/json' }
        if (apiKey) {
          if (protocol === 'anthropic-messages') headers['x-api-key'] = apiKey
          headers.authorization = `Bearer ${apiKey}`
        }
        let lastErr = '拉取远端模型失败'
        for (const endpoint of [...new Set(candidates)]) {
          try {
            const resp = await fetch(endpoint, { headers, signal: AbortSignal.timeout(8000) })
            if (!resp.ok) {
              lastErr = `HTTP ${resp.status}`
              continue
            }
            const json = await resp.json()
            const rawList = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : Array.isArray(json) ? json : []
            const models = rawList
              .map((m) => {
                const id = typeof m === 'string' ? m : String(m?.id || m?.name || '').trim()
                if (!id) return null
                return { id, label: (typeof m === 'object' && m?.display_name) ? String(m.display_name) : id }
              })
              .filter(Boolean)
            if (models.length > 0) return { ok: true, models }
          } catch (err) {
            lastErr = err instanceof Error ? err.message : String(err)
          }
        }
        return { ok: false, error: lastErr, models: [] }
      }
      const readModelAuthSnapshot = async () => {
        let account = { available: Boolean(dsAccount), status: 'signed-out', attempt: null }
        if (dsAccount?.getState) {
          try {
            const st = await dsAccount.getState()
            account = {
              available: true,
              status: st?.status || 'signed-out',
              attempt: st?.attempt ? {
                id: st.attempt.id,
                phase: st.attempt.phase,
                authorizeUrl: st.attempt.authorizeUrl,
                errorCode: st.attempt.errorCode,
              } : null,
            }
          } catch {
            // Keep default signed-out state if query fails.
          }
        }
        const piAiEntry = findPiAiEntry()
        const customProv = piAiEntry?.override?.providers?.['whale-custom'] ?? piAiEntry?.inherited?.providers?.['whale-custom'] ?? null
        let officialKey = { configured: false, preview: '', source: '' }
        let customKey = { configured: false, preview: '', source: '' }
        if (creds?.describe) {
          try {
            const info = await creds.describe('DEEPSEEK_API_KEY')
            officialKey = { configured: Boolean(info?.configured), preview: info?.masked || info?.preview || '', source: info?.source || '' }
          } catch {}
          try {
            const info = await creds.describe('WHALE_CUSTOM_API_KEY')
            customKey = { configured: Boolean(info?.configured), preview: info?.masked || info?.preview || '', source: info?.source || '' }
          } catch {}
        }
        let selection = { provider: account.status === 'credential-stored' ? 'deepseek-account' : 'deepseek-official', model: '' }
        if (defaultModel?.currentSelection) {
          try {
            const cur = defaultModel.currentSelection()
            if (cur?.provider || cur?.model) {
              selection = { provider: cur.provider || selection.provider, model: cur.model || '' }
            }
          } catch {}
        }
        const usingCustom = selection.provider === 'whale-custom' || (customKey.configured && !officialKey.configured && customProv)
        const apiEntry = findDeepSeekApiEntry()
        const officialBase = String(apiEntry?.override?.baseURL ?? apiEntry?.inherited?.baseURL ?? '').trim()
        const apiKey = usingCustom
          ? {
              configured: customKey.configured,
              preview: customKey.preview,
              source: customKey.source,
              baseUrl: String(customProv?.baseURL || ''),
              protocol: String(customProv?.api || 'openai-completions'),
            }
          : {
              configured: officialKey.configured,
              preview: officialKey.preview,
              source: officialKey.source,
              baseUrl: officialBase,
              protocol: 'anthropic-messages',
            }
        const activeProvider = account.status === 'credential-stored' && (selection.provider === 'deepseek-account' || !apiKey.configured)
          ? 'deepseek-account'
          : usingCustom
            ? 'whale-custom'
            : 'deepseek-official'
        let models = []
        const canListRemote = (activeProvider === 'deepseek-account' && account.status === 'credential-stored')
          || (activeProvider === 'deepseek-official' && officialKey.configured)
          || (activeProvider === 'whale-custom' && customKey.configured)
        if (canListRemote && llm?.listModels) {
          try {
            const listed = await llm.listModels(activeProvider)
            if (Array.isArray(listed) && listed.length > 0) {
              models = listed.map((m) => ({ id: m.id, label: m.name || m.id, provider: activeProvider }))
            }
          } catch {
            // Remote listing unavailable right now; keep empty instead of inventing fake models.
          }
        }
        const ready = account.status === 'credential-stored' || officialKey.configured || customKey.configured
        return { ok: true, ready, account, apiKey, selection, models }
      }
      if (req.method === 'GET') {
        return reply(200, await readModelAuthSnapshot())
      }
      const input = await readBody(req, 64 * 1024)
      const action = String(input?.action || '').trim()
      if (action === 'sign_in') {
        if (!dsAccount?.startSignIn) return reply(503, { ok: false, error: '当前环境未启用 DeepSeek 账号登录' })
        const origin = typeof modelAuth?.callbackOrigin === 'function' ? modelAuth.callbackOrigin() : 'http://127.0.0.1:54380'
        await dsAccount.startSignIn(clientMeta, origin, 'desktop')
        let snap = await readModelAuthSnapshot()
        for (let i = 0; i < 20 && snap.account.attempt?.phase === 'initializing' && !snap.account.attempt?.authorizeUrl; i += 1) {
          await new Promise((r) => setTimeout(r, 150))
          snap = await readModelAuthSnapshot()
        }
        return reply(200, snap)
      }
      if (action === 'cancel_sign_in') {
        if (dsAccount?.cancelSignIn && input?.attemptId) {
          await dsAccount.cancelSignIn(input.attemptId).catch(() => {})
        }
        return reply(200, await readModelAuthSnapshot())
      }
      if (action === 'sign_out') {
        if (dsAccount?.signOut) await dsAccount.signOut(clientMeta)
        return reply(200, await readModelAuthSnapshot())
      }
      if (action === 'fetch_models') {
        const protocol = String(input?.protocol || 'anthropic-messages').trim()
        const baseUrl = String(input?.baseUrl || '').trim()
        let key = String(input?.apiKey || '').trim()
        if (!key && creds?.resolve) {
          const refName = protocol === 'anthropic-messages' ? 'DEEPSEEK_API_KEY' : 'WHALE_CUSTOM_API_KEY'
          const resolved = await creds.resolve(refName).catch(() => null)
          key = resolved?.value || ''
        }
        const fetched = await fetchRemoteModels({ baseUrl, apiKey: key, protocol })
        return reply(fetched.ok ? 200 : 400, fetched)
      }
      // Catalog entry for a manually admitted model. Declared capacities win; an
      // undeclared maxTokens clamps to a quarter of the window so completion
      // reserve can never exceed the context window (the compaction-budget
      // invariant the adapter-level 256k default violates on small-window models).
      function catalogEntryFor(modelId, window, maxOut, modalities) {
        const w = window > 0 ? window : 128000
        const mt = maxOut > 0 ? Math.min(maxOut, w) : Math.floor(w / 4)
        return { id: modelId, name: modelId, contextWindow: w, maxTokens: mt, inputModalities: Array.isArray(modalities) && modalities.length ? modalities : ['text'], systemPromptUpdate: 'in-history', toolUpdate: 'addition-only' }
      }
      if (action === 'set_api_key') {
        const key = String(input?.apiKey || '').trim()
        const protocol = String(input?.protocol || 'anthropic-messages').trim()
        const baseUrl = typeof input?.baseUrl === 'string' ? input.baseUrl.trim() : ''
        const model = String(input?.model || '').trim()
        // Owner-declared capacities (2026-12-05 advanced disclosure): the endpoint
        // owner is the only party who knows the truth. Absent means unknown — the
        // catalog entry then clamps maxTokens to a quarter of the window so the
        // compaction budget can never go negative, rather than inheriting the
        // 256k adapter default that broke the deepseek-official manual path.
        const declaredWindow = Number.isFinite(input?.contextWindow) && input.contextWindow > 0 ? Math.round(input.contextWindow) : 0
        const declaredMaxTokens = Number.isFinite(input?.maxTokens) && input.maxTokens > 0 ? Math.round(input.maxTokens) : 0
        const declaredModalities = Array.isArray(input?.inputModalities) && input.inputModalities.every((m) => typeof m === 'string') && input.inputModalities.length > 0
          ? input.inputModalities
          : ['text']
        if (baseUrl) {
          try {
            const parsed = new URL(baseUrl)
            if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('invalid')
          } catch {
            return reply(400, { ok: false, error: 'API Base URL 须为合法的 http:// 或 https:// 地址' })
          }
        }
        if (protocol === 'anthropic-messages') {
          // Keys are optional (owner ruling 2026-12-05): trusted or local endpoints
          // need no credential; an empty key field simply means "send none".
          if (key) {
            if (!creds?.set) return reply(503, { ok: false, error: '凭据服务不可用' })
            await creds.set('DEEPSEEK_API_KEY', key)
          }
          if (configEditor?.edit) {
            const apiEntry = findDeepSeekApiEntry()
            if (apiEntry?.entry) {
              await configEditor.edit(apiEntry.entry, (cur) => {
                const next = { ...(cur || {}) }
                if (baseUrl) next.baseURL = baseUrl
                else delete next.baseURL
                // The SDK gates selectModel on the provider's advertised catalog
                // (session/model-unavailable otherwise). A manually typed id is only
                // usable if it joins that catalog; entries carry no endpoint truth,
                // they advertise reachability of an id on the configured baseURL.
                if (model) {
                  const builtIns = ['deepseek-flash', 'deepseek-v4-pro']
                  const keep = Array.isArray(next.models) && next.models.length > 0
                    ? next.models.filter((m) => m && typeof m.id === 'string' && builtIns.includes(m.id))
                    : null
                  const base = keep ?? [
                    { id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', contextWindow: 1000000, inputModalities: ['text', 'image'], systemPromptUpdate: 'in-history', toolUpdate: 'addition-only' },
                    { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro', contextWindow: 1000000 },
                  ]
                  const customs = new Map()
                  for (const m of (Array.isArray(next.models) ? next.models : [])) {
                    if (m && typeof m.id === 'string' && !builtIns.includes(m.id)) customs.set(m.id, m)
                  }
                  customs.set(model, catalogEntryFor(model, declaredWindow, declaredMaxTokens, declaredModalities))
                  next.models = [...base, ...customs.values()]
                }
                return next
              }).catch(() => {})
            }
          }
          // Manual input is authoritative (owner ruling 2026-12-05): a typed model id
          // is never replaced. The catalog fallback only applies when nothing was
          // entered at all — and even then it must not clobber an existing selection.
          let targetModel = model
          if (!targetModel) {
            try {
              const cur = defaultModel?.currentSelection ? defaultModel.currentSelection() : null
              if (cur?.model) targetModel = cur.model
            } catch { /* keep empty */ }
          }
          if (!targetModel && llm?.listModels) {
            const listed = await llm.listModels('deepseek-official').catch(() => [])
            if (Array.isArray(listed) && listed[0]?.id) targetModel = listed[0].id
          }
          if (targetModel && defaultModel?.saveSelection) {
            await defaultModel.saveSelection({ provider: 'deepseek-official', model: targetModel }).catch(() => {})
          }
          if (targetModel && typeof modelAuth?.onSelectionChange === 'function') {
            // The sync applies the selection to the live session. When it fails the
            // selection is stored but NOT in effect — pretending success is exactly
            // the bug class the owner reported. Surface it.
            const syncErr = await modelAuth.onSelectionChange({ provider: 'deepseek-official', model: targetModel }).then(() => null, (err) => err)
            if (syncErr) return reply(502, { ok: false, error: `模型已保存但未能应用到当前会话：${syncErr instanceof Error ? syncErr.message : String(syncErr)}` })
          }
          return reply(200, await readModelAuthSnapshot())
        }
        // Non-Anthropic protocols (openai-completions / openai-responses) route through native dsh-llm-pi-ai.
        const effectiveBaseUrl = baseUrl || 'https://api.deepseek.com/v1'
        if (!model) return reply(400, { ok: false, error: '请先拉取或填写模型 ID' })
        if (key) {
          if (!creds?.set) return reply(503, { ok: false, error: '凭据服务不可用' })
          await creds.set('WHALE_CUSTOM_API_KEY', key)
        }
        const piEntry = findPiAiEntry()
        if (!piEntry?.entry || !configEditor?.edit) {
          return reply(503, { ok: false, error: '当前环境未挂载自定义协议适配器（dsh-llm-pi-ai）' })
        }
        await configEditor.edit(piEntry.entry, (cur) => {
          const prevProviders = (cur && typeof cur.providers === 'object' && cur.providers) ? cur.providers : {}
          return {
            ...(cur || {}),
            providers: {
              ...prevProviders,
              'whale-custom': {
                displayName: '自定义 API',
                api: protocol,
                baseURL: effectiveBaseUrl,
                apiKeyEnv: 'WHALE_CUSTOM_API_KEY',
                models: [{
                  id: model,
                  name: model,
                  contextWindow: declaredWindow > 0 ? declaredWindow : 128000,
                  maxTokens: declaredMaxTokens > 0 ? Math.min(declaredMaxTokens, declaredWindow > 0 ? declaredWindow : 128000) : Math.floor((declaredWindow > 0 ? declaredWindow : 128000) / 4),
                  input: declaredModalities,
                }],
              },
            },
          }
        })
        if (defaultModel?.saveSelection) {
          await defaultModel.saveSelection({ provider: 'whale-custom', model }).catch(() => {})
        }
        if (typeof modelAuth?.onSelectionChange === 'function') {
          const syncErr = await modelAuth.onSelectionChange({ provider: 'whale-custom', model }).then(() => null, (err) => err)
          if (syncErr) return reply(502, { ok: false, error: `模型已保存但未能应用到当前会话：${syncErr instanceof Error ? syncErr.message : String(syncErr)}` })
        }
        return reply(200, await readModelAuthSnapshot())
      }
      if (action === 'clear_api_key') {
        if (creds?.unset) {
          await creds.unset('DEEPSEEK_API_KEY').catch(() => {})
          await creds.unset('WHALE_CUSTOM_API_KEY').catch(() => {})
        }
        return reply(200, await readModelAuthSnapshot())
      }
      if (action === 'select_model') {
        const model = String(input?.model || '').trim()
        const provider = String(input?.provider || '').trim() || 'deepseek-official'
        if (!model) return reply(400, { ok: false, error: '请选择模型' })
        // Same admission rule as set_api_key: the SDK's modelAvailable gate rejects
        // unadvertised ids, so a selection outside the catalog can never take effect.
        if (provider === 'deepseek-official' && configEditor?.edit) {
          const apiEntry = findDeepSeekApiEntry()
          if (apiEntry?.entry) {
            await configEditor.edit(apiEntry.entry, (cur) => {
              const next = { ...(cur || {}) }
              const models = Array.isArray(next.models) ? next.models : []
              if (!models.some((m) => m && m.id === model)) {
                next.models = [...models, { id: model, name: model, contextWindow: 128000, inputModalities: ['text'], systemPromptUpdate: 'in-history', toolUpdate: 'addition-only' }]
              }
              return next
            }).catch(() => {})
          }
        }
        if (defaultModel?.saveSelection) {
          await defaultModel.saveSelection({ provider, model })
        }
        if (typeof modelAuth?.onSelectionChange === 'function') {
          const syncErr = await modelAuth.onSelectionChange({ provider, model }).then(() => null, (err) => err)
          if (syncErr) return reply(502, { ok: false, error: `模型已保存但未能应用到当前会话：${syncErr instanceof Error ? syncErr.message : String(syncErr)}` })
        }
        return reply(200, await readModelAuthSnapshot())
      }
      return reply(400, { ok: false, error: `Unknown model-auth action: ${action}` })
    }
    if (schedulesPath) {
      if (!goals) return reply(503, { ok: false, error: 'Goal service unavailable' })
      return reply(200, { ok: true, schedules: await collectSchedules(goals) })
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
    if (activitiesPath) {
      return reply(200, { ok: true, activities: await collectActivities({ routines, goals, localWorkers }) })
    }
    if (scheduleActionPath) {
      if (!goals?.scheduleEdit) return reply(503, { ok: false, error: 'Goal schedule service unavailable' })
      const input = await readBody(req, 32 * 1024)
      const id = String(input?.id || '').trim()
      const action = String(input?.action || '').trim()
      if (!id) return reply(400, { ok: false, error: 'Missing schedule id' })
      if (action === 'toggle') {
        if (typeof input?.active !== 'boolean') return reply(400, { ok: false, error: 'Missing boolean active flag' })
        // Intentionally omit actorSessionId so dsh-schedule enqueues a non-waking
        // `[SCHEDULE CHANGE]` notice for HEAD's next turn.
        const updated = await goals.scheduleEdit({ id, action: 'update', active: input.active })
        return reply(200, { ok: true, id, action: 'toggle', active: input.active, result: updated })
      }
      if (action === 'delete') {
        const removed = await goals.scheduleEdit({ id, action: 'delete' })
        return reply(200, { ok: true, id, action: 'delete', result: removed })
      }
      return reply(400, { ok: false, error: `Unsupported schedule action: ${action}` })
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
    if (memoryCqrsPath) {
      if (!memoryCqrs) return reply(503, { ok: false, error: 'CQRS memory service unavailable' })
      return reply(200, {
        ok: true,
        hot: memoryCqrs.readHotCache(),
        notes: memoryCqrs.listNotes(Infinity),
        topics: memoryCqrs.listTopics(),
      })
    }
    if (memoryCqrsFilePath) {
      if (!memoryCqrs) return reply(503, { ok: false, error: 'CQRS memory service unavailable' })
      const resolveSafeMemPath = (rawRel) => {
        const rel = String(rawRel || '').replace(/^\/+/, '').trim()
        if (!rel || !/^(MEMORY\.md|(notes|topics)\/[^/\\]+\.md)$/.test(rel)) return null
        const root = resolve(memoryCqrs.rootDir)
        const abs = resolve(root, rel)
        const check = relative(root, abs)
        if (!check || check.startsWith('..') || check.includes('..')) return null
        return { rel, abs }
      }
      if (req.method === 'GET') {
        const target = resolveSafeMemPath(url.searchParams.get('path'))
        if (!target) return reply(400, { ok: false, error: 'Invalid memory file path' })
        if (target.rel === 'MEMORY.md') {
          const hot = memoryCqrs.readHotCache()
          return reply(200, { ok: true, path: target.rel, content: hot.content, lines: hot.lines, hash: hot.hash })
        }
        if (!existsSync(target.abs)) return reply(404, { ok: false, error: 'Memory file not found' })
        const content = readFileSync(target.abs, 'utf8')
        return reply(200, {
          ok: true,
          path: target.rel,
          content,
          lines: content ? content.split('\n').length : 0,
          hash: createHash('sha256').update(content).digest('hex'),
        })
      }
      const input = await readBody(req, 512 * 1024)
      const target = resolveSafeMemPath(input?.path)
      if (!target || typeof input?.content !== 'string') return reply(400, { ok: false, error: 'Invalid memory file write' })
      if (typeof input.baseHash === 'string') {
        const current = target.rel === 'MEMORY.md'
          ? memoryCqrs.readHotCache()
          : (() => {
              const content = existsSync(target.abs) ? readFileSync(target.abs, 'utf8') : ''
              return { content, lines: content ? content.split('\n').length : 0, hash: createHash('sha256').update(content).digest('hex') }
            })()
        if (current.hash !== input.baseHash) {
          return reply(409, { ok: false, conflict: true, error: 'Memory file changed since it was loaded', path: target.rel, content: current.content, lines: current.lines, hash: current.hash })
        }
      }
      if (target.rel === 'MEMORY.md') {
        const saved = memoryCqrs.writeHotCache(input.content)
        return reply(200, { ok: true, path: target.rel, content: saved?.content ?? input.content, lines: saved.lines, hash: saved.hash })
      }
      mkdirSync(dirname(target.abs), { recursive: true })
      const tmp = `${target.abs}.tmp.${process.pid}.${Date.now()}`
      writeFileSync(tmp, input.content, 'utf8')
      renameSync(tmp, target.abs)
      return reply(200, {
        ok: true,
        path: target.rel,
        content: input.content,
        lines: input.content ? input.content.split('\n').length : 0,
        hash: createHash('sha256').update(input.content).digest('hex'),
      })
    }
    if (goalsPath) {
      if (!goals) return reply(503, { ok: false, error: 'Goal service unavailable' })
      const status = url.searchParams.get('status') || 'all'
      return reply(200, { ok: true, ...goals.list({ status }) })
    }
    if (goalDetailPath) {
      if (!goals) return reply(503, { ok: false, error: 'Goal service unavailable' })
      const goalId = String(url.searchParams.get('id') || '').trim()
      if (!goalId) return reply(400, { ok: false, error: 'Missing goal id' })
      try {
        const detail = await goals.get({ goal_id: goalId })
        if (!detail) return reply(404, { ok: false, error: 'Goal not found' })
        return reply(200, { ok: true, goal: { ...detail, timeline: detail.entries ?? detail.timeline ?? [] } })
      } catch (err) {
        if (/not found/i.test(err?.message || '')) return reply(404, { ok: false, error: err.message })
        throw err
      }
    }
    if (goalStatusPath) {
      if (!goals) return reply(503, { ok: false, error: 'Goal service unavailable' })
      const input = await readBody(req, 64 * 1024)
      const goalId = String(input?.goal_id || '').trim()
      const status = input?.status
      if (!goalId || !['active', 'done'].includes(status)) return reply(400, { ok: false, error: 'Invalid goal status update' })
      const updated = await goals.update({ goal_id: goalId, status })
      return reply(200, { ok: true, goal: updated })
    }
    if (artifactsPath) {
      if (!goals?.listArtifacts) return reply(503, { ok: false, error: 'Artifacts service unavailable' })
      const goal = url.searchParams.get('goal') || undefined
      const limit = Number(url.searchParams.get('limit') || 30)
      return reply(200, { ok: true, ...goals.listArtifacts({ goal, limit }) })
    }
    if (artifactReadPath) {
      if (!goals?.readArtifactContent) return reply(503, { ok: false, error: 'Artifacts service unavailable' })
      const targetPath = url.searchParams.get('path') || ''
      try {
        return reply(200, goals.readArtifactContent(targetPath))
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const status = /not registered/i.test(msg) ? 403 : /no longer exists/i.test(msg) ? 404 : 400
        return reply(status, { ok: false, error: msg })
      }
    }
    if (activity) {
      const taskId = url.searchParams.get('taskId')
      const runId = url.searchParams.get('runId')
      const after = Number(url.searchParams.get('after') ?? 0)
      if (!activityId(taskId) || !activityId(runId) || !Number.isSafeInteger(after) || after < 0) return reply(400, { error: 'Invalid activity reference' })
      const task = await tasks.get(taskId)
      const work = (await workers?.store?.list() ?? []).find((item) => item.id === runId)
      if (!task || !work || work.taskId !== taskId || !task.runIds?.includes(runId)) return reply(404, { error: 'Activity run unavailable' })
      const page = activityPage(work, task, after, workers.drivers.get(work.driver || 'dsh')?.capabilities.streamingEvents === true)
      if (url.pathname.endsWith('/artifact')) {
        const index = url.searchParams.get('index')
        if (!/^\d{1,2}$/.test(index ?? '')) return reply(400, { error: 'Invalid artifact index' })
        const image = await readActivityImage(work, task, page.fallback.artifacts[Number(index)])
        return image ? reply(200, image) : reply(404, { error: 'Image artifact unavailable' })
      }
      workers.watchActivity(work)
      return reply(200, page)
    }
    if (confirmations && req.method === 'GET') return reply(200, { ok: true, cards: pendingConfirmations(memory), history: decidedConfirmations(memory) })
    if (settings && req.method === 'GET') {
      const drivers = workers?.listDrivers().map(({ kind }) => kind) ?? []
      const [registered, paired] = await Promise.all([
        extensions?.list(),
        drivers.includes('dsh') ? workers.listTargets('dsh') : [],
      ])
      return reply(200, {
        ok: true,
        ...(memory && { confirmations: confirmationSettings(memory) }),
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
    if (memoryPath && req.method === 'GET') return reply(200, { ok: true, entries: memory.facts.records().filter((entry) => !isConfirmationRule(entry.name)) })
    if (memoryPath && req.method !== 'POST') return reply(405, { ok: false, error: 'Invalid memory method' })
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
    if (confirmations) {
      decideConfirmation(memory, input)
      return reply(200, { ok: true })
    }
    if (settings) return reply(200, { ok: true, confirmations: await setConfirmationSetting(memory, input) })
    if (receiving) return reply(200, { ok: true, fulfilled: await tasks.receiveDeliveries(input.receipts) })
    if (memoryPath) {
      if (isConfirmationRule(input.name) || memory.facts.records().some((entry) => entry.id === input.id && isConfirmationRule(entry.name))) {
        return reply(400, { ok: false, error: 'Use confirmation settings to manage this rule' })
      }
      const change = await prepareMemoryChange(input, tasks)
      return reply(200, { ok: true, entry: await memory.facts.change(change, { kind: 'user', ref: 'web:memory' }) })
    }
    return reply(200, { ok: true, decision: await tasks.actOnWorkCard(input) })
  } catch (error) {
    const status = error.statusCode || 500
    return reply(status, { ok: false, error: status >= 500 ? (memoryPath || files ? 'Memory service unavailable' : 'Task service unavailable') : error.message })
  }
}
