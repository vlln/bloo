const REPLY_TAG_RE = /\[\[reply:([A-Za-z0-9_.:-]+)\]\]/g

export const QUOTE_REPLY_HINT = [
  '## 引用回复',
  '- 用户每条消息前会带 `[msg:ID]`（若他引用了某条消息，会标出 `引用 ID: "原文"`）。',
  '- 当他连续发了多句话、或你想明确回应早先某一句时，可在对应回复段落开头写 `[[reply:ID]]`；系统会自动剥离标记并显示引用卡片。',
].join('\n')

/**
 * Build a compact inbound prefix so the agent sees both the incoming message id
 * and any quoted target excerpt.
 * @param {{ id?: string, replyTo?: { envelopeId?: string, excerpt?: string } }} [envelope]
 * @returns {string}
 */
export function formatInboundQuotePrefix(envelope) {
  const id = typeof envelope?.id === 'string' ? envelope.id.trim() : ''
  if (!id) return ''
  const quotedId = typeof envelope?.replyTo?.envelopeId === 'string' ? envelope.replyTo.envelopeId.trim() : ''
  if (!quotedId) return `[msg:${id}]`
  const rawExcerpt = typeof envelope?.replyTo?.excerpt === 'string' ? envelope.replyTo.excerpt.replace(/\s+/g, ' ').trim() : ''
  const excerpt = rawExcerpt ? `: "${rawExcerpt.slice(0, 120)}"` : ''
  return `[msg:${id} 引用 ${quotedId}${excerpt}]`
}

/**
 * Prepend the inbound message/quote marker to a prompt content array without mutating it.
 * @param {Array<{ type: string, text?: string }>} content
 * @param {{ id?: string, replyTo?: { envelopeId?: string, excerpt?: string } }} [envelope]
 */
export function withInboundQuoteContext(content, envelope) {
  const list = Array.isArray(content) ? content : []
  const prefix = formatInboundQuotePrefix(envelope)
  if (!prefix) return list
  const idx = list.findIndex((part) => part?.type === 'text' && typeof part.text === 'string')
  if (idx === -1) return [{ type: 'text', text: prefix }, ...list]
  return list.map((part, i) => (i === idx ? { ...part, text: `${prefix}\n${part.text}` } : part))
}

/**
 * Parse `[[reply:ID]]` markers in assistant output into discrete outbound segments.
 * @param {string} rawText
 * @returns {Array<{ text: string, replyTo?: { envelopeId: string } }>}
 */
export function parseQuoteReplies(rawText) {
  const text = String(rawText ?? '').trim()
  if (!text) return []
  const matches = [...text.matchAll(REPLY_TAG_RE)]
  if (matches.length === 0) return [{ text }]

  const segments = []
  const leading = text.slice(0, matches[0].index).trim()
  if (leading) segments.push({ text: leading })

  for (let i = 0; i < matches.length; i += 1) {
    const match = matches[i]
    const start = match.index + match[0].length
    const end = i + 1 < matches.length ? matches[i + 1].index : text.length
    const body = text.slice(start, end).trim()
    if (!body) continue
    segments.push({ text: body, replyTo: { envelopeId: match[1] } })
  }
  return segments
}
