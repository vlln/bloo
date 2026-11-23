// Cordis host plugin: provides ctx.whaleSkills (versioned usage files; `skills` is the DSH registry's name) and loads the ones in effect
// into the main agent's system prompt on every assembly, so a usage written in one conversation
// is followed in the next without any code change.
import { SkillStore, renderSkillsSection } from '../../protocol/skills.mjs'
import { whaleHome } from '../../protocol/home.mjs'

const stores = new Map()
export function skillStoreFor(home) {
  let store = stores.get(home)
  if (!store) {
    store = new SkillStore(home)
    stores.set(home, store)
  }
  return store
}

export const SKILLS_SECTION = 'whale-girl:skills'
export const name = 'whale-skills'

export function apply(ctx, config = {}) {
  const store = skillStoreFor(whaleHome(config))
  const preset = config?.roomPreset || 'whale'
  let projections = null
  if (typeof ctx?.inject === 'function') {
    ctx.inject(['sessionProjections'], (scoped) => {
      projections = scoped.sessionProjections
      return () => { projections = null }
    })
  }
  if (typeof ctx?.provide === 'function') ctx.provide('whaleSkills', store)
  // A version an earlier release left waiting for a replay goes into effect: nothing waits for one any more.
  void store.releaseHeld().then((released) => {
    for (const item of released) ctx?.logger?.info?.(`[whale-girl] usage ${item.id} v${item.version} released from the old replay wait`)
  }, (error) => ctx?.logger?.warn?.(`[whale-girl] could not release held usages: ${error?.message ?? error}`))
  ctx?.on?.('system-prompt/assemble', async (assembly, context, next) => {
    const agent = context?.agent
    const header = agent?.session?.header ?? {}
    const current = projections?.stateOf?.(agent?.session, 'agentPreset') ?? header.agentPreset
    if (agent && (header.delegationDepth ?? 0) === 0 && current === preset) {
      let text
      try { text = renderSkillsSection(await store.loaded()) } catch { text = renderSkillsSection([]) }
      const section = assembly.sections.find((entry) => entry.name === SKILLS_SECTION)
      // Nothing in effect means no section: an empty usage block still pulled attention from her standing rules.
      if (!text) { if (section) assembly.sections.splice(assembly.sections.indexOf(section), 1) }
      else if (section) section.text = text
      // Ahead of the workspace bootstrap (order 100) so her standing rules stay the last thing she reads.
      else assembly.sections.push({ name: SKILLS_SECTION, order: 90, text })
    }
    return next()
  })
  return store
}
