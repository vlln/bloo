import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MemoryService } from '../../host/plugins/memory/index.mjs'
import { createWorkspaceMemoryProvider } from '../../host/plugins/memory-workspace/index.mjs'
import { memoryToolSpecs } from '../../host/plugins/memory/agent.mjs'
import { registerMainTools } from '../../host/plugins/worker/tools.mjs'

export const name = 'memory-ledger-e2e'
export const inject = ['tools', 'systemPrompt']
export async function apply(ctx) {
  const memory = new MemoryService()
  memory.registerProvider(createWorkspaceMemoryProvider({ workspace: process.env.WHALE_HOME }))
  await memory.ready
  const services = { tools: ctx.tools, memory }
  registerMainTools(services, {}, { memorySpecs: memoryToolSpecs(services) })
  ctx.systemPrompt.section({ name: 'memory-ledger-e2e', order: 100, text: () => {
    const text = memory.renderBootstrap()
    writeFileSync(join(process.env.WHALE_HOME, 'injected.txt'), text)
    return text
  } })
}
