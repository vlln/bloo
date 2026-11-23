// Cordis WorkerDriver plugin for Claude Code CLI/stream-json Workers.
import { createCliWorkerDriver } from '../../protocol/cli-driver.mjs'
import { isActiveExtension } from '../../protocol/extension.mjs'
import { claudeSessionStore } from './sessions.mjs'

function extractClaudeAssistantActions(parsed) {
  const content = parsed?.message?.content ?? parsed?.content
  if (!Array.isArray(content)) return []
  const actions = []
  const textParts = []
  const artifacts = []
  const toolNames = []

  for (const part of content) {
    if (!part || typeof part !== 'object') continue
    if (part.type === 'text' && typeof part.text === 'string' && part.text.trim()) {
      textParts.push(part.text)
    } else if (part.type === 'tool_use') {
      const toolName = String(part.name || '')
      if (toolName) toolNames.push(toolName)
      if ((toolName === 'Write' || toolName === 'Edit' || toolName === 'MultiEdit') && part.input?.file_path) {
        artifacts.push(String(part.input.file_path))
      }
      if (toolName === 'AskUserQuestion' || toolName === 'ask_user') {
        const firstQ = Array.isArray(part.input?.questions) ? part.input.questions[0] : undefined
        const prompt = String(
          part.input?.question || firstQ?.question || part.input?.prompt || 'Claude 需要用户确认',
        )
        const rawOptions = part.input?.options ?? firstQ?.options
        const options = Array.isArray(rawOptions)
          ? rawOptions.map((o) => (typeof o === 'string' ? o : String(o?.label ?? o?.value ?? ''))).filter(Boolean)
          : undefined
        actions.push({
          event: {
            type: 'worker/blocked',
            reason: 'question',
            prompt,
            ...(options?.length ? { options } : {}),
          },
        })
      }
    }
  }

  const joinedText = textParts.join('\n').trim()
  if (joinedText || artifacts.length || toolNames.length) {
    actions.unshift({
      ...(joinedText ? { text: joinedText } : {}),
      ...(artifacts.length ? { artifacts } : {}),
      event: {
        type: 'worker/progress',
        summary: (joinedText || toolNames.join(', ') || 'working').slice(0, 180),
      },
    })
  }
  return actions
}

/** Create a WorkerDriver adapter backed by Claude Code (`claude -p --output-format stream-json`). */
export function createClaudeWorkerDriver({ command = 'claude', runner, defaultCwd, sessionStore = claudeSessionStore() } = {}) {
  return createCliWorkerDriver({
    kind: 'claude',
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
      const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose']
      if (sessionId) args.push('--resume', sessionId)
      const mcpServers = {}
      for (const cap of Array.isArray(capabilities) ? capabilities : []) {
        if (cap?.transport !== 'mcp' || !cap?.id || !isActiveExtension(cap)) continue
        if (cap.endpoint) {
          mcpServers[cap.id] = { type: 'http', url: cap.endpoint }
        } else if (cap.entrypoint) {
          const parts = String(cap.entrypoint).trim().split(/\s+/)
          mcpServers[cap.id] = { command: parts[0], ...(parts.length > 1 ? { args: parts.slice(1) } : {}) }
        }
      }
      if (Object.keys(mcpServers).length > 0) {
        args.push('--mcp-config', JSON.stringify({ mcpServers }))
      }
      return { command: bin, args, cwd, prompt, mode, sessionId, taskId, handle }
    },
    parseEvent(parsed, rawLine, { runState }) {
      if (!parsed) {
        return { event: { type: 'worker/progress', summary: String(rawLine).slice(0, 180) } }
      }
      if (parsed.type === 'system') {
        return {
          ...(parsed.session_id ? { sessionId: parsed.session_id } : {}),
          event: { type: 'worker/progress', summary: String(parsed.subtype || 'init') },
        }
      }
      if (parsed.type === 'assistant') {
        return extractClaudeAssistantActions(parsed)
      }
      if (parsed.type === 'permission_request' || parsed.type === 'question' || parsed.type === 'blocked') {
        return {
          event: {
            type: 'worker/blocked',
            reason: parsed.type === 'permission_request' ? 'approval' : parsed.reason || 'question',
            prompt: String(parsed.prompt || parsed.message || 'Claude 需要用户确认'),
            ...(Array.isArray(parsed.options) ? { options: parsed.options } : {}),
          },
        }
      }
      if (parsed.type === 'progress') {
        return {
          event: { type: 'worker/progress', summary: String(parsed.summary || parsed.text || '').slice(0, 180) },
        }
      }
      if (parsed.type === 'result') {
        const final = parsed.is_error !== true && !String(parsed.subtype || '').startsWith('error')
        const text =
          typeof parsed.result === 'string'
            ? parsed.result
            : typeof parsed.text === 'string'
              ? parsed.text
              : runState.text
        const artifacts = Array.isArray(parsed.artifacts) ? parsed.artifacts : []
        return {
          ...(parsed.session_id ? { sessionId: parsed.session_id } : {}),
          ...(artifacts.length ? { artifacts } : {}),
          event: {
            type: 'worker/turn_completed',
            final,
            text,
            ...(parsed.handoffSummary ? { handoffSummary: String(parsed.handoffSummary) } : {}),
            ...(artifacts.length ? { artifacts } : {}),
          },
        }
      }
      return []
    },
  })
}

export const name = 'whale-worker-claude'
export const inject = ['workers']

export function apply(ctx, config = {}) {
  const driver = createClaudeWorkerDriver({
    command: config?.command || 'claude',
    runner: config?.runner,
    defaultCwd: config?.defaultCwd,
    // sessionsDir overrides where the CLI's own transcripts are read from; sessions: false turns adoption off.
    sessionStore: config?.sessions === false ? null : claudeSessionStore({ root: config?.sessionsDir }),
  })
  const dispose = ctx.workers.registerDriver(driver)
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => dispose, 'whale-worker-claude: driver')
  }
  return dispose
}
