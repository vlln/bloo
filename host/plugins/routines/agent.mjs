// Agent-scope Cordis plugin for `plugins/routines`.
// Exposes minimal declarative custom routine management tools (`routine_save`, `routine_delete`)
// so Bloo can author or retire her own scheduled background routines under `<WHALE_HOME>/routines/*.md`.

export const name = 'whale-routines-agent'
export const inject = ['tools', 'routines']

const DEFAULT_OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
}

export function apply(ctx) {
  const disposers = []

  const disposeSave = ctx.tools.register({
    name: 'routine_save',
    description: 'Create or update a declarative custom background routine saved as `<WHALE_HOME>/routines/<id>.md` and activate its schedule immediately. Use this for autonomous background scouting, monitoring, or periodic maintenance that does not belong on the user Matter board; set deliver="head" when findings should be handed to HEAD to speak or post to Feed. Always inform the user so they can toggle or remove it in 「后台」.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Short slug id (lowercase letters, digits, "-" or "_", e.g. "feed-scout").' },
        title: { type: 'string', description: 'Short display title shown in 「后台」.' },
        description: { type: 'string', description: 'One-line purpose of the routine.' },
        schedule: { type: 'string', description: 'Local daily time "daily HH:MM" (e.g. "daily 09:00") or fixed interval "every <N>h" / "every <N>m" (min 5m, e.g. "every 2h", "every 30m").' },
        prompt: { type: 'string', description: 'Self-contained task instructions executed in an isolated headless background session.' },
        deliver: { type: 'string', enum: ['silent', 'head'], description: '"silent" (default, write files only) or "head" (report non-empty findings to HEAD).' },
        timeoutMs: { type: 'number', description: 'Optional timeout in milliseconds (default 300000).' },
      },
      required: ['id', 'title', 'schedule', 'prompt'],
      additionalProperties: false,
    },
    output: DEFAULT_OUTPUT,
    async execute(args) {
      try {
        const saved = ctx.routines.saveCustomRoutine(args)
        return {
          ok: true,
          key: saved.key,
          title: saved.title,
          schedule: saved.schedule,
          deliver: saved.deliver,
          path: saved.path,
          notice: '已保存并启用该自定义后台例行；请告知用户，用户可随时在「后台」关闭或要求撤回。',
        }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
  })
  if (typeof disposeSave === 'function') disposers.push(disposeSave)

  const disposeDelete = ctx.tools.register({
    name: 'routine_delete',
    description: 'Delete a custom background routine by id (or "custom:<id>") and stop its schedule immediately. Built-in system routines cannot be deleted.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Custom routine id (e.g. "morning-brief" or "custom:morning-brief").' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    output: DEFAULT_OUTPUT,
    async execute(args) {
      try {
        const res = ctx.routines.deleteCustomRoutine(args?.id)
        if (!res.deleted) return { ok: false, error: `Custom routine "${args?.id}" not found.` }
        return { ok: true, key: res.key, deleted: true }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
  })
  if (typeof disposeDelete === 'function') disposers.push(disposeDelete)

  const dispose = () => {
    for (const fn of disposers) fn()
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, 'whale-routines-agent')
  }
  return dispose
}
