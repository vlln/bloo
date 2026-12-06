// Zero-dependency Gateway <-> HyperAgent/Worker envelope protocol and capability degradation.
import { randomUUID } from 'node:crypto'

export const MESSAGE_FORMS = Object.freeze(['line', 'card', 'question', 'digest'])
export const MESSAGE_URGENCIES = Object.freeze(['now', 'when-free', 'daily'])
export const BLOCK_TYPES = Object.freeze(['text', 'code', 'image', 'file', 'action_group'])
export const TRIGGER_TYPES = Object.freeze(['message', 'cron', 'event'])

const VALID_FORMS = new Set(MESSAGE_FORMS)
const VALID_URGENCIES = new Set(MESSAGE_URGENCIES)
const VALID_BLOCK_TYPES = new Set(BLOCK_TYPES)
const VALID_TRIGGERS = new Set(TRIGGER_TYPES)

function toMinutesOfDay(value, fallbackHours = 0) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const wrapped = ((Math.trunc(value) % 24) + 24) % 24
    return wrapped * 60
  }
  if (typeof value === 'string' && value.includes(':')) {
    const [hRaw, mRaw] = value.split(':')
    const h = Number(hRaw)
    const m = Number(mRaw)
    if (Number.isFinite(h) && Number.isFinite(m)) {
      return (((Math.trunc(h) % 24) + 24) % 24) * 60 + Math.max(0, Math.min(59, Math.trunc(m)))
    }
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value)
    if (Number.isFinite(n)) return (((Math.trunc(n) % 24) + 24) % 24) * 60
  }
  return fallbackHours * 60
}

/** Check whether `now` falls within the configured quiet window [quietFrom, quietTo). */
export function isQuietHours(now = new Date(), quietFrom = 23, quietTo = 8) {
  const date = now instanceof Date ? now : new Date(now)
  const current = date.getHours() * 60 + date.getMinutes()
  const from = toMinutesOfDay(quietFrom, 23)
  const to = toMinutesOfDay(quietTo, 8)
  if (from === to) return false
  return from < to ? current >= from && current < to : current >= from || current < to
}

function normalizeInboundContent(raw) {
  if (Array.isArray(raw?.content)) {
    const out = []
    for (const part of raw.content) {
      if (!part || typeof part !== 'object') continue
      if (part.type === 'text') {
        const text = String(part.text ?? '')
        if (text) out.push({ type: 'text', text })
      } else if (part.type === 'image') {
        const urlOrBase64 = String(part.urlOrBase64 ?? part.data ?? part.url ?? '')
        if (urlOrBase64) {
          out.push({
            type: 'image',
            mediaType: String(part.mediaType || 'image/png'),
            urlOrBase64,
            ...(part.name ? { name: String(part.name) } : {}),
          })
        }
      } else if (part.type === 'file') {
        const file = normalizeInboundFile(part)
        if (file) out.push(file)
      }
    }
    return out
  }
  const out = []
  if (typeof raw?.text === 'string' && raw.text.length > 0) {
    out.push({ type: 'text', text: raw.text })
  }
  if (Array.isArray(raw?.images)) {
    for (const img of raw.images) {
      const urlOrBase64 = String(img?.urlOrBase64 ?? img?.data ?? img?.url ?? '')
      if (!urlOrBase64) continue
      out.push({
        type: 'image',
        mediaType: String(img?.mediaType || 'image/png'),
        urlOrBase64,
        ...(img?.name ? { name: String(img.name) } : {}),
      })
    }
  }
  if (Array.isArray(raw?.files)) {
    for (const file of raw.files) {
      const normalized = normalizeInboundFile(file)
      if (normalized) out.push(normalized)
    }
  }
  return out
}

/**
 * One inbound file: a path the host reads, or base64 bytes for content with no file
 * behind it (a paste). Either way the host stores it in DSH's attachment store.
 */
function normalizeInboundFile(file) {
  const name = String(file?.name || 'file')
  const data = typeof file?.data === 'string' ? file.data : ''
  if (data) return { type: 'file', name, data, ...(file?.mediaType ? { mediaType: String(file.mediaType) } : {}) }
  const pathOrUrl = String(file?.pathOrUrl ?? file?.path ?? file?.url ?? '')
  return pathOrUrl ? { type: 'file', pathOrUrl, name } : null
}

