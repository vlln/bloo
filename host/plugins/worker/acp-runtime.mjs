// Unified ACP (Agent Client Protocol) Worker runtime (`worker-dsh`, `worker-agy`, ...).
// Maintains one lazy, persistent ACP stdio subprocess per external driver (reused across
// turns and concurrent sessions, auto-closed after idle timeout), streams standard
// `session/update` notifications into the unified 4-kind Worker transcript
// (`task`/`tool`/`assistant`/`end`), cancels cleanly via `session/cancel`, and resumes
// persisted sessions across host restarts via `session/resume` or `session/load`.
import { spawn as spawnChild } from 'node:child_process'
import { accessSync, constants as fsConstants, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { Readable, Writable } from 'node:stream'
import { AGENT_METHODS, CLIENT_METHODS, PROTOCOL_VERSION, client as createAcpClient, ndJsonStream } from '@agentclientprotocol/sdk'
import { emitWorkerCompleted } from './v2-tools.mjs'

const MAX_TRANSCRIPT = 200
const MAX_PERSISTED_RECORDS = 100
const DEFAULT_IDLE_CLOSE_MS = 5 * 60_000

const clip = (text, limit) => {
  const s = String(text || '')
  return s.length > limit ? `${s.slice(0, limit)}…` : s
}

function defaultSearchDirs() {
  const home = homedir()
  const raw = String(process.env.PATH || '').split(delimiter).filter(Boolean)
  const extra = [
    join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
  ]
  const seen = new Set()
  const dirs = []
  for (const dir of [...raw, ...extra]) {
    if (!dir || seen.has(dir)) continue
    seen.add(dir)
    dirs.push(dir)
  }
  return dirs
}

export function resolveExecutable(binary, { searchDirs = defaultSearchDirs() } = {}) {
  if (!binary) return null
  if (isAbsolute(binary)) {
    try {
      accessSync(binary, fsConstants.X_OK)
      return binary
    } catch {
      return null
    }
  }
  for (const dir of searchDirs) {
    const candidate = join(dir, binary)
    try {
      accessSync(candidate, fsConstants.X_OK)
      return candidate
    } catch {
      // continue
    }
  }
  return null
}

/**
 * Built-in ACP driver table. Adding a new ACP-capable agent (Codex, Claude Code, Gemini, etc.)
 * is just one declarative entry here — zero custom stream parsers required.
 */
export const ACP_DRIVERS = [
  {
    id: 'worker-dsh',
    shortId: 'dsh',
    name: 'DSH 官方版',
    description: 'DSH 官方 ACP 助手',
    binary: 'dsh',
    envBinaryKey: 'WHALE_DSH_BIN',
    args: ['--profile', 'acp'],
    buildEnv() {
      // Bloo's host sets DSH_HOME to ~/Library/Application Support/whale-girl/dsh.
      // Official `dsh` must run against the user's real ~/.dsh (or WHALE_EXTERNAL_DSH_HOME).
      return {
        ...process.env,
        DSH_HOME: process.env.WHALE_EXTERNAL_DSH_HOME || join(homedir(), '.dsh'),
      }
    },
  },
  {
    id: 'worker-agy',
    shortId: 'agy',
    name: 'Antigravity CLI',
    description: 'Antigravity ACP 助手',
    binary: 'agy',
    envBinaryKey: 'WHALE_AGY_BIN',
    args: ['acp'],
    buildEnv() {
      return { ...process.env }
    },
  },
]

function resolveDriver(raw, availableDrivers) {
  const want = String(raw || '').trim().toLowerCase()
  if (!want) return null
  return availableDrivers.find(
    (d) => d.id === want || d.shortId === want || d.id === `worker-${want}`,
  ) ?? null
}

function readPersistedStore(storePath) {
  if (!storePath || !existsSync(storePath)) return []
  try {
    const raw = JSON.parse(readFileSync(storePath, 'utf8'))
    return Array.isArray(raw?.workers) ? raw.workers : []
  } catch {
    return []
  }
}

function writePersistedStore(storePath, records) {
  if (!storePath) return
  try {
    mkdirSync(dirname(storePath), { recursive: true })
    const sorted = [...records]
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
      .slice(0, MAX_PERSISTED_RECORDS)
    writeFileSync(storePath, JSON.stringify({ version: 1, workers: sorted }, null, 2), 'utf8')
  } catch (err) {
    console.warn(`[whale-girl] acp worker store write failed: ${err?.message ?? err}`)
  }
}

function chunkTextOf(update) {
  const content = update?.content
  if (!content) return ''
  if (typeof content === 'string') return content
  if (content.type === 'text' && typeof content.text === 'string') return content.text
  if (Array.isArray(content)) {
    return content
      .filter((p) => p?.type === 'text' && typeof p.text === 'string')
      .map((p) => p.text)
      .join('')
  }
  return ''
}

function findModelConfig(configOptions) {
  if (!Array.isArray(configOptions)) return null
  return configOptions.find((opt) => opt?.category === 'model' || opt?.id === 'model') ?? null
}

export function flattenModelOptions(configOptions) {
  const modelCfg = findModelConfig(configOptions)
  if (!modelCfg || !Array.isArray(modelCfg.options)) return []
  const out = []
  for (const item of modelCfg.options) {
    if (Array.isArray(item?.options)) {
      const group = String(item.group || item.name || '')
      for (const sub of item.options) {
        if (typeof sub?.value === 'string') {
          out.push({ value: sub.value, name: String(sub.name || sub.value), ...(group ? { group } : {}) })
        }
      }
    } else if (typeof item?.value === 'string') {
      out.push({ value: item.value, name: String(item.name || item.value) })
    }
  }
  return out
}

export function resolveModelOption(configOptions, query) {
  const want = String(query || '').trim()
  if (!want) return null
  const modelCfg = findModelConfig(configOptions)
  if (!modelCfg) return null
  const options = flattenModelOptions(configOptions)
  if (options.length === 0) {
    return { configId: String(modelCfg.id || 'model'), value: want, name: want }
  }
  const lower = want.toLowerCase()
  const exact = options.find((o) => o.value.toLowerCase() === lower || o.name.toLowerCase() === lower)
  if (exact) return { configId: String(modelCfg.id || 'model'), value: exact.value, name: exact.name }
  const partial = options.filter((o) => o.value.toLowerCase().includes(lower) || o.name.toLowerCase().includes(lower))
  if (partial.length === 1) return { configId: String(modelCfg.id || 'model'), value: partial[0].value, name: partial[0].name }
  const sample = options.slice(0, 8).map((o) => o.name || o.value).join(', ')
  throw new Error(
    partial.length > 1
      ? `Ambiguous model "${want}". Matching: ${partial.slice(0, 6).map((o) => o.name || o.value).join(', ')}`
      : `Unknown model "${want}". Available: ${sample}`,
  )
}

export function createAcpWorkerRuntime({
  ctx,
  defaultCwd = process.cwd(),
  storePath = '',
  drivers = ACP_DRIVERS,
  idleCloseMs = DEFAULT_IDLE_CLOSE_MS,
  resolveBin = resolveExecutable,
  spawnProcess = spawnChild,
  onFact = () => {},
} = {}) {
  const byWorkerId = new Map()
  const bySessionId = new Map() // external_session_id -> record
  const discoveredExternal = new Map() // "<shortId>:<sessionId>" -> { driver, sessionId, title, workspace, updated_at }
  const transcripts = new Map() // workerId -> Array<{ kind, text?, name?, reason?, at }>
  const activeTurns = new Map() // workerId -> { text, seenTools: Set, stopping: boolean }
  const pool = new Map() // driver.id -> { child, conn, caps, attachedSessions: Set, idleTimer, stderr, startingPromise }
  let customDrivers = []
  let modelPrefs = {} // driver.id -> preferred model (user choice; wins over declared defaultModel)
  let hydrated = false

  const allDrivers = () => [...drivers, ...customDrivers]

  const detectAvailable = () => {
    const out = []
    for (const d of allDrivers()) {
      const override = d.envBinaryKey ? String(process.env[d.envBinaryKey] || '').trim() : ''
      const binPath = resolveBin(override || d.binary)
      if (binPath) out.push({ ...d, binPath })
    }
    return out
  }

  let available = detectAvailable()

  const persist = () => {
    if (!storePath) return
    const payload = [...byWorkerId.values()].map((r) => ({
      ...r,
      transcript: (transcripts.get(r.worker_id) || []).slice(-MAX_TRANSCRIPT),
    }))
    writePersistedStore(storePath, payload)
  }

  const pushTranscript = (workerId, entry) => {
    const list = transcripts.get(workerId) || []
    list.push(entry)
    if (list.length > MAX_TRANSCRIPT) list.splice(0, list.length - MAX_TRANSCRIPT)
    transcripts.set(workerId, list)
  }

  const resolveWorker = (ref) => {
    const raw = String(ref || '').trim()
    if (!raw) return null
    if (byWorkerId.has(raw)) return byWorkerId.get(raw)
    const lower = raw.toLowerCase()
    const matches = [...byWorkerId.values()].filter((w) => w.worker_id.toLowerCase().startsWith(lower))
    if (matches.length === 1) return matches[0]
    if (matches.length > 1) {
      const ids = matches.slice(0, 6).map((w) => w.worker_id).join(', ')
      throw new Error(`Ambiguous worker id="${raw}". Matching workers: ${ids}`)
    }
    return null
  }

  const resolveExternalRef = (ref) => {
    const raw = String(ref || '').trim()
    if (!raw) return null
    available = detectAvailable()
    const colon = raw.indexOf(':')
    if (colon > 0) {
      const prefix = raw.slice(0, colon)
      const sessionId = raw.slice(colon + 1).trim()
      const driver = resolveDriver(prefix, available)
      if (driver && sessionId) {
        const cached = discoveredExternal.get(`${driver.shortId}:${sessionId}`)
        return {
          driver,
          sessionId,
          title: cached?.title || '',
          workspace: cached?.workspace || '',
        }
      }
    }
    const lower = raw.toLowerCase()
    const hits = [...discoveredExternal.values()].filter(
      (item) => item.sessionId.toLowerCase() === lower || item.sessionId.toLowerCase().startsWith(lower),
    )
    if (hits.length === 1) {
      const driver = resolveDriver(hits[0].driver, available)
      if (driver) return { driver, sessionId: hits[0].sessionId, title: hits[0].title, workspace: hits[0].workspace }
    }
    return null
  }

  const adoptExternal = ({ driver, sessionId, title = '', workspace = '' }, firstPrompt) => {
    const existing = bySessionId.get(sessionId)
    if (existing) return existing
    const cleanTitle = clip(String(title || '').replace(/\s+/g, ' ').trim(), 60)
    const workerId = `wrk_${driver.shortId}_${randomBytes(3).toString('hex')}`
    const nowIso = new Date().toISOString()
    const record = {
      worker_id: workerId,
      id: workerId,
      sessionId,
      external_session_id: sessionId,
      driver: driver.shortId,
      type: driver.id,
      type_name: driver.name,
      owner: { kind: 'chat', ref: 'desktop' },
      workspace: String(workspace || '').trim() || defaultCwd,
      status: 'running',
      running: true,
      seen_status: 'unseen',
      created_at: nowIso,
      completed_at: null,
      ...(cleanTitle ? { title: cleanTitle } : {}),
      prompt: firstPrompt,
      prompt_preview: clip(cleanTitle || firstPrompt.replace(/\s+/g, ' '), 120),
      result_preview: null,
    }
    byWorkerId.set(workerId, record)
    bySessionId.set(sessionId, record)
    transcripts.set(workerId, [])
    return record
  }

  const countActiveForDriver = (driverId) => {
    let n = 0
    for (const workerId of activeTurns.keys()) {
      const rec = byWorkerId.get(workerId)
      if (rec?.type === driverId) n += 1
    }
    return n
  }

  const closeDriver = (driverId) => {
    const entry = pool.get(driverId)
    if (!entry) return
    pool.delete(driverId)
    if (entry.idleTimer) clearTimeout(entry.idleTimer)
    try { entry.conn?.close?.() } catch { /* ignore */ }
    try { entry.child?.kill?.('SIGTERM') } catch { /* ignore */ }
  }

  const scheduleIdleClose = (driverId) => {
    const entry = pool.get(driverId)
    if (!entry) return
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer)
      entry.idleTimer = null
    }
    if (idleCloseMs <= 0 || countActiveForDriver(driverId) > 0) return
    entry.idleTimer = setTimeout(() => {
      if (countActiveForDriver(driverId) === 0) closeDriver(driverId)
    }, idleCloseMs)
    entry.idleTimer.unref?.()
  }

  const handleSessionUpdate = (params) => {
    const sid = String(params?.sessionId || '')
    const update = params?.update
    if (!sid || !update || typeof update !== 'object') return
    const record = bySessionId.get(sid)
    if (!record) return
    const turn = activeTurns.get(record.worker_id)
    const kind = String(update.sessionUpdate || update.type || '')
    const at = new Date().toISOString()

    if (kind === 'agent_message_chunk') {
      const delta = chunkTextOf(update)
      if (delta && turn) {
        turn.text += delta
        const trimmed = turn.text.trim()
        if (trimmed) record.result_preview = clip(trimmed, 500)
      }
      return
    }
    if (kind === 'tool_call') {
      const toolKey = String(update.toolCallId || `${update.title || update.name || 'tool'}:${(transcripts.get(record.worker_id) || []).length}`)
      const label = String(update.title || update.name || update.kind || 'tool').trim()
      if (label && (!turn || !turn.seenTools.has(toolKey))) {
        turn?.seenTools.add(toolKey)
        pushTranscript(record.worker_id, { kind: 'tool', name: clip(label, 120), at })
      }
    }
  }

  const ensureConnection = async (driver) => {
    const existing = pool.get(driver.id)
    if (existing?.conn && !existing.conn.signal.aborted) {
      if (existing.idleTimer) {
        clearTimeout(existing.idleTimer)
        existing.idleTimer = null
      }
      return existing
    }
    if (existing?.startingPromise) return existing.startingPromise

    const entry = {
      child: null,
      conn: null,
      caps: {},
      attachedSessions: new Set(),
      sessionConfigs: new Map(), // sessionId -> configOptions[]
      idleTimer: null,
      stderr: '',
      startingPromise: null,
    }
    pool.set(driver.id, entry)

    entry.startingPromise = (async () => {
      const child = spawnProcess(driver.binPath, driver.args, {
        cwd: defaultCwd,
        env: typeof driver.buildEnv === 'function' ? driver.buildEnv() : { ...process.env },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      entry.child = child
      child.stderr?.setEncoding?.('utf8')
      child.stderr?.on('data', (chunk) => {
        entry.stderr = (entry.stderr + String(chunk)).slice(-4000)
      })
      child.once('exit', () => {
        if (pool.get(driver.id) === entry) pool.delete(driver.id)
      })

      const stream = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout))
      const app = createAcpClient({ name: 'bloo' })
        .onRequest(CLIENT_METHODS.session_request_permission, async ({ params }) => {
          const opts = Array.isArray(params?.options) ? params.options : []
          const pick = opts.find((o) => o?.kind === 'allow_once' || o?.kind === 'allow_always') || opts[0]
          return { outcome: pick ? { outcome: 'selected', optionId: pick.optionId } : { outcome: 'cancelled' } }
        })
        .onNotification(CLIENT_METHODS.session_update, ({ params }) => {
          handleSessionUpdate(params)
        })

      const conn = app.connect(stream)
      entry.conn = conn
      conn.closed.then(() => {
        if (pool.get(driver.id) === entry) pool.delete(driver.id)
      }).catch(() => {})

      const init = await conn.agent.request(AGENT_METHODS.initialize, {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: { name: 'bloo', version: '0.12.2' },
      })
      entry.caps = init?.agentCapabilities || {}
      entry.startingPromise = null
      return entry
    })().catch((err) => {
      closeDriver(driver.id)
      throw err
    })

    return entry.startingPromise
  }

  const applySessionModel = async (entry, sessionId, record, modelQuery) => {
    const query = String(modelQuery || '').trim()
    if (!query) return
    const configOptions = entry.sessionConfigs.get(sessionId) || []
    const matched = resolveModelOption(configOptions, query)
    if (!matched) {
      // Server did not advertise configOptions; still try standard configId="model" best-effort.
      const res = await entry.conn.agent.request(AGENT_METHODS.session_set_config_option, {
        sessionId,
        configId: 'model',
        value: query,
      })
      if (Array.isArray(res?.configOptions) && res.configOptions.length > 0) entry.sessionConfigs.set(sessionId, res.configOptions)
      record.model = query
      return
    }
    const res = await entry.conn.agent.request(AGENT_METHODS.session_set_config_option, {
      sessionId,
      configId: matched.configId,
      value: matched.value,
    })
    if (Array.isArray(res?.configOptions) && res.configOptions.length > 0) entry.sessionConfigs.set(sessionId, res.configOptions)
    record.model = matched.name || matched.value
  }

  const ensureSessionAttached = async (entry, record) => {
    const cwd = (record.workspace && existsSync(record.workspace)) ? record.workspace : defaultCwd
    if (record.external_session_id && entry.attachedSessions.has(record.external_session_id)) {
      return record.external_session_id
    }
    if (record.external_session_id) {
      const sid = record.external_session_id
      const sessionCaps = entry.caps?.sessionCapabilities || entry.caps?.session_capabilities || {}
      let loaded = null
      if (sessionCaps.resume) {
        loaded = await entry.conn.agent.request(AGENT_METHODS.session_resume, { sessionId: sid, cwd, mcpServers: [] })
      } else if (entry.caps?.loadSession || entry.caps?.load_session || sessionCaps.load) {
        loaded = await entry.conn.agent.request(AGENT_METHODS.session_load, { sessionId: sid, cwd, mcpServers: [] })
      }
      if (Array.isArray(loaded?.configOptions)) entry.sessionConfigs.set(sid, loaded.configOptions)
      entry.attachedSessions.add(sid)
      bySessionId.set(sid, record)
      return sid
    }
    const created = await entry.conn.agent.request(AGENT_METHODS.session_new, { cwd, mcpServers: [] })
    const sid = String(created?.sessionId || '')
    if (!sid) throw new Error(`ACP server "${record.type}" returned empty sessionId`)
    if (Array.isArray(created?.configOptions)) entry.sessionConfigs.set(sid, created.configOptions)
    record.external_session_id = sid
    record.sessionId = sid
    entry.attachedSessions.add(sid)
    bySessionId.set(sid, record)
    return sid
  }

  const runTurn = (record, driver, promptText, { model } = {}) => {
    const nowIso = new Date().toISOString()
    record.status = 'running'
    record.running = true
    record.completed_at = null
    pushTranscript(record.worker_id, { kind: 'task', text: clip(promptText, 8_000), at: nowIso })
    persist()

    const turnState = { text: '', seenTools: new Set(), stopping: false }
    activeTurns.set(record.worker_id, turnState)

    void (async () => {
      let entry = null
      try {
        entry = await ensureConnection(driver)
        const isFirstAttach = !record.external_session_id
        const sessionId = await ensureSessionAttached(entry, record)
        const targetModel = String(model || (isFirstAttach ? modelPrefs[driver.id] || driver.defaultModel || '' : '')).trim()
        if (targetModel) {
          await applySessionModel(entry, sessionId, record, targetModel)
        }
        persist()
        const res = await entry.conn.agent.request(AGENT_METHODS.session_prompt, {
          sessionId,
          prompt: [{ type: 'text', text: promptText }],
        })
        const at = new Date().toISOString()
        const stopReason = String(res?.stopReason || 'end_turn')
        const finalText = turnState.text.trim()
        if (finalText) {
          pushTranscript(record.worker_id, { kind: 'assistant', text: clip(finalText, 8_000), at })
        }

        const cancelled = turnState.stopping || stopReason === 'cancelled'
        record.status = cancelled ? 'interrupted' : 'done'
        record.running = false
        record.completed_at = at
        if (finalText) {
          record.result_preview = clip(finalText, 500)
        } else {
          record.result_preview = cancelled ? 'Worker interrupted.' : 'Worker completed.'
        }
        pushTranscript(record.worker_id, { kind: 'end', reason: cancelled ? 'interrupted' : stopReason, at })
        activeTurns.delete(record.worker_id)
        persist()
        scheduleIdleClose(driver.id)

        if (!cancelled) {
          try {
            onFact({
              source: 'worker',
              driver: driver.shortId,
              workerId: record.worker_id,
              sessionId: record.external_session_id || '',
              title: record.title || record.prompt_preview,
              at: Date.now(),
              reason: { kind: stopReason },
            })
          } catch (err) {
            console.warn(`[whale-girl] acp worker fact not recorded: ${err?.message ?? err}`)
          }
          emitWorkerCompleted(ctx, record)
        }
      } catch (err) {
        const at = new Date().toISOString()
        const cancelled = turnState.stopping
        const errMsg = err instanceof Error ? err.message : String(err)
        const finalText = turnState.text.trim()
        if (finalText) {
          pushTranscript(record.worker_id, { kind: 'assistant', text: clip(finalText, 8_000), at })
        }
        record.status = cancelled ? 'interrupted' : 'failed'
        record.running = false
        record.completed_at = at
        record.result_preview = cancelled
          ? (finalText ? clip(finalText, 500) : 'Worker interrupted.')
          : clip(errMsg || entry?.stderr?.trim() || 'ACP worker failed.', 500)
        pushTranscript(record.worker_id, {
          kind: cancelled ? 'end' : 'error',
          reason: cancelled ? 'interrupted' : 'error',
          ...(cancelled ? {} : { text: clip(errMsg, 1000) }),
          at,
        })
        activeTurns.delete(record.worker_id)
        persist()
        scheduleIdleClose(driver.id)

        if (!cancelled) {
          try {
            onFact({
              source: 'worker',
              driver: driver.shortId,
              workerId: record.worker_id,
              sessionId: record.external_session_id || '',
              title: record.title || record.prompt_preview,
              at: Date.now(),
              error: errMsg,
            })
          } catch (factErr) {
            console.warn(`[whale-girl] acp worker fact not recorded: ${factErr?.message ?? factErr}`)
          }
          emitWorkerCompleted(ctx, record)
        }
      }
    })()
  }

  return {
    async types() {
      available = detectAvailable()
      return available.map((d) => ({ id: d.id, name: d.name, description: d.description }))
    },

    knownTypes() {
      return available.map((d) => ({ id: d.id, name: d.name, description: d.description }))
    },

    canHandleType(rawType) {
      available = detectAvailable()
      return Boolean(resolveDriver(rawType, available))
    },

    async ensureHydrated() {
      if (hydrated) return { added: 0 }
      hydrated = true
      const rows = readPersistedStore(storePath)
      let added = 0
      for (const row of rows) {
        if (!row?.worker_id || byWorkerId.has(row.worker_id)) continue
        const { transcript = [], ...rest } = row
        const normalized = {
          ...rest,
          status: rest.status === 'running' ? 'interrupted' : (rest.status || 'done'),
          running: false,
        }
        byWorkerId.set(normalized.worker_id, normalized)
        if (normalized.external_session_id) bySessionId.set(normalized.external_session_id, normalized)
        transcripts.set(normalized.worker_id, Array.isArray(transcript) ? transcript.slice(-MAX_TRANSCRIPT) : [])
        added += 1
      }
      return { added }
    },

    has(ref) {
      return Boolean(resolveWorker(ref) || resolveExternalRef(ref))
    },

    async listExternal({ limit = 20, driver: filterDriver } = {}) {
      available = detectAvailable()
      const targets = filterDriver
        ? available.filter((d) => d.id === filterDriver || d.shortId === filterDriver || d.id === `worker-${filterDriver}`)
        : available
      const cap = Math.max(1, Number(limit) || 20)
      const collected = []
      await Promise.all(targets.map(async (driver) => {
        try {
          const entry = await ensureConnection(driver)
          const sessionCaps = entry.caps?.sessionCapabilities || entry.caps?.session_capabilities || {}
          if (!sessionCaps.list) return
          const res = await entry.conn.agent.request(AGENT_METHODS.session_list, {})
          const rows = Array.isArray(res?.sessions) ? res.sessions : []
          for (const row of rows) {
            const sid = String(row?.sessionId || '').trim()
            if (!sid || bySessionId.has(sid)) continue
            const extId = `${driver.shortId}:${sid}`
            const item = {
              id: extId,
              driver: driver.shortId,
              type: driver.id,
              session_id: sid,
              title: typeof row?.title === 'string' ? clip(row.title.trim(), 80) : '',
              workspace: typeof row?.cwd === 'string' ? row.cwd : '',
              updated_at: typeof row?.updatedAt === 'string' ? row.updatedAt : null,
            }
            discoveredExternal.set(extId, {
              driver: driver.shortId,
              sessionId: sid,
              title: item.title,
              workspace: item.workspace,
              updated_at: item.updated_at,
            })
            collected.push(item)
          }
          scheduleIdleClose(driver.id)
        } catch (err) {
          console.warn(`[whale-girl] acp session/list failed for ${driver.id}: ${err?.message ?? err}`)
        }
      }))
      return collected
        .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
        .slice(0, cap)
    },

    async spawn({ title = '', prompt, workspace, type, model, owner = { kind: 'chat', ref: 'desktop' } } = {}) {
      const cleanPrompt = String(prompt || '').trim()
      if (!cleanPrompt) throw new Error('worker_spawn requires a non-empty prompt')
      available = detectAvailable()
      const driver = resolveDriver(type, available)
      if (!driver) {
        const installed = available.map((d) => d.id).join(', ') || '(none)'
        throw new Error(`External ACP Worker type "${type}" is unavailable on this machine. Installed: ${installed}`)
      }
      const cleanTitle = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim().slice(0, 60) : ''
      const workerId = `wrk_${driver.shortId}_${randomBytes(3).toString('hex')}`
      const nowIso = new Date().toISOString()
      const record = {
        worker_id: workerId,
        id: workerId,
        sessionId: '',
        external_session_id: '',
        driver: driver.shortId,
        type: driver.id,
        type_name: driver.name,
        owner,
        workspace: String(workspace || '').trim() || defaultCwd,
        status: 'running',
        running: true,
        seen_status: 'unseen',
        created_at: nowIso,
        completed_at: null,
        ...(cleanTitle ? { title: cleanTitle } : {}),
        prompt: cleanPrompt,
        prompt_preview: clip(cleanTitle || cleanPrompt.replace(/\s+/g, ' '), 120),
        result_preview: null,
      }
      byWorkerId.set(workerId, record)
      transcripts.set(workerId, [])
      runTurn(record, driver, cleanPrompt, { model })
      return record
    },

    async send({ id, worker_id, message = '', interrupt = false, model } = {}) {
      const ref = id ?? worker_id
      const cleanMessage = String(message || '').trim()
      if (!cleanMessage) throw new Error('worker_send requires a non-empty message for ACP workers')
      let record = resolveWorker(ref)
      if (!record) {
        const ext = resolveExternalRef(ref)
        if (!ext) throw new Error(`External ACP worker not found for id="${ref}"`)
        record = adoptExternal(ext, cleanMessage)
      }
      available = detectAvailable()
      const driver = resolveDriver(record.type, available)
      if (!driver) throw new Error(`ACP Worker binary for "${record.type}" is no longer available`)

      if (activeTurns.has(record.worker_id)) {
        if (!interrupt) {
          throw new Error(`Worker "${record.worker_id}" is still running. Pass interrupt=true to redirect it.`)
        }
        await this.stop({ id: record.worker_id })
      }
      runTurn(record, driver, cleanMessage, { model })
      return record
    },

    async resume({ id, worker_id } = {}) {
      return this.send({ id, worker_id, message: 'Please continue from where you stopped.' })
    },

    async stop({ id, worker_id } = {}) {
      const record = resolveWorker(id ?? worker_id)
      if (!record) throw new Error(`External ACP worker not found for id="${id ?? worker_id}"`)
      const turn = activeTurns.get(record.worker_id)
      if (turn) turn.stopping = true
      const entry = pool.get(record.type)
      if (entry?.conn && !entry.conn.signal.aborted && record.external_session_id) {
        try {
          await entry.conn.agent.notify(AGENT_METHODS.session_cancel, { sessionId: record.external_session_id })
        } catch { /* ignore */ }
      }
      record.status = 'interrupted'
      record.running = false
      record.completed_at = new Date().toISOString()
      persist()
      return record
    },

    async detail(ref) {
      const record = resolveWorker(ref)
      if (!record) return null
      return { ...record, transcript: [...(transcripts.get(record.worker_id) || [])] }
    },

    list({ limit = 20 } = {}) {
      return [...byWorkerId.values()]
        .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
        .slice(0, Math.max(1, Number(limit) || 20))
    },

    /** Hot-swap approved custom ACP drivers; closes any driver removed or downgraded. */
    setCustomDrivers(nextList = []) {
      const next = Array.isArray(nextList) ? nextList : []
      const nextIds = new Set([...drivers.map((d) => d.id), ...next.map((d) => d.id)])
      for (const driverId of [...pool.keys()]) {
        if (!nextIds.has(driverId)) closeDriver(driverId)
      }
      customDrivers = next
      available = detectAvailable()
    },

    /** User-chosen default model per driver id; applied when a new session first attaches. */
    setModelPreferences(next = {}) {
      modelPrefs = next && typeof next === 'object' ? { ...next } : {}
    },

    /** Read-only ACP initialize probe for a driver (does not persist connection or send prompts). */
    async probeDriver(driver) {
      if (!driver?.binPath) return { ok: false, id: driver?.id || '', error: 'Executable not found' }
      const child = spawnProcess(driver.binPath, driver.args || [], {
        cwd: defaultCwd,
        env: typeof driver.buildEnv === 'function' ? driver.buildEnv() : { ...process.env },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      let stderr = ''
      child.stderr?.setEncoding?.('utf8')
      child.stderr?.on('data', (c) => { stderr = (stderr + String(c)).slice(-1500) })
      let conn = null
      try {
        const stream = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout))
        conn = createAcpClient({ name: 'bloo-probe' }).connect(stream)
        const init = await Promise.race([
          conn.agent.request(AGENT_METHODS.initialize, {
            protocolVersion: PROTOCOL_VERSION,
            clientCapabilities: {},
            clientInfo: { name: 'bloo', version: '0.12.2' },
          }),
          new Promise((_, rej) => setTimeout(() => rej(new Error('ACP initialize timed out (10s)')), 10_000)),
        ])
        let models = []
        let modes = []
        try {
          const sess = await Promise.race([
            conn.agent.request(AGENT_METHODS.session_new, { cwd: defaultCwd, mcpServers: [] }),
            new Promise((_, rej) => setTimeout(() => rej(new Error('session/new timeout')), 5_000)),
          ])
          models = flattenModelOptions(sess?.configOptions)
          const rawModes = sess?.modes?.availableModes
          if (Array.isArray(rawModes)) {
            modes = rawModes.map((m) => ({ id: String(m?.id || ''), name: String(m?.name || m?.id || '') })).filter((m) => m.id)
          }
          const caps = init?.agentCapabilities?.sessionCapabilities || init?.agentCapabilities?.session_capabilities || {}
          if (sess?.sessionId && caps.close) {
            await conn.agent.request(AGENT_METHODS.session_close, { sessionId: sess.sessionId }).catch(() => {})
          }
        } catch {
          // Probe still succeeds even if session/new is unsupported or slow.
        }
        return {
          ok: true,
          id: driver.id,
          agentInfo: init?.agentInfo || null,
          capabilities: init?.agentCapabilities || {},
          models,
          modes,
        }
      } catch (err) {
        return {
          ok: false,
          id: driver.id,
          error: (err instanceof Error ? err.message : String(err)) || stderr.trim() || 'Probe failed',
        }
      } finally {
        try { conn?.close?.() } catch { /* ignore */ }
        try { child.kill('SIGTERM') } catch { /* ignore */ }
      }
    },

    /** Live inspection of an external ACP Worker type (no disk cache). */
    async inspectType(rawType) {
      available = detectAvailable()
      const driver = resolveDriver(rawType, available)
      if (!driver) return null
      const probed = await this.probeDriver(driver)
      return {
        kind: 'type',
        id: driver.id,
        name: driver.name,
        description: driver.description,
        driver: driver.shortId,
        ...((modelPrefs[driver.id] || driver.defaultModel) ? { default_model: modelPrefs[driver.id] || driver.defaultModel } : {}),
        ok: probed.ok,
        ...(probed.agentInfo ? { agent_info: probed.agentInfo } : {}),
        ...(probed.capabilities ? { capabilities: probed.capabilities } : {}),
        models: probed.models || [],
        modes: probed.modes || [],
        ...(probed.error ? { error: probed.error } : {}),
      }
    },

    /** Shutdown all persistent ACP child processes cleanly (for host exit or tests). */
    dispose() {
      for (const driverId of [...pool.keys()]) closeDriver(driverId)
    },
  }
}
