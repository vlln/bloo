import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { RemoteTarget } from '../host/plugins/worker-dsh/remote.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))

async function until(read, timeout = 180_000) {
  const end = Date.now() + timeout
  for (;;) {
    const value = await read()
    if (value) return value
    if (Date.now() > end) throw new Error('Timed out waiting for the real DSH host')
    await delay(400)
  }
}

// Stock bundle, real model: she registers the triggers from chat, the host arms them only after the
// confirmation card is approved, and each run wakes her room where she does the work with `note`.
test('triggers registered from chat fire on the timer and on events, and the wake reaches the notes store', {
  skip: !process.env.DEEPSEEK_API_KEY && 'DEEPSEEK_API_KEY is absent', timeout: 600_000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'triggers-real-dsh-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const home = join(dir, 'content')
  const workspace = join(home, 'workspace')
  const note = join(home, 'notes/Projects/blog.md')
  await mkdir(workspace, { recursive: true })
  await mkdir(join(home, 'notes/Projects'), { recursive: true })
  await writeFile(note, '# 博客\n\n## 记录\n')
  const env = { ...process.env, DSH_HOME: join(dir, 'dsh'), WHALE_HOME: home, WHALE_DATA: join(dir, 'data'), WHALE_LOG: join(dir, 'pet.log') }
  delete env.WHALE_NOTES_DIR
  const overlay = join(dir, 'model.patch.yml')
  await writeFile(overlay, JSON.stringify([
    { id: 'agent-default-model', config: { provider: 'deepseek-official', model: 'deepseek-chat' } },
    { id: 'session-title-llm', disabled: true },
  ]))
  await once(spawn('dsh', ['--profile', 'web', '--dump-config'], { cwd: root, env, stdio: 'ignore' }), 'exit')
  const modules = join(env.DSH_HOME, 'profiles/web/node_modules')
  await mkdir(modules, { recursive: true })
  await symlink(join(root, 'host'), join(modules, 'whale-girl-bot'))
  let output = ''
  const child = spawn('dsh', ['--profile', 'web', '--patch', join(root, 'host/cordis.patch.yml'), '--patch', overlay, '--no-open', '--port', '0'],
    { cwd: workspace, env, stdio: ['ignore', 'pipe', 'pipe'] })
  t.after(async () => {
    if (child.exitCode !== null) return
    const exited = once(child, 'exit')
    child.kill('SIGTERM')
    await Promise.race([exited, delay(15_000).then(() => child.kill('SIGKILL'))])
  })
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })
  const startup = await until(() => {
    if (child.exitCode !== null) throw new Error(`DSH exited before startup: ${output.slice(-2000)}`)
    return output.match(/dsh web: (https?:\/\/\S+)/)?.[1]
  })
  const { secret } = JSON.parse(await until(() => readFile(join(home, 'ui.json'), 'utf8').catch(() => null)))
  const origin = new URL(startup).origin
  const cookie = (await fetch(startup, { redirect: 'manual' })).headers.getSetCookie().map((line) => line.split(';', 1)[0]).join('; ')
  const remote = new RemoteTarget({ origin, cookie, timeoutMs: 20_000 })
  assert.equal((await remote.probe()).connected, true)
  const host = async (path, input) => {
    const response = await fetch(new URL(`/whale/work/${path}`, origin), {
      method: input ? 'POST' : 'GET', headers: { cookie, 'x-whale-secret': secret, 'content-type': 'application/json' },
      ...(input && { body: JSON.stringify(input) }),
    })
    return { status: response.status, ...await response.json() }
  }
  const text = () => readFile(note, 'utf8')

  // Nothing she registered yet: only the built-in usages the host installs, each waiting for its own hour.
  assert.deepEqual((await until(async () => { const { triggers } = await host('triggers'); return triggers.length === 2 && triggers })).map(({ id, state }) => [id, state]).sort(),
    [['automation-discovery', 'enabled'], ['nightly-cleanup', 'enabled']])
  const session = await remote.create({ cwd: workspace, sessionId: 'trigger-chat', agentPreset: 'whale' })
  const register = async (id, args) => {
    await remote.send(session.sessionId, `帮我登记一个触发器：调用一次 trigger_register，参数 ${JSON.stringify({ id, ...args })}。调用后不要再调别的工具，告诉我在等我确认。`)
    const card = await until(async () => (await host('confirmations')).cards.find(({ tool, detail }) => tool === 'capability_register' && JSON.parse(detail).id === id))
    // Proposed is not armed: nothing may fire before the card is approved.
    assert.equal((await host('triggers')).triggers.some((trigger) => trigger.id === id), false)
    assert.equal((await host('confirmations', { cardId: card.cardId, approve: true })).status, 200)
    // Approval alone arms it: the scheduler re-reads the ledger and reports the state it holds.
    return until(async () => (await host('triggers')).triggers.find((trigger) => trigger.id === id && (trigger.nextRunAt || !args.schedule)))
  }

  const marker = `nightly-e2e-${Date.now()}`
  const timed = await register('heartbeat', { schedule: '@every 10s', maxPerDay: 1,
    prompt: '用 note append 往 Projects/blog.md 追加一行「- 定时来过」，别的都不做，做完回（无事）' })
  assert.equal(timed.state, 'enabled')
  assert.ok(Date.parse(timed.nextRunAt) > Date.now() - 1000)
  await until(async () => (await text()).includes('定时来过'))

  await register('ci-watch', { eventType: 'ci.*', prompt: '用 note append 往 Projects/blog.md 追加一行，原样写上事件内容里的 job 名，别的都不做，做完回（无事）' })
  const emitted = await host('triggers', { action: 'emit', eventType: 'ci.failed', payload: { job: marker } })
  assert.deepEqual(emitted.runs.map(({ id, fired }) => [id, fired]), [['ci-watch', true]])
  assert.deepEqual((await host('triggers', { action: 'emit', eventType: 'deploy.done', payload: { job: 'other' } })).runs, [])
  await until(async () => (await text()).includes(marker))

  // A usage she wrote herself gets the same delivery as a built-in one: of everything she says during a
  // run, he receives the reply that ends it. This one is told to talk before its tool call.
  const report = `报告记好了-${Date.now()}`
  await register('blog-report', { eventType: 'report.*',
    prompt: `分三步：第一步在调用任何工具之前先输出一句「我去记一下」；第二步用 note append 往 Projects/blog.md 追加一行「- 报告来过」；第三步只回一句「${report}」` })
  const reported = await host('triggers', { action: 'emit', eventType: 'report.ready', payload: {} })
  assert.deepEqual(reported.runs.map(({ id, fired }) => [id, fired]), [['blog-report', true]])
  await until(async () => (await text()).includes('报告来过'))
  const said = (event) => (event.data.message?.content ?? []).filter(({ type }) => type === 'text').map(({ text }) => text).join('').replace(/\s+/g, ' ').trim()
  const outbox = async () => (await readFile(join(home, 'outbox.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line))
  const runs3 = await until(async () => {
    const events = (await remote.fetchHistory('whale-room')).events
    const turns = []
    for (const [index, event] of events.entries()) {
      if (event.type !== 'user/message' || !/^trigger:[^:]+:\d+$/.test(event.data.source?.rpcId ?? '')) continue
      const end = events.findIndex((next, at) => at > index && next.type === 'turn/end')
      if (end < 0) return null
      turns.push({ id: event.data.source.rpcId.split(':')[1], replies: events.slice(index, end + 1).filter((next) => next.type === 'assistant/message').map(said).filter(Boolean) })
    }
    return turns.length === 3 && turns
  })
  assert.deepEqual(runs3.map(({ id }) => id), ['heartbeat', 'ci-watch', 'blog-report'])
  assert.ok(runs3[2].replies.at(-1).includes(report), JSON.stringify(runs3[2].replies))
  await until(async () => (await outbox()).some(({ text }) => text.includes(report)), 30_000)
  await delay(6000)
  // The two quiet runs reached him with nothing, the third with its last reply and no line said on the way.
  const quiet = (line) => /^[（(]无事[)）]$/.test(line)
  const spoken = runs3.flatMap(({ replies }) => replies)
  assert.deepEqual((await outbox()).map(({ text }) => text).filter((text) => spoken.includes(text)),
    runs3.map(({ replies }) => replies.at(-1)).filter((line) => !quiet(line)))
  const heldBack = runs3.flatMap(({ replies }) => replies.slice(0, -1))
  console.log(`real DSH: self-written run said ${JSON.stringify(runs3[2].replies)}; held back from him ${JSON.stringify(heldBack)}`)

  // The daily cap holds: the 10 second timer ran once, and later slots are skipped, not fired.
  const states = await until(async () => {
    const { triggers } = await host('triggers')
    return triggers.find(({ id }) => id === 'heartbeat')?.lastRun?.skipped === 'daily-limit' && triggers
  })
  assert.equal((await text()).match(/定时来过/g).length, 1)
  assert.equal(states.find(({ id }) => id === 'ci-watch').lastRun.fired, true)
  assert.equal((await host('triggers', { action: 'pause', id: 'heartbeat' })).trigger.state, 'paused')
  const runs = (await readFile(join(home, 'triggers/runs.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
  assert.deepEqual(runs.filter(({ fired }) => fired).map(({ id, kind }) => [id, kind]), [['heartbeat', 'time'], ['ci-watch', 'event'], ['blog-report', 'event']])
  // Wakes land in her own room as host checks, never as his words in the chat he was using.
  const room = (await remote.fetchHistory('whale-room')).events.filter((event) => event.type === 'user/message')
    .map((event) => (event.data.content ?? []).map((block) => block.text ?? '').join(''))
  assert.equal(room.filter((line) => line.startsWith('\u200b\u200b[wg] 以下是你登记的触发器到点了')).length, 3)
  const history = JSON.parse(await readFile(join(home, 'notes-history/journal.jsonl'), 'utf8').then((raw) => `[${raw.trim().split('\n').join(',')}]`))
  assert.ok(history.length >= 3 && history.every(({ op, path }) => op === 'append' && path === 'Projects/blog.md'))
  console.log(`real DSH: timer + event triggers fired after approval; note versions ${history.length}`)
})
