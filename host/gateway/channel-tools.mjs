// Gateway Channel tool specs (channel_list / channel_send / channel_action)
// + single-exit targetChannel routing helper + AgentBridge factory for Relay decoupling.

export function normalizeChannelId(id) {
  const raw = String(id || '').trim()
  if (raw === 'web') return 'desktop'
  if (raw === 'desktop:pet') return 'pet'
  if (raw === 'im:feishu') return 'feishu'
  return raw
}

/**
 * Computes the unique targetChannel for an outbound reply (single-exit, zero-echo rule):
 * 1. Explicit tool override -> channelId
 * 2. Passive reply -> sourceChannel
 * 3. Proactive/scheduled (sourceChannel === null) -> desktop(focused) > pet(online) > feishu(online) > desktop
 */
export function resolveTargetChannel({ sourceChannel = null, explicitChannel = null, adapters = [] } = {}) {
  if (explicitChannel) return normalizeChannelId(explicitChannel)
  if (sourceChannel) return normalizeChannelId(sourceChannel)

  const list = adapters.map((a) => ({
    id: normalizeChannelId(a.id),
    kind: a.kind,
    state: typeof a.getState === 'function' ? a.getState() : { status: 'offline' },
  }))
  const desktopFocused = list.find((a) => a.id === 'desktop' && a.state.status === 'online' && a.state.focused)
  if (desktopFocused) return 'desktop'
  const petOnline = list.find((a) => a.id === 'pet' && a.state.status === 'online')
  if (petOnline) return 'pet'
  const feishuOnline = list.find((a) => a.id === 'feishu' && a.state.status === 'online')
  if (feishuOnline) return 'feishu'
  const anyOnline = list.find((a) => a.state.status === 'online')
  return anyOnline ? anyOnline.id : 'desktop'
}

/**
 * Creates a thin AgentBridge boundary decoupling Gateway from HyperAgent internals
 * (in-process direct call by default; swappable to WS/HTTP for standalone Relay Server).
 */
export function createInProcessAgentBridge({ sendInbound, onOutbound, resolveApproval, listHistory }) {
  return {
    sendInbound: (msg) => sendInbound(msg),
    onOutbound: (listener) => onOutbound(listener),
    resolveApproval: (approvalId, decision) => resolveApproval(approvalId, decision),
    listHistory: (opts) => listHistory(opts),
  }
}

const DEFAULT_OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
}

export function channelToolSpecs(gateway) {
  return [
    {
      name: 'channel_list',
      description: 'List connected channels (e.g. desktop, pet, feishu), their online/focused state, and supported capabilities.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: DEFAULT_OUTPUT,
      async execute() {
        const items = await gateway.listChannelStates()
        return { channels: items }
      },
    },
    {
      name: 'channel_send',
      description: 'Send a message explicitly to a channel (cross-channel forwarding or quoting a specific past message). Omit channel to use the active source channel. Ordinary replies are delivered automatically from your response text; follow with no_reply() if this tool already delivered your reply.',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'Message text to send.' },
          channel: { type: 'string', description: 'Optional target channel id, e.g. "desktop", "feishu", "pet". Defaults to the active source channel.' },
          quote: { type: 'string', description: 'Optional exact excerpt from a past user or assistant message to quote (most recent match wins).' },
          quote_role: { type: 'string', enum: ['user', 'assistant'], description: 'Optional role filter ("user" or "assistant") to disambiguate quote matching.' },
          attachments: { type: 'array', items: { type: 'string' } },
        },
        required: ['text'],
        additionalProperties: false,
      },
      output: DEFAULT_OUTPUT,
      async execute({ channel, channel_id, text, quote, quote_role, reply_to, attachments }) {
        const target = normalizeChannelId(channel ?? channel_id ?? '')
        const cleanText = String(text || '').trim()
        if (!cleanText) throw new Error('channel_send requires non-empty text')
        return gateway.sendToChannel({
          ...(target ? { channelId: target } : {}),
          text: cleanText,
          ...(typeof quote === 'string' && quote.trim() ? { quote: quote.trim() } : {}),
          ...(quote_role ? { quoteRole: quote_role } : {}),
          ...(reply_to ? { replyTo: reply_to } : {}),
          ...(Array.isArray(attachments) && attachments.length ? { attachments } : {}),
        })
      },
    },
    {
      name: 'channel_action',
      description: 'Perform a lightweight channel-specific action declared in channel capabilities (e.g. feishu react emoji with params { quote, quote_role?, emoji }, or pet mood cue with { mood }). Follow with no_reply() when no text reply is needed.',
      parameters: {
        type: 'object',
        properties: {
          channel: { type: 'string', description: 'Target channel id, e.g. "feishu" or "pet".' },
          action: { type: 'string' },
          params: { type: 'object' },
        },
        required: ['channel', 'action'],
        additionalProperties: false,
      },
      output: DEFAULT_OUTPUT,
      async execute({ channel, channel_id, action, params = {} }) {
        const target = normalizeChannelId(channel ?? channel_id)
        if (!target) throw new Error('channel_action requires a non-empty channel')
        return gateway.performChannelAction({
          channelId: target,
          action: String(action || '').trim(),
          params,
        })
      },
    },
  ]
}
