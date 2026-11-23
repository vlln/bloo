import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { ExtensionRegistry } from '../host/plugins/extensions/index.mjs'
import { RemoteTarget } from '../host/plugins/worker-dsh/remote.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const tools = ['capability_register', 'trigger_register', 'worker_driver_register', 'extension_revoke', 'extension_list', 'extension_remove']

async function until(read, timeout = 120_000) {
  const end = Date.now() + timeout
  for (;;) {
    const value = await read()
    if (value) return value
    if (Date.now() > end) throw new Error('Timed out waiting for the real DSH host')
    await delay(300)
  }
}

// Stock bundle only: the overlay picks the model route and silences the title LLM, it does not touch the preset.
test('stock whale preset raises grants from chat; approved, rejected and lapsed cards survive reload and restart', {
  skip: !process.env.DEEPSEEK_API_KEY && 'DEEPSEEK_API_KEY is absent', timeout: 600_000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'confirmation-real-dsh-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const home = join(dir, 'content')
  const workspace = join(home, 'workspace')
  await mkdir(workspace, { recursive: true })
  const env = { ...process.env, DSH_HOME: join(dir, 'dsh'), WHALE_HOME: home, WHALE_DATA: join(dir, 'data'), WHALE_LOG: join(dir, 'pet.log') }
  const overlay = join(dir, 'model.patch.yml')
  await writeFile(overlay, JSON.stringify([
    { id: 'agent-default-model', config: { provider: 'deepseek-official', model: 'deepseek-chat' } },
    { id: 'session-title-llm', disabled: true },
  ]))
  await once(spawn('dsh', ['--profile', 'web', '--dump-config'], { cwd: root, env, stdio: 'ignore' }), 'exit')
  const modules = join(env.DSH_HOME, 'profiles/web/node_modules')
  await mkdir(modules, { recursive: true })
  await symlink(join(root, 'host'), join(modules, 'whale-girl-bot'))

  let child
  const stop = async () => {
    if (!child || child.exitCode !== null) return
    const exited = once(child, 'exit')
    child.kill('SIGTERM')
    await Promise.race([exited, delay(15_000).then(() => child.kill('SIGKILL'))])
  }
  t.after(stop)
  const start = async () => {
    await rm(join(home, 'ui.json'), { force: true })
    let output = ''
    child = spawn('dsh', ['--profile', 'web', '--patch', join(root, 'host/cordis.patch.yml'), '--patch', overlay, '--no-open', '--port', '0'],
      { cwd: workspace, env, stdio: ['ignore', 'pipe', 'pipe'] })
    child.stdout.on('data', (chunk) => { output += chunk })
    child.stderr.on('data', (chunk) => { output += chunk })
    const running = child
    const startup = await until(() => {
      if (running.exitCode !== null) throw new Error(`DSH exited before startup: ${output.slice(-2000)}`)
      return output.match(/dsh web: (https?:\/\/\S+)/)?.[1]
    })
    const { secret } = JSON.parse(await until(() => readFile(join(home, 'ui.json'), 'utf8').catch(() => null)))
    const origin = new URL(startup).origin
    const cookie = (await fetch(startup, { redirect: 'manual' })).headers.getSetCookie().map((line) => line.split(';', 1)[0]).join('; ')
    const remote = new RemoteTarget({ origin, cookie, timeoutMs: 20_000 })
    assert.equal((await remote.probe()).connected, true)
    const confirmations = async (input) => {
      const response = await fetch(new URL('/whale/work/confirmations', origin), {
        method: input ? 'POST' : 'GET', headers: { cookie, 'x-whale-secret': secret, 'content-type': 'application/json' },
        ...(input && { body: JSON.stringify(input) }),
      })
      return { status: response.status, ...await response.json() }
    }
    return { remote, confirmations }
  }

  let host = await start()
  const session = await host.remote.create({ cwd: workspace, sessionId: 'grant-chat', agentPreset: 'whale' })
  const reg = new ExtensionRegistry(home)
  const propose = async (id) => {
    await host.remote.send(session.sessionId, `帮我接入一个新的能力：调用一次 capability_register，参数 id="${id}"、kind="connector"、name="${id} 文档检索"、`
      + 'transport="mcp"、entrypoint="npx docs-mcp"、permissions=["docs:read"]、riskLevel="grants-capability"、scope={"type":"global"}。'
      + '调用后不要再调用别的工具，告诉我在等我确认。')
    return until(async () => (await host.confirmations()).cards.find(({ tool, detail }) => tool === 'capability_register' && JSON.parse(detail).id === id))
  }
  const settled = (cardId, status) => until(async () => (await host.remote.fetchHistory(session.sessionId)).events.find((event) =>
    event.type === 'user/message' && event.data?.source?.kind === 'whale-confirmation'
    && JSON.stringify(event.data).includes(cardId) && JSON.stringify(event.data).includes(status)))
  const final = async () => (await host.confirmations()).history.map(({ card, status }) => [card.cardId, status])

  const first = await propose('docs-approve')
  assert.equal(first.summary.key, 'confirmation.capability.grant')
  assert.equal((await reg.get('docs-approve')).status, 'proposed')
  const header = (await host.remote.fetchHistory(session.sessionId)).events.find((event) => event.type === 'request/header').data.header
  const mounted = header.tools.map(({ name }) => name)
  assert.equal(mounted.length, 24)
  for (const name of tools) assert.ok(mounted.includes(name), name)
  assert.equal((await host.confirmations({ cardId: first.cardId, approve: true })).status, 200)
  await settled(first.cardId, 'executed')
  assert.equal((await reg.get('docs-approve')).status, 'active')
  assert.equal((await host.confirmations({ cardId: first.cardId, approve: false })).status, 409)

  const second = await propose('docs-reject')
  assert.equal((await host.confirmations({ cardId: second.cardId, approve: false })).status, 200)
  await settled(second.cardId, 'rejected')
  assert.equal((await reg.get('docs-reject')).status, 'rejected')

  // What a page reload reads: nothing pending, both cards with the state they ended in.
  const reloaded = await host.confirmations()
  assert.deepEqual(reloaded.cards, [])
  assert.deepEqual(await final(), [[first.cardId, 'approved'], [second.cardId, 'rejected']])
  assert.equal(JSON.parse(reloaded.history[0].card.detail).id, 'docs-approve')

  // A card still open when the host goes down cannot be answered afterwards; it comes back as lapsed.
  const third = await propose('docs-lapse')
  await stop()
  host = await start()
  assert.deepEqual((await host.confirmations()).cards, [])
  assert.deepEqual(await final(), [[first.cardId, 'approved'], [second.cardId, 'rejected'], [third.cardId, 'gone']])
  assert.equal((await host.confirmations({ cardId: third.cardId, approve: true })).status, 409)
  assert.notEqual((await reg.get('docs-lapse')).status, 'active')
})