/** Construct and validate a normalized InboundEnvelope. */
export function createInboundEnvelope(raw = {}) {
  const targetRaw = raw?.target
  let target
  if (targetRaw?.kind === 'worker') {
    const workerId = String(targetRaw.workerId ?? '').trim()
    if (!workerId) {
      throw new TypeError('InboundEnvelope with target.kind="worker" requires a non-empty workerId')
    }
    const sessionId = targetRaw.sessionId ? String(targetRaw.sessionId).trim() : ''
    target = {
      kind: 'worker',
      workerId,
      ...(sessionId ? { sessionId } : {}),
    }
  } else {
    target = { kind: 'hyperagent' }
  }

  let replyTo
  if (raw?.replyTo && typeof raw.replyTo === 'object') {
    const envelopeId = String(raw.replyTo.envelopeId ?? '').trim()
    const taskId = raw.replyTo.taskId ? String(raw.replyTo.taskId).trim() : ''
    const actionId = raw.replyTo.actionId ? String(raw.replyTo.actionId).trim() : ''
    const excerpt = typeof raw.replyTo.excerpt === 'string' && raw.replyTo.excerpt.trim()
      ? raw.replyTo.excerpt.replace(/\s+/g, ' ').trim().slice(0, 240)
      : ''
    if (envelopeId || taskId || actionId) {
      replyTo = {
        envelopeId,
        ...(taskId ? { taskId } : {}),
        ...(actionId ? { actionId } : {}),
        ...(excerpt ? { excerpt } : {}),
      }
    }
  }

  const triggerType = raw?.triggerType ? String(raw.triggerType).trim() : 'message'
  if (!VALID_TRIGGERS.has(triggerType)) {
    throw new TypeError(`Unsupported triggerType: ${triggerType}`)
  }
  const scheduleId = raw?.scheduleId ? String(raw.scheduleId).trim() : ''
  const eventType = raw?.eventType ? String(raw.eventType).trim() : ''
  const agentId = raw?.agentId ? String(raw.agentId).trim() : ''
  const taskId = raw?.taskId ? String(raw.taskId).trim() : ''

  return {
    id: typeof raw?.id === 'string' && raw.id.trim() ? raw.id.trim() : `in_${randomUUID()}`,
    receivedAt: typeof raw?.receivedAt === 'string' && raw.receivedAt.trim() ? raw.receivedAt.trim() : new Date().toISOString(),
    triggerType,
    channelId: typeof raw?.channelId === 'string' && raw.channelId.trim() ? raw.channelId.trim() : 'web',
    senderId: typeof raw?.senderId === 'string' && raw.senderId.trim() ? raw.senderId.trim() : 'user',
    ...(agentId ? { agentId } : {}),
    ...(taskId ? { taskId } : {}),
    ...(scheduleId ? { scheduleId } : {}),
    ...(eventType ? { eventType } : {}),
    target,
    ...(replyTo ? { replyTo } : {}),
    content: normalizeInboundContent(raw),
  }
}

export function extractInboundText(envelope) {
  const parts = Array.isArray(envelope?.content) ? envelope.content : []
  return parts
    .filter((p) => p?.type === 'text' && typeof p.text === 'string')
    .map((p) => p.text)
    .join('\n')
    .trim()
}

