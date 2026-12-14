// Standalone Cordis plugin: `ctx.debugRegistry` (Data-driven Debug Console Extension Point).
// Domain plugins register read-only state snapshots and debug actions here; `debug-http.mjs`
// exposes them under `/whale-debug/state` (`panels`) and `/whale-debug/action`, and `client.js`
// renders them generically without per-feature UI hardcoding.

export const name = 'whale-debug-registry'
export const manifestMeta = { internal: true }

export function createDebugRegistry() {
  const panels = new Map() // id -> spec
  const sinks = new Set()

  function register(spec = {}) {
    const id = String(spec.id || '').trim()
    const title = String(spec.title || id).trim()
    if (!id) throw new Error('debugRegistry.register requires a non-empty id')
    if (typeof spec.snapshot !== 'function') {
      throw new Error(`debugRegistry panel "${id}" requires a snapshot() function`)
    }
    const actions = Array.isArray(spec.actions)
      ? spec.actions.map((a) => {
          const aid = String(a?.id || '').trim()
          if (!aid || typeof a?.run !== 'function') {
            throw new Error(`debugRegistry panel "${id}" action requires { id, run }`)
          }
          return {
            id: aid,
            label: String(a.label || aid),
            params: Array.isArray(a.params)
              ? a.params.map((p) => ({
                  name: String(p.name || '').trim(),
                  label: String(p.label || p.name || '').trim(),
                  type: p.type === 'boolean' ? 'boolean' : 'string',
                  ...(p.default !== undefined ? { default: p.default } : {}),
                })).filter((p) => p.name)
              : [],
            run: a.run,
          }
        })
      : []

    const record = {
      id,
      title,
      order: Number.isFinite(spec.order) ? Number(spec.order) : 100,
      ...(spec.routinePrefix ? { routinePrefix: String(spec.routinePrefix) } : {}),
      snapshot: spec.snapshot,
      actions,
    }
    panels.set(id, record)
    return () => {
      if (panels.get(id) === record) panels.delete(id)
    }
  }

  async function collectPanels() {
    const ordered = [...panels.values()].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
    return Promise.all(
      ordered.map(async (panel) => {
        let snapshot
        try {
          snapshot = await panel.snapshot()
        } catch (err) {
          snapshot = { error: err instanceof Error ? err.message : String(err) }
        }
        return {
          id: panel.id,
          title: panel.title,
          order: panel.order,
          ...(panel.routinePrefix ? { routinePrefix: panel.routinePrefix } : {}),
          actions: panel.actions.map(({ id, label, params }) => ({ id, label, params })),
          snapshot,
        }
      }),
    )
  }

  async function runAction(actionId, params = {}) {
    const target = String(actionId || '').trim()
    for (const panel of panels.values()) {
      const hit = panel.actions.find((a) => a.id === target)
      if (hit) {
        const result = await hit.run(params || {})
        return { found: true, panelId: panel.id, result }
      }
    }
    return { found: false }
  }

  function attachSink(fn) {
    if (typeof fn !== 'function') return () => {}
    sinks.add(fn)
    return () => sinks.delete(fn)
  }

  function emit(ev = {}) {
    for (const fn of [...sinks]) {
      try {
        fn(ev)
      } catch {
        // Ignore individual sink failures.
      }
    }
  }

  return {
    register,
    collectPanels,
    runAction,
    attachSink,
    emit,
    listIds: () => [...panels.keys()],
  }
}

export function apply(ctx) {
  const registry = createDebugRegistry()
  if (typeof ctx.provide === 'function') ctx.provide('debugRegistry', registry)
  else ctx.debugRegistry = registry
  return registry
}
