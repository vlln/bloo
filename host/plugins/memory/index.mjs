// Cordis host plugin: provides ctx.memory (MemoryService) unifying facts, preferences, and experiences.
import { homedir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { existsSync, realpathSync } from 'node:fs'
import { MEMORY_FILES, MemoryLedger, factRecordsByScope, importLegacyFacts, migrateLedger } from '../../protocol/memory.mjs'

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
    this.ready = Promise.resolve()
    this.provider = null
    this.factsByScope = new Map()
    this.factListeners = new Set()
    this.ledger = new MemoryLedger()
    const legacyWrite = async (scopeId, values, mode, source = { kind: 'agent' }) => {
      const key = String(scopeId || 'global')
      const previous = new Set(this.facts.list(key))
      await this.#mutateFacts((draft) => this.ledger.legacyWrite(draft, key, values, mode, source))
      const facts = this.facts.list(key)
      return { facts, added: facts.filter((item) => !previous.has(item)) }
    }

    this.facts = {
      list: (scopeId = 'global') => {
        const key = String(scopeId || 'global')
        return [...(this.factsByScope.get(key) ?? [])]
      },
      listAll: () => {
        return Object.fromEntries(Array.from(this.factsByScope, ([scope, items]) => [scope, [...items]]))
      },
      set: async (scopeId, facts, source) => (await legacyWrite(scopeId, facts, 'set', source)).facts,
      merge: (scopeId, facts, source) => legacyWrite(scopeId, facts, 'merge', source),
      clear: (scopeId, source) => legacyWrite(scopeId, [], 'set', source),
      records: (scopeId) => this.ledger.records(scopeId),
      change: (input, source) => this.#mutateFacts((draft) => this.ledger.change(draft, input, source)),
      snapshot: (work) => this.ledger.snapshot(work),
      updates: (work, since) => this.ledger.updates(work, since),
      onChange: (listener) => {
        if (typeof listener !== 'function') return () => {}
        this.factListeners.add(listener)
        return () => this.factListeners.delete(listener)
      },
    }

    // What he reads and edits directly: the two ledger views, then the files the provider keeps on disk (her persona).
    this.files = {
      list: async () => {
        await this.ready
        return [
          ...MEMORY_FILES.map((id) => ({ id, kind: 'memory', ...this.ledger.file(id) })),
          ...(await this.provider?.readPersonaFiles?.() ?? []),
        ]
      },
      write: async ({ id, content, revision } = {}, source) => {
        if (MEMORY_FILES.includes(id)) {
          const changes = await this.#mutateFacts((draft) => this.ledger.editFile(draft, id, content, revision, source))
          return { id, kind: 'memory', ...this.ledger.file(id), changes }
        }
        if (!this.provider?.writePersonaFile) throw Object.assign(new Error('Unknown file'), { statusCode: 404 })
        return this.provider.writePersonaFile(id, content, revision)
      },
      // Her own persona changes, newest first; each one in effect can be undone.
      changes: async () => {
        await this.ready
        return this.provider?.personaChanges?.list() ?? []
      },
      undo: async (changeId) => {
        await this.ready
        if (!this.provider?.revertPersonaChange) throw Object.assign(new Error('Unknown change'), { statusCode: 404 })
        return this.provider.revertPersonaChange(changeId)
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

        for (const fact of this.facts.records()) {
          if (fact.status !== 'active') continue
          const text = fact.description
          const score = scoreText(`${fact.name} ${text}`, cleanQuery, tokens)
          if (score > 0) {
            hits.push({
              source: `facts:${fact.scopeId}`,
              id: fact.id,
              revision: fact.revision,
              provenance: fact.source,
              evidence: fact.evidence,
              title: fact.name,
              confidence: fact.confidence,
              snippet: `[${fact.confidence}] ${text}`,
              score: score + 2,
            })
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

        const selected = hits.sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).slice(0, limit)
        for (const hit of selected.filter((hit) => hit.confidence)) {
          const entry = this.facts.records().find((entry) => entry.id === hit.id)
          if (entry?.status === 'active') await this.facts.change({ op: 'use', id: entry.id, revision: entry.revision }, { kind: 'agent_inferred', ref: 'recall' })
        }
        return selected
      },
    }
  }

  #loadFactIndex() {
    this.factsByScope = new Map(Object.entries(factRecordsByScope(this.ledger.state)))
  }

  async #mutateFacts(fn) {
    await this.ready
    const result = await this.ledger.mutate((draft) => {
      const seq = draft.seq
      const value = fn(draft)
      this.ledger.evict(draft)
      return { value, changed: draft.seq !== seq }
    }, this.provider?.saveFactLedger)
    if (result.changed) {
      this.#loadFactIndex()
      this.#notifyFacts()
    }
    return result.value
  }

  #notifyFacts() {
    for (const listener of this.factListeners) {
      try {
        listener()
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
    provider.bindMemory?.(this)
    if (provider.loadFactLedgerSync || provider.loadFactsSync) {
      this.ledger.state = migrateLedger(provider.loadFactLedgerSync?.() ?? importLegacyFacts(provider.loadFactsSync?.()))
      this.#loadFactIndex()
    }
    this.ready = Promise.resolve(provider.initialize?.(this)).then(() => this.#loadFactIndex())
    this.ready.catch(() => {})
    return () => {
      if (this.provider === provider) this.provider = null
    }
  }

  renderBootstrap(options = {}) {
    if (this.provider?.renderBootstrap) {
      return this.provider.renderBootstrap({ ...options, entries: this.facts.records().filter((entry) => entry.status === 'active' && entry.confidence === 'high') })
    }
    const allFacts = factRecordsByScope({ entries: this.ledger.state.entries.filter((item) => item.versions.at(-1).confidence === 'high') })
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