function normalizeOutboundBlocks(raw) {
  if (Array.isArray(raw?.blocks)) {
    const blocks = []
    for (const block of raw.blocks) {
      if (!block || typeof block !== 'object') continue
      if (block.type === 'text') {
        const text = String(block.text ?? '')
        if (text) blocks.push({ type: 'text', text })
      } else if (block.type === 'code') {
        blocks.push({
          type: 'code',
          ...(block.language ? { language: String(block.language) } : {}),
          code: String(block.code ?? ''),
        })
      } else if (block.type === 'image') {
        const pathOrUrl = String(block.pathOrUrl ?? block.url ?? block.path ?? '')
        if (pathOrUrl) {
          blocks.push({
            type: 'image',
            pathOrUrl,
            ...(block.caption ? { caption: String(block.caption) } : {}),
            // url: the gateway-served rendering address (distinct from the local path),
            // sticker: visual-expression semantics channels may special-case.
            ...(typeof block.url === 'string' && block.url !== pathOrUrl ? { url: block.url } : {}),
            ...(block.sticker === true ? { sticker: true } : {}),
            ...(typeof block.label === 'string' && block.label ? { label: block.label } : {}),
          })
        }
      } else if (block.type === 'file') {
        const pathOrUrl = String(block.pathOrUrl ?? block.path ?? block.url ?? '')
        if (pathOrUrl) {
          blocks.push({
            type: 'file',
            pathOrUrl,
            name: String(block.name || 'file'),
            ...(typeof block.url === 'string' && block.url !== pathOrUrl ? { url: block.url } : {}),
            ...(block.caption ? { caption: String(block.caption) } : {}),
          })
        }
      } else if (block.type === 'action_group' && Array.isArray(block.actions)) {
        const actions = block.actions
          .filter((a) => a && typeof a === 'object' && a.label)
          .map((a) => ({
            id: String(a.id || a.label),
            label: String(a.label),
            ...(a.style === 'primary' || a.style === 'danger' ? { style: a.style } : {}),
          }))
        if (actions.length) blocks.push({ type: 'action_group', actions })
      }
    }
    return blocks
  }

  const blocks = []
  if (typeof raw?.text === 'string' && raw.text.length > 0) {
    blocks.push({ type: 'text', text: raw.text })
  }
  if (typeof raw?.code === 'string' && raw.code.length > 0) {
    blocks.push({
      type: 'code',
      ...(raw.codeLanguage ? { language: String(raw.codeLanguage) } : {}),
      code: raw.code,
    })
  }
  if (Array.isArray(raw?.images)) {
    for (const img of raw.images) {
      const pathOrUrl = typeof img === 'string' ? img : String(img?.pathOrUrl ?? img?.url ?? img?.path ?? '')
      if (!pathOrUrl) continue
      blocks.push({
        type: 'image',
        pathOrUrl,
        ...(img?.caption ? { caption: String(img.caption) } : {}),
      })
    }
  }
  if (Array.isArray(raw?.files)) {
    for (const file of raw.files) {
      const pathOrUrl = typeof file === 'string' ? file : String(file?.pathOrUrl ?? file?.path ?? file?.url ?? '')
      if (!pathOrUrl) continue
      blocks.push({ type: 'file', pathOrUrl, name: String(file?.name || 'file') })
    }
  }
  if (Array.isArray(raw?.actions) && raw.actions.length > 0) {
    blocks.push({
      type: 'action_group',
      actions: raw.actions
        .filter((a) => a && a.label)
        .map((a) => ({
          id: String(a.id || a.label),
          label: String(a.label),
          ...(a.style === 'primary' || a.style === 'danger' ? { style: a.style } : {}),
        })),
    })
  }
  return blocks
}

function normalizeOutboundReplyTo(raw) {
  if (!raw || typeof raw !== 'object') return undefined
  const envelopeId = String(raw.envelopeId ?? '').trim()
  if (!envelopeId) return undefined
  const excerpt = typeof raw.excerpt === 'string' && raw.excerpt.trim() ? raw.excerpt.trim().slice(0, 160) : ''
  return {
    envelopeId,
    ...(excerpt ? { excerpt } : {}),
  }
}

/** Source event of a reply in her HEAD session chain (`whale://chat/<sessionId>#seq:<n>` anchors). */
export function normalizeMessageRef(raw) {
  return raw && typeof raw.sessionId === 'string' && raw.sessionId && Number.isSafeInteger(raw.seq)
    ? { sessionId: raw.sessionId, seq: raw.seq }
    : undefined
}

/** Construct and normalize an OutboundEnvelope. */
export function createOutboundEnvelope(raw = {}) {
  const ref = normalizeMessageRef(raw?.ref)
  const form = VALID_FORMS.has(raw?.form) ? raw.form : 'line'
  const urgency = VALID_URGENCIES.has(raw?.urgency) ? raw.urgency : 'when-free'
  const refs = Array.isArray(raw?.refs) ? raw.refs.map((r) => String(r)).filter(Boolean) : undefined
  const replyTo = normalizeOutboundReplyTo(raw?.replyTo)
  return {
    id: typeof raw?.id === 'string' && raw.id.trim() ? raw.id.trim() : `out_${randomUUID()}`,
    createdAt: typeof raw?.createdAt === 'string' && raw.createdAt.trim() ? raw.createdAt.trim() : new Date().toISOString(),
    ...(raw?.taskId ? { taskId: String(raw.taskId) } : {}),
    ...(raw?.sourceChannelId ? { sourceChannelId: String(raw.sourceChannelId) } : {}),
    ...(raw?.targetChannelId ? { targetChannelId: String(raw.targetChannelId) } : {}),
    form,
    urgency,
    blocks: normalizeOutboundBlocks(raw),
    ...(raw?.card && typeof raw.card === 'object' ? { card: raw.card } : {}),
    ...(refs?.length ? { refs } : {}),
    ...(replyTo ? { replyTo } : {}),
    ...(ref ? { ref } : {}),
    ...(raw?.degradedFrom ? { degradedFrom: String(raw.degradedFrom) } : {}),
  }
}

