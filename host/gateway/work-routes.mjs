// Authenticated `/gateway/*` proxy routes: Bearer secret check + dispatch to gateway-owned
// endpoints, media allowlist, and generic Host `/whale/*` pass-through (`proxyWhale`).
import { timingSafeEqual } from 'node:crypto'
import { existsSync } from 'node:fs'
import { isAbsolute } from 'node:path'

// Pass-through routes that map 1:1 from `/gateway/<subpath>` -> Host `/whale/<subpath>`,
// alongside the generic `/gateway/host/<subpath>` prefix for any future Host route.
const HOST_PASSTHROUGH_PATHS = new Map([
  ['/gateway/persona', { methods: ['GET', 'POST'], limit: 256 * 1024 }],
  ['/gateway/schedules', { methods: ['GET'] }],
  ['/gateway/schedules/action', { methods: ['POST'], limit: 32 * 1024 }],
  ['/gateway/workers', { methods: ['GET'] }],
  ['/gateway/routines/toggle', { methods: ['POST'], limit: 4 * 1024 }],
  ['/gateway/head/context', { methods: ['GET'] }],
  ['/gateway/agents', { methods: ['GET'] }],
  ['/gateway/agents/detail', { methods: ['GET'] }],
  ['/gateway/skills/read', { methods: ['GET'] }],
  ['/gateway/goals', { methods: ['GET'] }],
  ['/gateway/goals/detail', { methods: ['GET'] }],
  ['/gateway/goals/status', { methods: ['POST'], limit: 64 * 1024 }],
  ['/gateway/artifacts', { methods: ['GET'] }],
  ['/gateway/artifacts/read', { methods: ['GET'] }],
  ['/gateway/library/sources', { methods: ['GET'] }],
  ['/gateway/library/list', { methods: ['GET'] }],
  ['/gateway/library/read', { methods: ['GET'] }],
  ['/gateway/library/search', { methods: ['GET'] }],
  ['/gateway/vault', { methods: ['GET', 'POST'], limit: 16 * 1024 }],
  ['/gateway/model-auth', { methods: ['GET', 'POST'], limit: 64 * 1024 }],
  ['/gateway/memory/cqrs', { methods: ['GET'] }],
  ['/gateway/memory/cqrs/file', { methods: ['GET', 'POST'], limit: 512 * 1024 }],
  ['/gateway/work/files', { methods: ['GET', 'POST'], limit: 512 * 1024 }],
  ['/gateway/work/settings', { methods: ['GET'] }],
  ['/gateway/work/usages', { methods: ['GET', 'POST'], limit: 64 * 1024 }],
  ['/gateway/mcps', { methods: ['GET', 'POST'], limit: 64 * 1024 }],
  ['/gateway/mcps/approve', { methods: ['POST'], limit: 16 * 1024 }],
  ['/gateway/mcps/toggle', { methods: ['POST'], limit: 16 * 1024 }],
  ['/gateway/mcps/probe', { methods: ['POST'], limit: 16 * 1024 }],
  ['/gateway/mcps/restart', { methods: ['POST'], limit: 16 * 1024 }],
  ['/gateway/mcps/remove', { methods: ['POST'], limit: 16 * 1024 }],
])

const GATEWAY_SPECIAL_PATHS = new Set([
  '/gateway/preview',
  '/gateway/channels',
  '/gateway/send',
  '/gateway/action',
  '/gateway/cards/send',
  '/gateway/cards/update',
  '/gateway/library/thumb',
  '/gateway/workers/cancel',
  '/gateway/work',
  '/gateway/work/actions',
  '/gateway/work/receipts',
  '/gateway/work/connections',
])

const isHostPrefix = (pathname) => pathname.startsWith('/gateway/host/') && pathname.length > '/gateway/host/'.length

export function isAuthenticatedGatewayPath(pathname) {
  return GATEWAY_SPECIAL_PATHS.has(pathname) || HOST_PASSTHROUGH_PATHS.has(pathname) || isHostPrefix(pathname)
}

