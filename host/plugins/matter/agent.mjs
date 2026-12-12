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
      description: 'Create a Matter (default, the sole executable atom: supports project_id, areas[], when, deadline, rrule for routines/reminders, checklist[], notes, refs) or a Project (kind="project", a pure container ONLY for multi-matter goals like "Tokyo Trip"; NEVER create a Project to wrap a single task or lone routine).',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['matter', 'project'], description: 'Defaults to "matter". Only use "project" when 2+ matters share one finish line.' },
          title: { type: 'string', description: 'Concise title.' },
          project_id: { type: 'string', description: 'Optional Project id (prj_... or whale://matter/prj_...).' },
          areas: { type: 'array', items: { type: 'string' }, description: 'Optional soft area tags maintained by you (e.g. ["旅行", "工作"]).' },
          notes: { type: 'string', description: 'Short action notes, execution/reminder instructions when recurring, or project background (put long docs in Resources and link via refs).' },
          status: { type: 'string', enum: ['active', 'someday'], description: 'Initial status (defaults to "active").' },
          when: { type: 'string', description: 'Planned date or local datetime (YYYY-MM-DD or YYYY-MM-DDTHH:MM).' },
          deadline: { type: 'string', description: 'Hard due date (YYYY-MM-DD).' },
          rrule: { type: 'string', description: 'Optional RRULE string for recurring trigger.' },
          active: { type: 'boolean', description: 'Whether the recurring schedule is active (default true).' },
          checklist: { type: 'array', items: { type: 'string' }, description: 'Optional lightweight in-card checklist steps.' },
          refs: { type: 'array', items: { type: 'string' }, description: 'Optional file paths or whale:// URIs referencing middle-layer Resources.' },
        },
        required: ['title'],
        additionalProperties: false,
      },
      output: DEFAULT_OUTPUT,
      async execute(args) {
        return matters.create(args)
      },
    },
    {
      name: 'matter_update',
      description: 'Update a Matter or Project by id (mt_... or prj_...): change status (never mark user-only physical/personal tasks as done on your own — use `deliver` instead to hand off work for user acceptance), toggle recurring schedule, update checklist/areas/project_id/dates/notes, link a ref, or delete it.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Matter or Project id, unique prefix, or whale://matter/<id>.' },
          title: { type: 'string' },
          notes: { type: 'string' },
          status: { type: 'string', enum: ['active', 'someday', 'done', 'canceled'] },
          project_id: { type: ['string', 'null'] },
          areas: { type: 'array', items: { type: 'string' } },
          when: { type: ['string', 'null'] },
          deadline: { type: ['string', 'null'] },
          rrule: { type: ['string', 'null'] },
          active: { type: 'boolean' },
          checklist: { type: 'array', items: { type: 'object' } },
          deliver: {
            type: 'object',
            description: 'Submit a delivery for user review without marking done. Omit step_id to deliver on the Matter itself, or pass step_id to deliver on a specific checklist step.',
            properties: {
              summary: { type: 'string', description: 'Concise one-line delivery summary.' },
              ref: { type: 'string', description: 'Optional deliverable file path or whale:// URI.' },
              step_id: { type: 'string', description: 'Optional checklist item id to attach this delivery to.' },
            },
            required: ['summary'],
            additionalProperties: false,
          },
          ref: { type: 'string', description: 'Append a single Resource path or URI.' },
          refs: { type: 'array', items: { type: 'string' } },
          entry: { type: 'string', description: 'Append a short progress or delivery summary entry.' },
          delete: { type: 'boolean', description: 'Set true to permanently delete this item (deleting a Project also deletes its Matters).' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      output: DEFAULT_OUTPUT,
      async execute(args) {
        if (args.delete) return matters.remove({ id: args.id })
        return matters.update(args)
      },
    },
    {
      name: 'matter_list',
      description: 'List Projects and Matters by view ("active", "someday", "completed", "all") and optional area tag or project_id.',
      parameters: {
        type: 'object',
        properties: {
          view: { type: 'string', enum: ['active', 'someday', 'completed', 'all'] },
          area: { type: 'string' },
          project_id: { type: ['string', 'null'] },
        },
        additionalProperties: false,
      },
      output: DEFAULT_OUTPUT,
      async execute(args) {
        return matters.list(args)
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
    render: async () => {
      const snap = await ctx.matters.snapshot()
      const activeProjects = snap.projects.filter((p) => p.status === 'active').slice(0, 6)
      const standaloneActive = snap.matters.filter((m) => m.status === 'active' && !m.project_id).slice(0, 10)
      if (activeProjects.length === 0 && standaloneActive.length === 0) return ''
      const lines = ['Current Projects & Matters (use matter_* tools to view or update):']
      for (const p of activeProjects) {
        const areas = p.areas?.length ? ` [${p.areas.join(', ')}]` : ''
        lines.push(`- [Project ${p.progress.done}/${p.progress.total}] ${p.title}${areas} (whale://matter/${p.id})`)
      }
      for (const m of standaloneActive) {
        const meta = [
          m.areas?.join('/'),
          m.when,
          m.deadline ? `due ${m.deadline}` : '',
          m.schedule ? (m.schedule.active ? 'recurring' : 'paused') : '',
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
