// Converged 4-action Worker tool surface (worker_spawn / worker_send / worker_list / worker_stop)
// + normalized WorkerSummary + Cordis worker/completed event helper.
import { whaleRefToId } from '../../protocol/whale-uri.mjs'

export function normalizeWorkerStatus(rawStatus, running) {
  if (running === true) return 'running'
  const s = String(rawStatus || '').toLowerCase()
  if (s === 'running' || s === 'dispatched' || s === 'in_progress') return 'running'
  if (s === 'done' || s === 'accepted' || s === 'delivered' || s === 'completed') return 'done'
  if (s === 'failed' || s === 'error') return 'failed'
  return 'interrupted'
}

function clipPreview(text, max = 120) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

export function toWorkerSummary(record = {}) {
  const status = normalizeWorkerStatus(record.status, record.running)
  return {
    worker_id: String(record.worker_id || record.id || ''),
    type: String(record.type || ''),
    owner: record.owner || { kind: 'chat', ref: 'desktop' },
    status,
    seen_status: record.seen_status || (record.seen ? 'seen' : 'unseen'),
    created_at: record.created_at || record.createdAt || null,
    completed_at: status === 'running' ? null : (record.completed_at || record.completedAt || record.updatedAt || null),
    ...(record.title ? { title: clipPreview(record.title, 60) } : {}),
    prompt_preview: clipPreview(record.title || record.prompt_preview || record.prompt || record.goal || ''),
    result_preview: status === 'running' ? null : (clipPreview(record.result_preview || record.summary || record.result || '') || null),
  }
}

export function emitWorkerCompleted(ctx, record) {
  const summary = toWorkerSummary(record)
  ctx?.emit?.('worker/completed', {
    workerId: summary.worker_id,
    owner: summary.owner,
    status: summary.status,
    summary: summary.result_preview,
    completedAt: summary.completed_at || new Date().toISOString(),
  })
  return summary
}

/**
 * Builds the 4-action HyperAgent worker_* tool specs over a backend worker runtime.
 * - worker_send with empty/omitted message resumes an interrupted worker.
 */
const DEFAULT_OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
}

/** What worker_spawn tells her about `type`: the installed types, from their own preset declarations. */
export function workerTypeDescription(types = []) {
  if (!types.length) return 'Worker type id.'
  const lines = types.map((t) => `${t.id} — ${t.name}${t.description ? `: ${t.description}` : ''}`)
  return `Worker type; default ${types.some((t) => t.id === 'worker-general') ? 'worker-general' : types[0].id}. Available: ${lines.join('; ')}.`
}

/** `types` is the installed type list, or a function returning it when the schema is projected. */
export function convergedWorkerToolSpecs(runtime, { types = [] } = {}) {
  const currentTypes = () => (typeof types === 'function' ? types() : types)
  return [
    {
      name: 'worker_spawn',
      description: 'Spawn an asynchronous background Worker with a self-contained prompt (goal, paths, why, expected boundaries). Results arrive automatically via event when finished.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short human-facing task title (4-12 chars) shown in user UI; keep raw instructions in prompt.' },
          prompt: { type: 'string' },
          type: { type: 'string', get description() { return workerTypeDescription(currentTypes()) } },
          workspace: { type: 'string' },
          model: { type: 'string', description: 'Optional model id or substring for ACP Workers (applied via session/set_config_option).' },
        },
        required: ['prompt'],
        additionalProperties: false,
      },
      output: DEFAULT_OUTPUT,
      async execute({ title, prompt, type, workspace, model }) {
        const cleanPrompt = String(prompt || '').trim()
        if (!cleanPrompt) throw new Error('worker_spawn requires a non-empty prompt')
        const cleanTitle = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim().slice(0, 60) : ''
        const created = await runtime.spawn({ title: cleanTitle || undefined, prompt: cleanPrompt, type, workspace, model })
        return {
          worker_id: created.worker_id || created.id,
          ...(created.title ? { title: created.title } : {}),
          type: created.type,
          status: 'running',
          owner: created.owner || { kind: 'chat', ref: 'desktop' },
        }
      },
    },
    {
      name: 'worker_send',
      description: 'Send follow-up instructions to a Worker (or adopt an external ACP session like "dsh:<id>" / "agy:<id>" from worker_list), or omit message to resume an interrupted Worker. Set interrupt=true to redirect an active Worker. Accepts full id or unique prefix.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Worker id or unique prefix.' },
          message: { type: 'string' },
          interrupt: { type: 'boolean' },
          model: { type: 'string', description: 'Optional model id or substring to switch an ACP Worker before this turn.' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      output: DEFAULT_OUTPUT,
      async execute({ id, worker_id, message = '', interrupt = false, model }) {
        const ref = whaleRefToId(id ?? worker_id, 'worker')
        const cleanMsg = String(message || '').trim()
        if (!cleanMsg && typeof runtime.resume === 'function') {
          const res = await runtime.resume({ id: ref, worker_id: ref })
          return { accepted: true, worker_id: res?.worker_id || ref, status: 'running' }
        }
        const res = await runtime.send({ id: ref, worker_id: ref, message: cleanMsg, interrupt: Boolean(interrupt), model })
        return { accepted: true, worker_id: res?.worker_id || ref, status: 'running' }
      },
    },
    {
      name: 'worker_list',
      description: 'List active and recent Workers with normalized status summaries on demand. Set include_external=true to also discover existing sessions on installed ACP agents (dsh/agy).',
      parameters: {
        type: 'object',
        properties: {
          limit: { type: 'integer', minimum: 1, maximum: 200 },
          include_external: { type: 'boolean', description: 'When true, also query external ACP agents for resumable local sessions.' },
        },
        additionalProperties: false,
      },
      output: DEFAULT_OUTPUT,
      async execute({ limit = 20, include_external = false } = {}) {
        const all = (await runtime.list({ limit })).map(toWorkerSummary)
        const out = {
          active: all.filter((w) => w.status === 'running'),
          recent: all.filter((w) => w.status !== 'running').slice(0, limit),
        }
        if (include_external && typeof runtime.listExternal === 'function') {
          out.external = await runtime.listExternal({ limit })
        }
        return out
      },
    },
    {
      name: 'worker_stop',
      description: 'Stop a running Worker immediately. Accepts full id or unique prefix.',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string', description: 'Worker id or unique prefix.' } },
        required: ['id'],
        additionalProperties: false,
      },
      output: DEFAULT_OUTPUT,
      async execute({ id, worker_id }) {
        const ref = whaleRefToId(id ?? worker_id, 'worker')
        const res = await runtime.stop({ id: ref, worker_id: ref })
        return { worker_id: res?.worker_id || ref, status: 'interrupted' }
      },
    },
    {
      name: 'worker_inspect',
      description: 'Inspect either a Worker type definition (live available models, modes, capabilities via `type`) or a specific Worker session runtime state and recent transcript (via `id`).',
      parameters: {
        type: 'object',
        properties: {
          type: { type: 'string', description: 'Worker type id or short name (e.g. worker-dsh, agy) to inspect live capabilities and models.' },
          id: { type: 'string', description: 'Worker instance id or unique prefix to inspect runtime status, model, workspace, and recent transcript.' },
        },
        additionalProperties: false,
      },
      output: DEFAULT_OUTPUT,
      async execute({ type, id } = {}) {
        if (typeof runtime.inspect !== 'function') {
          throw new Error('Worker inspection is unavailable on this runtime')
        }
        const ref = id ? whaleRefToId(id, 'worker') : undefined
        return runtime.inspect({ type, id: ref })
      },
    },
  ]
}
