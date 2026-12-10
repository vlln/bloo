// Agent-scope Cordis plugin for `plugins/matter`:
// Registers the 4 clean `matter_*` tools (`matter_create`, `matter_update`, `matter_list`, `matter_get`)
// and injects a lightweight `whale:matters` context snapshot via registerContextInjector.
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
      description: 'Create a user Matter item: "todo" (the only executable atom: supports when, deadline, rrule, prompt for agent automation, notes, checklist, tags, and optional parent project/area), "project" (finite goal container with optional area_id and paths), "area" (ongoing responsibility with no end), or "heading" (divider inside a project).',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['todo', 'project', 'area', 'heading'], description: 'Item kind (defaults to "todo").' },
          title: { type: 'string', description: 'Concise item title.' },
          parent: { type: 'string', description: 'Optional parent Project or Area id/prefix/slug (or whale://matter/...).' },
          project_id: { type: 'string', description: 'Optional parent Project id.' },
          area_id: { type: 'string', description: 'Optional parent Area id.' },
          heading_id: { type: 'string', description: 'Optional Heading id inside the parent Project.' },
          description: { type: 'string', description: 'Project background & done criteria (for kind="project").' },
          notes: { type: 'string', description: 'To-Do notes in light Markdown.' },
          when: { type: 'string', description: 'Scheduled date (YYYY-MM-DD) or "someday".' },
          deadline: { type: 'string', description: 'Optional due date (YYYY-MM-DD).' },
          rrule: { type: 'string', description: 'Optional RRULE string for recurring To-Do/reminder (e.g. FREQ=DAILY;BYHOUR=8;BYMINUTE=0).' },
          prompt: { type: 'string', description: 'Optional instruction for you (the agent) to run automatically when rrule fires.' },
          active: { type: 'boolean', description: 'Whether the recurring automation is active (default true).' },
          checklist: { type: 'array', items: { type: 'string' }, description: 'Optional checklist item titles.' },
          tags: { type: 'array', items: { type: 'string' }, description: 'Optional cross-cutting tags.' },
          paths: { type: 'array', items: { type: 'string' }, description: 'Optional local folder paths (for kind="project").' },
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
      description: 'Update a Matter (To-Do, Project, or Area): toggle status (open/done/canceled or active/someday/done/canceled), pause/resume recurring automation, update dates/notes/checklist/parent, append a project timeline entry, or delete it.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Matter id, unique prefix, project slug, or whale://matter/<id>.' },
          kind: { type: 'string', enum: ['todo', 'project', 'area', 'heading'] },
          title: { type: 'string' },
          notes: { type: 'string' },
          description: { type: 'string' },
          status: { type: 'string', enum: ['open', 'active', 'someday', 'done', 'canceled'] },
          project_id: { type: ['string', 'null'] },
          area_id: { type: ['string', 'null'] },
          heading_id: { type: ['string', 'null'] },
          when: { type: ['string', 'null'] },
          deadline: { type: ['string', 'null'] },
          rrule: { type: ['string', 'null'] },
          prompt: { type: ['string', 'null'] },
          active: { type: 'boolean' },
          checklist: { type: 'array', items: { type: 'object' } },
          tags: { type: 'array', items: { type: 'string' } },
          paths: { type: 'array', items: { type: 'string' } },
          entry: { type: 'string', description: 'Append a progress entry to a Project timeline.' },
          delete: { type: 'boolean', description: 'Set true to permanently delete this item.' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      output: DEFAULT_OUTPUT,
      async execute(args) {
        if (args.delete) return matters.remove({ id: args.id, kind: args.kind })
        return matters.update(args)
      },
    },
    {
      name: 'matter_list',
      description: 'List user Matters by view ("today", "upcoming", "anytime", "logbook") and optional tag.',
      parameters: {
        type: 'object',
        properties: {
          view: { type: 'string', enum: ['today', 'upcoming', 'anytime', 'logbook'] },
          tag: { type: 'string' },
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
      description: 'Read full details of a To-Do, Project (including its headings & child To-Dos), or Area.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Matter id, unique prefix, project slug, or whale://matter/<id>.' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      output: DEFAULT_OUTPUT,
      async execute({ id }) {
        const item = await matters.get(id)
        if (!item) return { ok: false, error: `Matter not found: ${id}` }
        return { ok: true, ...item }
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
      const openTodos = snap.todos.filter((t) => t.status === 'open').slice(0, 10)
      const activeProjects = snap.projects.filter((p) => p.status === 'active').slice(0, 5)
      if (openTodos.length === 0 && activeProjects.length === 0) return ''
      const lines = ['Current user Matters (use matter_* tools to view or update):']
      for (const p of activeProjects) {
        lines.push(`- [Project ${p.progress.done}/${p.progress.total}] ${p.title} (whale://matter/${p.id})`)
      }
      for (const t of openTodos) {
        const meta = [t.when, t.deadline ? `due ${t.deadline}` : '', t.rrule ? (t.active ? 'recurring' : 'paused') : ''].filter(Boolean).join(', ')
        lines.push(`- [To-Do] ${t.title}${meta ? ` (${meta})` : ''} (whale://matter/${t.id})`)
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
