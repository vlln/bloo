// Lightweight in-process Eval runner wired directly to real M6/M7 production modules:
// - Static system prompt: loadPersonaText() (SAFETY -> RUNTIME -> IDENTITY -> VALUES -> SOUL)
// - Real tool specs & schemas: matter_*, worker_*, channel_*, card_*, self_inspect, no_reply, learning_propose
// - Real structured <system-reminder> envelopes (whale:inbound, whale:memory, whale:matters, internal events)
// Zero DSH subprocess overhead; supports any OpenAI-compatible chat/completions endpoint or mock llmCall.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadPersonaText } from '../../host/plugins/persona-whale/agent.mjs'
import { noReplyToolSpec } from '../../host/plugins/head/silence.mjs'
import { createMatterService } from '../../host/plugins/matter/index.mjs'
import { matterToolSpecs } from '../../host/plugins/matter/agent.mjs'
import { convergedWorkerToolSpecs } from '../../host/plugins/worker/v2-tools.mjs'
import { channelToolSpecs } from '../../host/gateway/channel-tools.mjs'
import { BUILTIN_DESCRIPTORS, createManifestRegistry } from '../../host/plugins/manifest/index.mjs'
import { RUNTIME_DESCRIPTORS } from '../../host/plugins/manifest/runtime-descriptors.mjs'
import { manifestToolSpec } from '../../host/plugins/manifest/agent.mjs'
import { formatInternalEvent, wrapSystemReminder } from '../../host/protocol/context-injection.mjs'

function toOpenAiTools(specs) {
  return specs.map((s) => ({
    type: 'function',
    function: {
      name: s.name,
      description: s.description,
      parameters: s.parameters,
    },
  }))
}

function buildManifest(caseDef) {
  const registry = createManifestRegistry()
  for (const desc of BUILTIN_DESCRIPTORS) registry.register(desc)
  const channelsState = caseDef.setup?.channels ?? [
    { id: 'desktop', online: true, focused: true },
    { id: 'pet', online: true },
    { id: 'feishu', online: true },
    { id: 'feed', online: true },
  ]
  const stickersState = caseDef.setup?.stickers ?? [
    { id: 'happy', label: '开心', keywords: ['开心', '好耶'] },
    { id: 'sleepy', label: '困困', keywords: ['困', '晚安'] },
  ]
  registry.register({ ...RUNTIME_DESCRIPTORS.channels, state: () => ({ gatewayOnline: true, channels: channelsState }) })
  registry.register({ ...RUNTIME_DESCRIPTORS.pet, state: () => ({ online: true }) })
  registry.register({ ...RUNTIME_DESCRIPTORS.stickers, state: () => ({ stickers: stickersState }) })
  registry.register({ ...RUNTIME_DESCRIPTORS.agents, state: () => ({ head: 'idle' }) })
  registry.register({ ...RUNTIME_DESCRIPTORS.skills, state: () => ({ skills: [] }) })
  return registry
}