export function normalizeChannelCapabilities(raw = {}) {
  const forms = Array.isArray(raw?.forms)
    ? raw.forms.filter((f) => VALID_FORMS.has(f))
    : ['line']
  const blocks = Array.isArray(raw?.blocks)
    ? raw.blocks.filter((b) => VALID_BLOCK_TYPES.has(b))
    : ['text']
  return Object.freeze({
    forms: Object.freeze(forms.length ? forms : ['line']),
    blocks: Object.freeze(blocks.length ? blocks : ['text']),
    canAsk: Boolean(raw?.canAsk),
    canInterrupt: Boolean(raw?.canInterrupt),
    streaming: Boolean(raw?.streaming),
  })
}

/** Render all blocks of an OutboundEnvelope into plain readable text. */
export function extractPlainText(envelope) {
  const blocks = Array.isArray(envelope?.blocks) ? envelope.blocks : []
  const parts = []
  for (const block of blocks) {
    if (!block) continue
    if (block.type === 'text' && block.text) {
      parts.push(block.text)
    } else if (block.type === 'code') {
      const lang = block.language ? block.language : ''
      parts.push(`\`\`\`${lang}\n${block.code ?? ''}\n\`\`\``)
    } else if (block.type === 'image') {
      // The plain-text mirror is a companion for surfaces that render blocks natively —
      // never a duplicate rendering. A raw absolute path is neither readable nor safe to
      // print; channels that cannot render images receive degradation text instead.
      if (block.caption) parts.push(block.caption)
    } else if (block.type === 'file') {
      if (block.caption) parts.push(block.caption)
    } else if (block.type === 'action_group' && Array.isArray(block.actions)) {
      const options = block.actions
        .map((action, index) => `${index + 1}. ${action.label}${action.id && action.id !== action.label ? ` (${action.id})` : ''}`)
        .join('\n')
      if (options) parts.push(options)
    }
  }
  return parts.join('\n').trim()
}

/** Degrade an OutboundEnvelope to match the target channel's capabilities while preserving its id. */
export function degradeEnvelopeForChannel(rawEnvelope, rawCapabilities) {
  const envelope = createOutboundEnvelope(rawEnvelope)
  const caps = normalizeChannelCapabilities(rawCapabilities)

  let nextForm = envelope.form
  if (nextForm === 'question' && !caps.canAsk) {
    if (caps.forms.includes('card')) nextForm = 'card'
    else if (caps.forms.includes('line')) nextForm = 'line'
    else nextForm = caps.forms[0] || 'line'
  } else if (!caps.forms.includes(nextForm)) {
    if (caps.forms.includes('line')) nextForm = 'line'
    else if (caps.forms.includes('card')) nextForm = 'card'
    else nextForm = caps.forms[0] || 'line'
  }

  let blockDegraded = false
  const nextBlocks = []
  for (const block of envelope.blocks) {
    if (block.type === 'text') {
      nextBlocks.push(block)
      continue
    }
    if (block.type === 'code') {
      if (caps.blocks.includes('code')) {
        nextBlocks.push(block)
      } else {
        blockDegraded = true
        const lang = block.language ? block.language : ''
        nextBlocks.push({ type: 'text', text: `\`\`\`${lang}\n${block.code}\n\`\`\`` })
      }
      continue
    }
    if (block.type === 'image') {
      if (caps.blocks.includes('image')) {
        nextBlocks.push(block)
      } else {
        blockDegraded = true
        nextBlocks.push({
          type: 'text',
          // stickers degrade to their meaning, not a local path the user cannot open;
          // ordinary images keep the path as the best available reference.
          text: block.sticker
            ? `[贴纸]${block.label ? ` ${block.label}` : block.caption ? ` ${block.caption}` : ''}`
            : `[图片]${block.caption ? ` ${block.caption}` : ''}`,
        })
      }
      continue
    }
    if (block.type === 'file') {
      if (caps.blocks.includes('file')) {
        nextBlocks.push(block)
      } else {
        blockDegraded = true
        // Same mirror discipline as images: a host-local absolute path is noise on a
        // channel that cannot open it; the name is the honest reference.
        nextBlocks.push({ type: 'text', text: `[文件] ${block.name}` })
      }
      continue
    }
    if (block.type === 'action_group') {
      if (caps.blocks.includes('action_group') && caps.canAsk) {
        nextBlocks.push(block)
      } else {
        blockDegraded = true
        const text = block.actions
          .map((action, idx) => `${idx + 1}. ${action.label}${action.id && action.id !== action.label ? ` [${action.id}]` : ''}`)
          .join('\n')
        if (text) nextBlocks.push({ type: 'text', text: `可选项（请回复序号或名称）：\n${text}` })
      }
    }
  }

  return {
    ...envelope,
    form: nextForm,
    blocks: nextBlocks,
    ...(nextForm !== envelope.form || blockDegraded ? { degradedFrom: envelope.form } : {}),
  }
}
