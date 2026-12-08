// Authenticated `/gateway/*` proxy routes: Bearer secret check + dispatch to gateway methods
// and the host `workBridge`. Extracted from `gateway/index.mjs` with zero behavior change.
import { timingSafeEqual } from 'node:crypto'
import { existsSync } from 'node:fs'
import { isAbsolute } from 'node:path'

export const AUTHENTICATED_GATEWAY_PATHS = new Set([
  '/gateway/preview',
  '/gateway/channels',
  '/gateway/send',
  '/gateway/action',
  '/gateway/cards/send',
  '/gateway/cards/update',
  '/gateway/persona',
  '/gateway/schedules',
  '/gateway/schedules/action',
  '/gateway/workers',
  '/gateway/workers/cancel',
  '/gateway/routines/toggle',
  '/gateway/head/context',
  '/gateway/agents',
  '/gateway/agents/detail',
  '/gateway/skills/read',
  '/gateway/goals',
  '/gateway/goals/detail',
  '/gateway/goals/status',
  '/gateway/artifacts',
  '/gateway/artifacts/read',
  '/gateway/library/sources',
  '/gateway/library/list',
  '/gateway/library/read',
  '/gateway/library/search',
  '/gateway/library/thumb',
  '/gateway/vault',
  '/gateway/model-auth',
  '/gateway/memory/cqrs',
  '/gateway/memory/cqrs/file',
  '/gateway/work',
  '/gateway/work/actions',
  '/gateway/work/receipts',
  '/gateway/work/files',
  '/gateway/work/settings',
  '/gateway/work/usages',
  '/gateway/work/connections',
])

