// Gateway outbound delivery engine: global deduplication and per-channel capability degradation.
// Routing is the agent's call, not the Gateway's: an envelope goes to the channel it names
// (`targetChannelId`, set by channel_send / card_send), and everything else stays in the
// conversation itself (the main window, `web`). No fallback chain, no source-channel echo.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { IpcStore } from './ipc-store.mjs'
import {
  createOutboundEnvelope,
  degradeEnvelopeForChannel,
  extractPlainText,
} from '../protocol/envelope.mjs'

/** Where an envelope without an explicit target lives: the conversation in the main window. */
export const CONVERSATION_CHANNEL = 'web'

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
    maxRecords = 1000,
  } = {}) {
    this.workspace = workspace
    this.maxRecords = Math.max(1, Math.trunc(maxRecords) || 1000)
    this.deliveredIds = new Set()
    this.records = []
    this.seq = 0
    this.tail = Promise.resolve()

    if (workspace) {
      mkdirSync(workspace, { recursive: true })
      this.store = new IpcStore(join(workspace, 'ipc.sqlite'), { maxRecords: this.maxRecords })
      this.records = this.store.loadRecentRecords(this.maxRecords)
      this.seq = this.store.maxSequence()
      for (const rec of this.records) {
        if (typeof rec.id === 'string' && rec.id) this.deliveredIds.add(rec.id)
      }
    } else {
      this.store = null
    }
  }

  #delivered(id) {
    return this.deliveredIds.has(id) || Boolean(this.store?.hasDelivered(id))
  }

  #trimIds() {
    if (this.store) {
      while (this.deliveredIds.size > this.maxRecords) {
        this.deliveredIds.delete(this.deliveredIds.values().next().value)
      }
    }
  }

  getCursor(name, fallback = 0) {
    return this.store ? this.store.getCursor(name, fallback) : fallback
  }

  setCursor(name, value) {
    this.store?.setCursor(name, value)
  }

  close() {
    this.store?.close()
  }

  #enqueue(fn) {
    const run = this.tail.then(fn)
    this.tail = run.catch(() => {})
    return run
  }

  async deliver(rawEnvelope, channelsMap) {
    const envelope = createOutboundEnvelope(rawEnvelope)
    return this.#enqueue(async () => {
      if (this.#delivered(envelope.id)) {
        return { delivered: false, deduplicated: true, id: envelope.id }
      }

      const adapter = resolveAdapter(envelope.targetChannelId || CONVERSATION_CHANNEL, channelsMap)
      if (adapter) {
        const degraded = degradeEnvelopeForChannel(envelope, adapter.capabilities)
        const result = await adapter.deliver(degraded).catch((err) => ({ delivered: false, error: String(err?.message ?? err) }))
        if (result?.delivered) {
          this.deliveredIds.add(envelope.id)
          this.seq += 1
          this.#trimIds()
          const record = {
            seq: this.seq,
            id: envelope.id,
            channelId: adapter.id,
            ...(degraded.taskId ? { taskId: degraded.taskId } : {}),
            ...(degraded.replyTo ? { replyTo: degraded.replyTo } : {}),
            ...(degraded.ref ? { ref: degraded.ref } : {}),
            form: degraded.form,
            urgency: degraded.urgency,
            text: extractPlainText(degraded),
            envelope: degraded,
            at: new Date().toISOString(),
          }
          this.records.push(record)
          if (this.records.length > this.maxRecords) this.records.shift()
          this.store?.recordDelivery(envelope.id, this.seq, record)
          return {
            delivered: true,
            channelId: adapter.id,
            ...(result.externalId ? { externalId: result.externalId } : {}),
            seq: this.seq,
            envelope: degraded,
          }
        }
        return {
          delivered: false,
          reason: 'adapter-failed',
          channelId: adapter.id,
          ...(result?.error ? { error: String(result.error) } : {}),
          id: envelope.id,
        }
      }

      return { delivered: false, reason: 'no-available-channel', id: envelope.id }
    })
  }

  readAfter(afterSeq = 0) {
    const threshold = Number(afterSeq) || 0
    return {
      seq: this.seq,
      items: this.records.filter((record) => record.seq > threshold),
    }
  }
}
