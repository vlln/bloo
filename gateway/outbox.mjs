// Gateway outbound delivery engine: global deduplication, quiet-hours gating,
// source-route priority, fallback chain, and per-channel capability degradation.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  createOutboundEnvelope,
  degradeEnvelopeForChannel,
  extractPlainText,
  isQuietHours,
} from '../protocol/envelope.mjs'

export const DEFAULT_FALLBACK_CHAIN = Object.freeze([
  'desktop:pet',
  'desktop:panel',
  'im:default',
  'web',
])

function resolveAdapter(candidateId, channelsMap) {
  if (!candidateId || !channelsMap) return null
  if (channelsMap.has(candidateId)) return channelsMap.get(candidateId)
  if (candidateId === 'im' || candidateId === 'im:default') {
    for (const [id, adapter] of channelsMap.entries()) {
      if (id.startsWith('im:')) return adapter
    }
  }
  return null
}

export class GatewayOutbox {
  constructor({
    workspace = '',
    fallbackChain = DEFAULT_FALLBACK_CHAIN,
    quietFrom = 23,
    quietTo = 8,
    nowFn = () => new Date(),
  } = {}) {
    this.workspace = workspace
    this.fallbackChain = Array.isArray(fallbackChain) && fallbackChain.length ? [...fallbackChain] : [...DEFAULT_FALLBACK_CHAIN]
    this.quietFrom = quietFrom
    this.quietTo = quietTo
    this.nowFn = typeof nowFn === 'function' ? nowFn : () => new Date()

    this.outboxPath = workspace ? join(workspace, 'outbox.jsonl') : ''
    this.statePath = workspace ? join(workspace, '.outbox-state.json') : ''

    this.seq = 0
    this.deliveredIds = new Set()
    this.heldQueue = []
    this.records = []
    this.tail = Promise.resolve()

    this.#loadSync()
  }

  #loadSync() {
    if (!this.workspace) return
    if (this.outboxPath && existsSync(this.outboxPath)) {
      try {
        const raw = readFileSync(this.outboxPath, 'utf8')
        for (const line of raw.split('\n')) {
          if (!line.trim()) continue
          const rec = JSON.parse(line)
          this.records.push(rec)
          if (typeof rec.seq === 'number') this.seq = Math.max(this.seq, rec.seq)
          if (typeof rec.id === 'string' && rec.id) this.deliveredIds.add(rec.id)
        }
      } catch {
        // Retain whatever records parsed cleanly.
      }
    }
    if (this.statePath && existsSync(this.statePath)) {
      try {
        const state = JSON.parse(readFileSync(this.statePath, 'utf8'))
        if (typeof state.seq === 'number') this.seq = Math.max(this.seq, state.seq)
        for (const id of state.deliveredIds ?? []) {
          if (typeof id === 'string' && id) this.deliveredIds.add(id)
        }
        if (Array.isArray(state.heldQueue)) {
          this.heldQueue = state.heldQueue.filter((e) => e && typeof e.id === 'string' && !this.deliveredIds.has(e.id))
        }
      } catch {
        // Ignore corrupt outbox state cache.
      }
    }
  }

  #saveStateSync() {
    if (!this.workspace || !this.statePath) return
    mkdirSync(this.workspace, { recursive: true })
    const tmp = `${this.statePath}.tmp-${process.pid}`
    const payload = {
      seq: this.seq,
      deliveredIds: [...this.deliveredIds].slice(-1000),
      heldQueue: this.heldQueue,
    }
    writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`)
    renameSync(tmp, this.statePath)
  }

  #appendRecordSync(record) {
    this.records.push(record)
    if (!this.workspace || !this.outboxPath) return
    mkdirSync(this.workspace, { recursive: true })
    appendFileSync(this.outboxPath, `${JSON.stringify(record)}\n`)
  }

  #enqueue(fn) {
    const run = this.tail.then(fn)
    this.tail = run.catch(() => {})
    return run
  }

  #buildCandidates(envelope) {
    if (envelope.targetChannelId) return [envelope.targetChannelId]
    if (envelope.sourceChannelId) {
      return [envelope.sourceChannelId, ...this.fallbackChain.filter((id) => id !== envelope.sourceChannelId)]
    }
    return [...this.fallbackChain]
  }

  async deliver(rawEnvelope, channelsMap, options = {}) {
    const envelope = createOutboundEnvelope(rawEnvelope)
    return this.#enqueue(async () => {
      if (this.deliveredIds.has(envelope.id)) {
        this.heldQueue = this.heldQueue.filter((item) => item.id !== envelope.id)
        return { delivered: false, deduplicated: true, id: envelope.id }
      }

      const isDirectReply = Boolean(envelope.sourceChannelId)
      const candidates = this.#buildCandidates(envelope)
      const resolved = []
      const seenAdapters = new Set()
      for (const candidateId of candidates) {
        const adapter = resolveAdapter(candidateId, channelsMap)
        if (adapter && !seenAdapters.has(adapter.id)) {
          seenAdapters.add(adapter.id)
          resolved.push(adapter)
        }
      }

      const now = options.now ?? this.nowFn()
      const inQuiet = isQuietHours(now, this.quietFrom, this.quietTo)
      const firstAdapter = resolved[0]
      const quietAware = firstAdapter?.capabilities ? firstAdapter.capabilities.quietHoursAware !== false : true

      if (!options.bypassQuietHours && !isDirectReply && envelope.urgency !== 'now' && inQuiet && quietAware) {
        if (!this.heldQueue.some((item) => item.id === envelope.id)) {
          this.heldQueue.push(envelope)
          this.#saveStateSync()
        }
        return { delivered: false, heldForQuietHours: true, id: envelope.id }
      }

      for (const adapter of resolved) {
        const degraded = degradeEnvelopeForChannel(envelope, adapter.capabilities)
        const result = await adapter.deliver(degraded).catch(() => ({ delivered: false }))
        if (result?.delivered) {
          this.deliveredIds.add(envelope.id)
          this.heldQueue = this.heldQueue.filter((item) => item.id !== envelope.id)
          this.seq += 1
          const record = {
            seq: this.seq,
            id: envelope.id,
            channelId: adapter.id,
            ...(degraded.taskId ? { taskId: degraded.taskId } : {}),
            form: degraded.form,
            urgency: degraded.urgency,
            text: extractPlainText(degraded),
            envelope: degraded,
            at: new Date().toISOString(),
          }
          this.#appendRecordSync(record)
          this.#saveStateSync()
          return {
            delivered: true,
            channelId: adapter.id,
            ...(result.externalId ? { externalId: result.externalId } : {}),
            seq: this.seq,
            envelope: degraded,
          }
        }
      }

      return { delivered: false, reason: 'no-available-channel', id: envelope.id }
    })
  }

  async flushHeld(channelsMap, now = this.nowFn()) {
    if (isQuietHours(now, this.quietFrom, this.quietTo)) {
      return { flushed: [], heldRemaining: this.heldQueue.length }
    }
    const pending = [...this.heldQueue]
    const flushed = []
    for (const env of pending) {
      const res = await this.deliver(env, channelsMap, { now, bypassQuietHours: true })
      if (res.delivered) flushed.push(res)
    }
    return { flushed, heldRemaining: this.heldQueue.length }
  }

  readAfter(afterSeq = 0) {
    const threshold = Number(afterSeq) || 0
    return {
      seq: this.seq,
      items: this.records.filter((record) => record.seq > threshold),
    }
  }
}
