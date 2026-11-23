// Cordis host plugin: provides ctx.extensions (self-extensible Capability & Trigger registry).
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { join, dirname, basename } from 'node:path'
import { existsSync, realpathSync } from 'node:fs'
import { mkdir, readFile, writeFile, rename, appendFile } from 'node:fs/promises'
import { consumeCapabilityReceipt } from '../../protocol/confirmation.mjs'
import { extensionVersion, isActiveExtension } from '../../protocol/extension.mjs'
import {
  EXTENSION_KINDS,
  CAPABILITY_TRANSPORTS,
  validateExtensionManifest,
  renderCapabilityBrief,
} from '../../protocol/extension.mjs'

export { EXTENSION_KINDS, CAPABILITY_TRANSPORTS, validateExtensionManifest, renderCapabilityBrief }

function canonicalPath(path) {
  try {
    return realpathSync(path)
  } catch {
    try {
      return join(realpathSync(dirname(path)), basename(path))
    } catch {
      return path
    }
  }
}

export function defaultDataHome(config = {}) {
  if (config?.dataDir) return canonicalPath(config.dataDir)
  if (process.env.WHALE_HOME) return canonicalPath(process.env.WHALE_HOME)
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
  const legacy = join(dshHome, 'whale-girl')
  return canonicalPath(existsSync(legacy) ? legacy : join(homedir(), 'WhaleGirl', 'home'))
}

export class ExtensionRegistry {
  constructor(home) {
    this.home = home
    this.path = join(home, 'extensions', 'index.json')
    this.tail = Promise.resolve()
    this.listeners = new Set()
  }

