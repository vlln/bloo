// Agent-scope Cordis plugin for `plugins/matter` (v2):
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
      description: 'Create a Matter (the single atom for user to-dos, agent delegations, recurring routines, and composite parent matters). Set assignee="user" if only the user can complete it (e.g. visa, tax filing); set assignee="agent" if you can complete/deliver it (e.g. research flights, daily news brief, timed reminder). Optionally attach parent_id (max 1 level deep), agent-maintained soft area, when/deadline, or schedule (rrule + prompt).',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Concise matter title.' },
          assignee: { type: 'string', enum: ['user', 'agent'], description: 'Who can complete this matter ("user" or "agent").' },
          parent_id: { type: 'string', description: 'Optional parent Matter id (or whale://matter/...) for a composite matter (max 1 level deep).' },
          area: { type: 'string', description: 'Optional soft life/work area maintained by you (e.g. "旅行", "财务", "健康", "资讯").' },
          notes: { type: 'string', description: 'Short action notes (put long docs in Library and link via refs).' },
          status: { type: 'string', enum: ['active', 'someday'], description: 'Initial status (defaults to "active").' },
          when: { type: 'string', description: 'Planned date (YYYY-MM-DD).' },
          deadline: { type: 'string', description: 'Hard due date (YYYY-MM-DD).' },
          rrule: { type: 'string', description: 'Optional RRULE string for recurring trigger (e.g. FREQ=DAILY;BYHOUR=8;BYMINUTE=0).' },
          prompt: { type: 'string', description: 'Optional instruction for you to run automatically when rrule fires.' },
          active: { type: 'boolean', description: 'Whether the recurring schedule is active (default true).' },
          refs: { type: 'array', items: { type: 'string' }, description: 'Optional whale:// URIs referencing middle-layer notes or files.' },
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
      description: 'Update a Matter: change status (active/someday/done/canceled — never mark assignee="user" as done on your own unless the user explicitly told you they finished it), toggle recurring schedule, update dates/notes/area/assignee/parent_id, append a progress/delivery entry (with optional whale:// uri), link a ref, or delete it.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Matter id, unique prefix, or whale://matter/<id>.' },
          title: { type: 'string' },
          notes: { type: 'string' },
          status: { type: 'string', enum: ['active', 'someday', 'done', 'canceled'] },
          assignee: { type: 'string', enum: ['user', 'agent'] },
          parent_id: { type: ['string', 'null'] },
          area: { type: ['string', 'null'] },
          when: { type: ['string', 'null'] },
          deadline: { type: ['string', 'null'] },
          rrule: { type: ['string', 'null'] },
          prompt: { type: ['string', 'null'] },
          active: { type: 'boolean' },
          ref: { type: 'string', description: 'Append a single whale:// URI reference.' },
          refs: { type: 'array', items: { type: 'string' } },
          entry: { type: 'string', description: 'Append a short progress or delivery summary entry.' },
          delete: { type: 'boolean', description: 'Set true to permanently delete this matter (and any sub-matters).' },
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
      description: 'List Matters by view ("active", "someday", "completed", "all") and optional assignee ("user" | "agent"), area, or parent_id.',
      parameters: {
        type: 'object',
        properties: {
          view: { type: 'string', enum: ['active', 'someday', 'completed', 'all'] },
          assignee: { type: 'string', enum: ['user', 'agent'] },
          area: { type: 'string' },
          parent_id: { type: ['string', 'null'] },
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
      description: 'Read full details of a Matter, including its sub-matters, entries, refs, and schedule.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Matter id, unique prefix, or whale://matter/<id>.' },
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
      const activeTop = snap.matters.filter((m) => m.status === 'active' && !m.parent_id).slice(0, 12)
      if (activeTop.length === 0) return ''
      const lines = ['Current Matters (use matter_* tools to view or update):']
      for (const m of activeTop) {
        const meta = [
          m.area,
          m.when,
          m.deadline ? `due ${m.deadline}` : '',
          m.schedule ? (m.schedule.active ? 'recurring' : 'paused') : '',
          m.progress ? `${m.progress.done}/${m.progress.total}` : '',
        ].filter(Boolean).join(', ')
        lines.push(`- [${m.assignee}] ${m.title}${meta ? ` (${meta})` : ''} (whale://matter/${m.id})`)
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
