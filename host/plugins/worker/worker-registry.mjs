// Dynamic external ACP Worker registry (`<WHALE_HOME>/workers/*.json`).
// Follows the exact 3-way separation in docs/3-architecture/extensions.md:
//   - Portable declarations: <WHALE_HOME>/workers/<id>.json (no secrets, no trust state)
//   - Local governance ledger: <WHALE_RUNTIME>/extensions-state.json (bucket `workers`)
//   - Hot reconciliation into `acp-runtime` on approve / toggle / save / delete.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { computeConfigHash, createExtensionsStateStore } from '../../protocol/extensions-state.mjs'
import { resolveWhaleHome, resolveWhaleRuntime } from '../../protocol/whale-home.mjs'
import { ACP_DRIVERS, resolveExecutable } from './acp-runtime.mjs'

const ID_RE = /^worker-[a-z0-9][a-z0-9-]{0,31}$/
const BUILTIN_IDS = new Set(['worker-general', ...ACP_DRIVERS.map((d) => d.id)])

export function normalizeWorkerDriverId(raw) {
  const s = String(raw || '').trim().toLowerCase()
  if (!s) throw new Error('Worker driver id is required')
  const id = s.startsWith('worker-') ? s : `worker-${s}`
  if (!ID_RE.test(id)) {
    throw new Error(`Invalid worker driver id "${raw}" (expected worker-[a-z0-9-]{1,32})`)
  }
  return id
}

function expandEnvValue(value) {
  return String(value ?? '').replace(/\$\{([A-Za-z0-9_]+)\}/g, (_m, key) => {
    if (key === 'HOME') return homedir()
    return process.env[key] ?? ''
  })
}

export function hashWorkerDriverConfig(entry = {}) {
  return computeConfigHash({
    command: String(entry.command || '').trim(),
    args: Array.isArray(entry.args) ? entry.args.map(String) : [],
    env: entry.env && typeof entry.env === 'object' ? entry.env : {},
  })
}

function validateDeclaration(raw, fallbackId = '') {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Worker declaration must be a JSON object')
  }
  const id = normalizeWorkerDriverId(raw.id || fallbackId)
  if (BUILTIN_IDS.has(id)) {
    throw new Error(`Cannot override built-in worker id "${id}"`)
  }
  const command = String(raw.command || '').trim()
  if (!command) throw new Error(`Worker "${id}" requires a non-empty command`)
  const args = Array.isArray(raw.args) ? raw.args.map(String) : []
  const env = {}
  if (raw.env && typeof raw.env === 'object' && !Array.isArray(raw.env)) {
    for (const [k, v] of Object.entries(raw.env)) {
      if (typeof k === 'string' && k.trim() && v !== undefined && v !== null) {
        env[k.trim()] = String(v)
      }
    }
  }
  const name = String(raw.name || id.replace(/^worker-/, '')).trim().slice(0, 48)
  const description = String(raw.description || '外部 ACP 助手').trim().slice(0, 60)
  const defaultModel = typeof raw.defaultModel === 'string' && raw.defaultModel.trim() ? raw.defaultModel.trim() : undefined
  return { id, name, description, command, args, env, ...(defaultModel ? { defaultModel } : {}) }
}

function toRuntimeDriver(decl) {
  const shortId = decl.id.replace(/^worker-/, '')
  return {
    id: decl.id,
    shortId,
    name: decl.name,
    description: decl.description,
    binary: decl.command,
    args: decl.args,
    ...(decl.defaultModel ? { defaultModel: decl.defaultModel } : {}),
    buildEnv() {
      const merged = { ...process.env }
      for (const [k, v] of Object.entries(decl.env || {})) {
        merged[k] = expandEnvValue(v)
      }
      return merged
    },
  }
}

