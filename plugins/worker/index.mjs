// Cordis host plugin: provides the ctx.workers (WorkerRegistry) service and durable WorkStore.
import { homedir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { realpathSync, existsSync } from 'node:fs'
import {
  WorkStore,
  workStoreFor,
  readWorkSync,
  pollWork,
  startWorkPolling,
  STALL_POLLS,
  isStalled,
  needsAttention,
  formatWork,
} from './store.mjs'
import { WorkerRegistry, workerRegistryFor, handleForWork } from './registry.mjs'

export {
  WorkStore,
  WorkerRegistry,
  workStoreFor,
  workerRegistryFor,
  handleForWork,
  readWorkSync,
  pollWork,
  startWorkPolling,
  STALL_POLLS,
  isStalled,
  needsAttention,
  formatWork,
}

function canonicalPath(path) {
  try {
    return realpathSync(path)
  } catch {
    try {
      return join(realpathSync(dirname(path)), basename(path))
    } catch {
      return path
    }
  }
}

export function defaultDataHome(config = {}) {
  if (config?.dataDir) return canonicalPath(config.dataDir)
  if (process.env.WHALE_HOME) return canonicalPath(process.env.WHALE_HOME)
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
  const legacy = join(dshHome, 'whale-girl')
  return canonicalPath(existsSync(legacy) ? legacy : join(homedir(), 'WhaleGirl', 'home'))
}

export const name = 'whale-worker'

export function apply(ctx, config = {}) {
  const home = defaultDataHome(config)
  const store = globalThis.__whaleGirlLife?.workStore ?? workStoreFor(home)
  const registry = workerRegistryFor(home, store)
  if (typeof ctx?.provide === 'function') {
    ctx.provide('workers', registry)
  }
  if (typeof ctx?.inject === 'function') {
    ctx.inject(['tasks'], (scoped) => {
      registry.setTasks(scoped.tasks)
      return () => registry.setTasks(null)
    })
    ctx.inject(['extensions'], (scoped) => {
      registry.setExtensions(scoped.extensions)
      return () => registry.setExtensions(null)
    })
  }
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => () => registry.dispose(), 'whale-worker: registry')
  }
  return registry
}
