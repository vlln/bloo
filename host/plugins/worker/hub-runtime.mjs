import { join } from 'node:path'
import { resolveWhaleRuntime } from '../../protocol/whale-home.mjs'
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
    // Runtime state lives in <WHALE_RUNTIME>, strictly separated from <WHALE_HOME>/workers/*.json declarations.
    storePath: join(resolveWhaleRuntime(), 'acp-workers.json'),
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

    async inspect({ type, id } = {}) {
      const cleanId = String(id || '').trim()
      const cleanType = String(type || '').trim()
      if (cleanId) {
        const target = pickByRef(cleanId) || local
        const detail = await target.detail(cleanId)
        if (!detail) throw new Error(`Worker not found for id="${cleanId}"`)
        const transcript = Array.isArray(detail.transcript) ? detail.transcript.slice(-15) : []
        return {
          kind: 'session',
          worker_id: detail.worker_id || detail.id,
          type: detail.type || '',
          driver: detail.driver || 'local',
          status: detail.status || (detail.running ? 'running' : 'done'),
          ...(detail.title ? { title: detail.title } : {}),
          ...(detail.workspace ? { workspace: detail.workspace } : {}),
          ...(detail.external_session_id ? { external_session_id: detail.external_session_id } : {}),
          ...(detail.model ? { model: detail.model } : {}),
          created_at: detail.created_at || null,
          completed_at: detail.completed_at || null,
          prompt_preview: detail.prompt_preview || '',
          result_preview: detail.result_preview || null,
          recent_transcript: transcript,
        }
      }
      if (cleanType) {
        if (external?.canHandleType?.(cleanType) && typeof external.inspectType === 'function') {
          const info = await external.inspectType(cleanType)
          if (info) return info
        }
        const localTypes = local?.types ? await local.types() : (local?.knownTypes ? local.knownTypes() : [])
        const want = cleanType.toLowerCase()
        const hit = localTypes.find((t) => t.id === want || t.id === `worker-${want}`)
        if (hit) {
          return {
            kind: 'type',
            id: hit.id,
            name: hit.name,
            description: hit.description || '',
            driver: 'local',
            ok: true,
          }
        }
        const allIds = [...localTypes, ...(external?.knownTypes ? external.knownTypes() : [])].map((t) => t.id)
        throw new Error(`Unknown Worker type "${cleanType}". Available: ${allIds.join(', ') || '(none)'}`)
      }
      throw new Error('worker_inspect requires either "type" (Worker definition) or "id" (Worker session).')
    },

    onSessionEvent(session, event) {
      local?.onSessionEvent?.(session, event)
    },
  }
}
