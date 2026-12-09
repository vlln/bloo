// Agent-scope plugin for `gateway`:
// Registers the 3 `channel_*` tools (`channel_list`, `channel_send`, `channel_action`)
// on HyperAgent's `ctx.tools`, bridging in-process or via `gateway.json` discovery.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { whaleHome } from '../protocol/home.mjs'
import { whaleRefToId } from '../protocol/whale-uri.mjs'
import { channelToolSpecs } from './channel-tools.mjs'

export const name = 'whale-gateway-agent'
export const inject = ['tools']

function readGatewayDiscovery(home) {
  try {
    const file = join(home, 'gateway.json')
    if (!existsSync(file)) return null
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (parsed?.origin && parsed?.secret) return parsed
  } catch {
    // Ignore malformed discovery file.
  }
  return null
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
          capabilities: { send: true, replyToEntry: true },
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
        const entry = feed.post({ author: 'whale', kind: 'thought', body: text })
        return { delivered: true, channel_id: 'feed', mode: 'post', entryId: entry.id, uri: `whale://feed/${entry.id}` }
      }
      if (typeof gw?.sendToChannel === 'function') return gw.sendToChannel(req)
      const data = await callHttp('/gateway/send', req)
      return data ?? { delivered: false, channel_id: req.channelId, error: 'Gateway unavailable' }
    },
    async performChannelAction(req) {
      if (typeof gw?.performChannelAction === 'function') return gw.performChannelAction(req)
      const data = await callHttp('/gateway/action', req)
      return data ?? { ok: false, reason: 'gateway_unavailable' }
    },
    async sendCard(req) {
      if (typeof gw?.sendCard === 'function') return gw.sendCard(req)
      const data = await callHttp('/gateway/cards/send', req)
      return data ?? { delivered: false, error: 'Gateway unavailable' }
    },
    async updateCard(req) {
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
