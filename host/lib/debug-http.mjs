// HTTP / SSE handler for DSH backend debug console (/whale-debug/*).
// Mounted directly on ctx.webserver (same origin as DSH Web UI, loopback-only).
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readEndpoint } from '../protocol/runtime-endpoints.mjs'
import { resolveWhaleRuntime } from '../protocol/whale-home.mjs'
import { isDebugMutationAllowed, isLoopbackAddress } from './debug-bus.mjs'

function sendJson(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extraHeaders,
  })
  res.end(JSON.stringify(payload))
}

/**
 * Prune accumulated stale `dsh-auth-*` cookies under 127.0.0.1 to prevent HTTP 431.
 * Keeps the newest cookie for `currentHost` (or newest overall if none match) and expires the rest.
 */
export function staleDshAuthCookieHeaders(cookieHeader, currentHost = '') {
  if (typeof cookieHeader !== 'string' || !cookieHeader.includes('dsh-auth-')) return []
  const items = []
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const name = part.slice(0, idx).trim()
    if (!name.startsWith('dsh-auth-')) continue
    const value = part.slice(idx + 1).trim()
    let issuedAt = 0
    let authority = ''
    const segs = value.split('.')
    if (segs.length >= 2) {
      try {
        const parsed = JSON.parse(Buffer.from(segs[1], 'base64url').toString('utf8'))
        issuedAt = Number(parsed?.issuedAt) || 0
        authority = String(parsed?.authority || '')
      } catch {
        // Ignore malformed token payload.
      }
    }
    items.push({ name, issuedAt, authority })
  }
  if (items.length <= 1) return []
  const matching = currentHost ? items.filter((i) => i.authority === currentHost) : []
  const pool = matching.length > 0 ? matching : items
  pool.sort((a, b) => b.issuedAt - a.issuedAt)
  const keepName = pool[0]?.name
  return items
    .filter((i) => i.name !== keepName)
    .map((i) => `${i.name}=; Max-Age=0; Path=/; HttpOnly; SameSite=Strict`)
}

async function readJsonBody(req, maxBytes = 128 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > maxBytes) throw Object.assign(new Error('Body too large'), { statusCode: 413 })
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  return raw ? JSON.parse(raw) : {}
}

function readGatewayDiscovery(dir) {
  try {
    const runtimeDir = resolveWhaleRuntime()
    const ep = readEndpoint(runtimeDir, 'gateway')
    if (ep?.origin && ep?.secret) return ep
    const fallback = readEndpoint(dir, 'gateway')
    if (fallback?.origin && fallback?.secret) return fallback
  } catch {
    // Ignore malformed gateway discovery file.
  }
  return null
}