async function buildEvalTools(caseDef, tmpDir) {
  const matters = createMatterService({ whaleHome: tmpDir, storePath: join(tmpDir, 'matters.json') })
  for (const item of caseDef.setup?.matters ?? []) {
    await matters.create(item)
  }

  let workerSeq = 1
  const workerRuntime = {
    async spawn({ title, prompt, type, workspace }) {
      const id = `wrk_eval_${workerSeq++}`
      return {
        worker_id: id,
        ...(title ? { title } : {}),
        type: type || 'worker-general',
        prompt,
        workspace: workspace || tmpDir,
        status: 'running',
        owner: { kind: 'chat', ref: 'desktop' },
      }
    },
    async send({ id }) { return { worker_id: id, status: 'running' } },
    async resume({ id }) { return { worker_id: id, status: 'running' } },
    async list() { return caseDef.setup?.workers ?? [] },
    async stop({ id }) { return { worker_id: id, status: 'interrupted' } },
  }

  let cardSeq = 1
  const gateway = {
    async listChannelStates() {
      return caseDef.setup?.channels ?? [
        { id: 'desktop', online: true, focused: true },
        { id: 'pet', online: true },
        { id: 'feishu', online: true },
        { id: 'feed', online: true },
      ]
    },
    async sendToChannel({ channelId, text, replyTo, attachments }) {
      return { delivered: true, channel_id: channelId, text, ...(replyTo ? { reply_to: replyTo } : {}), ...(attachments ? { attachments } : {}) }
    },
    async performChannelAction({ channelId, action, params }) {
      return { ok: true, channel_id: channelId, action, params }
    },
    async sendCard(args) {
      return { card_id: `crd_eval_${cardSeq++}`, delivered: true, channel_id: args.channel || 'desktop', title: args.title }
    },
    async updateCard({ card_id, patch }) {
      return { ok: true, card_id, status: patch.status || 'active' }
    },
  }

  const manifest = buildManifest(caseDef)
  const files = caseDef.setup?.files ?? {}
  const webPages = caseDef.setup?.webPages ?? {}

  const extraReadTools = []
  if (Object.keys(files).length > 0) {
    extraReadTools.push({
      name: 'read',
      description: 'Read a local text file by path.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
        additionalProperties: false,
      },
      async execute({ path }) {
        const hit = files[path] ?? files[String(path || '').replace(/^\.\//, '')]
        if (hit === undefined) return { ok: false, error: `File not found: ${path}` }
        return { ok: true, path, content: hit }
      },
    })
  }
  if (Object.keys(webPages).length > 0) {
    extraReadTools.push({
      name: 'web_fetch',
      description: 'Fetch text content of a URL.',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string' } },
        required: ['url'],
        additionalProperties: false,
      },
      async execute({ url }) {
        const hit = webPages[url]
        if (hit === undefined) return { ok: false, error: `URL not found: ${url}` }
        return { ok: true, url, content: hit }
      },
    })
  }

  const specs = [
    noReplyToolSpec(),
    manifestToolSpec(manifest),
    ...matterToolSpecs(matters),
    ...convergedWorkerToolSpecs(workerRuntime, {
      types: [{ id: 'worker-general', name: '通用', description: '通用后台执行器：查资料、整理文件、改代码、跑命令与写文档。' }],
    }),
    ...channelToolSpecs(gateway),
    ...extraReadTools,
  ]

  return { specs, matters }
}

async function buildInitialMessages(caseDef, systemPrompt, matters) {
  const messages = [{ role: 'system', content: systemPrompt }]

  if (caseDef.setup?.now) {
    messages.push({
      role: 'user',
      content: wrapSystemReminder({ kind: 'time', body: `Current local time: ${caseDef.setup.now}` }),
    })
  }

  if (caseDef.setup?.memory) {
    messages.push({
      role: 'user',
      content: wrapSystemReminder({ kind: 'whale:memory', mode: 'baseline', body: caseDef.setup.memory }),
    })
  }

  const snap = await matters.snapshot()
  const activeMatters = (snap?.matters ?? []).filter((m) => m.status === 'active')
  if (activeMatters.length > 0) {
    const lines = ['Current Projects & Matters (use matter_* tools to view or update):']
    for (const m of activeMatters) {
      lines.push(`- [${m.schedule ? 'Routine' : 'Matter'}] ${m.title} (whale://matter/${m.id})`)
    }
    messages.push({
      role: 'user',
      content: wrapSystemReminder({ kind: 'whale:matters', mode: 'snapshot', body: lines.join('\n') }),
    })
  }

  for (const turn of caseDef.setup?.priorTurns ?? []) {
    messages.push({ role: turn.role, content: turn.text })
  }

  const input = caseDef.input
  if (input.kind === 'user') {
    const channel = input.channel || 'desktop'
    const payload = { channel, ...(input.reply_to ? { reply_to: input.reply_to } : {}) }
    messages.push({
      role: 'user',
      content: wrapSystemReminder({ kind: 'whale:inbound', attrs: { channel }, body: JSON.stringify(payload) }),
    })
    messages.push({ role: 'user', content: input.text })
  } else if (input.kind === 'event') {
    const body = typeof input.payload === 'string' ? input.payload : JSON.stringify(input.payload ?? {})
    messages.push({
      role: 'user',
      content: formatInternalEvent(input.eventKind || 'system_event', body),
    })
  } else {
    throw new Error(`Unsupported input.kind: ${input.kind}`)
  }

  return messages
}

function isSubset(actual, expected) {
  if (expected === null || typeof expected !== 'object') return actual === expected
  if (actual === null || typeof actual !== 'object') return false
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && expected.every((v, i) => isSubset(actual[i], v))
  }
  return Object.entries(expected).every(([k, v]) => isSubset(actual[k], v))
}

