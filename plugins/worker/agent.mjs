import { realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { registerMainTools } from './tools.mjs'
import { defaultDataHome, workStoreFor, workerRegistryFor } from './index.mjs'

export const name = 'whale-worker-agent'
export const inject = ['tools', 'workers', 'memory', 'tasks', 'userQuestions', 'workingDirectory']

export function apply(ctx, config = {}, services) {
  const home = defaultDataHome(config)
  const store = globalThis.__whaleGirlLife?.workStore ?? workStoreFor(home)
  const registry = ctx.workers ?? workerRegistryFor(home, store)
  const dispose = registerMainTools(ctx, registry, services)
  const inherited = ctx.tools.definitions().map(({ name }) => name)
  const unrestricted = inherited.length ? ctx.tools.restrict({ deny: inherited }) : undefined
  ctx.on?.('tools/pre-execute', async (execution, next) => {
    if (execution.name !== 'read') return next()
    try {
      const workspace = join(home, 'workspace')
      const cwd = await ctx.workingDirectory.ensure(execution.agent, execution.signal)
      const target = await realpath(resolve(cwd, execution.arguments.file_path))
      const path = relative(await realpath(workspace), target)
      if (path && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)) return next()
    } catch {
      // Fail closed when the workspace or target cannot be resolved.
    }
    return { kind: 'deny', reason: 'Read is restricted to regular files inside the Whale workspace' }
  })
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => () => { unrestricted?.(); dispose() }, 'whale-worker-agent: tools')
  }
  return dispose
}
