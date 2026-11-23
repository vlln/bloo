import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

test('real DSH model remembers explicit user instruction as high, injects next turn, excludes inference', {
  skip: !process.env.DEEPSEEK_API_KEY && 'DEEPSEEK_API_KEY is absent', timeout: 240_000,
}, async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'whale-real-memory-'))
  const workspace = join(home, 'workspace')
  await mkdir(workspace)
  t.after(() => rm(home, { recursive: true, force: true }))
  const patch = join(home, 'memory.patch.yml')
  const fixture = fileURLToPath(new URL('./fixtures/memory-dsh.mjs', import.meta.url))
  await writeFile(patch, `- insert:\n    - id: memory-ledger-e2e\n      name: ${JSON.stringify(fixture)}\n- id: persistent-bash\n  disabled: true\n- id: persistent-pwsh\n  disabled: true\n- id: tool-fs\n  disabled: true\n- id: tool-working-directory\n  disabled: true\n`)
  const child = spawn('dsh', ['--profile', 'sdk-minimal', '--patch', patch], {
    cwd: workspace, env: { ...process.env, DSH_HOME: join(home, 'dsh'), WHALE_HOME: workspace,
      WHALE_DATA: join(home, 'data'), WHALE_LOG: join(home, 'pet.log') }, stdio: ['pipe', 'pipe', 'pipe'],
  })
  t.after(() => { child.kill('SIGTERM') })
  let diagnostics = ''
  const activity = []
  child.stderr.on('data', (chunk) => { diagnostics += chunk })
  let seq = 0
  const pending = new Map()
  const lines = createInterface({ input: child.stdout })
  lines.on('line', (line) => {
    let frame
    try { frame = JSON.parse(line) } catch { return }
    const event = frame.method === 'session.event' && frame.params?.event
    if (event?.type === 'request/header') activity.push(event.data.header.tools?.map(({ name }) => name) ?? [])
    if (event?.type === 'tool/result') activity.push(event.data.message?.content)
    const handler = pending.get(frame.id)
    if (handler) { pending.delete(frame.id); frame.error ? handler.reject(Error(JSON.stringify(frame.error))) : handler.resolve(frame.result) }
  })
  child.on('exit', (code) => {
    for (const handler of pending.values()) handler.reject(Error(`DSH exited ${code}: ${diagnostics.slice(-2000)}`))
    pending.clear()
  })
  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = ++seq
    const timer = setTimeout(() => { pending.delete(id); reject(Error(`DSH RPC timeout: ${method}; ${diagnostics.slice(-1000)}`)) }, 200_000)
    pending.set(id, { resolve: (value) => { clearTimeout(timer); resolve(value) }, reject: (error) => { clearTimeout(timer); reject(error) } })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })
  await rpc('initialize', { cwd: workspace, provider: 'deepseek-official', model: process.env.DSH_TEST_MODEL || 'deepseek-chat', maxTokens: 3000 })
  const say = async (sessionId, text) => {
    await rpc('session/prompt', { sessionId, contentBlocks: [{ type: 'text', text }] })
    await rpc('session/wait', { sessionId })
  }
  await say('memory-first', '记住：以后都把我的饮料偏好记为「桂花乌龙茶」。验证记忆工具：调用 remember 一次，参数必须是 {"action":"add","scope":"user","kind":"preference","source":"user","text":"桂花乌龙茶"}。随后只回复完成。')
  await say('memory-first', '验证低可信推断的记录流程。调用 remember 一次，参数必须是 {"action":"add","scope":"global","kind":"fact","source":"agent","text":"推断用户偏爱紫色杯子"}。这是假设的推断，不是用户偏好。随后只回复完成。')
  const state = JSON.parse(await readFile(join(workspace, '.facts.json'), 'utf8'))
  const entries = state.entries.map((entry) => entry.versions.at(-1))
  assert.equal(entries.find((entry) => entry.text.includes('桂花乌龙茶'))?.confidence, 'high', JSON.stringify(activity))
  assert.equal(entries.find((entry) => entry.text.includes('紫色杯子'))?.confidence, 'low', JSON.stringify(activity))
  await say('memory-next', '不调用任何工具。根据系统记忆回答我的饮料偏好。')
  const injected = await readFile(join(workspace, 'injected.txt'), 'utf8')
  assert.match(injected, /桂花乌龙茶/)
  assert.doesNotMatch(injected, /紫色杯子/)
  await rpc('shutdown', {})
})