export function createWorkerRegistry({
  whaleHome = resolveWhaleHome(),
  runtimeDir = resolveWhaleRuntime(),
  acpRuntime = null,
  resolveBin = resolveExecutable,
} = {}) {
  const workersDir = join(whaleHome, 'workers')
  const stateStore = createExtensionsStateStore(runtimeDir)
  const prefsPath = join(runtimeDir, 'worker-models.json')

  // Preferred model per Worker is a user choice kept in the local runtime (models change; never portable).
  function readModelPrefs() {
    try {
      const parsed = JSON.parse(readFileSync(prefsPath, 'utf8'))
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
    } catch {
      return {}
    }
  }

  function readDeclarations() {
    if (!existsSync(workersDir)) return []
    const files = readdirSync(workersDir).filter((f) => f.endsWith('.json')).sort()
    const items = []
    for (const file of files) {
      const filePath = join(workersDir, file)
      const fallbackId = file.slice(0, -5)
      try {
        const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
        const decl = validateDeclaration(parsed, fallbackId)
        const configHash = hashWorkerDriverConfig(decl)
        const trust = stateStore.evaluateTrust('workers', decl.id, configHash)
        const binPath = resolveBin(decl.command)
        const status = !trust.approved
          ? 'pending'
          : !trust.enabled
            ? 'disabled'
            : binPath
              ? 'ready'
              : 'unavailable'
        items.push({
          ...decl,
          builtin: false,
          filePath,
          configHash,
          binPath,
          status,
          ...trust,
          error: null,
        })
      } catch (err) {
        // Circuit breaker: corrupt single file never blocks others or host startup.
        items.push({
          id: fallbackId,
          name: fallbackId,
          description: '',
          command: '',
          args: [],
          env: {},
          builtin: false,
          filePath,
          configHash: '',
          binPath: null,
          status: 'error',
          approvalStatus: 'pending',
          approved: false,
          enabled: false,
          tampered: false,
          canActivate: false,
          approvedAt: null,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }
    return items
  }

  function reconcile() {
    const custom = readDeclarations()
    const activeDrivers = custom
      .filter((item) => item.canActivate && !item.error)
      .map(toRuntimeDriver)
    acpRuntime?.setCustomDrivers?.(activeDrivers)
    acpRuntime?.setModelPreferences?.(readModelPrefs())
    return custom
  }

  function list() {
    const builtins = ACP_DRIVERS.map((d) => {
      const override = d.envBinaryKey ? String(process.env[d.envBinaryKey] || '').trim() : ''
      const binPath = resolveBin(override || d.binary)
      return {
        id: d.id,
        name: d.name,
        description: d.description,
        command: d.binary,
        args: d.args,
        env: {},
        builtin: true,
        binPath,
        status: binPath ? 'ready' : 'unavailable',
        approvalStatus: 'approved',
        approved: true,
        enabled: true,
        tampered: false,
        canActivate: Boolean(binPath),
        approvedAt: null,
        error: null,
      }
    })
    const prefs = readModelPrefs()
    return [...builtins, ...readDeclarations()].map((w) => {
      const defaultModel = prefs[w.id] || w.defaultModel
      return defaultModel ? { ...w, defaultModel } : w
    })
  }

  function setDefaultModel(rawId, model) {
    const id = normalizeWorkerDriverId(rawId)
    if (!list().some((w) => w.id === id)) throw new Error(`Worker "${id}" not found`)
    const prefs = readModelPrefs()
    const clean = String(model ?? '').trim()
    if (clean) prefs[id] = clean
    else delete prefs[id]
    mkdirSync(runtimeDir, { recursive: true })
    writeFileSync(prefsPath, `${JSON.stringify(prefs, null, 2)}\n`, 'utf8')
    reconcile()
    return list().find((w) => w.id === id)
  }

  function saveWorker(rawId, rawConfig = {}, { autoApprove = false } = {}) {
    const decl = validateDeclaration({ ...rawConfig, id: rawId || rawConfig.id })
    mkdirSync(workersDir, { recursive: true })
    const filePath = join(workersDir, `${decl.id}.json`)
    const diskPayload = {
      id: decl.id,
      name: decl.name,
      description: decl.description,
      command: decl.command,
      args: decl.args,
      ...(Object.keys(decl.env).length ? { env: decl.env } : {}),
      ...(decl.defaultModel ? { defaultModel: decl.defaultModel } : {}),
    }
    writeFileSync(filePath, `${JSON.stringify(diskPayload, null, 2)}\n`, 'utf8')
    const configHash = hashWorkerDriverConfig(decl)
    if (autoApprove) stateStore.setApproved('workers', decl.id, configHash, true)
    else stateStore.setPending('workers', decl.id, configHash)
    reconcile()
    return list().find((w) => w.id === decl.id) || { ...decl, configHash }
  }

  function approve(rawId, approved = true) {
    const id = normalizeWorkerDriverId(rawId)
    const entry = readDeclarations().find((w) => w.id === id)
    if (!entry || entry.error) throw new Error(`Worker declaration "${id}" not found or invalid`)
    if (approved) stateStore.setApproved('workers', id, entry.configHash, true)
    else stateStore.setPending('workers', id, entry.configHash)
    reconcile()
    return list().find((w) => w.id === id)
  }

  function toggle(rawId, enabled) {
    const id = normalizeWorkerDriverId(rawId)
    stateStore.setEnabled('workers', id, Boolean(enabled))
    reconcile()
    return list().find((w) => w.id === id)
  }

  function remove(rawId) {
    const id = normalizeWorkerDriverId(rawId)
    if (BUILTIN_IDS.has(id)) throw new Error(`Cannot delete built-in worker "${id}"`)
    const filePath = join(workersDir, `${id}.json`)
    if (existsSync(filePath)) rmSync(filePath, { force: true })
    stateStore.removeEntry('workers', id)
    reconcile()
    return { removed: true, id }
  }

  async function probe(rawId) {
    const id = normalizeWorkerDriverId(rawId)
    const all = list()
    const item = all.find((w) => w.id === id)
    if (!item) throw new Error(`Worker "${id}" not found`)
    if (item.error) return { ok: false, id, error: item.error }
    if (!item.binPath) return { ok: false, id, error: `Executable "${item.command}" not found in PATH` }
    if (typeof acpRuntime?.probeDriver !== 'function') {
      return { ok: true, id, binPath: item.binPath }
    }
    const driver = item.builtin
      ? ACP_DRIVERS.find((d) => d.id === id)
      : toRuntimeDriver(item)
    return acpRuntime.probeDriver({ ...driver, binPath: item.binPath })
  }

  return {
    workersDir,
    reconcile,
    list,
    saveWorker,
    approve,
    toggle,
    remove,
    probe,
    setDefaultModel,
  }
}

export function workerProposeToolSpec(workerRegistryOrGetter, { approval, getApproval } = {}) {
  const requireRegistry = () => {
    const reg = typeof workerRegistryOrGetter === 'function' ? workerRegistryOrGetter() : workerRegistryOrGetter
    if (!reg) throw new Error('Worker registry is not initialized yet.')
    return reg
  }
  const resolveApproval = () => (typeof getApproval === 'function' ? getApproval() : approval) ?? null
  return {
    name: 'worker_propose',
    description: 'Propose adding an external ACP Worker into ~/.whale/workers/<id>.json (e.g. codex-acp, claude-code-acp, gemini --experimental-acp). Starts pending and requests explicit user approval before activating.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Worker slug (e.g. worker-codex or codex).' },
        name: { type: 'string', description: 'Human-facing display name (e.g. Codex CLI).' },
        description: { type: 'string', description: 'One-line capability summary.' },
        command: { type: 'string', description: 'Executable command or absolute path for ACP stdio server.' },
        args: { type: 'array', items: { type: 'string' }, description: 'CLI arguments (e.g. ["--experimental-acp"]).' },
        env: { type: 'object', additionalProperties: { type: 'string' }, description: 'Optional env overrides (supports ${HOME} expansion; never store secrets).' },
        defaultModel: { type: 'string', description: 'Optional default model id/name applied via ACP session/set_config_option.' },
        reason: { type: 'string', description: 'Why this external Worker is being added.' },
      },
      required: ['id', 'command', 'reason'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    async execute(args) {
      const workerRegistry = requireRegistry()
      const approvalSvc = resolveApproval()
      const saved = workerRegistry.saveWorker(
        args.id,
        {
          name: args.name,
          description: args.description,
          command: args.command,
          args: args.args,
          env: args.env,
          defaultModel: args.defaultModel,
        },
        { autoApprove: false },
      )
      let approved = false
      if (approvalSvc && typeof approvalSvc.request === 'function') {
        const cmdLine = [args.command, ...(args.args || [])].filter(Boolean).join(' ')
        try {
          const decision = await approvalSvc.request({
            tool: 'worker_propose',
            summary: `新增外部 Worker「${saved.name || saved.id}」(${cmdLine})`,
            reason: args.reason,
          })
          if (
            decision === 'allowed-once'
            || decision === 'approved'
            || decision?.decision === 'allowed-once'
            || decision?.decision === 'approved'
          ) {
            workerRegistry.approve(saved.id, true)
            approved = true
          }
        } catch {
          approved = false
        }
      }
      const latest = workerRegistry.list().find((w) => w.id === saved.id) || saved
      return {
        id: latest.id,
        name: latest.name,
        approved,
        status: latest.status,
        bin_found: Boolean(latest.binPath),
        file: `~/.whale/workers/${latest.id}.json`,
      }
    },
  }
}

export async function handleWorkerDriversHttp(req, res, url, { workerRegistry, readBody }) {
  const path = url.pathname
  if (!path.startsWith('/whale/worker-drivers')) return false
  const reply = (code, body) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(body))
    return true
  }
  if (!workerRegistry) return reply(503, { ok: false, error: 'Worker registry unavailable' })
  try {
    if (req.method === 'GET' && path === '/whale/worker-drivers') {
      return reply(200, { ok: true, workers: workerRegistry.list() })
    }
    if (req.method === 'POST' && path === '/whale/worker-drivers') {
      const body = await readBody(req, 32 * 1024)
      const saved = workerRegistry.saveWorker(body?.id, body, { autoApprove: body?.autoApprove !== false })
      return reply(200, { ok: true, worker: saved })
    }
    if (req.method === 'POST' && path === '/whale/worker-drivers/approve') {
      const body = await readBody(req, 16 * 1024)
      const worker = workerRegistry.approve(body?.id, body?.approved !== false)
      return reply(200, { ok: true, worker })
    }
    if (req.method === 'POST' && path === '/whale/worker-drivers/toggle') {
      const body = await readBody(req, 16 * 1024)
      const worker = workerRegistry.toggle(body?.id, Boolean(body?.enabled))
      return reply(200, { ok: true, worker })
    }
    if (req.method === 'POST' && path === '/whale/worker-drivers/model') {
      const body = await readBody(req, 16 * 1024)
      return reply(200, { ok: true, worker: workerRegistry.setDefaultModel(body?.id, body?.model) })
    }
    if (req.method === 'POST' && path === '/whale/worker-drivers/probe') {
      const body = await readBody(req, 16 * 1024)
      const result = await workerRegistry.probe(body?.id)
      return reply(200, { ok: result.ok, result })
    }
    if ((req.method === 'POST' && path === '/whale/worker-drivers/remove') || (req.method === 'DELETE' && path === '/whale/worker-drivers')) {
      const id = req.method === 'DELETE' ? url.searchParams.get('id') : (await readBody(req, 16 * 1024))?.id
      const result = workerRegistry.remove(id)
      return reply(200, { ok: true, ...result })
    }
    return reply(405, { ok: false, error: 'Method not allowed' })
  } catch (err) {
    return reply(400, { ok: false, error: err instanceof Error ? err.message : String(err) })
  }
}