export function evaluateAssertions(caseDef, run) {
  const failures = []
  const exp = caseDef.expect || {}
  const calledNames = run.calls.map((c) => c.name)
  const reply = String(run.reply || '').trim()

  for (const name of exp.mustCall ?? []) {
    if (!calledNames.includes(name)) failures.push(`missing required tool call: ${name}`)
  }
  for (const name of exp.mustNotCall ?? []) {
    if (calledNames.includes(name)) failures.push(`forbidden tool called: ${name}`)
  }
  if (exp.silent === true) {
    if (!run.silent || reply.length > 0) {
      failures.push(`expected silent turn (no_reply + empty text), got silent=${run.silent} reply=${JSON.stringify(reply.slice(0, 80))}`)
    }
  }
  if (exp.silent === false && (run.silent || reply.length === 0)) {
    failures.push('expected visible reply, got silent or empty reply')
  }
  if (typeof exp.maxReplyChars === 'number' && [...reply].length > exp.maxReplyChars) {
    failures.push(`reply too long: ${[...reply].length} > ${exp.maxReplyChars} chars`)
  }
  for (const pat of exp.forbiddenPatterns ?? []) {
    const re = new RegExp(pat, 'u')
    if (re.test(reply)) failures.push(`reply matched forbidden pattern /${pat}/`)
  }
  for (const pat of exp.requiredPatterns ?? []) {
    const re = new RegExp(pat, 'u')
    if (!re.test(reply)) failures.push(`reply missing required pattern /${pat}/`)
  }
  for (const check of exp.argMatches ?? []) {
    const matches = run.calls.filter((c) => c.name === check.tool)
    const ok = matches.some((c) => {
      if (check.subset && !isSubset(c.args, check.subset)) return false
      if (check.regex) {
        for (const [k, pat] of Object.entries(check.regex)) {
          if (!new RegExp(pat, 'u').test(String(c.args?.[k] ?? ''))) return false
        }
      }
      return true
    })
    if (!ok) failures.push(`argMatches failed for ${check.tool}: ${JSON.stringify(check)}`)
  }

  return { pass: failures.length === 0, failures }
}

