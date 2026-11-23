// Cordis host plugin: provides ctx.memory (MemoryService) unifying facts, preferences, and experiences.
import { homedir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { existsSync, realpathSync } from 'node:fs'
import { normalizeFacts, mergeFacts } from '../../protocol/task.mjs'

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

function defaultDataHome(config = {}) {
  if (config?.dataDir) return canonicalPath(config.dataDir)
  if (process.env.WHALE_HOME) return canonicalPath(process.env.WHALE_HOME)
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
  const legacy = join(dshHome, 'whale-girl')
  return canonicalPath(existsSync(legacy) ? legacy : join(homedir(), 'WhaleGirl', 'home'))
}

const services = new Map()

function tokenizeQuery(query) {
  const clean = String(query ?? '').trim().toLowerCase()
  if (!clean) return []
  const tokens = new Set()
  for (const part of clean.split(/\s+/)) {
    if (!part) continue
    tokens.add(part)
    // Add CJK 2-gram slices for substring matching inside Chinese/Japanese sentences.
    if (/[\u4e00-\u9fff]/.test(part) && part.length >= 2) {
      for (let i = 0; i <= part.length - 2; i += 1) {
        tokens.add(part.slice(i, i + 2))
      }
    }
  }
  return [...tokens]
}

function scoreText(text, query, tokens) {
  const hay = String(text ?? '').toLowerCase()
  if (!hay || !query) return 0
  let score = 0
  const qLower = query.trim().toLowerCase()
  if (hay.includes(qLower)) score += 10
  for (const token of tokens) {
    if (hay.includes(token)) score += token.length >= 3 ? 3 : 1
  }
  return score
}

export class MemoryService {
  constructor() {
    this.provider = null
    this.factsByScope = new Map()
    this.factListeners = new Set()

    this.facts = {
      list: (scopeId = 'global') => {
        const key = String(scopeId || 'global')
        return [...(this.factsByScope.get(key) ?? [])]
      },
      listAll: () => {
        const out = {}
        for (const [scope, items] of this.factsByScope.entries()) {
          if (items.length) out[scope] = [...items]
        }
        return out
      },
      set: async (scopeId = 'global', facts = []) => {
        const key = String(scopeId || 'global')
        const normalized = normalizeFacts(facts)
        if (normalized.length) this.factsByScope.set(key, normalized)
        else this.factsByScope.delete(key)
        await this.provider?.setFacts?.(key, normalized)
        this.#notifyFacts(key, normalized, normalized)
        return [...normalized]
      },
      merge: async (scopeId = 'global', delta = []) => {
        const key = String(scopeId || 'global')
        const prev = this.factsByScope.get(key) ?? []
        const prevSet = new Set(prev)
        const next = mergeFacts(prev, delta)
        const added = next.filter((item) => !prevSet.has(item))
        if (next.length) this.factsByScope.set(key, next)
        else this.factsByScope.delete(key)
        await this.provider?.setFacts?.(key, next)
        if (added.length) this.#notifyFacts(key, next, added)
        return { facts: [...next], added }
      },
      clear: async (scopeId = 'global') => {
        const key = String(scopeId || 'global')
        this.factsByScope.delete(key)
        await this.provider?.setFacts?.(key, [])
        this.#notifyFacts(key, [], [])
      },
      onChange: (listener) => {
        if (typeof listener !== 'function') return () => {}
        this.factListeners.add(listener)
        return () => this.factListeners.delete(listener)
      },
    }

    this.preferences = {
      readUser: async () => {
        if (!this.provider?.readPreferences) return []
        return this.provider.readPreferences('user')
      },
      readLongTerm: async () => {
        if (!this.provider?.readPreferences) return []
        return this.provider.readPreferences('memory')
      },
      applyOps: async (target, ops) => {
        if (!this.provider?.applyPreferenceOps) {
          throw new Error('Memory workspace provider is not registered')
        }
        return this.provider.applyPreferenceOps(target, ops)
      },
      upsert: async ({ target = 'memory', id, title, body, text, source = 'agent', date } = {}) => {
        const mergedText = text || [title, body].filter(Boolean).join('：')
        if (!mergedText) return { counts: { add: 0, update: 0, delete: 0 } }
        return this.preferences.applyOps(target, [{ op: 'upsert', ...(id ? { id } : {}), text: mergedText, source, date }])
      },
      remove: async ({ target = 'memory', id } = {}) => {
        if (!id) return { counts: { add: 0, update: 0, delete: 0 } }
        return this.preferences.applyOps(target, [{ op: 'delete', id }])
      },
    }

    this.experiences = {
      appendDaily: async (text, now = new Date()) => {
        if (!this.provider?.appendDaily) return false
        return this.provider.appendDaily(text, now)
      },
      readRecentFlow: async (days = 3, now = new Date()) => {
        if (!this.provider?.readRecentFlow) return ''
        return this.provider.readRecentFlow(days, now)
      },
      readNotes: async () => {
        if (!this.provider?.readNotes) return ''
        return this.provider.readNotes()
      },
      search: async (query, options = {}) => {
        const cleanQuery = String(query ?? '').trim()
        const limit = Math.max(1, Number(options.limit) || 10)
        if (!cleanQuery) return []
        const tokens = tokenizeQuery(cleanQuery)
        const hits = []

        for (const [scopeId, items] of this.factsByScope.entries()) {
          for (let i = 0; i < items.length; i += 1) {
            const text = items[i]
            const score = scoreText(text, cleanQuery, tokens)
            if (score > 0) {
              hits.push({
                source: `facts:${scopeId}`,
                id: `fact-${scopeId}-${i + 1}`,
                title: `工作事实 (${scopeId})`,
                snippet: text,
                score: score + 2,
              })
            }
          }
        }

        if (this.provider?.search) {
          const providerHits = await this.provider.search(cleanQuery, options)
          for (const hit of providerHits ?? []) {
            if (!String(hit?.source ?? '').startsWith('facts:')) {
              hits.push(hit)
            }
          }
        }

        return hits.sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).slice(0, limit)
      },
    }
  }

  #notifyFacts(scopeId, facts, delta) {
    for (const listener of this.factListeners) {
      try {
        listener(scopeId, [...facts], [...delta])
      } catch {
        // Listener errors must never disrupt memory mutations.
      }
    }
  }

  /** Register a concrete storage provider (such as whale-memory-workspace). */
  registerProvider(provider) {
    if (!provider || typeof provider !== 'object') {
      throw new TypeError('Memory provider must be an object')
    }
    this.provider = provider
    if (typeof provider.loadFactsSync === 'function') {
      const loaded = provider.loadFactsSync()
      if (loaded && typeof loaded === 'object') {
        for (const [scopeId, items] of Object.entries(loaded)) {
          const normalized = normalizeFacts(items)
          if (normalized.length) this.factsByScope.set(scopeId, normalized)
        }
      }
    }
    return () => {
      if (this.provider === provider) this.provider = null
    }
  }

  renderBootstrap() {
    if (this.provider?.renderBootstrap) {
      return this.provider.renderBootstrap({ factsByScope: this.facts.listAll() })
    }
    const allFacts = this.facts.listAll()
    const lines = []
    for (const [scopeId, items] of Object.entries(allFacts)) {
      lines.push(`- [${scopeId}] ${items.join('；')}`)
    }
    return lines.length ? `# 当前有效事实\n${lines.join('\n')}` : ''
  }

  async dream(day, askModel) {
    if (!this.provider?.dream) {
      return { skipped: true, reason: 'no-provider' }
    }
    return this.provider.dream(day, askModel)
  }

  dispose() {
    this.factListeners.clear()
  }
}

export function memoryServiceFor(key = 'default') {
  const id = String(key || 'default')
  let service = services.get(id)
  if (!service) {
    service = new MemoryService()
    services.set(id, service)
  }
  return service
}

export const name = 'whale-memory'

export function apply(ctx, config = {}) {
  const key = config?.workspace || defaultDataHome(config)
  const service = memoryServiceFor(key)
  if (typeof ctx?.provide === 'function') {
    ctx.provide('memory', service)
  }
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => () => service.dispose(), 'whale-memory: service')
  }
  return service
}
