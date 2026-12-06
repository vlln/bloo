// A scripted OpenAI-compatible chat endpoint for the live E2E: the network boundary is
// the only thing replaced, so DSH, its SDK and the real tool loop all run. The script is
// keyed on what the request carries, not on call order, so unrelated turns (heartbeat,
// memory routines) get a harmless text reply.
import { createServer } from 'node:http'

const textOf = (content) => (typeof content === 'string' ? content
  : Array.isArray(content) ? content.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('\n') : '')

/**
 * `script(request)` returns `{ text }` or `{ toolCall: { name, arguments } }`.
 * Resolves to `{ origin, requests, close }`.
 */
export async function startScriptedModel(script) {
  const requests = []
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: `no route ${req.method} ${req.url}` } }))
        return
      }
      const body = JSON.parse(raw || '{}')
      requests.push(body)
      const turn = script(body)
      const id = `chatcmpl-${requests.length}`
      const created = Math.floor(Date.now() / 1000)
      const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
      const delta = turn.toolCall
        ? { role: 'assistant', tool_calls: [{ index: 0, id: `call_${requests.length}`, type: 'function', function: { name: turn.toolCall.name, arguments: JSON.stringify(turn.toolCall.arguments) } }] }
        : { role: 'assistant', content: turn.text }
      const finish = turn.toolCall ? 'tool_calls' : 'stop'
      if (!body.stream) {
        const message = turn.toolCall ? { role: 'assistant', content: null, tool_calls: delta.tool_calls.map(({ index, ...c }) => c) } : { role: 'assistant', content: turn.text }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ id, object: 'chat.completion', created, model: body.model, choices: [{ index: 0, message, finish_reason: finish }], usage }))
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      const chunk = (choices, extra = {}) => res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model: body.model, choices, ...extra })}\n\n`)
      chunk([{ index: 0, delta, finish_reason: null }])
      chunk([{ index: 0, delta: {}, finish_reason: finish }])
      chunk([], { usage })
      res.end('data: [DONE]\n\n')
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => new Promise((r) => server.close(() => r())),
  }
}

/** Everything the user side said since the model last spoke (DSH may append notes after the message). */
export function pendingUserText(body) {
  const messages = body.messages ?? []
  let i = messages.length
  while (i > 0 && messages[i - 1]?.role === 'user') i -= 1
  return messages.slice(i).map((m) => textOf(m.content)).join('\n')
}

/** Whether the request offers a tool by name. */
export const offersTool = (body, name) => (body.tools ?? []).some((t) => t?.function?.name === name)
