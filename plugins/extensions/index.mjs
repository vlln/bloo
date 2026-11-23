// Cordis host plugin: provides ctx.extensions (self-extensible Capability & Trigger registry).
import { homedir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { existsSync, realpathSync } from 'node:fs'
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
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
  }

  async read() {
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
    const run = this.tail.then(async () => {
      const state = await this.read()
      const result = await fn(state)
      await mkdir(dirname(this.path), { recursive: true })
      const temp = `${this.path}.tmp.${process.pid}.${Date.now()}`
      await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
      await rename(temp, this.path)
      return result
    })
    this.tail = run.catch(() => {})
    return run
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
    const manifest = validateExtensionManifest(rawManifest)
    return this.change((state) => {
      const idx = state.items.findIndex((item) => item.id === manifest.id)
      if (idx >= 0) {
        state.items[idx] = { ...state.items[idx], ...manifest, updatedAt: new Date().toISOString() }
        return structuredClone(state.items[idx])
      }
      state.items.push(manifest)
      return structuredClone(manifest)
    })
  }

  unregister(id) {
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
    const capabilities = all.filter((item) => wanted.has(item.id) && item.kind !== 'trigger')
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
