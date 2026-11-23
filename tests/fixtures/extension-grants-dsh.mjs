import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ExtensionRegistry } from '../../host/plugins/extensions/index.mjs'
import { registerExtensionTools } from '../../host/plugins/extensions/agent.mjs'
import { pendingConfirmations, decideConfirmation } from '../../host/protocol/confirmation.mjs'

export const name = 'extension-grants-e2e'
export const inject = ['tools']
export function apply(ctx) {
  const home = process.env.WHALE_HOME
  const memory = {}
  const release = registerExtensionTools({ tools: ctx.tools, memory }, new ExtensionRegistry(home))
  let busy = false
  const timer = setInterval(async () => {
    if (busy) return
    busy = true
    try {
      const cards = pendingConfirmations(memory)
      await writeFile(join(home, 'cards.json'), JSON.stringify(cards))
      const decision = JSON.parse(await readFile(join(home, 'decision.json'), 'utf8').catch(() => 'null'))
      if (decision && cards.some((card) => card.cardId === decision.cardId)) decideConfirmation(memory, decision)
    } finally { busy = false }
  }, 100)
  ctx.effect(() => () => { clearInterval(timer); release() })
}
