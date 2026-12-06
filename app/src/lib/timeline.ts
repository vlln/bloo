// The desktop timeline as the client holds it. The host projects one ordered list from
// the session log — desktop messages and folded episodes of other channels — and the
// client renders it as given: no re-sorting, no folding of its own. Live events only
// carry desktop speech; anything said on another channel is fetched back from the
// projection, so live and replayed views cannot disagree.
import type { HistoryItem, InboundRecord, OutboundBlock, OutboundRecord, OutgoingAttachment } from '@/lib/gateway'
import type { ChatMessage } from '@/components/chat/message-model'

/** Channels whose words are desktop bubbles; everything else folds into a transcript. */
export const isConversationChannel = (channel?: string) => !channel || channel === 'web' || channel === 'desktop'

export const isConversationInbound = (record: InboundRecord) => isConversationChannel(record.channel)

export const isConversationOutbound = (record: OutboundRecord) => isConversationChannel(record.targetChannel || record.channelId)

export function outboundToChatMessage(record: OutboundRecord): ChatMessage {
  const blocks = record.envelope?.blocks?.filter((block) => block.type !== 'action_group')
  const card = record.card ?? record.envelope?.card
  // The plain-text mirror historically inlined `[图片] <abs path>` for every image
  // block (pre-2026-12-05 records still carry it). When the same message renders the
  // blocks natively, those lines are duplicates — strip pure placeholder lines, keep
  // everything the author actually wrote.
  const hasNativeMedia = Boolean(blocks?.some((b) => b.type === 'image' || b.type === 'file'))
  const text = hasNativeMedia
    ? (record.text || '').split('\n').filter((line) => !/^\[(图片|文件|贴纸)\]/.test(line.trim())).join('\n').trim()
    : record.text || ''
  return {
    id: record.id || `out-${record.seq}`,
    role: 'assistant',
    text,
    blocks,
    card,
    taskId: record.taskId ?? record.envelope?.taskId,
    form: record.form,
    at: record.at,
    replyTo: record.replyTo,
    proactive: record.proactive,
    turnId: record.turnId,
    ref: record.ref,
  }
}

export function historyItemToMessage(item: HistoryItem): ChatMessage {
  if (item.kind === 'transcript') {
    return { id: item.id, role: 'system', text: '', at: item.startAt, ref: item.ref, transcript: { channel: item.channel, startAt: item.startAt, endAt: item.endAt, lines: item.lines } }
  }
  if (item.kind === 'system') return { id: item.id, role: 'system', text: item.text, at: item.at, ref: item.ref }
  if (item.kind === 'inbound') return { id: item.id, role: 'user', text: item.text, at: item.at, replyTo: item.replyTo, ref: item.ref, ...(item.blocks?.length ? { blocks: item.blocks } : {}) }
  return outboundToChatMessage(item)
}

/** Messages that exist only in this window (echoes in flight, local panels, confirmations). */
const isLocalOnly = (m: ChatMessage) =>
  Boolean(m.sendState || m.panel || m.confirmation || m.id.startsWith('local-') || m.id.startsWith('user-'))

/**
 * Lay the newest projected page over what the window holds: items before the page stay,
 * the page takes its own span in projection order, and local-only messages not yet in
 * the projection stay after it.
 */
export function mergeTimelineTail(prev: ChatMessage[], page: ChatMessage[]): ChatMessage[] {
  if (!page.length) return prev
  const pageIds = new Set(page.map((m) => m.id))
  let start = prev.findIndex((m) => m.id === page[0].id)
  if (start < 0) {
    const pageStart = Date.parse(page[0].at) || 0
    start = prev.findIndex((m) => !isLocalOnly(m) && (Date.parse(m.at) || 0) >= pageStart)
    if (start < 0) start = prev.length
  }
  const before = prev.slice(0, start).filter((m) => !pageIds.has(m.id))
  const localAfter = prev.slice(start).filter((m) => !pageIds.has(m.id) && isLocalOnly(m))
  // A message already held keeps its live object (live events carry more than a replay,
  // e.g. card state); folds always take the projection, which is where they grow.
  const held = new Map(prev.map((m) => [m.id, m]))
  const laid = page.map((m) => (!m.transcript && held.has(m.id) ? held.get(m.id)! : m))
  return [...before, ...laid, ...localAfter]
}

/** An older page goes in front of everything held, minus what is already there. */
export function prependTimelinePage(prev: ChatMessage[], page: ChatMessage[]): ChatMessage[] {
  const held = new Set(prev.map((m) => m.id))
  return [...page.filter((m) => !held.has(m.id)), ...prev]
}

/** How a just-sent message shows its attachments before the replay takes over: images inline. */
export function attachmentEchoBlocks(attachments: Array<OutgoingAttachment & { preview?: string }>): OutboundBlock[] {
  return attachments.map((a): OutboundBlock => {
    const path = 'path' in a ? a.path : undefined
    const url = a.preview ?? ('data' in a && a.mediaType.startsWith('image/') ? `data:${a.mediaType};base64,${a.data}` : undefined)
    return url ? { type: 'image', name: a.name, url, ...(path ? { pathOrUrl: path } : {}) } : { type: 'file', name: a.name, ...(path ? { pathOrUrl: path } : {}) }
  })
}
