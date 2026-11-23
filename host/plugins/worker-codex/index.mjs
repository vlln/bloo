// Cordis WorkerDriver plugin for Codex CLI (`codex exec --json`) Workers.
import { createCliWorkerDriver } from '../../protocol/cli-driver.mjs'
import { isActiveExtension } from '../../protocol/extension.mjs'
import { codexSessionStore } from './sessions.mjs'

function extractCodexItemActions(item) {
  if (!item || typeof item !== 'object') return []
  if (item.type === 'agent_message') {
    const text = String(item.text ?? '')
    return {
      ...(text ? { text } : {}),
      event: { type: 'worker/progress', summary: text.slice(0, 180) || 'agent_message' },
    }
  }
  if (item.type === 'file_change') {
    const fromChanges = Array.isArray(item.changes) ? item.changes.map((c) => c?.path).filter(Boolean) : []
    const single = [item.path, item.file_path].filter(Boolean)
    const artifacts = [...fromChanges, ...single].map(String)
    return {
      ...(artifacts.length ? { artifacts } : {}),
      event: { type: 'worker/progress', summary: artifacts.join(', ') || 'file_change' },
    }
  }
  if (item.type === 'command_execution') {
    return {
      event: { type: 'worker/progress', summary: String(item.command || 'command_execution').slice(0, 180) },
    }
  }
  if (item.type === 'question' || item.type === 'approval_request') {
    return {
      event: {
        type: 'worker/blocked',
        reason: item.type === 'approval_request' ? 'approval' : 'question',
        prompt: String(item.prompt || item.text || 'Codex 需要用户确认'),
        ...(Array.isArray(item.options) ? { options: item.options } : {}),
      },
    }
  }
  return []
}

/** Create a WorkerDriver adapter backed by Codex CLI (`codex exec --json`). */
export function createCodexWorkerDriver({ command = 'codex', runner, defaultCwd, sessionStore = codexSessionStore() } = {}) {
  return createCliWorkerDriver({
    kind: 'codex',
    command,
    runner,
    defaultCwd,
    sessionStore,
    capabilities: {
      steer: true,
      followup: true,
      askUser: true,
      streamingEvents: true,
      artifacts: true,
      supportedTransports: ['skill', 'cli', 'http', 'mcp'],
    },
    buildInvocation({ command: bin, cwd, prompt, sessionId, taskId, mode, handle, capabilities = [] }) {
      const mcpOverrides = []
      for (const cap of Array.isArray(capabilities) ? capabilities : []) {
        if (cap?.transport !== 'mcp' || !cap?.id || !isActiveExtension(cap)) continue
        const key = String(cap.id).replace(/[^a-zA-Z0-9_-]/g, '_')
        if (cap.endpoint) {
          mcpOverrides.push('-c', `mcp_servers.${key}.url=${JSON.stringify(cap.endpoint)}`)
        } else if (cap.entrypoint) {
          const parts = String(cap.entrypoint).trim().split(/\s+/)
          mcpOverrides.push('-c', `mcp_servers.${key}.command=${JSON.stringify(parts[0])}`)
          if (parts.length > 1) {
            mcpOverrides.push('-c', `mcp_servers.${key}.args=${JSON.stringify(parts.slice(1))}`)
          }
        }
      }
      const args = sessionId
        ? ['exec', 'resume', ...mcpOverrides, sessionId, '--json', prompt]
        : ['exec', ...mcpOverrides, '--json', prompt]
      return { command: bin, args, cwd, prompt, mode, sessionId, taskId, handle }
    },
    parseEvent(parsed, rawLine, { session, runState }) {
      if (!parsed) {
        return { event: { type: 'worker/progress', summary: String(rawLine).slice(0, 180) } }
      }
      if (parsed.type === 'thread.started') {
        return {
          ...(parsed.thread_id ? { sessionId: parsed.thread_id } : {}),
          event: { type: 'worker/progress', summary: 'thread started' },
        }
      }
      if (parsed.type === 'turn.started') {
        return { event: { type: 'worker/progress', summary: 'turn started' } }
      }
      if (parsed.type === 'item.completed' || parsed.type === 'item.updated') {
        return extractCodexItemActions(parsed.item)
      }
      if (parsed.type === 'approval.requested' || parsed.type === 'question' || parsed.type === 'blocked') {
        return {
          event: {
            type: 'worker/blocked',
            reason: parsed.type === 'approval.requested' ? 'approval' : parsed.reason || 'question',
            prompt: String(parsed.prompt || parsed.message || 'Codex 需要用户确认'),
            ...(Array.isArray(parsed.options) ? { options: parsed.options } : {}),
          },
        }
      }
      if (parsed.type === 'turn.completed') {
        const text = typeof parsed.text === 'string' ? parsed.text : runState.text
        const artifacts = Array.isArray(parsed.artifacts) ? parsed.artifacts : []
        return {
          ...(artifacts.length ? { artifacts } : {}),
          event: {
            type: 'worker/turn_completed',
            final: true,
            text,
            ...(parsed.handoffSummary ? { handoffSummary: String(parsed.handoffSummary) } : {}),
            ...(artifacts.length ? { artifacts } : {}),
          },
        }
      }
      if (parsed.type === 'turn.failed' || parsed.type === 'error') {
        return {
          event: {
            type: 'worker/interrupted',
            reason: String(parsed.error?.message || parsed.message || 'codex turn failed'),
            recoverable: Boolean(session?.sessionId),
          },
        }
      }
      return []
    },
  })
}

export const name = 'whale-worker-codex'
export const inject = ['workers']

export function apply(ctx, config = {}) {
  const driver = createCodexWorkerDriver({
    command: config?.command || 'codex',
    runner: config?.runner,
    defaultCwd: config?.defaultCwd,
    // sessionsDir overrides where the CLI's own transcripts are read from; sessions: false turns adoption off.
    sessionStore: config?.sessions === false ? null : codexSessionStore({ root: config?.sessionsDir }),
  })
  const dispose = ctx.workers.registerDriver(driver)
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => dispose, 'whale-worker-codex: driver')
  }
  return dispose
}
