// Converged 4-action Worker tool surface (worker_spawn / worker_send / worker_list / worker_stop)
// + normalized WorkerSummary + Cordis worker/completed event helper.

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
    driver: String(record.driver || record.runtime || 'dsh'),
    owner: record.owner || { kind: 'chat', ref: 'desktop' },
    status,
    seen_status: record.seen_status || (record.seen ? 'seen' : 'unseen'),
    created_at: record.created_at || record.createdAt || null,
    completed_at: status === 'running' ? null : (record.completed_at || record.completedAt || record.updatedAt || null),
    prompt_preview: clipPreview(record.prompt_preview || record.prompt || record.goal || ''),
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

export function convergedWorkerToolSpecs(runtime) {
  return [
    {
      name: 'worker_spawn',
      description: 'Spawn an asynchronous background Worker with a self-contained prompt (goal + paths + Why & counterexamples). Do not poll; results arrive automatically via event.',
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string' },
          driver: { type: 'string' },
          workspace: { type: 'string' },
        },
        required: ['prompt'],
        additionalProperties: false,
      },
      output: DEFAULT_OUTPUT,
      async execute({ prompt, driver, workspace }) {
        const cleanPrompt = String(prompt || '').trim()
        if (!cleanPrompt) throw new Error('worker_spawn requires a non-empty prompt')
        const created = await runtime.spawn({ prompt: cleanPrompt, driver, workspace })
        return {
          worker_id: created.worker_id || created.id,
          status: 'running',
          owner: created.owner || { kind: 'chat', ref: 'desktop' },
        }
      },
    },
    {
      name: 'worker_send',
      description: 'Send follow-up instructions to a Worker, or pass empty/omitted message to resume an interrupted Worker. Use interrupt=true to redirect an active Worker.',
      parameters: {
        type: 'object',
        properties: {
          worker_id: { type: 'string' },
          message: { type: 'string' },
          interrupt: { type: 'boolean' },
        },
        required: ['worker_id'],
        additionalProperties: false,
      },
      output: DEFAULT_OUTPUT,
      async execute({ worker_id, message = '', interrupt = false }) {
        const cleanMsg = String(message || '').trim()
        if (!cleanMsg && typeof runtime.resume === 'function') {
          await runtime.resume({ worker_id })
          return { accepted: true, worker_id, status: 'running' }
        }
        await runtime.send({ worker_id, message: cleanMsg, interrupt: Boolean(interrupt) })
        return { accepted: true, worker_id, status: 'running' }
      },
    },
    {
      name: 'worker_list',
      description: 'List active and recent Workers (normalized 4-state summary). Check on demand only; never poll in a loop.',
      parameters: {
        type: 'object',
        properties: { limit: { type: 'integer', minimum: 1, maximum: 200 } },
        additionalProperties: false,
      },
      output: DEFAULT_OUTPUT,
      async execute({ limit = 20 } = {}) {
        const all = (await runtime.list({ limit })).map(toWorkerSummary)
        return {
          active: all.filter((w) => w.status === 'running'),
          recent: all.filter((w) => w.status !== 'running').slice(0, limit),
        }
      },
    },
    {
      name: 'worker_stop',
      description: 'Force-stop a currently running Worker (emergency brake). Use worker_send(interrupt=true) to redirect instead.',
      parameters: {
        type: 'object',
        properties: { worker_id: { type: 'string' } },
        required: ['worker_id'],
        additionalProperties: false,
      },
      output: DEFAULT_OUTPUT,
      async execute({ worker_id }) {
        await runtime.stop({ worker_id })
        return { worker_id, status: 'interrupted' }
      },
    },
  ]
}
