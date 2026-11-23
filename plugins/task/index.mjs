// Cordis host plugin: provides ctx.tasks (Issue/PR-style TaskStore) decoupled from Worker execution sessions.
import { homedir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { existsSync, realpathSync } from 'node:fs'
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import {
  ISSUE_STATUS,
  createTaskRecord,
  updateTaskRecord,
  normalizeFacts,
} from '../../protocol/task.mjs'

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

export class TaskStore {
  constructor(home) {
    this.home = home
    this.path = join(home, 'tasks', 'index.json')
    this.tail = Promise.resolve()
  }

  async read() {
    let raw
    try {
      raw = await readFile(this.path, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return { version: 1, items: [] }
      throw error
    }
    const parsed = JSON.parse(raw)
    return {
      version: Number(parsed?.version || 1),
      items: Array.isArray(parsed?.items) ? parsed.items : [],
    }
  }

  change(fn) {
    const run = this.tail.then(async () => {
      const state = await this.read()
      const result = await fn(state)
      await mkdir(dirname(this.path), { recursive: true })
      const temp = `${this.path}.tmp.${process.pid}.${Date.now()}`
      await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
      await rename(temp, this.path)
      return result
    })
    this.tail = run.catch(() => {})
    return run
  }

  async list(filter = {}) {
    await this.tail
    const { items } = await this.read()
    return items.filter((item) => {
      if (filter.ownerAgentId && item.ownerAgentId !== filter.ownerAgentId) return false
      if (filter.status && item.status !== filter.status) return false
      if (filter.workspaceDir && item.workspaceDir !== filter.workspaceDir) return false
      if (filter.openOnly && (item.status === ISSUE_STATUS.DONE || item.status === ISSUE_STATUS.CANCELLED)) return false
      return true
    })
  }

  async get(id) {
    const items = await this.list()
    return items.find((item) => item.id === id) ?? null
  }

  create(input = {}) {
    const record = createTaskRecord(input)
    return this.change((state) => {
      const existing = state.items.find((entry) => entry.id === record.id)
      if (existing) {
        throw new Error(`Task already exists: ${record.id}`)
      }
      state.items.push(record)
      return structuredClone(record)
    })
  }

  update(id, patch = {}) {
    return this.change((state) => {
      const idx = state.items.findIndex((entry) => entry.id === id)
      if (idx < 0) throw new Error(`Unknown task: ${id}`)
      const next = updateTaskRecord(state.items[idx], patch)
      state.items[idx] = next
      return structuredClone(next)
    })
  }

  linkRun(taskId, runId) {
    if (!taskId || !runId) throw new TypeError('linkRun requires taskId and runId')
    return this.change((state) => {
      const idx = state.items.findIndex((entry) => entry.id === taskId)
      if (idx < 0) throw new Error(`Unknown task: ${taskId}`)
      const current = state.items[idx]
      const runIds = normalizeFacts([...(current.runIds || []), String(runId)])
      const nextStatus = current.status === ISSUE_STATUS.OPEN ? ISSUE_STATUS.IN_PROGRESS : current.status
      const next = updateTaskRecord(current, { runIds, status: nextStatus })
      state.items[idx] = next
      return structuredClone(next)
    })
  }

  addComment(taskId, { author = 'whale', body = '' } = {}) {
    const text = String(body ?? '').trim()
    if (!text) throw new Error('Comment body cannot be empty')
    return this.change((state) => {
      const idx = state.items.findIndex((entry) => entry.id === taskId)
      if (idx < 0) throw new Error(`Unknown task: ${taskId}`)
      const current = state.items[idx]
      const comments = [
        ...(Array.isArray(current.comments) ? current.comments : []),
        {
          id: `c_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          author: String(author || 'whale'),
          body: text,
          at: new Date().toISOString(),
        },
      ]
      const next = updateTaskRecord(current, { comments })
      state.items[idx] = next
      return structuredClone(next)
    })
  }

  async formatSnapshot(filter = { openOnly: true }) {
    const items = await this.list(filter)
    if (!items.length) return '（当前没有进行中的 Task/Issue）'
    return items
      .map((item) =>
        JSON.stringify({
          task: item.id,
          title: item.title,
          status: item.status,
          ownerAgentId: item.ownerAgentId,
          ...(item.workspaceDir ? { workspaceDir: item.workspaceDir } : {}),
          ...(item.todos?.length ? { todos: item.todos } : {}),
          ...(item.handoffSummary ? { handoffSummary: item.handoffSummary } : {}),
          ...(item.artifactRefs?.length ? { artifactRefs: item.artifactRefs } : {}),
          ...(item.runIds?.length ? { runIds: item.runIds } : {}),
        }),
      )
      .join('\n')
  }
}

const stores = new Map()
export function taskStoreFor(home) {
  let store = stores.get(home)
  if (!store) {
    store = new TaskStore(home)
    stores.set(home, store)
  }
  return store
}

export const name = 'whale-task'

export function apply(ctx, config = {}) {
  const home = defaultDataHome(config)
  const store = taskStoreFor(home)
  if (typeof ctx?.provide === 'function') {
    ctx.provide('tasks', store)
  }
  return store
}