  /** Called after every stored change, so the trigger scheduler can re-arm without polling. */
  onChange(listener) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async readRaw() {
    let raw
    try {
      raw = await readFile(this.path, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return { version: 1, items: [] }
      throw error
    }
    const parsed = JSON.parse(raw)
    return {
      version: Number(parsed?.version || 1),
      items: Array.isArray(parsed?.items) ? parsed.items : [],
    }
  }

  change(fn) {
    let changed = false
    const run = this.tail.then(async () => {
      const state = await this.readRaw()
      const before = JSON.stringify(state)
      for (const item of state.items) {
        if (!item.status) {
          const normalized = validateExtensionManifest(item)
          Object.assign(item, normalized, { status: ['mcp', 'cli'].includes(normalized.transport) ? 'proposed' : 'active', grantedBy: 'legacy' })
          await this.record(item, item.status === 'active' ? 'activated' : 'proposed', { actor: 'legacy' })
        }
        if (item.expiresAt && Date.parse(item.expiresAt) <= Date.now() && !['expired', 'revoked', 'rejected'].includes(item.status)) {
          item.status = 'expired'
          await this.record(item, 'expired', { actor: 'host' })
        }
      }
      const result = await fn(state)
      changed = JSON.stringify(state) !== before
      await mkdir(dirname(this.path), { recursive: true })
      const temp = `${this.path}.tmp.${process.pid}.${Date.now()}`
      await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
      await rename(temp, this.path)
      return result
    })
    this.tail = run.catch(() => {})
    run.then(() => { if (changed) for (const listener of this.listeners) { try { listener() } catch { /* listeners never break the ledger */ } } }, () => {})
    return run
  }

  async record(item, transition, { actor = 'host', cardId = null, reason } = {}) {
    await mkdir(dirname(this.path), { recursive: true })
    await appendFile(join(dirname(this.path), 'ledger.jsonl'), `${JSON.stringify({ id: item.id, at: new Date().toISOString(), transition, actor, cardId, riskLevel: item.riskLevel, scope: item.scope, expiresAt: item.expiresAt, reason })}\n`)
  }

  read() { return this.change((state) => structuredClone(state)) }

  async readLedger() {
    await this.read()
    try { return (await readFile(join(dirname(this.path), 'ledger.jsonl'), 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse) }
    catch (error) { if (error.code === 'ENOENT') return []; throw error }
  }

  async list({ kind, transport } = {}) {
    await this.tail
    const { items } = await this.read()
    return items.filter((item) => {
      if (kind && item.kind !== kind) return false
      if (transport && item.transport !== transport) return false
      return true
    })
  }

  async get(id) {
    const items = await this.list()
    return items.find((item) => item.id === id) ?? null
  }

  register(rawManifest) {
    // `source` is not hers to claim: a registration from a tool call is always self-made.
    const manifest = validateExtensionManifest({ ...rawManifest, source: undefined })
    return this.change(async (state) => {
      const idx = state.items.findIndex((item) => item.id === manifest.id)
      manifest.status = 'proposed'
      manifest.grantVersion = randomUUID()
      manifest.grantedBy = null
      manifest.health = null
      if (idx >= 0) {
        await this.record(state.items[idx], 'superseded')
        state.items[idx] = { ...manifest, updatedAt: new Date().toISOString() }
        await this.record(manifest, 'proposed')
        return structuredClone(state.items[idx])
      }
      state.items.push(manifest)
      await this.record(manifest, 'proposed')
      return structuredClone(manifest)
    })
  }

  /**
   * Host-only: put an extension shipped with the product in effect. Same ledger and record as a
   * self-registered one, marked `source: 'built-in'`; the permission comes from the product, so no
   * confirmation card is raised. The user revokes or removes it like any other.
   */
  install(rawManifest) {
    const manifest = validateExtensionManifest({ ...rawManifest, source: 'built-in' })
    return this.change(async (state) => {
      const idx = state.items.findIndex((item) => item.id === manifest.id)
      const now = new Date().toISOString()
      Object.assign(manifest, { status: 'active', grantVersion: randomUUID(), grantedBy: 'built-in', health: { ok: true, checkedAt: now } })
      if (idx >= 0) {
        await this.record(state.items[idx], 'superseded', { actor: 'built-in' })
        state.items[idx] = { ...manifest, updatedAt: now }
      } else state.items.push(manifest)
      await this.record(manifest, 'activated', { actor: 'built-in' })
      return structuredClone(manifest)
    })
  }

  approve(id, receipt) {
    return this.change(async (state) => {
      const item = state.items.find((entry) => entry.id === id)
      if (!item || item.status !== 'proposed') throw new Error('Extension is not proposed')
      const source = consumeCapabilityReceipt(receipt, extensionVersion(item))
      item.status = 'approved'
      item.grantedBy = source.actor
      await this.record(item, 'approved', source)
      let error = null
      if (item.transport === 'mcp') {
        let endpoint = false
        try { endpoint = ['http:', 'https:'].includes(new URL(item.endpoint).protocol) } catch {}
        if (!endpoint && !item.entrypoint?.trim()) error = 'MCP requires an HTTP endpoint or entrypoint'
      }
      item.health = { ok: !error, checkedAt: new Date().toISOString(), ...(error ? { error } : {}) }
      if (!error) { item.status = 'active'; await this.record(item, 'activated', source) }
      return structuredClone(item)
    })
  }

  transition(id, status, source) {
    if (!['rejected', 'revoked'].includes(status)) throw new Error('Unsupported extension transition')
    return this.change(async (state) => {
      const item = state.items.find((entry) => entry.id === id)
      if (!item) throw new Error('Unknown extension')
      item.status = status
      await this.record(item, status, source)
      return structuredClone(item)
    })
  }

  reject(id, reason) { return this.transition(id, 'rejected', typeof reason === 'object' ? reason : { reason }) }
  revoke(id, source = {}) { return this.transition(id, 'revoked', source) }

  async unregister(id) {
    if (await this.get(id)) await this.revoke(id)
    return this.change((state) => {
      const before = state.items.length
      state.items = state.items.filter((item) => item.id !== id)
      return { removed: state.items.length < before, id }
    })
  }

  /**
   * Resolve capability manifests and a harness-agnostic prompt brief for a Task's
   * `requiredCapabilities`, enabling heterogeneous Workers to invoke newly extended tools.
   */
  async resolveForTask(taskOrIds) {
    const ids = Array.isArray(taskOrIds)
      ? taskOrIds
      : Array.isArray(taskOrIds?.requiredCapabilities)
        ? taskOrIds.requiredCapabilities
        : []
    if (!ids.length) return { capabilities: [], brief: '' }
    const all = await this.list()
    const wanted = new Set(ids.map((id) => String(id).trim()).filter(Boolean))
    const capabilities = all.filter((item) => wanted.has(item.id) && item.kind !== 'trigger' && isActiveExtension(item)
      && (item.scope.type === 'global' || (!Array.isArray(taskOrIds) && item.scope.taskId === taskOrIds?.id)))
    const brief = capabilities.map(renderCapabilityBrief).join('\n')
    return { capabilities, brief }
  }
}

const registries = new Map()
export function extensionRegistryFor(home) {
  let reg = registries.get(home)
  if (!reg) {
    reg = new ExtensionRegistry(home)
    registries.set(home, reg)
  }
  return reg
}

export const name = 'whale-extensions'

export function apply(ctx, config = {}) {
  const home = defaultDataHome(config)
  const reg = extensionRegistryFor(home)
  if (typeof ctx?.provide === 'function') {
    ctx.provide('extensions', reg)
  }
  return reg
}