export async function handleAuthenticatedGatewayRoute(req, res, url, {
  secret,
  gateway,
  workBridge,
  readJsonBody,
  sendJson,
  registerServedFile,
  syncHostPresence,
}) {
  if (!AUTHENTICATED_GATEWAY_PATHS.has(url.pathname)) return false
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
    const body = await readJsonBody(req, 256 * 1024)
    sendJson(res, 200, await gateway.sendToChannel(body))
    return true
  }
  if (req.method === 'POST' && url.pathname === '/gateway/action') {
    const body = await readJsonBody(req, 64 * 1024)
    sendJson(res, 200, await gateway.performChannelAction(body))
    return true
  }
  if (req.method === 'POST' && url.pathname === '/gateway/cards/send') {
    const body = await readJsonBody(req, 512 * 1024)
    sendJson(res, 200, await gateway.sendCard(body))
    return true
  }
  if (req.method === 'POST' && url.pathname === '/gateway/cards/update') {
    const body = await readJsonBody(req, 512 * 1024)
    sendJson(res, 200, await gateway.updateCard(body))
    return true
  }
  if (!workBridge) {
    sendJson(res, 503, { ok: false, error: 'Authenticated work gateway unavailable' })
    return true
  }
  if (req.method === 'GET' && url.pathname === '/gateway/work/settings') {
    if (!workBridge.readSettings) { sendJson(res, 503, { ok: false, error: 'Work settings unavailable' }); return true }
    sendJson(res, 200, await workBridge.readSettings())
    return true
  }
  if (url.pathname === '/gateway/work/usages') {
    if (req.method === 'GET' && workBridge.readUsages) { sendJson(res, 200, await workBridge.readUsages()); return true }
    if (req.method === 'POST' && workBridge.changeUsage) { sendJson(res, 200, await workBridge.changeUsage(await readJsonBody(req, 64 * 1024))); return true }
    sendJson(res, 503, { ok: false, error: 'Usages unavailable' })
    return true
  }
  if (url.pathname === '/gateway/work/files') {
    if (req.method === 'GET' && workBridge.readFiles) { sendJson(res, 200, await workBridge.readFiles()); return true }
    if (req.method === 'POST' && workBridge.writeFile) { sendJson(res, 200, await workBridge.writeFile(await readJsonBody(req, 512 * 1024))); return true }
    sendJson(res, 503, { ok: false, error: 'Files unavailable' })
    return true
  }
  if (url.pathname === '/gateway/persona') {
    if (req.method === 'GET' && workBridge.readPersona) { sendJson(res, 200, await workBridge.readPersona()); return true }
    if (req.method === 'POST' && workBridge.writePersona) { sendJson(res, 200, await workBridge.writePersona(await readJsonBody(req, 256 * 1024))); return true }
    sendJson(res, 503, { ok: false, error: 'Persona unavailable' })
    return true
  }
  if (req.method === 'GET' && url.pathname === '/gateway/schedules') {
    if (!workBridge.readSchedules) { sendJson(res, 503, { ok: false, error: 'Schedules unavailable' }); return true }
    sendJson(res, 200, await workBridge.readSchedules())
    return true
  }
  if (req.method === 'POST' && url.pathname === '/gateway/schedules/action') {
    if (!workBridge.actOnSchedule) { sendJson(res, 503, { ok: false, error: 'Schedules unavailable' }); return true }
    sendJson(res, 200, await workBridge.actOnSchedule(await readJsonBody(req, 32 * 1024)))
    return true
  }
  if (req.method === 'GET' && url.pathname === '/gateway/workers') {
    if (!workBridge.readWorkers) { sendJson(res, 503, { ok: false, error: 'Workers unavailable' }); return true }
    sendJson(res, 200, await workBridge.readWorkers(Number(url.searchParams.get('limit') || 20)))
    return true
  }
  if (req.method === 'GET' && url.pathname === '/gateway/skills/read') {
    if (!workBridge.readSkill) { sendJson(res, 503, { ok: false, error: 'Skills unavailable' }); return true }
    sendJson(res, 200, await workBridge.readSkill(url.searchParams.get('name') || ''))
    return true
  }
  if (req.method === 'GET' && url.pathname === '/gateway/agents') {
    if (!workBridge.readAgents) { sendJson(res, 503, { ok: false, error: 'Agents unavailable' }); return true }
    sendJson(res, 200, await workBridge.readAgents())
    return true
  }
  if (req.method === 'GET' && url.pathname === '/gateway/agents/detail') {
    if (!workBridge.readAgentDetail) { sendJson(res, 503, { ok: false, error: 'Agents unavailable' }); return true }
    sendJson(res, 200, await workBridge.readAgentDetail(url.searchParams.get('id') || ''))
    return true
  }
  if (req.method === 'GET' && url.pathname === '/gateway/head/context') {
    if (!workBridge.readHeadContext) { sendJson(res, 503, { ok: false, error: 'HEAD context unavailable' }); return true }
    sendJson(res, 200, await workBridge.readHeadContext())
    return true
  }
  if (req.method === 'POST' && url.pathname === '/gateway/routines/toggle') {
    if (!workBridge.toggleRoutine) { sendJson(res, 503, { ok: false, error: 'Routines unavailable' }); return true }
    sendJson(res, 200, await workBridge.toggleRoutine(await readJsonBody(req, 4 * 1024)))
    return true
  }
  if (req.method === 'POST' && url.pathname === '/gateway/workers/cancel') {
    if (!workBridge.cancelWorker) { sendJson(res, 503, { ok: false, error: 'Workers unavailable' }); return true }
    const result = await workBridge.cancelWorker(await readJsonBody(req, 16 * 1024))
    void syncHostPresence().catch(() => {})
    sendJson(res, 200, result)
    return true
  }
  if (req.method === 'GET' && url.pathname === '/gateway/goals') {
    if (!workBridge.readGoals) { sendJson(res, 503, { ok: false, error: 'Goals unavailable' }); return true }
    sendJson(res, 200, await workBridge.readGoals(url.searchParams.get('status') || 'all'))
    return true
  }
  if (req.method === 'GET' && url.pathname === '/gateway/goals/detail') {
    if (!workBridge.readGoalDetail) { sendJson(res, 503, { ok: false, error: 'Goals unavailable' }); return true }
    sendJson(res, 200, await workBridge.readGoalDetail(url.searchParams.get('id') || ''))
    return true
  }
  if (req.method === 'POST' && url.pathname === '/gateway/goals/status') {
    if (!workBridge.updateGoalStatus) { sendJson(res, 503, { ok: false, error: 'Goals unavailable' }); return true }
    sendJson(res, 200, await workBridge.updateGoalStatus(await readJsonBody(req, 64 * 1024)))
    return true
  }
  if (req.method === 'GET' && url.pathname === '/gateway/artifacts') {
    if (!workBridge.readArtifacts) { sendJson(res, 503, { ok: false, error: 'Artifacts unavailable' }); return true }
    sendJson(res, 200, await workBridge.readArtifacts(url.searchParams.get('goal') || undefined, Number(url.searchParams.get('limit') || 30)))
    return true
  }
  if (req.method === 'GET' && url.pathname === '/gateway/artifacts/read') {
    if (!workBridge.readArtifactContent) { sendJson(res, 503, { ok: false, error: 'Artifacts unavailable' }); return true }
    sendJson(res, 200, await workBridge.readArtifactContent(url.searchParams.get('path') || ''))
    return true
  }
  if (req.method === 'POST' && url.pathname === '/gateway/library/thumb') {
    if (!workBridge.readLibrary) { sendJson(res, 503, { ok: false, error: 'Library unavailable' }); return true }
    const body = await readJsonBody(req, 8 * 1024)
    const located = await workBridge.readLibrary('locate', { source: String(body?.source || ''), path: String(body?.path || '') })
    if (!located?.mime || !located.absPath || !existsSync(located.absPath)) {
      sendJson(res, 400, { ok: false, error: 'not an image in the library' })
      return true
    }
    sendJson(res, 200, { ok: true, url: `/gateway/file/${registerServedFile(located.absPath, located.mime)}` })
    return true
  }
  if (req.method === 'GET' && url.pathname.startsWith('/gateway/library/')) {
    if (!workBridge.readLibrary) { sendJson(res, 503, { ok: false, error: 'Library unavailable' }); return true }
    sendJson(res, 200, await workBridge.readLibrary(url.pathname.slice('/gateway/library/'.length), Object.fromEntries(url.searchParams)))
    return true
  }
  if (url.pathname === '/gateway/vault') {
    if (req.method === 'GET' && workBridge.readVault) { sendJson(res, 200, await workBridge.readVault()); return true }
    if (req.method === 'POST' && workBridge.updateVault) { sendJson(res, 200, await workBridge.updateVault(await readJsonBody(req, 16 * 1024))); return true }
    sendJson(res, 503, { ok: false, error: 'Note library unavailable' })
    return true
  }
  if (url.pathname === '/gateway/model-auth') {
    if (req.method === 'GET' && workBridge.readModelAuth) { sendJson(res, 200, await workBridge.readModelAuth()); return true }
    if (req.method === 'POST' && workBridge.updateModelAuth) { sendJson(res, 200, await workBridge.updateModelAuth(await readJsonBody(req, 64 * 1024))); return true }
    sendJson(res, 503, { ok: false, error: 'Model auth unavailable' })
    return true
  }
  if (req.method === 'GET' && url.pathname === '/gateway/memory/cqrs') {
    if (!workBridge.readMemoryCqrs) { sendJson(res, 503, { ok: false, error: 'CQRS memory unavailable' }); return true }
    sendJson(res, 200, await workBridge.readMemoryCqrs())
    return true
  }
  if (url.pathname === '/gateway/memory/cqrs/file') {
    if (req.method === 'GET' && workBridge.readMemoryCqrsFile) { sendJson(res, 200, await workBridge.readMemoryCqrsFile(url.searchParams.get('path') || '')); return true }
    if (req.method === 'POST' && workBridge.writeMemoryCqrsFile) { sendJson(res, 200, await workBridge.writeMemoryCqrsFile(await readJsonBody(req, 512 * 1024))); return true }
    sendJson(res, 503, { ok: false, error: 'CQRS memory file unavailable' })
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
  sendJson(res, 405, { ok: false, error: 'Invalid work method' })
  return true
}
