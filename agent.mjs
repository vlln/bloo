// Whale Girl — Agent half. Mounted only by the whale preset's own plugin list, so the
// orchestration tools reach her Agent scope and never the shared host tool registry
// that ordinary Worker Sessions read from. Importing life.mjs keeps the rule that a
// broken package makes the mode unavailable instead of silently tool-less.
import { dataHome } from './life.mjs'
import { workStoreFor } from './plugins/worker/store.mjs'
import { workerRegistryFor } from './plugins/worker/registry.mjs'
import { registerWorkerTools } from './plugins/worker/tools.mjs'
import { createDshWorkerDriver } from './plugins/worker-dsh/index.mjs'
import { createClaudeWorkerDriver } from './plugins/worker-claude/index.mjs'
import { createCodexWorkerDriver } from './plugins/worker-codex/index.mjs'

export const name = 'whale-girl-bot-agent'
export const inject = ['tools']

export function apply(ctx) {
  // Same store and registry instance as the host lifecycle when it runs in this process.
  const home = dataHome()
  const store = globalThis.__whaleGirlLife?.workStore ?? workStoreFor(home)
  const registry = ctx.workers ?? workerRegistryFor(home, store)
  if (!registry.drivers.has('dsh')) registry.registerDriver(createDshWorkerDriver())
  if (!registry.drivers.has('claude')) registry.registerDriver(createClaudeWorkerDriver())
  if (!registry.drivers.has('codex')) registry.registerDriver(createCodexWorkerDriver())
  ctx.effect(() => registerWorkerTools(ctx, registry), 'whale-girl: worker tools')
}
