// Content-addressed quote resolution.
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
 * When `uri` is a `whale://` resource address, preserve it as `[excerpt](uri)` for the model.
 *
 * @param {string | undefined} excerpt
 * @param {string} text
 * @param {string} [uri]
 * @returns {string}
 */
export function formatMarkdownQuote(excerpt, text, uri = '') {
  const cleanText = String(text ?? '').trim()
  const cleanExcerpt = normalizeQuoteText(excerpt).slice(0, 200)
  if (!cleanExcerpt) return cleanText
  const cleanUri = typeof uri === 'string' && /^(?:whale|app):\/\//i.test(uri.trim()) ? uri.trim() : ''
  const quoteLine = cleanUri
    ? `[${cleanExcerpt.replace(/[\[\]]/g, ' ').trim()}](${cleanUri})`
    : cleanExcerpt
  if (!cleanText) return `> ${quoteLine}`
  if (/^>\s/.test(cleanText)) return cleanText
  return `> ${quoteLine}\n\n${cleanText}`
}

