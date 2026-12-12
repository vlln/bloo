// Host runtime HTTP routes: reactions, SSE events, turn-facts, presence, debug events, approvals.
import { composeReactionInjection, reactionPresent, reduceReactionEvents } from '../protocol/reactions.mjs'

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
  return true
}

export async function handleRuntimeHttp(req, res, url, {
  readBody,
  loadReactionEvents,
  getTargetSession,
  ensureSession,
  getAgent,
  resumeSession,
  createUserMessage,
  hostEventClients,
  turnFacts,
  localWorkers,
  doingNow,
  roomRunning,
  debugBus,
  pendingApprovals,
}) {
  if (req.method === 'GET' && url.pathname === '/whale/reactions') {
    const events = await loadReactionEvents()
    return sendJson(res, 200, { ok: true, reactions: reduceReactionEvents(events) })
  }

  if (req.method === 'POST' && url.pathname === '/whale/react') {
    const body = await readBody(req, 16 * 1024)
    const emoji = typeof body?.emoji === 'string' ? body.emoji.trim().slice(0, 8) : ''
    const target = typeof body?.target === 'string' ? body.target.trim().slice(0, 300) : ''
    const actor = body?.actor === 'agent' ? 'agent' : 'user'
    const channel = typeof body?.channel === 'string' && body.channel.trim() ? body.channel.trim().slice(0, 40) : 'desktop'
    if (!emoji || !target) {
      return sendJson(res, 400, { ok: false, error: 'emoji and target are required' })
    }
    const events = await loadReactionEvents()
    const action = reactionPresent(events, target, emoji, actor) ? 'removed' : 'added'
    const injection = composeReactionInjection({ target, emoji, action, actor, channel })
    const targetSession = getTargetSession()
    try {
      await ensureSession(targetSession)
      let agent = getAgent(targetSession)
      if (!agent && typeof resumeSession === 'function') {
        await resumeSession(targetSession).catch(() => {})
        agent = getAgent(targetSession)
      }
      if (agent && typeof agent.followup === 'function') {
        agent.followup(createUserMessage({
          content: [{ type: 'text', text: injection }],
          source: { kind: 'channel:reaction', channelId: String(body?.channelId || 'desktop') },
        }))
      }
    } catch {
      // Injection failure must not block the state reply — the next write retries.
    }
    return sendJson(res, 200, { ok: true, target, emoji, action, actor })
  }

  if (req.method === 'GET' && url.pathname === '/whale/events') {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    })
    res.write(': connected\n\n')
    const keepalive = setInterval(() => {
      try { res.write(': keepalive\n\n') } catch {}
    }, 25_000)
    keepalive.unref?.()
    const writer = (frame) => {
      if (frame === null) {
        clearInterval(keepalive)
        try { res.end() } catch {}
        return
      }
      res.write(frame)
    }
    hostEventClients.add(writer)
    const cleanup = () => {
      clearInterval(keepalive)
      hostEventClients.delete(writer)
    }
    req.on('close', cleanup)
    res.on('close', cleanup)
    return true
  }

  if (req.method === 'GET' && url.pathname === '/whale/turn-facts') {
    const after = Number(url.searchParams.get('after') ?? '0')
    return sendJson(res, 200, turnFacts.page(after))
  }

  if (req.method === 'GET' && url.pathname === '/whale/presence') {
    const works = localWorkers?.list ? localWorkers.list({ limit: 12 }) : []
    const workers = works.map((w) => ({
      worker_id: w.worker_id || w.id,
      status: w.status || (w.running ? 'running' : 'done'),
      running: Boolean(w.running || w.status === 'running'),
      owner: w.owner || { kind: 'chat', ref: 'desktop' },
      created_at: w.created_at || null,
      completed_at: w.completed_at || null,
      prompt_preview: w.prompt_preview || '',
      result_preview: w.result_preview || null,
    }))
    const doing = doingNow.snapshot({ tasks: [], works })
    const running = roomRunning.value
    const busy = running || ['tool', 'thinking', 'working'].includes(doing.state)
    return sendJson(res, 200, { ok: true, busy, running, activity: doing.state, doing, workers })
  }

  if (req.method === 'POST' && url.pathname === '/whale/debug/event') {
    let body = {}
    try { body = await readBody(req, 64 * 1024) } catch { body = {} }
    const entry = debugBus.push({
      source: body?.source || 'gateway',
      domain: body?.domain || 'gateway',
      event: body?.event || 'event',
      level: body?.level || 'info',
      summary: body?.summary || '',
      data: body?.data,
      at: body?.at,
    })
    return sendJson(res, 200, { ok: true, seq: entry.seq })
  }

  if (req.method === 'POST' && url.pathname.startsWith('/whale/approval/')) {
    const approvalId = decodeURIComponent(url.pathname.slice('/whale/approval/'.length))
    let body = {}
    try { body = await readBody(req, 64 * 1024) } catch { body = {} }
    const entry = pendingApprovals.get(approvalId)
    if (entry) {
      entry.resolve(body?.decision ?? 'allowed-once')
    }
    return sendJson(res, 200, { ok: true, approvalId, resolved: Boolean(entry) })
  }

  return false
}
