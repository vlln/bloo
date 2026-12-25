// Shared headless background DSH session launcher for domain routines
// (Memory / Learning / Dream). Each domain owns an isolated DSH workspace directory
// and minimal-privilege preset, creating real inspectable sessions in DSH's left tree.
import { mkdirSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { applyAgentModelSelection } from './agent-models.mjs'

function extractAssistantText(event) {
  const content = event?.data?.message?.content ?? event?.data?.content
  if (typeof content === 'string') return content.trim()
  if (Array.isArray(content)) {
    return content
      .filter((b) => b?.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n')
      .trim()
  }
  return ''
}

export async function runRoutineSession({
  ctx,
  getSessionController,
  getWorkspaceRegistry,
  workspaceDir,
  workspaceName,
  agentPreset,
  agentId,
  runtimeDir,
  sessionPrefix,
  title,
  prompt,
  timeoutMs = 120_000,
}) {
  const controller = typeof getSessionController === 'function' ? getSessionController() : null
  if (!controller || typeof controller.create !== 'function' || typeof controller.prompt !== 'function') {
    return { skipped: true, reason: 'no_session_controller' }
  }

  mkdirSync(workspaceDir, { recursive: true })
  const wsRegistry = typeof getWorkspaceRegistry === 'function' ? getWorkspaceRegistry() : null
  let workspaceId = ''
  if (typeof wsRegistry?.create === 'function') {
    try {
      const entity = await wsRegistry.create(workspaceDir, workspaceName)
      workspaceId = entity?.id || ''
      if (workspaceId && entity?.name && entity.name !== workspaceName && typeof wsRegistry.rename === 'function') {
        await wsRegistry.rename(workspaceId, workspaceName).catch(() => {})
      }
    } catch {
      workspaceId = ''
    }
  }

  const sessionId = `${sessionPrefix}-${randomBytes(4).toString('hex')}`
  await controller.create(
    workspaceId
      ? { sessionId, workspaceId, agentPreset }
      : { sessionId, cwd: workspaceDir, agentPreset },
  )
  await applyAgentModelSelection(controller, sessionId, agentId || agentPreset, { runtimeDir, logger: ctx?.logger })
  try {
    await controller.rename?.({ sessionId, title })
  } catch {
    // Cosmetic title rename is best-effort.
  }

  let lastOutput = ''
  let settled = false
  let resolveDone
  let rejectDone
  const donePromise = new Promise((resolve, reject) => {
    resolveDone = resolve
    rejectDone = reject
  })

  const ac = new AbortController()
  const timer = setTimeout(() => {
    if (settled) return
    settled = true
    unsub?.()
    ac.abort()
    resolveDone({ ok: true, sessionId, output: lastOutput, summary: lastOutput.slice(0, 400) || 'timed_out_waiting_turn_end', timedOut: true })
  }, timeoutMs)
  timer.unref?.()

  const unsub = typeof ctx?.on === 'function'
    ? ctx.on('session/event', (session, event) => {
        if (settled || session?.header?.id !== sessionId) return
        if (event?.type === 'assistant/message') {
          const txt = extractAssistantText(event)
          if (txt) lastOutput = txt.slice(0, 4000)
        } else if (event?.type === 'turn/end') {
          settled = true
          clearTimeout(timer)
          unsub?.()
          resolveDone({ ok: true, sessionId, output: lastOutput, summary: lastOutput.slice(0, 400) || 'completed' })
        }
      })
    : null

  try {
    await controller.prompt(
      {
        sessionId,
        requestId: `${sessionId}-${randomUUID().slice(0, 8)}`,
        mode: 'queue',
        content: [{ type: 'text', text: prompt }],
      },
      ac.signal,
    )
    if (!unsub) {
      settled = true
      clearTimeout(timer)
      resolveDone({ ok: true, sessionId, output: lastOutput, summary: lastOutput.slice(0, 400) || 'prompted' })
    }
  } catch (err) {
    if (!settled) {
      settled = true
      clearTimeout(timer)
      unsub?.()
      rejectDone(err)
    }
  }

  return donePromise
}
