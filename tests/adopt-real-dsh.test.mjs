// A session opened on a stock DSH host, by someone other than her, is adopted and managed through the
// ordinary work tools. The host runs no whale plugin: to it she is just another client of the session.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { TaskStore } from '../host/plugins/task/index.mjs'
import { WorkStore, WorkerRegistry, pollWork } from '../host/plugins/worker/index.mjs'
import { registerMainTools } from '../host/plugins/worker/tools.mjs'
import { createDshWorkerDriver } from '../host/plugins/worker-dsh/index.mjs'
import { pairUrl, remoteForTarget } from '../host/plugins/worker-dsh/remote.mjs'

const exec = promisify(execFile)

async function until(read, describe, timeout = 100_000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const result = await read()
    if (result) return result
    await delay(300)
  }
  throw new Error(`Timed out waiting for ${describe}`)
}

test('real DSH: a session the user opened is listed, adopted, steered, watched and stopped', {
  skip: !process.env.DEEPSEEK_API_KEY && 'requires real DSH credentials', timeout: 400_000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'whale-real-adopt-'))
  const dshHome = join(dir, 'dsh')
  const workspace = join(dir, 'project')
  const env = { ...process.env, DSH_HOME: dshHome }
  let child
  let diagnostics = ''
  t.after(async () => {
    if (child?.exitCode === null && !child.signalCode) {
      const exited = once(child, 'exit')
      child.kill('SIGTERM')
      await Promise.race([exited, delay(5_000, undefined, { ref: false })])
      if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL')
    }
    await rm(dir, { recursive: true, force: true })
  })
  await mkdir(workspace, { recursive: true })
  await exec('dsh', ['--profile', 'web', '--dump-config'], { cwd: workspace, env, maxBuffer: 4_000_000 })
  const overlay = join(dir, 'model.patch.yml')
  await writeFile(overlay, JSON.stringify([
    { id: 'agent-default-model', config: { provider: 'deepseek-official', model: 'deepseek-chat' } },
    { id: 'session-title-llm', disabled: true },
  ]))
  child = spawn('dsh', ['--profile', 'web', '--patch', overlay, '--no-open', '--port', '0'],
    { cwd: workspace, env, stdio: ['ignore', 'pipe', 'pipe'] })
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (line) => { diagnostics = (diagnostics + line).slice(-12_000) })
  const startup = await until(() => {
    if (child.exitCode !== null) throw new Error(`DSH exited during startup: ${diagnostics}`)
    return diagnostics.match(/dsh web: (https?:\/\/\S+)/)?.[1]
  }, 'isolated DSH Web host', 30_000)
  const { target } = await pairUrl(startup, { home: dshHome })
  const remote = remoteForTarget(target)
  const finals = async (sessionId) => (await remote.readTurns(sessionId)).turns.filter(({ final }) => final)
  // Distinct prompts a client sent. The host records its own injected context as user/message events too,
  // and a queued prompt shows up both when spliced from the inbox and as the message itself.
  const typed = async (sessionId) => new Set((await remote.fetchHistory(sessionId)).events
    .flatMap((event) => event.type === 'user/message' ? [event.data] : event.type === 'agent/inbox/spliced' ? event.data?.inserted ?? [] : [])
    .filter((message) => ['user', 'retry'].includes(message?.source?.kind)).map((message) => message.source.rpcId)).size

  // The user's own session: created and prompted directly on the host, with no Task and no work item.
  const { sessionId } = await remote.create({ cwd: workspace })
  assert.ok(!sessionId.startsWith('whale-work-'))
  await remote.send(sessionId, 'Reply with exactly this text and nothing else: PINEAPPLE-1')
  await until(async () => (await finals(sessionId)).length === 1, 'the user turn')

  const home = join(dir, 'content')
  const tools = new Map()
  const tasks = new TaskStore(home)
  const store = new WorkStore(home)
  const registry = new WorkerRegistry(store)
  registry.setTasks(tasks)
  registry.registerDriver(createDshWorkerDriver({ home: dshHome }))
  t.after(() => registry.dispose())
  t.after(registerMainTools({ tasks, tools: { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name) } } },
    registry, { send: async () => ({ sent: true }) }))
  const execution = { agent: { session: { header: { id: 'whale-room', agentPreset: 'whale-day' }, snapshotEvents: () => [] } } }
  const call = (name, args) => tools.get(name).execute(args, execution)

  assert.equal(await typed(sessionId), 1)
  const listed = await call('work_list', { sessions: true })
  assert.equal(listed.ok, true, JSON.stringify(listed))
  assert.equal(listed.sessions.length, 1)
  assert.equal(listed.sessions[0].managed, false)
  assert.equal(listed.sessions[0].running, false)
  assert.ok(!JSON.stringify(listed).includes(sessionId))

  const adopted = await call('work_adopt', { session: listed.sessions[0].id, goal: 'Follow the pineapple session' })
  assert.equal(adopted.ok, true, JSON.stringify(adopted))
  assert.match(adopted.last.text, /PINEAPPLE-1/)
  // Adoption itself sent nothing into the session, and its history is not a new result.
  assert.equal(await typed(sessionId), 1)
  assert.deepEqual(await pollWork(store, registry), [])
  assert.deepEqual((await call('work_read', { work: adopted.taskId })).turns, [])
  // The live stream is attached from the adoption point: the earlier turn is not replayed as activity.
  await delay(1_500)
  const baseline = (await store.list())[0]
  assert.match(baseline.lastOutput, /PINEAPPLE-1/)
  assert.deepEqual(baseline.activity.entries, [])

  const sent = await call('work_send', { work: adopted.taskId, mode: 'followup',
    text: 'Reply with exactly this text and nothing else: PINEAPPLE-2' })
  assert.equal(sent.accepted, true, JSON.stringify(sent))
  await until(async () => (await pollWork(store, registry)).length === 1, 'her follow-up result')
  const read = await call('work_read', { work: adopted.taskId })
  assert.equal(read.turns.length, 1)
  assert.match(read.turns[0].text, /PINEAPPLE-2/)
  const live = await until(async () => {
    const { entries } = (await store.list())[0].activity
    return entries.some(({ kind, text }) => kind === 'assistant' && /PINEAPPLE-2/.test(text)) && entries
  }, 'streamed activity of her follow-up', 20_000)
  assert.ok(!live.some(({ text }) => /PINEAPPLE-1/.test(text)))
  assert.equal((await finals(sessionId)).length, 2)
  assert.equal(await typed(sessionId), 2)

  // The user keeps using the session on their own; she sees that turn too.
  await remote.send(sessionId, 'Reply with exactly this text and nothing else: PINEAPPLE-3')
  const [noticed] = await until(async () => {
    const pending = await pollWork(store, registry)
    return pending.length === 1 && pending
  }, 'the turn the user started')
  assert.match(noticed.pending.at(-1).text, /PINEAPPLE-3/)

  // Stop a running turn in the adopted session.
  await remote.send(sessionId, 'Write the integers from 1 to 3000, one per line, with no other text.')
  await until(async () => (await remote.list()).find((item) => item.sessionId === sessionId)?.running, 'a running turn', 30_000)
  const [work] = await store.list()
  assert.equal((await registry.stop({ work: work.id })).stopped, true)
  await until(async () => (await remote.list()).find((item) => item.sessionId === sessionId)?.running === false, 'the stop', 30_000)
  // The long turn was cut by her stop, not finished: it is closed, aborted, and not a result.
  const { turns, open } = await remote.readTurns(sessionId)
  assert.equal(open, null)
  assert.deepEqual(turns.map(({ outcome, final }) => [outcome, final]),
    [['completed', true], ['completed', true], ['completed', true], ['aborted', false]])
  assert.equal((await store.list())[0].active, false)
})
