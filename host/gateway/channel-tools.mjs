// Gateway Channel tool specs (channel_list / channel_send / channel_action)
// + AgentBridge factory for Relay decoupling.


export function normalizeChannelId(id) {
  const raw = String(id || '').trim()
  if (raw === 'web') return 'desktop'
  if (raw === 'desktop:pet') return 'pet'
  if (raw === 'im:feishu') return 'feishu'
  return raw
}

const LEGACY_CHANNEL_ALIAS = { desktop: 'web', pet: 'desktop:pet', feishu: 'im:feishu' }

/** Every id a channel may be registered under: as requested, its public id, its legacy alias. */
export function channelIdCandidates(id) {
  const raw = String(id || '').trim()
  const norm = normalizeChannelId(raw)
  return [...new Set([raw, norm, LEGACY_CHANNEL_ALIAS[norm]].filter(Boolean))]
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
      description: 'List connected channels (e.g. desktop, pet, feishu, feed), their online/focused state, and supported capabilities.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: DEFAULT_OUTPUT,
      async execute() {
        const items = await gateway.listChannelStates()
        return { channels: items }
      },
    },
    {
      name: 'channel_send',
      description: 'Send a message to a channel: "desktop" (the main window), "pet" (a bubble above the desktop pet), "feishu" (the owner\'s Feishu chat), or "feed" (the Moments-style Feed; pass reply_to with an entryId or whale://feed/<id> to reply under a post, or omit reply_to to post a new thought). Your plain response text stays in the conversation in the main window and reaches no other channel; a message that should arrive somewhere else goes through this tool. Follow with no_reply() when this tool already carried your whole reply.',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'Message text to send.' },
          channel: { type: 'string', description: 'Target channel id: "desktop", "pet", "feishu", or "feed" (see channel_list).' },
          reply_to: { type: 'string', description: 'Optional target id to reply to (e.g. for channel="feed", the entry id fd_... or whale://feed/<id>).' },
          quote: { type: 'string', description: 'Optional exact excerpt from a past user or assistant message to quote (most recent match wins).' },
          quote_role: { type: 'string', enum: ['user', 'assistant'], description: 'Optional role filter ("user" or "assistant") to disambiguate quote matching.' },
          attachments: { type: 'array', items: { type: 'string' }, description: 'Optional absolute local file paths to attach. Feishu receives them as native file messages; the client shows file rows.' },
        },
        required: ['channel'],
        additionalProperties: false,
      },
      output: DEFAULT_OUTPUT,
      async execute({ channel, channel_id, text, quote, quote_role, reply_to, attachments }) {
        const target = normalizeChannelId(channel ?? channel_id ?? '')
        if (!target) throw new Error('channel_send requires a channel: "desktop", "pet", "feishu", or "feed"')
        const cleanText = String(text || '').trim()
        // Stickers are content, not commands: `![x](sticker:<ref>)` inside the text lifts
        // to a sticker block at emission. The dedicated param died 2026-12-05 — one
        // language for all surfaces instead of per-channel special tooling.
        if (!cleanText) throw new Error('channel_send requires non-empty text (use ![x](sticker:<ref>) inside it for a sticker)')
        return gateway.sendToChannel({
          channelId: target,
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
      description: 'Perform a lightweight channel-specific action declared in channel capabilities (e.g. feishu react with params { quote, quote_role?, emoji } where emoji is like 👍 or a Feishu emoji_type such as THUMBSUP; pet body cue with params { cue?, category?, text?, durationMs?, mood?, preset?, weight?, value?, target?, side?, x?, y?, space?, stand_at?, look_back_ms? }, cues listed in pet capabilities.body.supportedCues). Channels that do not declare the action return unsupported. Follow with no_reply() when no text reply is needed.',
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
    {
      name: 'card_send',
      description: 'Send a standalone rich interactive card. Default mode "structured" handles summaries, lists, forms, and progress steps; mode "html" renders a self-contained sandboxed HTML widget (interactive chart, checklist, timeline, comparison table) with theme CSS vars and window.whale.{submit,setState,open,resize}. Always provide title and summary for cross-channel fallback. Follow with no_reply() when the card already delivers your full response.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Card title.' },
          summary: { type: 'string', description: '1-2 sentence plain-text summary (used for weak-channel fallback and history).' },
          mode: { type: 'string', enum: ['structured', 'html'], description: 'Default "structured". Use "html" for open-domain interactive widgets.' },
          channel: { type: 'string', description: 'Optional target channel id; omitted means the conversation in the main window.' },
          html: { type: 'string', description: 'Self-contained HTML snippet (for mode="html", max 64KB; no external scripts).' },
          html_path: { type: 'string', description: 'Local .html file path to inline into the sandboxed widget (alternative to html).' },
          height: { type: 'number', description: 'Initial widget height in px (120-560, default 240, for mode="html").' },
          state: { type: 'object', description: 'Optional initial persistent widget state restored across restarts.' },
          fields: {
            type: 'array',
            items: {
              type: 'object',
              properties: { label: { type: 'string' }, value: { type: 'string' } },
              required: ['label', 'value'],
            },
          },
          markdown: { type: 'string', description: 'Optional concise markdown body.' },
          items: {
            type: 'array',
            description: 'Compact list items (e.g. daily digest, search hits).',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                subtitle: { type: 'string' },
                url: { type: 'string' },
                thumbnail: { type: 'string' },
              },
              required: ['title'],
            },
          },
          steps: {
            type: 'array',
            description: 'Progress timeline steps.',
            items: {
              type: 'object',
              properties: {
                label: { type: 'string' },
                state: { type: 'string', enum: ['done', 'running', 'pending', 'failed'] },
                detail: { type: 'string' },
              },
              required: ['label', 'state'],
            },
          },
          file: {
            type: 'object',
            properties: { path: { type: 'string' }, name: { type: 'string' }, mime: { type: 'string' } },
            required: ['path'],
          },
          inputs: {
            type: 'array',
            description: 'Lightweight interactive form controls.',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                label: { type: 'string' },
                kind: { type: 'string', enum: ['single_select', 'multi_select', 'text'] },
                options: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: { value: { type: 'string' }, label: { type: 'string' } },
                    required: ['value', 'label'],
                  },
                },
                placeholder: { type: 'string' },
              },
              required: ['name', 'label', 'kind'],
            },
          },
          actions: {
            type: 'array',
            description: '1-3 action buttons (kind: "open" for file/url/whale:// nav, "submit" to return decision to agent).',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                label: { type: 'string' },
                style: { type: 'string', enum: ['primary', 'secondary', 'danger'] },
                kind: { type: 'string', enum: ['open', 'submit', 'approve'] },
                target: { type: 'string' },
                payload: { type: 'object' },
              },
              required: ['label'],
            },
          },
        },
        required: ['title', 'summary'],
        additionalProperties: false,
      },
      output: DEFAULT_OUTPUT,
      async execute(args) {
        const channel = args.channel ? normalizeChannelId(args.channel) : undefined
        return gateway.sendCard({ ...args, ...(channel ? { channel } : {}) })
      },
    },
    {
      name: 'card_update',
      description: 'Update an existing rich card in-place by card_id (e.g. refresh progress steps, mark resolved, or cancel an unanswered prompt card).',
      parameters: {
        type: 'object',
        properties: {
          card_id: { type: 'string', description: 'Card ID returned by card_send.' },
          status: { type: 'string', enum: ['active', 'pending', 'resolved', 'cancelled'] },
          title: { type: 'string' },
          summary: { type: 'string' },
          markdown: { type: 'string' },
          steps: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                label: { type: 'string' },
                state: { type: 'string', enum: ['done', 'running', 'pending', 'failed'] },
                detail: { type: 'string' },
              },
              required: ['label', 'state'],
            },
          },
          items: { type: 'array', items: { type: 'object' } },
          actions: { type: 'array', items: { type: 'object' } },
          state: { type: 'object', description: 'Incremental persistent state merged into card.state.' },
          resolved_summary: { type: 'string' },
        },
        required: ['card_id'],
        additionalProperties: false,
      },
      output: DEFAULT_OUTPUT,
      async execute({ card_id, ...patch }) {
        const id = String(card_id || '').trim()
        if (!id) throw new Error('card_update requires a non-empty card_id')
        return gateway.updateCard({ card_id: id, patch })
      },
    },
  ]
}
