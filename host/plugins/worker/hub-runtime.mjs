import { join } from 'node:path'
import { createLocalDshWorkerRuntime } from './local-runtime.mjs'
import { createAcpWorkerRuntime } from './acp-runtime.mjs'
import { createWorkerRegistry, handleWorkerDriversHttp } from './worker-registry.mjs'

// Composite WorkerHub routing across the built-in in-process DSH Worker runtime
// and external ACP Worker drivers (`worker-dsh`, `worker-agy`, plus dynamic ~/.whale/workers/*.json).
// Exposes the exact same surface as `createLocalDshWorkerRuntime` so HTTP, tools,
// and the desktop App stay driver-agnostic.
export function createDefaultWorkerHub({ ctx, defaultCwd, getWorkspaceId, listPresets, onFact } = {}) {
  const local = createLocalDshWorkerRuntime({ ctx, defaultCwd, getWorkspaceId, listPresets, onFact })
  const external = createAcpWorkerRuntime({
    ctx,
    defaultCwd,
    storePath: defaultCwd ? join(defaultCwd, 'external.json') : '',
    onFact,
  })
  const workerRegistry = createWorkerRegistry({ acpRuntime: external })
  workerRegistry.reconcile()
  if (typeof ctx?.provide === 'function') ctx.provide('workerRegistry', workerRegistry)
  if (typeof ctx?.inject === 'function') {
    ctx.inject(['whaleHttp'], (scoped) => scoped.whaleHttp.register(
      (req, res, url, { readBody }) => handleWorkerDriversHttp(req, res, url, { workerRegistry, readBody }),
    ))
  } else if (ctx?.whaleHttp?.register) {
    ctx.whaleHttp.register((req, res, url, { readBody }) => handleWorkerDriversHttp(req, res, url, { workerRegistry, readBody }))
  }
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => () => external.dispose(), 'whale-worker-acp: dispose')
  }
  return createWorkerHub({ local, external })
}

export function createWorkerHub({ local, external } = {}) {
  const pickByRef = (ref) => {
    if (external?.has?.(ref)) return external
    if (local?.has?.(ref)) return local
    return null
  }

  return {
    async ensureHydrated() {
      const [a, b] = await Promise.all([
        local?.ensureHydrated ? local.ensureHydrated() : { added: 0 },
        external?.ensureHydrated ? external.ensureHydrated() : { added: 0 },
      ])
      return { added: (a?.added || 0) + (b?.added || 0) }
    },

    async types() {
      const [localTypes, extTypes] = await Promise.all([
        local?.types ? local.types() : [],
        external?.types ? external.types() : [],
      ])
      return [...localTypes, ...extTypes]
    },

    knownTypes() {
      return [
        ...(local?.knownTypes ? local.knownTypes() : []),
        ...(external?.knownTypes ? external.knownTypes() : []),
      ]
    },

    has(ref) {
      return Boolean(pickByRef(ref))
    },

    async spawn(opts = {}) {
      if (opts?.type && external?.canHandleType?.(opts.type)) {
        return external.spawn(opts)
      }
      return local.spawn(opts)
    },

    async send(opts = {}) {
      const ref = opts?.id ?? opts?.worker_id
      const target = pickByRef(ref) || local
      return target.send(opts)
    },

    async resume(opts = {}) {
      const ref = opts?.id ?? opts?.worker_id
      const target = pickByRef(ref) || local
      return target.resume(opts)
    },

    async stop(opts = {}) {
      const ref = opts?.id ?? opts?.worker_id
      const target = pickByRef(ref) || local
      return target.stop(opts)
    },

    async detail(ref) {
      const target = pickByRef(ref) || local
      return target.detail(ref)
    },

    list({ limit = 20 } = {}) {
      const cap = Math.max(1, Number(limit) || 20)
      const merged = [
        ...(local?.list ? local.list({ limit: cap }) : []),
        ...(external?.list ? external.list({ limit: cap }) : []),
      ]
      return merged
        .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
        .slice(0, cap)
    },

    async listExternal({ limit = 20, driver } = {}) {
      return external?.listExternal ? external.listExternal({ limit, driver }) : []
    },

    onSessionEvent(session, event) {
      local?.onSessionEvent?.(session, event)
    },
  }
}
