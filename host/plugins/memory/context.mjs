// Agent-scope read-only context plugin for `plugins/memory`:
// Injects `MEMORY.md` Hot Cache as an independent `whale:memory` `agent/pre-step`
// event (`<system-reminder kind="whale:memory" mode="baseline|diff">`).
// Never registers any write tools (strict CQRS).
import { registerContextInjector } from '../../protocol/context-injection.mjs'

export const name = 'whale-memory-context'
export const inject = []

export function apply(ctx) {
  let memorySvc = typeof ctx.get === 'function' ? ctx.get('memoryCqrs') : ctx.memoryCqrs
  if (typeof ctx.inject === 'function') {
    ctx.inject(['memoryCqrs'], (scoped) => {
      memorySvc = scoped.memoryCqrs
      return () => { memorySvc = null }
    })
  }

  const dispose = registerContextInjector(ctx, {
    kind: 'whale:memory',
    from: 'store/memory',
    mode: 'diff',
    read: () => {
      if (!memorySvc?.readHotCache) return null
      const hot = memorySvc.readHotCache()
      const content = String(hot?.content || '').trimEnd()
      if (!content) return null
      return {
        attrs: { root: hot.rootDir || '' },
        body: [
          `Memory Hot Cache (read-only via fs tools; use history_read(ref="<id>#seq:<n>") for #seq anchors in notes/):`,
          content,
        ].join('\n'),
      }
    },
  })

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, 'whale-memory-context')
  }
  return dispose
}
