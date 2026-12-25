// Cordis plugin: Runtime MCP Registry (`<WHALE_HOME>/mcps/` + `<WHALE_RUNTIME>/extensions-state.json`).
// Keeps `<WHALE_HOME>/mcps/*.json` 100% industry-standard MCP JSON (zero proprietary fields),
// delegates live client lifecycle/credentials/probe/restart to DSH's native `ctx.mcpManager`,
// and enforces machine-local approval + configHash tamper detection + per-server circuit breaker.
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { computeConfigHash, createExtensionsStateStore } from '../../protocol/extensions-state.mjs'
import { resolveWhaleHome, resolveWhaleRuntime } from '../../protocol/whale-home.mjs'

import { defineDescriptor } from '../../protocol/manifest.mjs'

export const name = 'whale-mcp-registry'
export const manifestDescriptor = defineDescriptor({
  id: 'mcps',
  category: 'extensions',
  order: 20,
  uri: 'whale://settings/capabilities/mcp',
  summary: '外部 MCP 工具服务器的登记、审批、启停与探活',
  tools: ['mcp_propose'],
  doc: [
    '用户可在 [设置 → 能力 → MCP 服务器](whale://settings/capabilities/mcp) 管理外部 MCP。你可用 mcp_propose 提议接入新 MCP（必须经用户审批生效），配置存放在标准 mcp.json，审批状态独立记录且带防篡改校验。',
    '- `~/.whale/mcps/<name>.json` schema：`{ transport: "stdio" | "streamable-http", command?, args?, env?, cwd?, url?, headers?, startupTimeoutMs?, toolCallTimeoutMs?, closeTimeoutMs?, reconnect? }`（stdio 填 command/args，streamable-http 填 url/headers）。',
  ].join('\n'),
})

const SERVER_NAME_RE = /^[A-Za-z0-9_-]{1,32}$/
const STANDARD_FIELDS = [
  'transport',
  'command',
  'args',
  'env',
  'cwd',
  'url',
  'headers',
  'startupTimeoutMs',
  'toolCallTimeoutMs',
  'closeTimeoutMs',
  'reconnect',
]

function atomicWriteJson(filePath, data) {
  mkdirSync(resolve(filePath, '..'), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  renameSync(tmp, filePath)
}

/**
 * Validate and strip an MCP server entry down to strictly standard MCP / dsh-mcp-manager fields.
 * Never persists proprietary governance fields (`enabled`, `approvalStatus`, etc.) into MCP JSON.
 */
export function normalizeMcpEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('MCP server entry must be a JSON object')
  }
  const clean = {}
  for (const key of STANDARD_FIELDS) {
    if (raw[key] !== undefined) clean[key] = raw[key]
  }
  if (!clean.transport) {
    if (typeof clean.command === 'string' && clean.command.trim()) clean.transport = 'stdio'
    else if (typeof clean.url === 'string' && clean.url.trim()) clean.transport = 'streamable-http'
  }
  if (clean.transport === 'stdio') {
    if (typeof clean.command !== 'string' || !clean.command.trim()) {
      throw new Error('stdio MCP server requires a non-empty string "command"')
    }
    if (clean.args !== undefined && (!Array.isArray(clean.args) || !clean.args.every((a) => typeof a === 'string'))) {
      throw new Error('stdio MCP server "args" must be an array of strings')
    }
    delete clean.url
    delete clean.headers
  } else if (clean.transport === 'streamable-http') {
    if (typeof clean.url !== 'string' || !/^https?:\/\//i.test(clean.url.trim())) {
      throw new Error('streamable-http MCP server requires an http(s):// "url"')
    }
    delete clean.command
    delete clean.args
    delete clean.env
    delete clean.cwd
  } else {
    throw new Error(`Unsupported MCP transport: ${String(clean.transport || '(missing)')}`)
  }
  return clean
}