export async function handleAuthenticatedGatewayRoute(req, res, url, {
  secret,
  gateway,
  workBridge,
  readJsonBody,
  sendJson,
  registerServedFile,
  syncHostPresence,
}) {
  if (!isAuthenticatedGatewayPath(url.pathname)) return false
  if (!secret) {
    sendJson(res, 503, { ok: false, error: 'Authenticated gateway unavailable' })
    return true
  }
  const supplied = Buffer.from(String(req.headers.authorization || ''))
  const expected = Buffer.from(`Bearer ${secret}`)
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    sendJson(res, 403, { ok: false, error: 'Work access denied' })
    return true
  }

  // 1. Gateway-owned routes (media allowlist + channel/card dispatch)
  if (req.method === 'POST' && url.pathname === '/gateway/preview') {
    const body = await readJsonBody(req, 8 * 1024)
    const path = String(body?.path || '')
    if (!isAbsolute(path) || !/\.(png|jpe?g|webp|gif)$/i.test(path) || !existsSync(path)) {
      sendJson(res, 400, { ok: false, error: 'not a local image' })
      return true
    }
    sendJson(res, 200, { ok: true, url: `/gateway/file/${registerServedFile(path)}` })
    return true
  }
  if (req.method === 'GET' && url.pathname === '/gateway/channels') {
    sendJson(res, 200, { ok: true, channels: gateway.listChannelStates() })
    return true
  }
  if (req.method === 'POST' && url.pathname === '/gateway/send') {
    sendJson(res, 200, await gateway.sendToChannel(await readJsonBody(req, 256 * 1024)))
    return true
  }
  if (req.method === 'POST' && url.pathname === '/gateway/action') {
    sendJson(res, 200, await gateway.performChannelAction(await readJsonBody(req, 64 * 1024)))
    return true
  }
  if (req.method === 'POST' && url.pathname === '/gateway/cards/send') {
    sendJson(res, 200, await gateway.sendCard(await readJsonBody(req, 512 * 1024)))
    return true
  }
  if (req.method === 'POST' && url.pathname === '/gateway/cards/update') {
    sendJson(res, 200, await gateway.updateCard(await readJsonBody(req, 512 * 1024)))
    return true
  }

  if (!workBridge) {
    sendJson(res, 503, { ok: false, error: 'Authenticated work gateway unavailable' })
    return true
  }

  // 2. Host-backed routes with Gateway-side orchestration (media registration / presence sync / validation)
  if (req.method === 'POST' && url.pathname === '/gateway/library/thumb') {
    const locate = workBridge.readLibrary
      ? (params) => workBridge.readLibrary('locate', params)
      : workBridge.proxyWhale
        ? (params) => workBridge.proxyWhale(`/library/locate?${new URLSearchParams(params)}`)
        : null
    if (!locate) { sendJson(res, 503, { ok: false, error: 'Library unavailable' }); return true }
    const body = await readJsonBody(req, 8 * 1024)
    const located = await locate({ source: String(body?.source || ''), path: String(body?.path || '') })
    if (!located?.mime || !located.absPath || !existsSync(located.absPath)) {
      sendJson(res, 400, { ok: false, error: 'not an image in the library' })
      return true
    }
    sendJson(res, 200, { ok: true, url: `/gateway/file/${registerServedFile(located.absPath, located.mime)}` })
    return true
  }
  if (req.method === 'POST' && url.pathname === '/gateway/workers/cancel') {
    const body = await readJsonBody(req, 16 * 1024)
    const result = workBridge.cancelWorker
      ? await workBridge.cancelWorker(body)
      : workBridge.proxyWhale
        ? await workBridge.proxyWhale('/workers/cancel', body)
        : null
    if (!result) { sendJson(res, 503, { ok: false, error: 'Workers unavailable' }); return true }
    void syncHostPresence().catch(() => {})
    sendJson(res, 200, result)
    return true
  }
  if (req.method === 'GET' && url.pathname === '/gateway/work') {
    const after = Number(url.searchParams.get('after') ?? 0)
    if (!Number.isSafeInteger(after) || after < 0) { sendJson(res, 400, { ok: false, error: 'Invalid work cursor' }); return true }
    sendJson(res, 200, await workBridge.read(after))
    return true
  }
  if (req.method === 'POST' && url.pathname === '/gateway/work/actions') {
    const input = await readJsonBody(req, 64 * 1024)
    if (!input || typeof input !== 'object' || Array.isArray(input)) { sendJson(res, 400, { ok: false, error: 'Invalid action body' }); return true }
    const { taskId, cardId, actionId, comment } = input
    sendJson(res, 200, await workBridge.act({ taskId, cardId, actionId, comment }))
    return true
  }
  if (req.method === 'POST' && url.pathname === '/gateway/work/connections') {
    if (!workBridge.connectionsAction) { sendJson(res, 503, { ok: false, error: 'Connections unavailable' }); return true }
    const input = await readJsonBody(req, 64 * 1024)
    if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.action !== 'string' || !input.action) {
      sendJson(res, 400, { ok: false, error: 'Invalid connections action' })
      return true
    }
    sendJson(res, 200, await workBridge.connectionsAction(input))
    return true
  }
  if (req.method === 'POST' && url.pathname === '/gateway/work/receipts') {
    const input = await readJsonBody(req, 64 * 1024)
    if (!Array.isArray(input?.receipts) || !input.receipts.length || input.receipts.length > 100) {
      sendJson(res, 400, { ok: false, error: 'Invalid delivery receipts' })
      return true
    }
    sendJson(res, 200, await workBridge.receive(input.receipts))
    return true
  }

  // 3. Generic authenticated Host pass-through (`/gateway/host/<path>` or 1:1 legacy `/gateway/<path>`)
  if (isHostPrefix(url.pathname)) {
    if (!workBridge.proxyWhale) { sendJson(res, 503, { ok: false, error: 'Host proxy unavailable' }); return true }
    if (!['GET', 'POST'].includes(req.method)) { sendJson(res, 405, { ok: false, error: 'Invalid method' }); return true }
    const subpath = url.pathname.slice('/gateway/host'.length)
    const body = req.method === 'POST' ? await readJsonBody(req, 512 * 1024) : undefined
    sendJson(res, 200, await workBridge.proxyWhale(`${subpath}${url.search}`, body))
    return true
  }

  const rule = HOST_PASSTHROUGH_PATHS.get(url.pathname)
  if (rule) {
    if (!rule.methods.includes(req.method)) { sendJson(res, 405, { ok: false, error: 'Invalid work method' }); return true }
    if (!workBridge.proxyWhale) { sendJson(res, 503, { ok: false, error: 'Host proxy unavailable' }); return true }
    const subpath = url.pathname.slice('/gateway'.length)
    const body = req.method === 'POST' ? await readJsonBody(req, rule.limit ?? 64 * 1024) : undefined
    sendJson(res, 200, await workBridge.proxyWhale(`${subpath}${url.search}`, body))
    return true
  }

  sendJson(res, 405, { ok: false, error: 'Invalid work method' })
  return true
}
