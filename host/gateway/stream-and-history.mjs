// Gateway SSE stream (`/gateway/stream`) and timeline history (`/gateway/history`) handlers.
import { sseFrame } from './sse-egress.mjs'

export function handleGatewayStream(req, res, url, {
  CORS_HEADERS,
  channels,
  bodySurfaces,
  desktopConnections,
  mobileConnections,
  deviceId = '',
  deviceStreams,
  sseClients,
  gateway,
  outbox,
}) {
  const channelId = url.searchParams.get('channelId') || url.searchParams.get('channel') || 'web'
  const desktop = channelId.startsWith('desktop:')
  const mobile = channelId === 'mobile' || channelId.startsWith('mobile:')
  const isPetStream = channelId === 'desktop:pet' || channelId === 'pet'
  if (desktop && !channels.has(channelId) && !bodySurfaces.has(channelId)) {
    gateway.ensureImplicitBodySurface(channelId)
  }
  if (desktop) desktopConnections.set(channelId, (desktopConnections.get(channelId) ?? 0) + 1)
  if (mobile && mobileConnections) {
    mobileConnections.set(channelId, (mobileConnections.get(channelId) ?? 0) + 1)
  }
  res.writeHead(200, {
    ...CORS_HEADERS,
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
  })
  const writeEvent = (event, data, id) => {
    if (res.writableEnded) return
    if (id !== undefined) res.write(`id: ${id}\n`)
    res.write(`event: ${event}\n`)
    res.write(`data: ${JSON.stringify(data)}\n\n`)
  }
  writeEvent('ready', {
    ok: true,
    presence: gateway.getPresence(),
    outboxSeq: outbox.seq,
    channels: gateway.listChannels(),
  })
  if (!isPetStream && url.searchParams.has('after')) {
    const after = Number(url.searchParams.get('after') ?? '0') || 0
    for (const item of outbox.readAfter(after).items) {
      const frame = sseFrame({ type: 'outbound', item }, { isPet: isPetStream })
      if (frame) writeEvent('outbound', frame.data, frame.id)
    }
  }
  const stream = { isPet: isPetStream }
  const unsubscribe = gateway.subscribe((ev) => {
    const frame = sseFrame(ev, stream)
    if (frame) writeEvent(ev.type, frame.data, frame.id)
  })
  const keepalive = setInterval(() => {
    if (!res.writableEnded) res.write(': keepalive\n\n')
  }, 15_000)
  keepalive.unref?.()
  let closed = false
  const closeClient = () => {
    if (closed) return
    closed = true
    if (desktop) {
      const remaining = (desktopConnections.get(channelId) ?? 1) - 1
      if (remaining) desktopConnections.set(channelId, remaining)
      else desktopConnections.delete(channelId)
    }
    if (mobile && mobileConnections) {
      const remaining = (mobileConnections.get(channelId) ?? 1) - 1
      if (remaining) mobileConnections.set(channelId, remaining)
      else mobileConnections.delete(channelId)
    }
    if (deviceId && deviceStreams) {
      const set = deviceStreams.get(deviceId)
      if (set) {
        set.delete(closeClient)
        if (!set.size) deviceStreams.delete(deviceId)
      }
    }
    clearInterval(keepalive)
    unsubscribe()
    sseClients.delete(closeClient)
    if (!res.writableEnded) res.end()
  }
  if (deviceId && deviceStreams) {
    let set = deviceStreams.get(deviceId)
    if (!set) {
      set = new Set()
      deviceStreams.set(deviceId, set)
    }
    set.add(closeClient)
  }
  sseClients.add(closeClient)
  req.on('close', closeClient)
  res.on('close', closeClient)
}

export async function handleGatewayHistory(res, url, {
  workBridge,
  registerServedFile,
  timeline,
  outbox,
  sendJson,
}) {
  if (typeof workBridge?.fetchWhale === 'function') {
    try {
      const limit = url.searchParams.get('limit') || '50'
      const cursor = url.searchParams.get('cursor') || ''
      const upstream = await workBridge.fetchWhale(
        `/whale/talk/recent?limit=${encodeURIComponent(limit)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      )
      if (upstream.ok) {
        const data = await upstream.json()
        const anchor = (m) => (m?.ref && typeof m.ref.sessionId === 'string' && Number.isSafeInteger(m.ref.seq)
          ? { ref: { sessionId: m.ref.sessionId, seq: m.ref.seq } }
          : {})
        const items = (Array.isArray(data?.items) ? data.items : []).map((m, idx) => (m?.kind === 'transcript'
          ? {
              kind: 'transcript',
              id: String(m.id),
              channelId: m.channel,
              channel: m.channel,
              startAt: m.startAt,
              endAt: m.endAt,
              at: m.startAt,
              lines: m.lines,
              ...anchor(m),
            }
          : { ...(
          m.role === 'system'
            ? {
                kind: 'system',
                id: String(m.id || `hist-s-${idx}`),
                channelId: 'desktop:pet',
                text: String(m.text || ''),
                at: m.at || new Date().toISOString(),
              }
            : m.role === 'user'
              ? {
                  kind: 'inbound',
                  id: String(m.id || `hist-u-${idx}`),
                  channelId: 'web',
                  text: String(m.text || ''),
                  at: m.at || new Date().toISOString(),
                  ...(m.replyTo ? { replyTo: m.replyTo } : {}),
                  ...(Array.isArray(m.attachments) && m.attachments.length ? {
                    blocks: m.attachments.map((a) => {
                      const mediaType = String(a.mediaType || '')
                      const type = a.kind === 'image' || mediaType.startsWith('image/')
                        ? 'image'
                        : mediaType.startsWith('video/')
                          ? 'video'
                          : 'file'
                      return {
                        type,
                        name: String(a.name || ''),
                        pathOrUrl: String(a.path),
                        // Pass the real MIME so extensionless DSH attachment copies
                        // are served with a type the browser can render inline.
                        url: `/gateway/file/${registerServedFile(String(a.path), mediaType || undefined)}`,
                      }
                    }),
                  } : {}),
                }
              : {
                  kind: 'outbound',
                  id: String(m.id || `hist-a-${idx}`),
                  channelId: 'web',
                  targetChannel: 'web',
                  text: String(m.text || ''),
                  at: m.at || new Date().toISOString(),
                  proactive: Boolean(m.proactive),
                  ...(m.turnId ? { turnId: String(m.turnId) } : {}),
                  ...(Array.isArray(m.blocks) && m.blocks.length ? { envelope: { blocks: m.blocks } } : {}),
                  ...(m.card ? { card: m.card } : {}),
                  ...(m.replyTo ? { replyTo: m.replyTo } : {}),
                }
        ), ...anchor(m) }))
        sendJson(res, 200, { ok: true, items, outboxSeq: outbox.seq, source: 'dsh_head', hasMore: Boolean(data?.hasMore), nextCursor: data?.nextCursor ?? null })
        return
      }
    } catch {
      // Fall back to local timeline when host bridge is unavailable.
    }
  }
  sendJson(res, 200, { ok: true, items: timeline, outboxSeq: outbox.seq })
}