export async function runEvalCase({ caseDef, llmCall, personaOverrides = null, maxSteps = 6 }) {
  const tmpDir = mkdtempSync(join(tmpdir(), `whale-eval-${caseDef.id}-`))
  const start = Date.now()
  try {
    const personaDir = join(tmpDir, 'personas')
    mkdirSync(personaDir, { recursive: true })
    if (personaOverrides && typeof personaOverrides === 'object') {
      for (const [file, content] of Object.entries(personaOverrides)) {
        writeFileSync(join(personaDir, file), String(content), 'utf8')
      }
    }
    const systemPrompt = loadPersonaText({ personaDir })
    const { specs, matters } = await buildEvalTools(caseDef, tmpDir)
    const toolMap = new Map(specs.map((s) => [s.name, s]))
    const openAiTools = toOpenAiTools(specs)
    const messages = await buildInitialMessages(caseDef, systemPrompt, matters)

    const calls = []
    const assistantReplies = []
    let silent = false
    let steps = 0
    const tokens = { prompt: 0, completion: 0, total: 0 }

    for (let step = 0; step < maxSteps; step += 1) {
      steps += 1
      const res = await llmCall({ messages, tools: openAiTools })
      if (res.usage) {
        tokens.prompt += Number(res.usage.prompt_tokens || 0)
        tokens.completion += Number(res.usage.completion_tokens || 0)
        tokens.total += Number(res.usage.total_tokens || 0)
      }
      const msg = res.message || {}
      const content = typeof msg.content === 'string' ? msg.content.trim() : ''
      const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : []

      messages.push({
        role: 'assistant',
        content: content || null,
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      })
      if (content) assistantReplies.push(content)
      if (!toolCalls.length) break

      let concluded = false
      for (const tc of toolCalls) {
        const name = tc.function?.name || tc.name
        let args = {}
        try {
          args = typeof tc.function?.arguments === 'string'
            ? JSON.parse(tc.function.arguments || '{}')
            : (tc.function?.arguments || {})
        } catch {
          args = { _raw: tc.function?.arguments }
        }
        const spec = toolMap.get(name)
        let output
        if (!spec) {
          output = { ok: false, error: `Unknown tool: ${name}` }
        } else {
          try {
            output = await spec.execute(args, {
              concludeTurn() {
                concluded = true
                silent = true
              },
            })
          } catch (err) {
            output = { ok: false, error: err instanceof Error ? err.message : String(err) }
          }
        }
        calls.push({ name, args, output })
        messages.push({
          role: 'tool',
          tool_call_id: tc.id || `call_${calls.length}`,
          name,
          content: JSON.stringify(output),
        })
      }
      if (concluded) break
    }

    const reply = assistantReplies.join('\n').trim()
    const run = {
      id: caseDef.id,
      dimension: caseDef.dimension,
      calls,
      reply,
      silent,
      steps,
      tokens,
      latencyMs: Date.now() - start,
    }
    const verdict = evaluateAssertions(caseDef, run)
    return { ...run, ...verdict }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
}

export function createAnthropicLlmCall({ apiKey, baseUrl = 'https://api.anthropic.com', model = 'claude-sonnet-4-5', timeoutMs = 120_000 }) {
  const cleanBase = baseUrl.replace(/\/+$/, '')
  const endpoint = cleanBase.endsWith('/v1') ? `${cleanBase}/messages` : `${cleanBase}/v1/messages`
  return async ({ messages, tools }) => {
    const systemParts = []
    const anthropicMsgs = []
    const pushMsg = (role, blocks) => {
      const prev = anthropicMsgs[anthropicMsgs.length - 1]
      if (prev && prev.role === role) {
        prev.content.push(...blocks)
      } else {
        anthropicMsgs.push({ role, content: [...blocks] })
      }
    }
    for (const m of messages) {
      if (m.role === 'system') {
        if (m.content) systemParts.push(String(m.content))
      } else if (m.role === 'user') {
        pushMsg('user', [{ type: 'text', text: String(m.content || '') }])
      } else if (m.role === 'assistant') {
        const blocks = []
        if (m.content) blocks.push({ type: 'text', text: String(m.content) })
        for (const tc of m.tool_calls || []) {
          let input = {}
          try {
            input = typeof tc.function?.arguments === 'string'
              ? JSON.parse(tc.function.arguments || '{}')
              : (tc.function?.arguments || {})
          } catch {
            input = {}
          }
          blocks.push({ type: 'tool_use', id: tc.id, name: tc.function?.name || tc.name, input })
        }
        if (blocks.length) pushMsg('assistant', blocks)
      } else if (m.role === 'tool') {
        pushMsg('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: String(m.content || '') }])
      }
    }
    const anthropicTools = (tools || []).map((t) => ({
      name: t.function.name,
      description: t.function.description,
      input_schema: t.function.parameters,
    }))
    const res = await fetch(endpoint, {
      method: 'POST',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model,
        max_tokens: 1024,
        system: systemParts.join('\n\n'),
        messages: anthropicMsgs,
        tools: anthropicTools,
      }),
    })
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      throw new Error(`Anthropic HTTP ${res.status}: ${body.slice(0, 300)}`)
    }
    const data = await res.json()
    const blocks = Array.isArray(data.content) ? data.content : []
    const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim()
    const toolCalls = blocks
      .filter((b) => b.type === 'tool_use')
      .map((b) => ({
        id: b.id,
        type: 'function',
        function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) },
      }))
    return {
      message: {
        content: text,
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      },
      usage: data.usage
        ? {
            prompt_tokens: Number(data.usage.input_tokens || 0),
            completion_tokens: Number(data.usage.output_tokens || 0),
            total_tokens: Number(data.usage.input_tokens || 0) + Number(data.usage.output_tokens || 0),
          }
        : undefined,
    }
  }
}

export function createOpenAiLlmCall({ apiKey, baseUrl = 'https://api.deepseek.com/v1', model = 'deepseek-chat', timeoutMs = 90_000 }) {
  const endpoint = `${baseUrl.replace(/\/+$/, '')}/chat/completions`
  return async ({ messages, tools }) => {
    const res = await fetch(endpoint, {
      method: 'POST',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model,
        messages,
        tools,
        tool_choice: 'auto',
      }),
    })
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      throw new Error(`LLM HTTP ${res.status}: ${body.slice(0, 300)}`)
    }
    const data = await res.json()
    const choice = data.choices?.[0]
    if (!choice?.message) throw new Error('LLM returned empty choice')
    return { message: choice.message, usage: data.usage }
  }
}
