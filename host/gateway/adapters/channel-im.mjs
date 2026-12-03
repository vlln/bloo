// Gateway ChannelAdapter bridging external IM channels (e.g. dsh-im Telegram / Feishu / Slack).
import { createInboundEnvelope, extractPlainText } from '../../protocol/envelope.mjs'
import { stripWhaleLinks } from '../../protocol/whale-uri.mjs'

export function createImChannelAdapter({
  platform = 'telegram',
  id,
  capabilities = {},
  transport,
  recordSent = true,
} = {}) {
  const channelId = id || `im:${platform}`
  const normalizedCaps = Object.freeze({
    forms: Object.freeze(Array.isArray(capabilities.forms) ? capabilities.forms : ['line', 'card', 'digest']),
    blocks: Object.freeze(Array.isArray(capabilities.blocks) ? capabilities.blocks : ['text', 'code', 'image', 'file']),
    canAsk: Boolean(capabilities.canAsk ?? false),
    canInterrupt: capabilities.canInterrupt ?? true,
    streaming: Boolean(capabilities.streaming ?? false),
    quietHoursAware: capabilities.quietHoursAware ?? true,
  })

  const sent = []
  let inboundHandler = null

  return {
    id: channelId,
    platform,
    capabilities: normalizedCaps,
    sent,

    async start(onInbound) {
      inboundHandler = onInbound
    },

    async stop() {
      inboundHandler = null
    },

    /** Convert an external IM message into a Gateway InboundEnvelope and dispatch it. */
    async receiveExternalMessage({ id: msgId, senderId = 'im-user', text = '', images, files, replyTo, target } = {}) {
      if (!inboundHandler) throw new Error(`IM adapter (${channelId}) is not attached to Gateway`)
      const envelope = createInboundEnvelope({
        id: msgId,
        channelId,
        senderId,
        text,
        images,
        files,
        replyTo,
        target,
      })
      return inboundHandler(envelope)
    },

    async deliver(envelope) {
      const text = stripWhaleLinks(extractPlainText(envelope))
      const record = {
        channelId,
        platform,
        envelopeId: envelope.id,
        text,
        envelope,
      }
      if (recordSent) sent.push(record)
      const externalResult = await transport?.send?.(record)
      return {
        delivered: true,
        externalId: externalResult?.externalId || `immsg_${envelope.id}`,
      }
    },
  }
}
