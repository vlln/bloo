// Content-addressed quote resolution & semantic turn-context formatting.
// Zero message IDs are injected into prompts; agent quote actions resolve
// target messages by matching an exact excerpt against recent timeline entries.

/**
 * Normalize whitespace for stable excerpt matching across line breaks.
 * @param {string} value
 * @returns {string}
 */
export function normalizeQuoteText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function resolveItemRole(item) {
  if (item?.role === 'user' || item?.role === 'assistant') return item.role
  if (item?.kind === 'inbound') return 'user'
  if (item?.kind === 'outbound') return 'assistant'
  return ''
}

/**
 * Search a chronological timeline in reverse order (most recent first) for a
 * message whose normalized text contains the given excerpt.
 *
 * @param {Array<{ id?: string, kind?: string, role?: string, text?: string }>} items
 * @param {string} quote
 * @param {{ role?: 'user' | 'assistant' }} [options]
 * @returns {{ id: string, envelopeId: string, role: string, excerpt: string } | null}
 */
export function findQuotedMessage(items, quote, { role } = {}) {
  const needle = normalizeQuoteText(quote)
  if (!needle || !Array.isArray(items) || items.length === 0) return null
  const wantRole = role === 'user' || role === 'assistant' ? role : ''

  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i]
    if (!item || typeof item.id !== 'string' || !item.id.trim()) continue
    const itemRole = resolveItemRole(item)
    if (wantRole && itemRole !== wantRole) continue
    const haystack = normalizeQuoteText(item.text)
    if (!haystack) continue
    if (haystack.includes(needle)) {
      const id = item.id.trim()
      return {
        id,
        envelopeId: id.replace(/^host:/, ''),
        role: itemRole,
        excerpt: haystack.slice(0, 120),
      }
    }
  }
  return null
}

/**
 * Format a user quote reply as standard Markdown blockquote (`> excerpt\n\ntext`),
 * so both the model and persistent session history read it naturally without machine tags.
 *
 * @param {string | undefined} excerpt
 * @param {string} text
 * @returns {string}
 */
export function formatMarkdownQuote(excerpt, text) {
  const cleanText = String(text ?? '').trim()
  const cleanExcerpt = normalizeQuoteText(excerpt).slice(0, 200)
  if (!cleanExcerpt) return cleanText
  if (!cleanText) return `> ${cleanExcerpt}`
  if (/^>\s/.test(cleanText)) return cleanText
  return `> ${cleanExcerpt}\n\n${cleanText}`
}

/**
 * Format semantic per-turn dynamic context for `ctx.systemPrompt.context('whale:turn')`.
 * Never includes internal message IDs.
 *
 * @param {{ channel?: string } | null | undefined} turn
 * @returns {string}
 */
export function formatTurnContext(turn) {
  if (!turn || typeof turn !== 'object') return ''
  const channel = typeof turn.channel === 'string' ? turn.channel.trim() : ''
  return channel ? `[Turn Context] channel=${channel}` : ''
}
