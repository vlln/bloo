// Host Talk HTTP routes: `/whale/talk/recent`, `/whale/talk/image`, `/whale/talk/say`.
import { projectTalkHistory } from './talk-history.mjs'
import { wrapSystemReminder } from '../protocol/context-injection.mjs'

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
  return true
}

export async function handleTalkHttp(req, res, url, {
  room,
  personaName,
  cardStore,
  injectedHead,
  injectedAttachments,
  injectedAgents,
  readSession,
  ensureSession,
  roomRunning,
  ctx,
  debugBus,
  talkImageParts,
  talkContent,
  createUserMessage,
}) {
  if (req.method === 'GET' && url.pathname === '/whale/talk/recent') {
    const chainIds = injectedHead?.snapshot
      ? [...new Set((injectedHead.snapshot().chain || []).map((e) => e.sessionId).filter(Boolean))].reverse()
      : []
    const sessionIds = chainIds.length ? chainIds : [injectedHead?.currentSessionId || room].filter(Boolean)
    const sessions = []
    for (const sid of sessionIds) {
      sessions.push({ sessionId: sid, events: (await readSession(sid).catch(() => undefined))?.events ?? [] })
    }
    const history = projectTalkHistory({
      sessions,
      cardStore,
      personaName,
      limit: url.searchParams.get('limit'),
      cursor: url.searchParams.get('cursor'),
      attachmentPath: (kind, ref) => {
        try {
          return kind === 'image' ? injectedAttachments?.imageHostPath?.(ref) : injectedAttachments?.fileHostPath?.(ref)
        } catch {
          return undefined
        }
      },
    })
    return sendJson(res, 200, {
      items: history.items,
      running: roomRunning.value,
      hasMore: history.hasMore,
      nextCursor: history.nextCursor,
      pendingQuestion: history.pendingQuestion,
    })
  }

  if (req.method === 'GET' && url.pathname === '/whale/talk/image') {
    const id = String(url.searchParams.get('id') ?? '')
    if (!/^[A-Za-z0-9_.:-]{1,120}$/.test(id)) {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('bad id')
      return true
    }
    let found
    try {
      found = await ctx.sessionController.attachment({ sessionId: room, attachmentId: id })
    } catch {
      ctx.logger?.warn?.('[whale-girl] talk image unavailable')
      found = undefined
    }
    const data = found ? Buffer.from(String(found.data ?? ''), 'base64') : undefined
    if (!data || data.length === 0) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('not found')
      return true
    }
    res.writeHead(200, {
      'content-type': String(found.attachment?.mediaType ?? 'application/octet-stream'),
      'cache-control': 'no-store',
      'content-length': String(data.length),
    })
    res.end(data)
    return true
  }

  if (req.method === 'POST' && url.pathname === '/whale/talk/say') {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    let body = {}
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    } catch {
      body = {}
    }
    const images = talkImageParts(body?.images)
    if (!images.ok) {
      return sendJson(res, 400, { accepted: false, error: 'bad-images' })
    }
    debugBus.push({
      source: body?.triggerType === 'event' || body?.layer === 'event' ? 'client' : 'gateway',
      domain: body?.channelId === 'pet' || body?.layer === 'event' ? 'pet' : 'gateway',
      event: body?.triggerType === 'event' || body?.layer === 'event' ? 'inbound:event' : 'inbound:message',
      summary: `[${body?.channelId || 'unknown'}] ${String(body?.text || body?.eventType || '(content)').slice(0, 100)}`,
      data: { channelId: body?.channelId, triggerType: body?.triggerType, layer: body?.layer, eventType: body?.eventType },
    })
    if (body?.triggerType === 'event' || body?.layer === 'event') {
      const eventText = String(
        body?.text ?? (Array.isArray(body?.content) ? body.content.filter((c) => c?.type === 'text').map((c) => c.text).join('\n') : ''),
      ).trim()
      if (eventText) {
        const targetSession = injectedHead?.currentSessionId || room
        try {
          await ensureSession(targetSession)
          let agent = injectedAgents?.get?.(targetSession)
          if (!agent && typeof ctx.sessionController?.resume === 'function') {
            await ctx.sessionController.resume({ sessionId: targetSession }, new AbortController().signal).catch(() => {})
            agent = injectedAgents?.get?.(targetSession)
          }
          if (agent && typeof agent.followup === 'function') {
            const channelId = String(body?.channelId || 'desktop:pet')
            const wrappedText = eventText.startsWith('<system-reminder')
              ? eventText
              : wrapSystemReminder({ from: `channel/${String(channelId || 'desktop').replace(/^desktop:pet$/, 'pet')}`, type: 'event', body: eventText })
            agent.followup(createUserMessage({
              content: [{ type: 'text', text: wrappedText }],
              source: { kind: 'channel:event', channelId },
            }))
          }
        } catch {
          // Non-fatal: reflex cue already played on pet surface.
        }
      }
      return sendJson(res, 200, { ok: true, accepted: true, eventOnly: true })
    }
    const text = String(body?.text ?? '').trim()
    if (!text && images.parts.length === 0) {
      return sendJson(res, 400, { accepted: false, error: 'empty' })
    }
    await ensureSession(room)
    const steering = roomRunning.value === true
    await ctx.sessionController.prompt(
      {
        sessionId: room,
        requestId: `${room}-talk-${Date.now()}`,
        mode: steering ? 'steer' : 'queue',
        content: talkContent(text, images.parts),
      },
      new AbortController().signal,
    )
    ctx.logger?.info?.(`[whale-girl] talk say: ${steering ? 'steer' : 'queue'}${images.parts.length ? ` +${images.parts.length} image` : ''}`)
    return sendJson(res, 200, { accepted: true, steered: steering })
  }

  return false
}
