// Agent-scope read-only context plugin for `plugins/memory`:
// Contributes KV-cache-friendly `MEMORY.md` Hot Cache snapshot to HyperAgent via
// `ctx.systemPrompt.context()`. Never registers any write tools (strict CQRS).

export const name = 'whale-memory-context'
export const inject = ['systemPrompt']

export function apply(ctx) {
  const disposers = []
  const sp = ctx.systemPrompt
  if (sp && typeof sp.context === 'function') {
    let memorySvc = typeof ctx.get === 'function' ? ctx.get('memoryCqrs') : ctx.memoryCqrs
    if (typeof ctx.inject === 'function') {
      ctx.inject(['memoryCqrs'], (scoped) => {
        memorySvc = scoped.memoryCqrs
        return () => { memorySvc = null }
      })
    }
    const disposeCtx = sp.context({
      name: 'whale:memory',
      order: 400,
      text: () => {
        if (!memorySvc?.readHotCache) return ''
        const hot = memorySvc.readHotCache()
        return `[Memory Hot Cache | root: ${hot.rootDir} (read-only via fs tools; use history_read(ref="<id>#seq:<n>") for #seq anchors in notes/)]\n${hot.content.trimEnd()}`
      },
    })
    if (typeof disposeCtx === 'function') disposers.push(disposeCtx)
  }

  const dispose = () => {
    for (const fn of disposers) fn()
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, 'whale-memory-context')
  }
  return dispose
}