export function createMcpRegistryService(options = {}) {
  const whaleHome = options.whaleHome || resolveWhaleHome(options)
  const mcpsDir = resolve(options.mcpsDir || join(whaleHome, 'mcps'))
  const runtimeDir = resolve(options.runtimeDir || resolveWhaleRuntime(options))
  const stateStore = options.stateStore || createExtensionsStateStore(runtimeDir)

  let mcpManager = options.mcpManager || null
  const activeHandles = new Map() // serverName -> { hash, dispose }
  const loadErrors = new Map() // serverName -> string

  function scanDisk() {
    const entries = new Map() // serverName -> { entry, source, hash }
    const parseErrors = new Map() // serverName -> string

    if (!existsSync(mcpsDir)) return { entries, parseErrors }

    // 1. Standard aggregate file: <WHALE_HOME>/mcps/mcp.json ({ mcpServers: { ... } })
    const aggregatePath = join(mcpsDir, 'mcp.json')
    if (existsSync(aggregatePath)) {
      try {
        const parsed = JSON.parse(readFileSync(aggregatePath, 'utf8'))
        const servers = parsed?.mcpServers
        if (servers && typeof servers === 'object' && !Array.isArray(servers)) {
          for (const [rawName, rawEntry] of Object.entries(servers)) {
            if (!SERVER_NAME_RE.test(rawName)) {
              parseErrors.set(rawName || 'mcp.json', `Invalid MCP server name: "${rawName}"`)
              continue
            }
            try {
              const entry = normalizeMcpEntry(rawEntry)
              entries.set(rawName, { entry, source: 'mcp.json', hash: computeConfigHash(entry) })
            } catch (err) {
              parseErrors.set(rawName, err instanceof Error ? err.message : String(err))
            }
          }
        }
      } catch (err) {
        parseErrors.set('mcp.json', `Failed to parse mcp.json: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    // 2. Individual standard files: <WHALE_HOME>/mcps/<name>.json (overrides mcp.json on same name)
    let dirEntries = []
    try { dirEntries = readdirSync(mcpsDir, { withFileTypes: true }) } catch { dirEntries = [] }
    for (const ent of dirEntries) {
      if (!ent.isFile() || !ent.name.endsWith('.json') || ent.name === 'mcp.json' || ent.name.startsWith('.')) continue
      const serverName = ent.name.slice(0, -5)
      if (!SERVER_NAME_RE.test(serverName)) {
        parseErrors.set(serverName, `Invalid MCP server filename: "${ent.name}"`)
        continue
      }
      try {
        const raw = JSON.parse(readFileSync(join(mcpsDir, ent.name), 'utf8'))
        const entry = normalizeMcpEntry(raw)
        entries.set(serverName, { entry, source: ent.name, hash: computeConfigHash(entry) })
        parseErrors.delete(serverName)
      } catch (err) {
        parseErrors.set(serverName, err instanceof Error ? err.message : String(err))
      }
    }

    return { entries, parseErrors }
  }

  function disposeHandle(serverName) {
    const existing = activeHandles.get(serverName)
    if (!existing) return
    activeHandles.delete(serverName)
    try {
      existing.dispose?.()
    } catch {
      // Best-effort cleanup; never crash reconciliation.
    }
  }

  function reconcile() {
    loadErrors.clear()
    const { entries, parseErrors } = scanDisk()
    for (const [k, msg] of parseErrors.entries()) loadErrors.set(k, msg)

    // Unload servers removed from disk or failed to parse
    for (const activeName of [...activeHandles.keys()]) {
      if (!entries.has(activeName)) disposeHandle(activeName)
    }

    // Reconcile each valid disk entry against trust store + mcpManager
    for (const [serverName, { entry, hash }] of entries.entries()) {
      const trust = stateStore.evaluateTrust('mcps', serverName, hash)
      if (!trust.canActivate) {
        disposeHandle(serverName)
        continue
      }
      if (!mcpManager || typeof mcpManager.register !== 'function') continue
      const active = activeHandles.get(serverName)
      if (active && active.hash === hash) continue
      if (active) disposeHandle(serverName)
      try {
        const dispose = mcpManager.register(serverName, entry)
        activeHandles.set(serverName, { hash, dispose: typeof dispose === 'function' ? dispose : () => {} })
      } catch (err) {
        loadErrors.set(serverName, err instanceof Error ? err.message : String(err))
      }
    }
  }

  const service = {
    mcpsDir,
    runtimeDir,
    stateStore,

    attachMcpManager(manager) {
      mcpManager = manager || null
      if (!mcpManager) {
        for (const key of [...activeHandles.keys()]) disposeHandle(key)
        return
      }
      reconcile()
    },

    reconcile,

    list() {
      const { entries, parseErrors } = scanDisk()
      const liveMap = new Map()
      if (mcpManager && typeof mcpManager.list === 'function') {
        try {
          for (const item of mcpManager.list()) {
            if (item?.name) liveMap.set(item.name, item)
          }
        } catch {
          // Ignore manager read error; fall back to local state.
        }
      }

      const items = []
      const seen = new Set()

      for (const [serverName, { entry, source, hash }] of entries.entries()) {
        seen.add(serverName)
        const trust = stateStore.evaluateTrust('mcps', serverName, hash)
        const live = liveMap.get(serverName)
        const err = loadErrors.get(serverName) || null
        let status = 'pending'
        if (err) status = 'error'
        else if (!trust.approved) status = trust.tampered ? 'tampered' : 'pending'
        else if (!trust.enabled) status = 'disabled'
        else if (live?.status?.state) status = live.status.state
        else status = activeHandles.has(serverName) ? 'registered' : 'approved'

        items.push({
          name: serverName,
          source,
          entry,
          configHash: hash,
          approvalStatus: trust.approvalStatus,
          approved: trust.approved,
          enabled: trust.enabled,
          tampered: trust.tampered,
          approvedAt: trust.approvedAt,
          status,
          liveStatus: live?.status ?? null,
          lastError: err || (live?.status?.state === 'failed' ? live.status.lastError || null : null),
        })
      }

      for (const [errName, errMsg] of parseErrors.entries()) {
        if (seen.has(errName)) continue
        items.push({
          name: errName,
          source: errName.endsWith('.json') ? errName : `${errName}.json`,
          entry: null,
          configHash: null,
          approvalStatus: 'pending',
          approved: false,
          enabled: false,
          tampered: false,
          approvedAt: null,
          status: 'error',
          liveStatus: null,
          lastError: errMsg,
        })
      }

      return items.sort((a, b) => a.name.localeCompare(b.name))
    },

    /** Write standard MCP JSON to `<mcpsDir>/<name>.json` and update trust store. */
    saveServer(serverName, rawEntry, { autoApprove = true } = {}) {
      if (!SERVER_NAME_RE.test(String(serverName || ''))) {
        throw new Error(`Invalid MCP server name: "${serverName}" (expected [A-Za-z0-9_-]{1,32})`)
      }
      const cleanEntry = normalizeMcpEntry(rawEntry)
      const hash = computeConfigHash(cleanEntry)
      const filePath = join(mcpsDir, `${serverName}.json`)
      atomicWriteJson(filePath, cleanEntry)
      if (autoApprove) stateStore.setApproved('mcps', serverName, hash, true)
      else stateStore.setPending('mcps', serverName, hash)
      reconcile()
      return service.list().find((item) => item.name === serverName) || null
    },

    approveServer(serverName, approved = true) {
      const { entries } = scanDisk()
      const found = entries.get(serverName)
      if (!found) throw new Error(`MCP server not found: ${serverName}`)
      if (approved) stateStore.setApproved('mcps', serverName, found.hash, true)
      else stateStore.setPending('mcps', serverName, found.hash)
      reconcile()
      return service.list().find((item) => item.name === serverName) || null
    },

    toggleServer(serverName, enabled) {
      const { entries } = scanDisk()
      const found = entries.get(serverName)
      if (!found) throw new Error(`MCP server not found: ${serverName}`)
      const trust = stateStore.evaluateTrust('mcps', serverName, found.hash)
      if (!trust.approved) throw new Error(`MCP server "${serverName}" must be approved before toggling`)
      stateStore.setEnabled('mcps', serverName, Boolean(enabled))
      reconcile()
      return service.list().find((item) => item.name === serverName) || null
    },

    removeServer(serverName) {
      if (!SERVER_NAME_RE.test(String(serverName || ''))) {
        throw new Error(`Invalid MCP server name: "${serverName}"`)
      }
      disposeHandle(serverName)
      const singlePath = join(mcpsDir, `${serverName}.json`)
      if (existsSync(singlePath)) unlinkSync(singlePath)
      const aggregatePath = join(mcpsDir, 'mcp.json')
      if (existsSync(aggregatePath)) {
        try {
          const parsed = JSON.parse(readFileSync(aggregatePath, 'utf8'))
          if (parsed?.mcpServers && Object.prototype.hasOwnProperty.call(parsed.mcpServers, serverName)) {
            delete parsed.mcpServers[serverName]
            atomicWriteJson(aggregatePath, parsed)
          }
        } catch {
          // Keep aggregate file untouched if unreadable.
        }
      }
      stateStore.removeEntry('mcps', serverName)
      reconcile()
      return { removed: true, name: serverName }
    },

    async probeServer(serverName) {
      if (!mcpManager || typeof mcpManager.probe !== 'function') {
        throw new Error('MCP manager probe unavailable')
      }
      return mcpManager.probe(serverName)
    },

    async restartServer(serverName) {
      if (!mcpManager || typeof mcpManager.restart !== 'function') {
        throw new Error('MCP manager restart unavailable')
      }
      return mcpManager.restart(serverName)
    },

    dispose() {
      for (const key of [...activeHandles.keys()]) disposeHandle(key)
    },
  }

  return service
}

export async function handleMcpHttp(req, res, url, { mcpRegistry, readBody } = {}) {
  const isBase = url.pathname === '/whale/mcps' && ['GET', 'POST', 'DELETE'].includes(req.method)
  const isApprove = req.method === 'POST' && url.pathname === '/whale/mcps/approve'
  const isToggle = req.method === 'POST' && url.pathname === '/whale/mcps/toggle'
  const isProbe = req.method === 'POST' && url.pathname === '/whale/mcps/probe'
  const isRestart = req.method === 'POST' && url.pathname === '/whale/mcps/restart'
  const isRemove = req.method === 'POST' && url.pathname === '/whale/mcps/remove'
  if (!isBase && !isApprove && !isToggle && !isProbe && !isRestart && !isRemove) return false

  const reply = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
    return true
  }

  if (!mcpRegistry) return reply(503, { ok: false, error: 'MCP registry unavailable' })

  try {
    if (isBase && req.method === 'GET') {
      mcpRegistry.reconcile()
      return reply(200, { ok: true, servers: mcpRegistry.list() })
    }
    if (isBase && req.method === 'DELETE') {
      const serverName = String(url.searchParams.get('name') || '').trim()
      if (!serverName) return reply(400, { ok: false, error: 'Missing server name' })
      return reply(200, { ok: true, ...mcpRegistry.removeServer(serverName) })
    }
    const input = await readBody(req, 64 * 1024)
    if (isBase && req.method === 'POST') {
      const serverName = String(input?.name || '').trim()
      const entry = input?.entry
      if (!serverName || !entry) return reply(400, { ok: false, error: 'Missing server name or entry' })
      const saved = mcpRegistry.saveServer(serverName, entry, { autoApprove: input?.pending !== true })
      return reply(200, { ok: true, server: saved })
    }
    if (isApprove) {
      const serverName = String(input?.name || '').trim()
      if (!serverName || typeof input?.approved !== 'boolean') return reply(400, { ok: false, error: 'Missing name or boolean approved' })
      return reply(200, { ok: true, server: mcpRegistry.approveServer(serverName, input.approved) })
    }
    if (isToggle) {
      const serverName = String(input?.name || '').trim()
      if (!serverName || typeof input?.enabled !== 'boolean') return reply(400, { ok: false, error: 'Missing name or boolean enabled' })
      return reply(200, { ok: true, server: mcpRegistry.toggleServer(serverName, input.enabled) })
    }
    if (isProbe) {
      const serverName = String(input?.name || '').trim()
      if (!serverName) return reply(400, { ok: false, error: 'Missing server name' })
      const result = await mcpRegistry.probeServer(serverName)
      return reply(200, { ok: true, name: serverName, probe: result })
    }
    if (isRestart) {
      const serverName = String(input?.name || '').trim()
      if (!serverName) return reply(400, { ok: false, error: 'Missing server name' })
      const result = await mcpRegistry.restartServer(serverName)
      return reply(200, { ok: true, name: serverName, result })
    }
    if (isRemove) {
      const serverName = String(input?.name || '').trim()
      if (!serverName) return reply(400, { ok: false, error: 'Missing server name' })
      return reply(200, { ok: true, ...mcpRegistry.removeServer(serverName) })
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const status = /not found/i.test(msg) ? 404 : /unavailable/i.test(msg) ? 503 : 400
    return reply(status, { ok: false, error: msg })
  }
  return false
}

export function mcpToolSpecs(mcpRegistry, { approval } = {}) {
  return [
    {
      name: 'mcp_propose',
      description: 'Propose adding a standard MCP server into ~/.whale/mcps/<name>.json. Always starts pending and requests explicit user approval before activating.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Server slug ([A-Za-z0-9_-]{1,32}), e.g. github.' },
          transport: { type: 'string', enum: ['stdio', 'streamable-http'], description: 'MCP transport type.' },
          command: { type: 'string', description: 'Executable command for stdio transport.' },
          args: { type: 'array', items: { type: 'string' }, description: 'Arguments for stdio transport.' },
          env: { type: 'object', additionalProperties: { type: 'string' }, description: 'Environment variables (use ${credential:REF} for secrets).' },
          url: { type: 'string', description: 'Endpoint URL for streamable-http transport.' },
          headers: { type: 'object', additionalProperties: { type: 'string' }, description: 'HTTP headers (use ${credential:REF} for tokens).' },
          reason: { type: 'string', description: 'Why this MCP server is needed.' },
        },
        required: ['name', 'transport', 'reason'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
      },
      async execute(args) {
        const entry = {
          transport: args.transport,
          ...(args.command ? { command: args.command } : {}),
          ...(args.args ? { args: args.args } : {}),
          ...(args.env ? { env: args.env } : {}),
          ...(args.url ? { url: args.url } : {}),
          ...(args.headers ? { headers: args.headers } : {}),
        }
        const saved = mcpRegistry.saveServer(args.name, entry, { autoApprove: false })
        let approved = false
        if (approval && typeof approval.request === 'function') {
          const target = args.transport === 'stdio'
            ? [args.command, ...(args.args || [])].filter(Boolean).join(' ')
            : args.url
          try {
            const decision = await approval.request({
              tool: 'mcp_propose',
              summary: `新增 MCP 服务器「${args.name}」(${args.transport}: ${target})`,
              reason: args.reason,
            })
            if (decision === 'allowed-once' || decision === 'approved' || decision?.decision === 'allowed-once' || decision?.decision === 'approved') {
              const activated = mcpRegistry.approveServer(args.name, true)
              approved = Boolean(activated?.approved)
              return { ok: true, name: args.name, approved, status: activated?.status ?? 'approved' }
            }
          } catch {
            // Fall through as pending so user can still approve in Settings.
          }
        }
        return { ok: true, name: args.name, approved, status: saved?.status ?? 'pending' }
      },
    },
  ]
}

export function apply(ctx, config = {}) {
  const service = createMcpRegistryService(config)
  if (typeof ctx.provide === 'function') ctx.provide('mcpRegistry', service)
  else ctx.mcpRegistry = service

  if (typeof ctx.inject === 'function') {
    ctx.inject(['mcpManager'], (scoped) => {
      service.attachMcpManager(scoped.mcpManager)
      return () => service.attachMcpManager(null)
    })
    ctx.inject(['whaleHttp'], (scoped) => scoped.whaleHttp.register(
      (req, res, url, { readBody }) => handleMcpHttp(req, res, url, { mcpRegistry: service, readBody }),
    ))
    ctx.inject(['manifest'], (scoped) => scoped.manifest.register({
      ...manifestDescriptor,
      state: () => {
        const list = service.list?.() ?? []
        return {
          total: list.length,
          servers: list.map((s) => ({
            id: s.id,
            enabled: Boolean(s.enabled),
            approved: Boolean(s.approved),
            status: s.status || 'unknown',
          })),
        }
      },
    }))
  } else {
    if (ctx.mcpManager) service.attachMcpManager(ctx.mcpManager)
    if (ctx.whaleHttp?.register) {
      ctx.whaleHttp.register((req, res, url, { readBody }) => handleMcpHttp(req, res, url, { mcpRegistry: service, readBody }))
    }
  }

  ctx.on?.('dispose', () => service.dispose())
  return service
}
