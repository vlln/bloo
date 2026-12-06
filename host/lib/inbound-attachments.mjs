// Attachments of one inbound message enter DSH's own attachment store through the
// file-upload service, staged for the session the message is being delivered to; the
// prompt then cites each by receipt (`{ type: 'file', receiptId }`). DSH stores files
// verbatim (content-addressed, shared across sessions), normalizes images, and tells the
// model where the read-only copy lives. Nothing is stored here.
import { createReadStream, statSync } from 'node:fs'
import { extname, isAbsolute } from 'node:path'
import { Readable } from 'node:stream'

const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' }
const IMAGE_MEDIA = new Set(Object.values(IMAGE_TYPES))

const fail = (message, code) => Object.assign(new Error(message), { code })

/** The file parts of an inbound envelope's content. */
export const inboundFileParts = (content) => (Array.isArray(content) ? content : []).filter((p) => p?.type === 'file' && (p.data || p.pathOrUrl))

/**
 * Stage each file part for `sessionId` and return the prompt parts citing them.
 * A path is read by the host (the caller is the authenticated owner); bytes come from
 * a paste. Images go through image staging so they reach the model as images.
 */
export async function stageInboundAttachments({ fileUploads, sessionId, parts }) {
  if (!parts.length) return []
  if (!fileUploads) throw fail('Attachments are unavailable: this profile has no file-upload service', 'whale/attachments-unavailable')
  const staged = []
  for (const part of parts) {
    let source
    let mediaType
    if (part.data) {
      source = Readable.from([Buffer.from(part.data, 'base64')])
      mediaType = IMAGE_MEDIA.has(part.mediaType) ? part.mediaType : undefined
    } else {
      const path = String(part.pathOrUrl)
      if (!isAbsolute(path)) throw fail(`Attachment path must be absolute: ${path}`, 'whale/attachment-path')
      let stat
      try {
        stat = statSync(path)
      } catch {
        throw fail(`Attachment not found: ${path}`, 'whale/attachment-missing')
      }
      if (!stat.isFile()) throw fail(`Attachment is not a file: ${path}`, 'whale/attachment-path')
      source = createReadStream(path)
      mediaType = IMAGE_TYPES[extname(path).toLowerCase()]
    }
    const name = String(part.name || 'file')
    const value = mediaType
      ? await fileUploads.uploadImageStream({ sessionId, data: source, mediaType, name })
      : await fileUploads.uploadStream({ sessionId, data: source, name })
    staged.push({ type: 'file', receiptId: value.receiptId })
  }
  return staged
}
