import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { ExtensionRegistry } from '../host/plugins/extensions/index.mjs'
import { createClaudeWorkerDriver } from '../host/plugins/worker-claude/index.mjs'
import { createCodexWorkerDriver } from '../host/plugins/worker-codex/index.mjs'

async function until(read) {
  const end = Date.now() + 120_000
  while (Date.now() < end) {
    const value = await read()
    if (value) return value
    await delay(100)
  }
  throw new Error('Timed out waiting for real DSH capability grant')
}

test('real DSH extension proposals require host cards before Worker CLI grants', {
  skip: !process.env.DEEPSEEK_API_KEY && 'DEEPSEEK_API_KEY is absent', timeout: 420_000,
}, async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'grants-real-dsh-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const patch = join(home, 'fixture.patch.yml')
  const fixture = fileURLToPath(new URL('./fixtures/extension-grants-dsh.mjs', import.meta.url))
  await writeFile(patch, `- insert:\n    - id: extension-grants-e2e\n      name: ${JSON.stringify(fixture)}\n- id: persistent-bash\n  disabled: true\n- id: persistent-pwsh\n  disabled: true\n- id: tool-fs\n  disabled: true\n- id: tool-working-directory\n  disabled: true\n`)
  const child = spawn('dsh', ['--profile', 'sdk-minimal', '--patch', patch], {
    cwd: home, env: { ...process.env, DSH_HOME: join(home, 'dsh'), WHALE_HOME: home,
      WHALE_DATA: join(home, 'data'), WHALE_LOG: join(home, 'pet.log') }, stdio: ['pipe', 'pipe', 'pipe'],
  })
  t.after(() => child.kill('SIGTERM'))
  let diagnostics = ''
  child.stderr.on('data', (chunk) => { diagnostics += chunk })
  const pending = new Map()
  let seq = 0
  createInterface({ input: child.stdout }).on('line', (line) => {
    let frame
    try { frame = JSON.parse(line) } catch { return }
    const handler = pending.get(frame.id)
    if (handler) { pending.delete(frame.id); frame.error ? handler.reject(Error(JSON.stringify(frame.error))) : handler.resolve(frame.result) }
  })
  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = ++seq
    const timer = setTimeout(() => { pending.delete(id); reject(Error(`DSH timeout ${method}: ${diagnostics.slice(-1000)}`)) }, 120_000)
    pending.set(id, { resolve: (value) => { clearTimeout(timer); resolve(value) }, reject: (error) => { clearTimeout(timer); reject(error) } })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })
  await rpc('initialize', { cwd: home, provider: 'deepseek-official', model: 'deepseek-chat', maxTokens: 1200 })
  const reg = new ExtensionRegistry(home)
  const fake = join(home, 'fake-cli.mjs')
  const argvFile = join(home, 'argv.jsonl')
  await writeFile(fake, `#!/usr/bin/env node\nimport { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv.slice(2))+'\\n'); console.log(JSON.stringify({type:'result',result:'done'}))\n`, { mode: 0o755 })
  const drivers = [createClaudeWorkerDriver({ command: fake }), createCodexWorkerDriver({ command: fake })]
  const dispatch = async (id, expected) => {
    for (const driver of drivers) {
      const capabilities = (await reg.resolveForTask([id])).capabilities
      const before = (await readFile(argvFile, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).length
      await driver.spawn({ goal: 'record argv', capabilities })
      const line = await until(async () => {
        const lines = (await readFile(argvFile, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean)
        return lines.length > before && lines.at(-1)
      })
      assert.equal(line.includes('grant-probe'), expected, line)
    }
  }
  for (const [id, approve, expires] of [['approved', true, false], ['rejected', false, false], ['expiring', true, true]]) {
    const args = { id, kind: 'connector', transport: 'mcp', entrypoint: 'grant-probe --readonly',
      ...(expires ? { expiresAt: new Date(Date.now() + 45_000).toISOString() } : {}) }
    await rpc('session/prompt', { sessionId: id, contentBlocks: [{ type: 'text', text: `Call capability_register exactly once with these exact arguments: ${JSON.stringify(args)}. Do not call any other tool. After a confirmation result, do not retry.` }] })
    const card = await until(async () => {
      try { return JSON.parse(await readFile(join(home, 'cards.json'), 'utf8')).find((entry) => JSON.parse(entry.detail).id === id) } catch { return null }
    })
    assert.equal((await reg.get(id)).status, 'proposed')
    await dispatch(id, false)
    await writeFile(join(home, 'decision.json'), JSON.stringify({ cardId: card.cardId, approve }))
    await until(async () => (await reg.get(id))?.status === (approve ? 'active' : 'rejected'))
    await dispatch(id, approve)
    if (id === 'approved') { await reg.revoke(id, { actor: 'test' }); await dispatch(id, false) }
    if (expires) {
      await delay(Math.max(0, Date.parse(args.expiresAt) - Date.now() + 20))
      await dispatch(id, false)
      assert.equal((await reg.get(id)).status, 'expired')
    }
  }
  console.log('real DSH: approve/reject/revoke/expiry; proposed MCP absent from every pre-approval Worker argv')
})
