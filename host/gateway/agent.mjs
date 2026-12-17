// Agent-scope plugin for `gateway`:
// Registers the 3 `channel_*` tools (`channel_list`, `channel_send`, `channel_action`)
// on HyperAgent's `ctx.tools`, bridging in-process or via `endpoints.json` discovery.
import { readEndpoint } from '../protocol/runtime-endpoints.mjs'
import { resolveWhaleRuntime } from '../protocol/whale-home.mjs'
import { whaleHome } from '../protocol/home.mjs'
import { whaleRefToId } from '../protocol/whale-uri.mjs'
import { normalizeCardRecord } from '../protocol/cards.mjs'
import { channelToolSpecs } from './channel-tools.mjs'

const VIDEO_EXT_RE = /\.(mp4|mov|webm|m4v|ogv)$/i
const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|avif|svg)$/i

function attachmentsToFeedMedia(attachments) {
  if (!Array.isArray(attachments)) return []
  const media = []
  for (const raw of attachments) {
    const url = String(raw || '').trim()
    if (!url) continue
    if (VIDEO_EXT_RE.test(url)) media.push({ kind: 'video', url })
    else if (IMAGE_EXT_RE.test(url)) media.push({ kind: 'image', url })
  }
  return media
}

export const name = 'whale-gateway-agent'
export const inject = ['tools']

function readGatewayDiscovery(home) {
  const ep = readEndpoint(resolveWhaleRuntime({ dataDir: home }), 'gateway')
  return ep?.origin && ep?.secret ? ep : null
}

function createGatewayFallbackAdapter(ctx, home) {
  const gw = (typeof ctx.get === 'function' ? ctx.get('gateway') : ctx.gateway) ?? null
  const getFeed = () => (typeof ctx.get === 'function' ? ctx.get('feed') : ctx.feed) ?? null
  const callHttp = async (path, body) => {
    const disc = readGatewayDiscovery(home)
    if (!disc) return null
    const res = await fetch(`${disc.origin}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${disc.secret}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) return null
    return res.json()
  }
  return {
    async listChannelStates() {
      const base = typeof gw?.listChannelStates === 'function'
        ? await gw.listChannelStates()
        : ((await callHttp('/gateway/channels'))?.channels ?? [])
      const list = Array.isArray(base) ? [...base] : []
      if (getFeed() && !list.some((c) => c?.id === 'feed')) {
        list.push({
          id: 'feed',
          label: '动态',
          online: true,
          capabilities: {
            send: true,
            replyToEntry: true,
            attachments: true,
            cards: true,
            actions: ['read', 'like'],
          },
        })
      }
      return list
    },
    async sendToChannel(req) {
      if (req?.channelId === 'feed') {
        const feed = getFeed()
        if (!feed) return { delivered: false, channel_id: 'feed', error: 'Feed service unavailable' }
        const text = String(req.text || '').trim()
        if (req.replyTo) {
          const entryId = whaleRefToId(String(req.replyTo), 'feed') || String(req.replyTo).trim()
          const { comment } = feed.addComment(entryId, { author: 'whale', body: text })
          return { delivered: true, channel_id: 'feed', mode: 'reply', entryId, commentId: comment.id, uri: `whale://feed/${entryId}` }
        }
        const media = attachmentsToFeedMedia(req.attachments)
        const entry = feed.post({ author: 'whale', body: text, ...(media.length ? { media } : {}) })
        return { delivered: true, channel_id: 'feed', mode: 'post', entryId: entry.id, uri: `whale://feed/${entry.id}` }
      }
      if (typeof gw?.sendToChannel === 'function') return gw.sendToChannel(req)
      const data = await callHttp('/gateway/send', req)
      return data ?? { delivered: false, channel_id: req.channelId, error: 'Gateway unavailable' }
    },
    async performChannelAction(req) {
      if (req?.channelId === 'feed') {
        const feed = getFeed()
        if (!feed) return { ok: false, error: 'Feed service unavailable' }
        const action = String(req.action || '').trim()
        const params = req.params && typeof req.params === 'object' ? req.params : {}
        if (action === 'read') {
          const rawId = params.id ? (whaleRefToId(String(params.id), 'feed') || String(params.id).trim()) : ''
          if (rawId) {
            const entry = feed.get(rawId)
            return entry ? { ok: true, entry } : { ok: false, error: `Feed entry not found: ${rawId}` }
          }
          return { ok: true, ...feed.list({ limit: params.limit ?? 15, before: params.before }) }
        }
        if (action === 'like') {
          const rawId = params.id ? (whaleRefToId(String(params.id), 'feed') || String(params.id).trim()) : ''
          if (!rawId) return { ok: false, error: 'id is required for feed like' }
          const entry = feed.toggleLike(rawId, typeof params.liked === 'boolean' ? params.liked : true)
          return { ok: true, entry }
        }
        return { ok: false, error: `Unsupported feed action: ${action}` }
      }
      if (typeof gw?.performChannelAction === 'function') return gw.performChannelAction(req)
      const data = await callHttp('/gateway/action', req)
      return data ?? { ok: false, reason: 'gateway_unavailable' }
    },
    async sendCard(req) {
      if (req?.channel === 'feed') {
        const feed = getFeed()
        if (!feed) return { delivered: false, channel_id: 'feed', error: 'Feed service unavailable' }
        const card = normalizeCardRecord({ ...req, channelId: 'feed' })
        const entry = feed.post({ author: 'whale', body: String(req.text || '').trim(), card })
        return { delivered: true, channel_id: 'feed', mode: 'card', entryId: entry.id, card_id: card.card_id, uri: `whale://feed/${entry.id}` }
      }
      if (typeof gw?.sendCard === 'function') return gw.sendCard(req)
      const data = await callHttp('/gateway/cards/send', req)
      return data ?? { delivered: false, error: 'Gateway unavailable' }
    },
    async updateCard(req) {
      const feed = getFeed()
      const cardId = String(req?.card_id || req?.id || '').trim()
      if (feed && cardId && typeof feed.updateCard === 'function') {
        const updated = feed.updateCard(cardId, req)
        if (updated) {
          return {
            updated: true,
            channel_id: 'feed',
            entryId: updated.entry.id,
            card_id: updated.card.card_id || cardId,
            uri: `whale://feed/${updated.entry.id}`,
          }
        }
      }
      if (typeof gw?.updateCard === 'function') return gw.updateCard(req)
      const data = await callHttp('/gateway/cards/update', req)
      return data ?? { ok: false, error: 'Gateway unavailable' }
    },
  }
}

export function apply(ctx, config = {}) {
  const home = whaleHome(config)
  const specs = channelToolSpecs(createGatewayFallbackAdapter(ctx, home))
  const disposers = specs.map((spec) => ctx.tools.register(spec))
  const dispose = () => {
    for (const fn of disposers) {
      if (typeof fn === 'function') fn()
    }
  }
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => dispose, 'whale-gateway-agent: tools')
  }
  return dispose
}
