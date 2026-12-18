// Agent-scope Cordis plugin for `plugins/matter` (v3):
// Registers `matter_create`, `matter_update`, `matter_list`, `matter_get`
// for the Control Plane model: Project (container for multi-matter goals) + Matter (sole executable atom with Checklist).
import { registerContextInjector } from '../../protocol/context-injection.mjs'

export const name = 'whale-matter-agent'
export const inject = ['tools', 'matters']

const DEFAULT_OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
}

export function matterToolSpecs(matters) {
  return [
    {
      name: 'matter_create',
      description: 'Create a Matter (default executable item) or a Project container (kind="project").',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['matter', 'project'], description: 'Item kind (default "matter").' },
          title: { type: 'string', description: 'Concise title.' },
          project: { type: 'string', description: 'Parent Project id (prj_... or whale://matter/prj_...).' },
          areas: { type: 'array', items: { type: 'string' }, description: 'Area tags.' },
          notes: { type: 'string', description: 'Notes or recurring instructions.' },
          status: { type: 'string', enum: ['active', 'someday'], description: 'Initial status (default "active").' },
          when: { type: 'string', description: 'Planned date or local datetime (YYYY-MM-DD or YYYY-MM-DDTHH:MM).' },
          deadline: { type: 'string', description: 'Due date (YYYY-MM-DD).' },
          rrule: { type: 'string', description: 'RRULE string for recurring schedule.' },
          active: { type: 'boolean', description: 'Recurring schedule enabled state (default true).' },
          checklist: { type: 'array', items: { type: 'string' }, description: 'In-card checklist steps.' },
          refs: { type: 'array', items: { type: 'string' }, description: 'File paths or whale:// URIs.' },
          workspace: { type: 'string', description: 'Local project directory path (e.g. ~/Projects/my-app) reused when spawning Workers.' },
        },
        required: ['title'],
        additionalProperties: false,
      },
      output: DEFAULT_OUTPUT,
      async execute({ project, project_id, ...rest }) {
        return matters.create({ ...rest, ...(project !== undefined || project_id !== undefined ? { project_id: project ?? project_id } : {}) })
      },
    },
    {
      name: 'matter_update',
      description: 'Update, attach a delivery to, or delete a Matter or Project by id.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Matter or Project id, unique prefix, or whale://matter/<id>.' },
          title: { type: 'string' },
          notes: { type: 'string' },
          status: { type: 'string', enum: ['active', 'someday', 'done', 'canceled'] },
          project: { type: ['string', 'null'] },
          areas: { type: 'array', items: { type: 'string' } },
          when: { type: ['string', 'null'] },
          deadline: { type: ['string', 'null'] },
          rrule: { type: ['string', 'null'] },
          active: { type: 'boolean' },
          checklist: { type: 'array', items: { type: 'object' } },
          deliver: {
            type: 'object',
            description: 'Attach a delivery for review without changing completion status (provide summary and/or refs).',
            properties: {
              summary: { type: 'string', description: 'Optional one-line summary (defaults to first ref basename).' },
              refs: { type: 'array', items: { type: 'string' }, description: 'Deliverable file paths or whale:// URIs.' },
              step: { type: 'string', description: 'Checklist item id.' },
            },
            additionalProperties: false,
          },
          ref: { type: 'string', description: 'Single resource path or URI to append.' },
          refs: { type: 'array', items: { type: 'string' } },
          workspace: { type: ['string', 'null'], description: 'Bind or clear local project directory path.' },
          delete: { type: 'boolean', description: 'Permanently delete this item.' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      output: DEFAULT_OUTPUT,
      async execute({ project, project_id, deliver, ...rest }) {
        if (rest.delete) return matters.remove({ id: rest.id })
      const normalizedDeliver = deliver
          ? {
              ...(deliver.summary ? { summary: deliver.summary } : {}),
              ...(deliver.refs ? { refs: deliver.refs } : {}),
              ...(deliver.step ?? deliver.step_id ? { step_id: deliver.step ?? deliver.step_id } : {}),
            }
          : undefined
        return matters.update({
          ...rest,
          ...(project !== undefined || project_id !== undefined ? { project_id: project !== undefined ? project : project_id } : {}),
          ...(normalizedDeliver ? { deliver: normalizedDeliver } : {}),
        })
      },
    },
    {
      name: 'matter_list',
      description: 'List Projects and Matters filtered by view, area, project, or keyword query.',
      parameters: {
        type: 'object',
        properties: {
          view: { type: 'string', enum: ['active', 'someday', 'completed', 'all'] },
          area: { type: 'string' },
          project: { type: ['string', 'null'] },
          query: { type: 'string', description: 'Case-insensitive keyword filter on title or notes.' },
        },
        additionalProperties: false,
      },
      output: DEFAULT_OUTPUT,
      async execute({ project, project_id, ...rest } = {}) {
        return matters.list({
          ...rest,
          ...(project !== undefined || project_id !== undefined ? { project_id: project !== undefined ? project : project_id } : {}),
        })
      },
    },
    {
      name: 'matter_get',
      description: 'Read full details of a Project (including its Matters) or a single Matter.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Matter or Project id, unique prefix, or whale://matter/<id>.' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      output: DEFAULT_OUTPUT,
      async execute({ id }) {
        const data = await matters.get(id)
        if (!data) return { ok: false, error: `Matter not found: ${id}` }
        return { ok: true, ...data }
      },
    },
  ]
}

export function apply(ctx) {
  const disposers = []
  for (const spec of matterToolSpecs(ctx.matters)) {
    const d = ctx.tools.register(spec)
    if (typeof d === 'function') disposers.push(d)
  }

  const disposeInjector = registerContextInjector(ctx, {
    kind: 'whale:matters',
    from: 'store/matters',
    read: async () => {
      const snap = await ctx.matters.snapshot()
      const activeProjects = snap.projects.filter((p) => p.status === 'active').slice(0, 6)
      const standaloneActive = snap.matters.filter((m) => m.status === 'active' && !m.project_id).slice(0, 10)
      if (activeProjects.length === 0 && standaloneActive.length === 0) return ''
      const lines = ['Current Projects & Matters (use matter_* tools to view or update):']
      for (const p of activeProjects) {
        const areas = p.areas?.length ? ` [${p.areas.join(', ')}]` : ''
        const ws = p.workspace ? ` cwd: ${p.workspace}` : ''
        lines.push(`- [Project ${p.progress.done}/${p.progress.total}] ${p.title}${areas}${ws} (whale://matter/${p.id})`)
      }
      for (const m of standaloneActive) {
        const meta = [
          m.areas?.join('/'),
          m.when,
          m.deadline ? `due ${m.deadline}` : '',
          m.schedule ? (m.schedule.active ? 'recurring' : 'paused') : '',
          m.workspace ? `cwd: ${m.workspace}` : '',
        ].filter(Boolean).join(', ')
        lines.push(`- [${m.schedule ? 'Routine' : 'Matter'}] ${m.title}${meta ? ` (${meta})` : ''} (whale://matter/${m.id})`)
      }
      return lines.join('\n')
    },
  })
  if (typeof disposeInjector === 'function') disposers.push(disposeInjector)

  const dispose = () => {
    for (const fn of disposers) fn()
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, 'whale-matter-agent')
  }
  return dispose
}
