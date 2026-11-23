// Gateway ChannelAdapter for Web console surface (supports rich cards, forms, and Worker bypass).
import { createInboundEnvelope } from '../../protocol/envelope.mjs'

export const WEB_CLIENT_CAPABILITIES = Object.freeze({
  forms: Object.freeze(['line', 'card', 'question', 'digest']),
  blocks: Object.freeze(['text', 'code', 'image', 'file', 'action_group']),
  canAsk: true,
  canInterrupt: false,
  streaming: true,
  quietHoursAware: false,
})

export function createWebClientAdapter({ id = 'web', onDeliver, onPresence, maxRecords = 1000 } = {}) {
  const delivered = []
  const limit = Math.max(1, Math.trunc(maxRecords) || 1000)
  let presence = { running: false, activeTasks: 0, motionSlot: 'idle', busy: false }
  let inboundHandler = null

  return {
    id,
    capabilities: WEB_CLIENT_CAPABILITIES,
    delivered,

    async start(onInbound) {
      inboundHandler = onInbound
    },

    async stop() {
      inboundHandler = null
    },

    async deliver(envelope) {
      delivered.push(envelope)
      if (delivered.length > limit) delivered.splice(0, delivered.length - limit)
      await onDeliver?.(envelope)
      return { delivered: true, externalId: envelope.id }
    },

    async syncPresence(nextState) {
      presence = { ...presence, ...nextState }
      await onPresence?.(presence)
    },

    get presence() {
      return { ...presence }
    },

    /** Route conversational prompt to HyperAgent (Path A). */
    async sendMessage({ id: msgId, text = '', images, files, replyTo, senderId = 'owner' } = {}) {
      if (!inboundHandler) throw new Error(`Web adapter (${id}) is not attached to Gateway`)
      return inboundHandler(
        createInboundEnvelope({
          id: msgId,
          channelId: id,
          senderId,
          text,
          images,
          files,
          replyTo,
          target: { kind: 'hyperagent' },
        }),
      )
    },

    /** Route direct command straight to a specific Worker/Session (Path B bypass). */
    async sendToWorker({ id: msgId, workerId, sessionId, text = '', replyTo, senderId = 'owner' } = {}) {
      if (!inboundHandler) throw new Error(`Web adapter (${id}) is not attached to Gateway`)
      return inboundHandler(
        createInboundEnvelope({
          id: msgId,
          channelId: id,
          senderId,
          text,
          replyTo,
          target: { kind: 'worker', workerId, ...(sessionId ? { sessionId } : {}) },
        }),
      )
    },
  }
}