async function callGateway(dir, path, { method = 'GET', body } = {}) {
  const gw = readGatewayDiscovery(dir)
  if (!gw) return { ok: false, error: 'gateway_unavailable' }
  try {
    const res = await fetch(`${gw.origin}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${gw.secret}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(6_000),
    })
    const text = await res.text()
    try {
      return { ok: res.ok, status: res.status, data: JSON.parse(text) }
    } catch {
      return { ok: res.ok, status: res.status, data: text }
    }
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) }
  }
}

export function createWhaleDebugHandler({
  dir,
  uiSecret,
  debugBus,
  getHead,
  getMemoryCqrs,
  getRoutines,
  getGoals,
  getDebugRegistry,
  getPendingApprovals,
  rotateHead,
  triggerApprovalTest,
  resolveApproval,
}) {
  let sinkBoundReg = null
  const ensureDebugReg = () => {
    const reg = getDebugRegistry?.() ?? null
    if (reg && reg !== sinkBoundReg && typeof reg.attachSink === 'function') {
      sinkBoundReg = reg
      reg.attachSink((ev) => debugBus.push({ source: 'host', ...ev }))
    }
    return reg
  }
  return async function handleWhaleDebug(req, res) {
    if (!isLoopbackAddress(req?.socket?.remoteAddress)) {
      sendJson(res, 403, { ok: false, error: 'loopback_only' })
      return
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const pathname = url.pathname

    if (req.method === 'GET' && pathname === '/whale-debug/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
      })
      res.write(`event: snapshot\ndata: ${JSON.stringify({ events: debugBus.snapshot(500) })}\n\n`)
      const unsub = debugBus.subscribe((entry) => {
        if (!res.writableEnded) {
          res.write(`event: debug_event\ndata: ${JSON.stringify(entry)}\n\n`)
        }
      })
      const keepalive = setInterval(() => {
        if (!res.writableEnded) res.write(': keepalive\n\n')
      }, 20_000)
      keepalive.unref?.()
      const cleanup = () => {
        clearInterval(keepalive)
        unsub()
        if (!res.writableEnded) res.end()
      }
      req.on('close', cleanup)
      res.on('close', cleanup)
      return
    }

    if (req.method === 'GET' && pathname === '/whale-debug/state') {
      const headSvc = getHead?.() ?? null
      const memSvc = getMemoryCqrs?.() ?? null
      const routinesSvc = getRoutines?.() ?? null
      const goalsSvc = getGoals?.() ?? null

      // 1. Memory domain
      const hot = memSvc?.readHotCache ? memSvc.readHotCache() : null
      const notes = (memSvc?.listNotes ? memSvc.listNotes(10) : []).map((n) => ({
        name: n.name,
        path: n.path,
        content: existsSync(n.path) ? readFileSync(n.path, 'utf8').slice(0, 4000) : '',
      }))
      const topics = (memSvc?.listTopics ? memSvc.listTopics() : []).map((t) => ({
        slug: t.slug,
        name: t.name,
        path: t.path,
        content: existsSync(t.path) ? readFileSync(t.path, 'utf8').slice(0, 4000) : '',
      }))

      // 2. HEAD & Routines domain
      const headSnap = headSvc?.snapshot ? headSvc.snapshot() : null
      const routineRuns = routinesSvc?.ledger ? routinesSvc.ledger(30) : []
      const routineKeys = routinesSvc?.list ? routinesSvc.list().map((r) => r.key) : ['memory:capture', 'memory:semantic']

      // 3. Goals & Sandbox domain
      const activeGoals = goalsSvc?.list ? goalsSvc.list({ status: 'active' }).goals : []
      const doneGoals = goalsSvc?.list ? goalsSvc.list({ status: 'done' }).goals : []
      const grantedPaths = goalsSvc?.listGrantedPaths ? goalsSvc.listGrantedPaths() : []

      // 4. Gateway & Surfaces domain
      const [gwStatus, gwPresence] = await Promise.all([
        callGateway(dir, '/gateway/status'),
        callGateway(dir, '/gateway/presence'),
      ])
      const pendingApprovals = getPendingApprovals ? getPendingApprovals() : []
      const debugReg = ensureDebugReg()
      const panels = debugReg?.collectPanels ? await debugReg.collectPanels() : []

      const staleCookies = staleDshAuthCookieHeaders(req?.headers?.cookie, String(req?.headers?.host || ''))
      sendJson(
        res,
        200,
        {
          ok: true,
          at: new Date().toISOString(),
          memory: {
            hot,
            notes,
            topics,
            runs: routineRuns.filter((r) => String(r.key || '').startsWith('memory:')),
          },
          head: {
            snapshot: headSnap,
            policy: {
              idleLimitMs: 4 * 60 * 60 * 1000,
              tokenLimit: 50_000,
              dayBoundaryHour: 4,
            },
            routineKeys,
            routineRuns,
          },
          goals: {
            active: activeGoals,
            done: doneGoals.slice(0, 20),
            grantedPaths,
          },
          gateway: {
            connected: gwStatus.ok,
            status: gwStatus.data ?? null,
            presence: gwPresence.data ?? null,
            pendingApprovals,
          },
          panels,
        },
        staleCookies.length ? { 'set-cookie': staleCookies } : {},
      )
      return
    }

    if (req.method === 'POST' && pathname === '/whale-debug/events/clear') {
      if (!isDebugMutationAllowed(req, uiSecret)) {
        sendJson(res, 403, { ok: false, error: 'debug_auth_required' })
        return
      }
      debugBus.clear()
      sendJson(res, 200, { ok: true })
      return
    }

    if (req.method === 'POST' && pathname === '/whale-debug/action') {
      if (!isDebugMutationAllowed(req, uiSecret)) {
        sendJson(res, 403, { ok: false, error: 'debug_auth_required' })
        return
      }
      let body = {}
      try {
        body = await readJsonBody(req)
      } catch (err) {
        sendJson(res, err?.statusCode || 400, { ok: false, error: String(err?.message ?? err) })
        return
      }
      const action = String(body?.action || '').trim()
      const params = body?.params && typeof body.params === 'object' ? body.params : {}

      try {
        if (action === 'head.rotate') {
          if (typeof rotateHead !== 'function') throw new Error('HEAD service unavailable')
          const result = await rotateHead(params.reason || 'debug_manual')
          sendJson(res, 200, { ok: true, action, result })
          return
        }
        if (action === 'routine.run') {
          const routinesSvc = getRoutines?.()
          const key = String(params.key || '').trim()
          if (!routinesSvc?.trigger || !key) throw new Error('Routine service or key missing')
          const headSvc = getHead?.()
          const payload = {
            ...(key === 'memory:capture' && headSvc?.currentSessionId ? { sessionId: headSvc.currentSessionId } : {}),
            ...(params.payload && typeof params.payload === 'object' ? params.payload : {}),
          }
          debugBus.push({ source: 'host', domain: 'routine', event: 'routine:manual_trigger', summary: `Manual trigger ${key}`, data: { key, payload } })
          const result = await routinesSvc.trigger(key, payload, 'debug_manual')
          const out = result?.output
          const skipped = Boolean(out?.skipped)
          const skipReason = out?.reason || ''
          const detailSummary = result?.error
            ? `error: ${result.error}`
            : skipped
              ? `skipped (${skipReason || 'no-op'})`
              : out && typeof out === 'object'
                ? `ok (${Object.entries(out).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(', ')})`
                : (result?.ok ? 'ok' : (result?.status || 'done'))
          debugBus.push({
            source: 'host',
            domain: key.startsWith('memory:') ? 'memory' : 'routine',
            event: 'routine:completed',
            level: result?.error ? 'error' : skipped ? 'warn' : 'info',
            summary: `${key} -> ${detailSummary}`,
            data: result,
          })
          sendJson(res, 200, { ok: true, action, result })
          return
        }
        if (action === 'goal.create') {
          const goalsSvc = getGoals?.()
          if (!goalsSvc?.create) throw new Error('Goal service unavailable')
          const title = String(params.title || 'Debug Test Goal').trim()
          const paths = Array.isArray(params.paths) ? params.paths.filter(Boolean) : []
          const created = await goalsSvc.create({ title, description: params.description || 'Created from Whale Runtime debug panel', paths })
          debugBus.push({ source: 'host', domain: 'goal', event: 'goal:created', summary: `Created goal ${created.goal_id} (${title})`, data: created })
          sendJson(res, 200, { ok: true, action, result: created })
          return
        }
        if (action === 'goal.done') {
          const goalsSvc = getGoals?.()
          const goalId = String(params.goal_id || '').trim()
          if (!goalsSvc?.update || !goalId) throw new Error('goal_id required')
          const updated = await goalsSvc.update({ goal_id: goalId, status: 'done' })
          debugBus.push({ source: 'host', domain: 'goal', event: 'goal:done', summary: `Closed goal ${goalId}`, data: updated })
          sendJson(res, 200, { ok: true, action, result: updated })
          return
        }
        if (action === 'memory.saveHot') {
          const memSvc = getMemoryCqrs?.()
          if (!memSvc?.writeHotCache) throw new Error('Memory service unavailable')
          const content = String(params.content ?? '')
          const saved = memSvc.writeHotCache(content)
          debugBus.push({ source: 'host', domain: 'memory', event: 'memory:hot_saved', summary: `Saved MEMORY.md (${saved.lines} lines)`, data: { lines: saved.lines, hash: saved.hash } })
          sendJson(res, 200, { ok: true, action, result: saved })
          return
        }
        if (action === 'memory.appendNote') {
          const memSvc = getMemoryCqrs?.()
          if (!memSvc?.appendDailyNote) throw new Error('Memory service unavailable')
          const text = String(params.text || '').trim()
          if (!text) throw new Error('Note text is required')
          const kind = String(params.kind || 'fact').trim() || 'fact'
          const appended = memSvc.appendDailyNote({ kind, src: 'debug:console', text })
          debugBus.push({ source: 'host', domain: 'memory', event: 'memory:note_appended', summary: `[${kind}] ${text.slice(0, 100)}`, data: appended })
          sendJson(res, 200, { ok: true, action, result: appended })
          return
        }
        if (action === 'approval.test') {
          if (typeof triggerApprovalTest !== 'function') throw new Error('Approval bridge unavailable')
          const result = await triggerApprovalTest({
            tool: String(params.tool || 'bash'),
            summary: String(params.summary || 'Whale Debug 测试审批卡（点击允许或拒绝以验证双向回调）'),
          })
          sendJson(res, 200, { ok: true, action, result })
          return
        }
        if (action === 'approval.resolve') {
          const id = String(params.id || '').trim()
          const decision = String(params.decision || 'allowed-once').trim()
          if (!id) throw new Error('approval id required')
          if (typeof resolveApproval !== 'function') throw new Error('Approval resolver unavailable')
          const result = await resolveApproval(id, decision)
          sendJson(res, 200, { ok: true, action, result })
          return
        }
        if (action === 'pet.cue') {
          const resGw = await callGateway(dir, '/gateway/action', {
            method: 'POST',
            body: {
              channelId: 'pet',
              action: 'cue',
              params: {
                mood: params.mood || 'happy',
                ...(params.clip ? { clip: params.clip } : {}),
                ...(params.text ? { text: String(params.text) } : {}),
              },
            },
          })
          debugBus.push({ source: 'gateway', domain: 'pet', event: 'pet:cue', summary: `Pet cue mood=${params.mood || 'happy'}${params.text ? ` "${String(params.text).slice(0, 40)}"` : ''}`, data: resGw })
          sendJson(res, 200, { ok: resGw.ok, action, result: resGw })
          return
        }
        if (action === 'pet.interact') {
          const resGw = await callGateway(dir, '/gateway/body/interaction', {
            method: 'POST',
            body: {
              kind: params.kind || 'pet',
              tier: params.tier || 'agent',
              surfaceId: 'desktop:pet',
              zone: params.zone || 'head',
              durationMs: Number(params.durationMs) || 1200,
            },
          })
          debugBus.push({ source: 'client', domain: 'pet', event: 'pet:interact', summary: `Simulated pet ${params.kind || 'pet'} (${params.zone || 'head'})`, data: resGw })
          sendJson(res, 200, { ok: resGw.ok, action, result: resGw })
          return
        }
        const debugReg = ensureDebugReg()
        if (debugReg?.runAction) {
          const dispatched = await debugReg.runAction(action, params)
          if (dispatched.found) {
            debugBus.push({
              source: 'host',
              domain: dispatched.panelId || 'system',
              event: `debug:${action}`,
              summary: `${action} -> ok`,
              data: dispatched.result,
            })
            sendJson(res, 200, { ok: true, action, result: dispatched.result })
            return
          }
        }
        sendJson(res, 400, { ok: false, error: `Unknown debug action: ${action}` })
      } catch (err) {
        debugBus.push({ source: 'host', domain: 'system', event: 'debug:action_error', level: 'error', summary: `${action} failed: ${err?.message ?? err}` })
        sendJson(res, 500, { ok: false, action, error: String(err?.message ?? err) })
      }
      return
    }

    sendJson(res, 404, { ok: false, error: 'not_found' })
  }
}
