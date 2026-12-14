// Gateway Channel Registry: scans `<WHALE_HOME>/channels/*.json`, resolves `secretRefs` from
// machine-local `secrets.json`, enforces `<WHALE_RUNTIME>/extensions-state.json` approval &
// configHash tamper protection, and hot-registers/unregisters built-in adapters (`feishu`, `webhook`).
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { computeConfigHash, createExtensionsStateStore } from '../protocol/extensions-state.mjs'
import { resolveWhaleHome, resolveWhaleRuntime } from '../protocol/whale-home.mjs'
import { createFeishuChannelAdapter } from './adapters/channel-feishu.mjs'
import { createFeishuTransport } from './adapters/feishu-transport.mjs'
import { createWebhookChannelAdapter } from './adapters/channel-webhook.mjs'

const CHANNEL_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/i
const BUILTIN_ADAPTERS = new Set(['webhook', 'feishu'])

function atomicWriteJson(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  renameSync(tmp, filePath)
}

function readSecretsFile(secretsPath) {
  if (!secretsPath || !existsSync(secretsPath)) return {}
  try {
    const parsed = JSON.parse(readFileSync(secretsPath, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

export function normalizeChannelConfig(raw, fallbackId = '') {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Channel config must be a JSON object')
  }
  const id = String(raw.id || fallbackId || '').trim()
  if (!CHANNEL_ID_RE.test(id)) {
    throw new Error(`Invalid channel id: "${id}"`)
  }
  const adapter = String(raw.adapter || '').trim()
  if (!BUILTIN_ADAPTERS.has(adapter)) {
    throw new Error(`Unsupported channel adapter: "${adapter || '(missing)'}" (supported: ${[...BUILTIN_ADAPTERS].join(', ')})`)
  }
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id
  const config = raw.config && typeof raw.config === 'object' && !Array.isArray(raw.config) ? raw.config : {}
  const secretRefs = {}
  if (raw.secretRefs && typeof raw.secretRefs === 'object' && !Array.isArray(raw.secretRefs)) {
    for (const [k, v] of Object.entries(raw.secretRefs)) {
      if (typeof v === 'string' && v.trim()) secretRefs[k] = v.trim()
    }
  }
  return { id, adapter, name, config, secretRefs }
}

export function createChannelRegistry({
  whaleHome = '',
  channelsDir = '',
  runtimeDir = '',
  dataDir = '',
  secretsPath = '',
  stateStore = null,
  registerChannel,
  unregisterChannel,
  fetchImpl = globalThis.fetch,
} = {}) {
  const effectiveHome = whaleHome || resolveWhaleHome()
  const effectiveChannelsDir = resolve(channelsDir || join(effectiveHome, 'channels'))
  const effectiveRuntimeDir = resolve(runtimeDir || resolveWhaleRuntime({ dataDir }))
  const effectiveSecretsPath = secretsPath || (dataDir ? join(dataDir, 'secrets.json') : join(effectiveRuntimeDir, '..', 'secrets.json'))
  const trustStore = stateStore || createExtensionsStateStore(effectiveRuntimeDir)

  const activeChannels = new Map() // id -> { hash, unregister }
  const loadErrors = new Map() // id -> string

  function resolveSecrets(secretRefs = {}) {
    const bag = readSecretsFile(effectiveSecretsPath)
    const out = {}
    const missing = []
    for (const [field, refName] of Object.entries(secretRefs)) {
      const val = bag[refName] ?? process.env[refName]
      if (typeof val === 'string' && val.trim()) out[field] = val.trim()
      else missing.push(refName)
    }
    return { secrets: out, missing }
  }

  function writeSecrets(updates) {
    if (!updates || typeof updates !== 'object') return
    const bag = readSecretsFile(effectiveSecretsPath)
    let changed = false
    for (const [refName, val] of Object.entries(updates)) {
      if (typeof refName !== 'string' || !refName.trim()) continue
      if (typeof val === 'string' && val.trim()) {
        bag[refName.trim()] = val.trim()
        changed = true
      }
    }
    if (changed) atomicWriteJson(effectiveSecretsPath, bag)
  }

  function scanDisk() {
    const entries = new Map() // id -> { spec, source, hash }
    const parseErrors = new Map()
    if (!existsSync(effectiveChannelsDir)) return { entries, parseErrors }

    let files = []
    try { files = readdirSync(effectiveChannelsDir, { withFileTypes: true }) } catch { files = [] }
    for (const ent of files) {
      if (!ent.isFile() || !ent.name.endsWith('.json') || ent.name.startsWith('.')) continue
      // COMPAT(remove-by: 0.13.0): pre-0.13 feishu-setup.mjs stores legacy pairing/credential files
      // (`feishu-setup.json`, `feishu-credentials.json`, and adapter-less `feishu.json`)
      // in ~/.whale/channels/. Remove once feishu-setup migrates to standard adapter:'feishu' schema.
      if (ent.name === 'feishu-setup.json' || ent.name === 'feishu-credentials.json') continue
      const fallbackId = ent.name.slice(0, -5)
      try {
        const raw = JSON.parse(readFileSync(join(effectiveChannelsDir, ent.name), 'utf8'))
        if (ent.name === 'feishu.json' && raw && typeof raw === 'object' && !raw.adapter) continue
        const spec = normalizeChannelConfig(raw, fallbackId)
        entries.set(spec.id, { spec, source: ent.name, hash: computeConfigHash(spec) })
      } catch (err) {
        parseErrors.set(fallbackId, err instanceof Error ? err.message : String(err))
      }
    }
    return { entries, parseErrors }
  }

  function buildAdapter(spec, secrets) {
    if (spec.adapter === 'webhook') {
      return createWebhookChannelAdapter({
        id: spec.id,
        name: spec.name,
        config: spec.config,
        secrets,
        fetchImpl,
      })
    }
    if (spec.adapter === 'feishu') {
      const appId = String(spec.config?.appId || '').trim()
      const appSecret = String(secrets.appSecret || '').trim()
      if (!appId || !appSecret) {
        throw new Error('Feishu channel requires config.appId and secretRefs.appSecret')
      }
      return createFeishuChannelAdapter({
        id: spec.id,
        appId,
        appSecret,
        transport: createFeishuTransport({ appId, appSecret }),
      })
    }
    throw new Error(`Unsupported channel adapter: ${spec.adapter}`)
  }

  async function deactivate(id) {
    const active = activeChannels.get(id)
    if (!active) return
    activeChannels.delete(id)
    try {
      if (typeof active.unregister === 'function') await active.unregister()
      else if (typeof unregisterChannel === 'function') await unregisterChannel(id)
    } catch {
      // Best-effort cleanup.
    }
  }

  async function reconcile() {
    loadErrors.clear()
    const { entries, parseErrors } = scanDisk()
    for (const [k, msg] of parseErrors.entries()) loadErrors.set(k, msg)

    for (const activeId of [...activeChannels.keys()]) {
      if (!entries.has(activeId)) await deactivate(activeId)
    }

    for (const [id, { spec, hash }] of entries.entries()) {
      const trust = trustStore.evaluateTrust('channels', id, hash)
      if (!trust.canActivate) {
        await deactivate(id)
        continue
      }
      const { secrets, missing } = resolveSecrets(spec.secretRefs)
      if (missing.length > 0) {
        await deactivate(id)
        loadErrors.set(id, `waiting-credentials: ${missing.join(', ')}`)
        continue
      }
      const active = activeChannels.get(id)
      if (active && active.hash === hash) continue
      if (active) await deactivate(id)
      try {
        const adapter = buildAdapter(spec, secrets)
        const unregister = typeof registerChannel === 'function' ? await registerChannel(adapter) : null
        activeChannels.set(id, { hash, unregister })
      } catch (err) {
        loadErrors.set(id, err instanceof Error ? err.message : String(err))
      }
    }
  }

  const service = {
    channelsDir: effectiveChannelsDir,
    runtimeDir: effectiveRuntimeDir,
    secretsPath: effectiveSecretsPath,
    reconcile,

    list() {
      const { entries, parseErrors } = scanDisk()
      const items = []
      const seen = new Set()

      for (const [id, { spec, source, hash }] of entries.entries()) {
        seen.add(id)
        const trust = trustStore.evaluateTrust('channels', id, hash)
        const { missing } = resolveSecrets(spec.secretRefs)
        const err = loadErrors.get(id) || null
        let status = 'pending'
        if (err && err.startsWith('waiting-credentials:')) status = 'waiting-credentials'
        else if (err) status = 'error'
        else if (!trust.approved) status = trust.tampered ? 'tampered' : 'pending'
        else if (!trust.enabled) status = 'disabled'
        else if (missing.length > 0) status = 'waiting-credentials'
        else status = activeChannels.has(id) ? 'connected' : 'approved'

        items.push({
          id,
          adapter: spec.adapter,
          name: spec.name,
          source,
          config: spec.config,
          secretRefs: spec.secretRefs,
          missingSecrets: missing,
          configHash: hash,
          approvalStatus: trust.approvalStatus,
          approved: trust.approved,
          enabled: trust.enabled,
          tampered: trust.tampered,
          approvedAt: trust.approvedAt,
          status,
          lastError: err,
        })
      }

      for (const [errId, errMsg] of parseErrors.entries()) {
        if (seen.has(errId)) continue
        items.push({
          id: errId,
          adapter: 'unknown',
          name: errId,
          source: `${errId}.json`,
          config: null,
          secretRefs: {},
          missingSecrets: [],
          configHash: null,
          approvalStatus: 'pending',
          approved: false,
          enabled: false,
          tampered: false,
          approvedAt: null,
          status: 'error',
          lastError: errMsg,
        })
      }

      return items.sort((a, b) => a.id.localeCompare(b.id))
    },

    async saveChannel(rawSpec, { autoApprove = true, secrets = null } = {}) {
      const spec = normalizeChannelConfig(rawSpec)
      const hash = computeConfigHash(spec)
      if (secrets) writeSecrets(secrets)
      atomicWriteJson(join(effectiveChannelsDir, `${spec.id}.json`), spec)
      if (autoApprove) trustStore.setApproved('channels', spec.id, hash, true)
      else trustStore.setPending('channels', spec.id, hash)
      await reconcile()
      return service.list().find((item) => item.id === spec.id) || null
    },

    async approveChannel(id, approved = true) {
      const { entries } = scanDisk()
      const found = entries.get(id)
      if (!found) throw new Error(`Channel not found: ${id}`)
      if (approved) trustStore.setApproved('channels', id, found.hash, true)
      else trustStore.setPending('channels', id, found.hash)
      await reconcile()
      return service.list().find((item) => item.id === id) || null
    },

    async toggleChannel(id, enabled) {
      const { entries } = scanDisk()
      const found = entries.get(id)
      if (!found) throw new Error(`Channel not found: ${id}`)
      const trust = trustStore.evaluateTrust('channels', id, found.hash)
      if (!trust.approved) throw new Error(`Channel "${id}" must be approved before toggling`)
      trustStore.setEnabled('channels', id, Boolean(enabled))
      await reconcile()
      return service.list().find((item) => item.id === id) || null
    },

    async removeChannel(id) {
      if (!CHANNEL_ID_RE.test(String(id || ''))) throw new Error(`Invalid channel id: "${id}"`)
      await deactivate(id)
      const filePath = join(effectiveChannelsDir, `${id}.json`)
      if (existsSync(filePath)) unlinkSync(filePath)
      trustStore.removeEntry('channels', id)
      await reconcile()
      return { removed: true, id }
    },

    async stop() {
      for (const id of [...activeChannels.keys()]) await deactivate(id)
    },
  }

  return service
}
