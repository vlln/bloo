// How text and images are read out of DSH session events, and how panel sends become
// prompt content. Pure helpers shared by the host lifecycle and the history projection.

/** Marks a message that is her own check material, never the user's words. */
export const WAKE_MARK = '\u200b\u200b[wg] '

/** Whether a line is her own check material (zero-width prefixes survive trim). */
export const isWakeMark = (text) => String(text).replace(/^[\u200b\u200c\u200d\ufeff]+/, '').startsWith('[wg]')

export function messageText(event) {
  const content = event?.data?.message?.content ?? event?.data?.content ?? []
  if (!Array.isArray(content)) return ''
  return content
    .filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join(' ')
    .trim()
}

/**
 * Text as the desktop panel gets it. Markdown indentation is content (nested
 * lists, indented code), so only trailing whitespace is dropped; blank lines
 * still collapse so a message keeps one paragraph per gap.
 */
export function cleanTalkText(raw) {
  return String(raw)
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/^\n+|\n+$/g, '')
    .replace(/\n{3,}/g, '\n\n')
}

/** Images carried by one message, as the panel addresses them (no bytes here). */
export function messageImages(event) {
  const content = event?.data?.message?.content ?? event?.data?.content ?? []
  if (!Array.isArray(content)) return []
  const images = []
  for (const part of content) {
    if (part?.type !== 'image') continue
    const id = part.attachment?.attachmentId
    if (typeof id !== 'string' || !id) continue
    images.push({ id, mediaType: String(part.attachment?.mediaType ?? '') })
  }
  return images
}

const TALK_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
const TALK_IMAGE_LIMIT = 4

/**
 * Request images as prompt parts. Everything untrusted is checked here, before
 * the handler touches the session: at most four, declared type on the allowed
 * list, and `data` non-empty base64.
 */
export function talkImageParts(raw) {
  if (raw === undefined || raw === null) return { ok: true, parts: [] }
  if (!Array.isArray(raw) || raw.length > TALK_IMAGE_LIMIT) return { ok: false, parts: [] }
  const parts = []
  for (const item of raw) {
    const mediaType = String(item?.mediaType ?? '')
    const data = typeof item?.data === 'string' ? item.data.trim() : ''
    if (!TALK_IMAGE_TYPES.includes(mediaType)) return { ok: false, parts: [] }
    if (!data || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return { ok: false, parts: [] }
    const name = typeof item?.name === 'string' ? item.name.trim() : ''
    parts.push(name ? { type: 'image', mediaType, data, name } : { type: 'image', mediaType, data })
  }
  return { ok: true, parts }
}

/** Prompt content for one panel send: text first when non-empty, then images. */
export function talkContent(text, parts) {
  const content = []
  if (text) content.push({ type: 'text', text })
  content.push(...parts)
  return content
}

/**
 * Attachments a message carries as DSH durable references (`{ type: 'image' | 'file',
 * attachment }`), with their display names. Bytes and paths come from the store.
 */
export function messageAttachments(event) {
  const content = event?.data?.message?.content ?? event?.data?.content ?? []
  if (!Array.isArray(content)) return []
  return content
    .filter((part) => (part?.type === 'image' || part?.type === 'file') && typeof part.attachment?.attachmentId === 'string')
    .map((part) => ({
      kind: part.type,
      ref: part.attachment,
      name: String(part.attachment.name || (part.type === 'image' ? 'image' : 'file')),
      ...(typeof part.attachment.mediaType === 'string' && part.attachment.mediaType ? { mediaType: part.attachment.mediaType } : {}),
    }))
}
