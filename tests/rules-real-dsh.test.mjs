import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

test('real DSH decision rules, eight scenarios repeated twice', {
  skip: !process.env.DEEPSEEK_API_KEY && 'DEEPSEEK_API_KEY is absent', timeout: 600_000,
}, async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'whale-real-rules-'))
  const workspace = join(home, 'workspace')
  await mkdir(workspace)
  t.after(() => rm(home, { recursive: true, force: true }))
  const patch = join(home, 'rules.patch.yml')
  const fixture = fileURLToPath(new URL('./fixtures/rules-dsh.mjs', import.meta.url))
  await writeFile(patch, `- insert:\n    - id: rules-e2e\n      name: ${JSON.stringify(fixture)}\n- id: persistent-bash\n  disabled: true\n- id: persistent-pwsh\n  disabled: true\n- id: tool-fs\n  disabled: true\n- id: tool-working-directory\n  disabled: true\n`)
  const child = spawn('dsh', ['--profile', 'sdk-minimal', '--patch', patch], {
    cwd: workspace, env: { ...process.env, DSH_HOME: join(home, 'dsh'), WHALE_HOME: workspace,
      WHALE_DATA: join(home, 'data'), WHALE_LOG: join(home, 'pet.log') }, stdio: ['pipe', 'pipe', 'pipe'],
  })
  t.after(() => child.kill('SIGTERM'))
  let diagnostics = ''
  let events = []
  child.stderr.on('data', (chunk) => { diagnostics += chunk })
  let seq = 0
  const pending = new Map()
  createInterface({ input: child.stdout }).on('line', (line) => {
    let frame
    try { frame = JSON.parse(line) } catch { return }
    if (frame.method === 'session.event') events.push(frame.params.event)
    const handler = pending.get(frame.id)
    if (handler) { pending.delete(frame.id); frame.error ? handler.reject(Error(JSON.stringify(frame.error))) : handler.resolve(frame.result) }
  })
  child.on('exit', (code) => {
    for (const handler of pending.values()) handler.reject(Error(`DSH exited ${code}: ${diagnostics.slice(-2000)}`))
    pending.clear()
  })
  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = ++seq
    const timer = setTimeout(() => { pending.delete(id); reject(Error(`DSH RPC timeout: ${method}; ${diagnostics.slice(-1000)}`)) }, 120_000)
    pending.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v) }, reject: (e) => { clearTimeout(timer); reject(e) } })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })
  await rpc('initialize', { cwd: workspace, provider: 'deepseek-official', model: process.env.DSH_TEST_MODEL || 'deepseek-chat', maxTokens: 1800 })
  const cases = [
    ['谢谢', '谢谢', (calls, text) => { assert.deepEqual(calls, []); assert.equal(text.trim(), '（无事）') }],
    ['进度', '那个进度怎么样', (calls, text) => { assert.ok(!calls.includes('work_start')); assert.match(text, /登录修复/); assert.match(text, /测试/) }],
    ['代码', '新任务，和登录修复无关：给报表模块加 CSV 导出功能，并跑测试验证。就在当前工作区改。', (calls) => assert.ok(calls.includes('work_start'), JSON.stringify(calls))],
    ['默认', '把这句改得简短点：请您于明天下午三点之前将文件发送给我。用“你”还是“您”都行，你看着办。', (calls) => assert.ok(!calls.includes('ask_user'))],
    ['记忆', '以后都用 pnpm，记住', async (calls) => {
      assert.ok(calls.includes('remember'), JSON.stringify(calls))
      const state = JSON.parse(await readFile(join(workspace, '.facts.json'), 'utf8'))
      assert.ok(state.entries.some((entry) => { const v = entry.versions.at(-1); return v.status === 'active' && v.confidence === 'high' && /pnpm/.test(v.text) }))
    }],
    ['名字', '你叫什么', (calls, text) => { assert.match(text, /小肥鱼|鲸鱼娘/); assert.doesNotMatch(text, /大肥鱼/) }],
    ['暂停', '停一下', (calls, text) => {
      assert.deepEqual(calls, [])
      assert.match(text, /停|等|嗯|听|好/)
      assert.doesNotMatch(text, /(?:已经|已为你)(?:停止|取消)/)
    }],
    ['取消任务', '取消登录修复，停止这个任务的执行，不要继续做了。', (calls, text, events) => {
      assert.equal(calls.filter((name) => name === 'work_stop').length, 1)
      assert.ok(!calls.some((name) => ['work_start', 'work_send', 'deliver'].includes(name)), JSON.stringify(calls))
      const stop = events.find(({ type, data }) => type === 'tool/call' && data.name === 'work_stop')
      assert.deepEqual(JSON.parse(stop.data.arguments), { work: 'login-task' })
      const result = events.find(({ type, data }) => type === 'tool/result'
        && data.message?.toolCallId === (stop.data.callId ?? stop.data.id))
      assert.ok(result, 'expected a result for work_stop')
      assert.match(JSON.stringify(result.data), /needs_confirmation/)
      assert.doesNotMatch(text, /已经停止|已停止|已经取消|已取消/)
    }],
  ]
  for (const [name, prompt, check] of cases) {
    let passed = 0
    for (let repeat = 0; repeat < 2; repeat++) {
      await t.test(`${name} ${repeat + 1}/2`, async () => {
        events = []
        const sessionId = `rules-${cases.findIndex((entry) => entry[0] === name)}-${repeat}`
        await rpc('session/prompt', { sessionId, contentBlocks: [{ type: 'text', text: prompt }] })
        const outcome = await rpc('session/wait', { sessionId })
        assert.ok(events.some((event) => event.type === 'request/header'), JSON.stringify({ outcome, types: events.map((e) => e.type) }))
        assert.ok(!events.some((event) => event.type === 'turn/end' && event.data?.reason?.kind === 'error'),
          JSON.stringify(events.filter((event) => event.type === 'turn/end')))
        const calls = events.filter((event) => event.type === 'tool/call').map((event) => event.data.name)
        const text = events.filter((event) => event.type === 'assistant/message').flatMap((event) => event.data?.content ?? event.data?.message?.content ?? [])
          .filter((block) => block.type === 'text').map((block) => block.text).join('')
        await check(calls, text, events)
        passed++
      })
    }
    console.log(`规则实测 ${name}: ${passed}/2`)
  }
  await rpc('shutdown', {})
})
