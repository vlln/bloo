// Compatibility bridge: mounts unified Worker/Task tools with the default DSH driver.
import { WorkerRegistry } from '../plugins/worker/registry.mjs'
import { registerWorkerTools as registerUnifiedWorkerTools, registerTaskTools as registerUnifiedTaskTools } from '../plugins/worker/tools.mjs'
import { createDshWorkerDriver } from '../plugins/worker-dsh/index.mjs'
import { resolveDshTarget } from '../plugins/worker-dsh/remote.mjs'

export const resolveWorkerTarget = resolveDshTarget

function withDefaultDshDriver(storeOrRegistry) {
  const registry = storeOrRegistry && typeof storeOrRegistry.dispatch === 'function'
    ? storeOrRegistry
    : new WorkerRegistry(storeOrRegistry)
  if (!registry.drivers.has('dsh')) {
    registry.registerDriver(createDshWorkerDriver())
  }
  return registry
}

export function registerWorkerTools(ctx, storeOrRegistry) {
  return registerUnifiedWorkerTools(ctx, withDefaultDshDriver(storeOrRegistry))
}

export function registerTaskTools(ctx, storeOrRegistry) {
  return registerUnifiedTaskTools(ctx, withDefaultDshDriver(storeOrRegistry))
}
