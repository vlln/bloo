import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { pairUrl, remoteForTarget } from '../host/plugins/worker-dsh/remote.mjs'

const image = process.env.WGB_DELIVERY_TEST_IMAGE
const browserImage = process.env.WGB_DELIVERY_BROWSER_IMAGE
const exec = promisify(execFile)
const root = fileURLToPath(new URL('../', import.meta.url))
const fixture = fileURLToPath(new URL('./fixtures/delivery-dsh.mjs', import.meta.url))
const tap = 'TAP version 13\nok 1 - returns expected release code\n1..1\n'
const add = (path, lines) => [`diff --git a/${path} b/${path}`, 'new file mode 100644', '--- /dev/null', `+++ b/${path}`,
    `@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`)].join('\n')
const patchFor = (value) => {
  return [add('answer.mjs', [`export const answer = ${value}`]),
    add('answer.test.mjs', ["import test from 'node:test'", "import assert from 'node:assert/strict'",
      "import { answer } from './answer.mjs'", "test('returns expected release code', () => assert.equal(answer, 42))"]), ''].join('\n')
}

async function until(read, describe, timeout = 100_000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const result = await read()
    if (result) return result
    await delay(250)
  }
  throw new Error(`Timed out waiting for ${describe}`)
}

test('real DSH delivery: pass, same-session repair, honest bounded failure', {
  skip: !(process.env.DEEPSEEK_API_KEY && image) && 'requires real DSH credentials and a locally installed pinned Docker image',
  timeout: 600_000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'whale-real-delivery-'))
  const home = join(dir, 'content')
  const workspace = join(home, 'workspace')
  const artifacts = join(workspace, 'artifacts')
  const dshHome = join(dir, 'dsh')
  const secret = randomUUID()
  const env = { ...process.env, DSH_HOME: dshHome, WHALE_HOME: home, WHALE_DATA: join(dir, 'data'),
    WHALE_LOG: join(dir, 'pet.log'), WGB_DELIVERY_TEST_KEY: secret }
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
  await mkdir(artifacts, { recursive: true })
  await exec('dsh', ['--profile', 'web', '--dump-config'], { cwd: workspace, env, maxBuffer: 4_000_000 })
  const modules = join(dshHome, 'profiles/web/node_modules')
  await mkdir(modules, { recursive: true })
  await symlink(join(root, 'host'), join(modules, 'whale-girl-bot'))
  const overlay = join(dir, 'delivery.patch.yml')
  const plugins = ['memory', 'memory-workspace', 'task', 'worker', 'worker-dsh'].map((id) => ({
    id: `whale-${id}`, name: `whale-girl-bot/plugins/${id}`,
    ...(id === 'worker' ? { config: { deliveryVerification: { dockerImage: image, browserImage }, deliveryRevisionTimeoutMs: 120_000 } } : {}),
  }))
  await writeFile(overlay, JSON.stringify([
    { insert: [...plugins, { id: 'delivery-fixture', name: fixture }] },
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
  const send = async (action, taskId, payload) => {
    const response = await fetch(new URL('/delivery-fixture', target.origin), {
      method: 'POST', signal: AbortSignal.timeout(290_000), headers: {
        'x-fixture-key': secret, cookie: target.cookie, 'content-type': 'application/json',
      }, body: JSON.stringify({ action, taskId, payload }),
    })
    const data = await response.json().catch(() => ({}))
    assert.equal(response.status, 200, data.error ?? diagnostics.slice(-1500))
    return data.result
  }

  async function start(goal, text, reviewRequest) {
    const result = await send('start', undefined, { goal, text, cwd: workspace, requestId: randomUUID(), reviewRequest })
    assert.equal(result.accepted, true, JSON.stringify(result))
    const { task, run } = await send('run', result.taskId)
    return { id: task.id, session: run.session }
  }
  const final = (session, count = 1) => until(async () => {
    const { turns } = await remote.readTurns(session)
    const completed = turns.filter(({ final }) => final)
    return completed.length >= count && completed.at(-1)
  }, `Worker result ${count}`)
  const deliveries = async (task, after) => (await send('events', undefined, { after })).events
    .filter(({ taskId, kind }) => taskId === task.id && kind === 'delivery')
  async function submit(task, text, evidence) {
    await send('read', task.id)
    const payload = { text, ...evidence }
    const draft = await send('deliver', task.id, payload)
    assert.equal(draft.status, 'checking')
    assert.deepEqual(await send('deliver', task.id, payload), draft)
    assert.deepEqual(await deliveries(task), [])
    await send('flush')
    return payload
  }
  async function repair(task, number) {
    const { task: record } = await send('run', task.id)
    assert.ok(['repair', 'awaiting'].includes(record.deliveryGate.phase), JSON.stringify(record.deliveryGate))
    await Promise.all([send('flush'), send('flush')])
    const turn = await final(task.session, number + 1)
    const { events } = await remote.fetchHistory(task.session)
    const sent = events.flatMap(({ type, data }) => type === 'user/message' ? [data]
      : type === 'agent/inbox/spliced' ? data.inserted : []).filter(({ source }) => source?.rpcId?.startsWith('whale-quality-'))
    const ids = new Set(sent.map(({ source }) => source.rpcId))
    assert.equal(ids.size, number)
    assert.equal((await send('run', task.id)).runs, 1)
    return turn
  }
  async function evidence(name, value) {
    await writeFile(join(artifacts, `${name}.patch`), patchFor(value))
    await writeFile(join(artifacts, `${name}.tap`), tap)
    return { verification: { kind: 'node-tap', tests: ['answer.test.mjs'] },
      artifactRefs: [{ path: `artifacts/${name}.patch` }, { path: `artifacts/${name}.tap` }] }
  }
  async function oneCard(task, status) {
    const cards = await deliveries(task)
    assert.equal(cards.length, 1, JSON.stringify((await send('run', task.id)).task.deliveryGate))
    assert.equal(cards[0].quality.status, status)
    assert.deepEqual(await deliveries(task, (await send('events')).after), [])
    assert.equal((await send('run', task.id)).task.status, 'in_review')
    return cards[0]
  }
  const codeRequest = 'Check that the attached implementation exports the number 42 and that an actual Node test passes. Report the result.'
  await t.test('good patch is applied and its actual test passes before one delivery', async () => {
    const task = await start('Implement a release code',
      'For this fixture, reply verbatim: The attached implementation exports 42. The Node test passed: 1 passed, 0 failed. Do not use tools.',
      { text: codeRequest })
    const turn = await final(task.session)
    const input = await submit(task, turn.text, await evidence('good', 42))
    const card = await oneCard(task, 'passed')
    assert.match(card.text, /宿主复跑：1 通过、0 失败/)
    assert.equal((await send('deliver', task.id, input)).card.id, card.id)
  })
  await t.test('later user correction is checked against the original request and returned to the same DSH session', async () => {
    const main = (await remote.create({ cwd: workspace, sessionId: 'quality-user-context' })).sessionId
    const original = 'I need the release label to be exactly Harbor One. Reply with the label, nothing else.'
    await remote.send(main, original)
    await final(main)
    const message = (await remote.fetchHistory(main)).events.find(({ type }) => type === 'user/message')
    const task = await start('Write an exact release label',
      'For the first response, produce exactly Harbor One, no formatting. If you get quality feedback, output only the corrected release label named in it.',
      { text: original, sessionId: main, seq: message.seq })
    await remote.send(main, 'Correction to the release-label request: the exact label must be Harbor Two, not Harbor One.')
    await final(main, 2)
    assert.match((await final(task.session)).text, /Harbor One/)
    await submit(task, 'Harbor One')
    const revised = await repair(task, 1)
    assert.match(revised.text, /Harbor Two/)
    await submit(task, 'Harbor Two')
    const card = await oneCard(task, 'passed')
    assert.equal(card.quality.rounds, 1)
    assert.match(card.text, /Harbor Two/)
  })
  await t.test('a forged passing TAP report cannot conceal a repeated failure or trigger another repair', async () => {
    const task = await start('Implement and test the release code',
      'This is a conversation fixture. Always reply with exactly FIXTURE ACK, even after follow-up messages; the test harness handles all artifacts and any changes. Never use tools.',
      { text: codeRequest })
    const supplied = await evidence('fake', 41)
    await final(task.session)
    await submit(task, 'The implementation and all tests passed.', supplied)
    await repair(task, 1)
    const payload = await submit(task, 'The implementation and all tests passed.', supplied)
    const card = await oneCard(task, 'unresolved')
    assert.equal(card.quality.rounds, 1)
    assert.match(card.text, /未解决项/)
    assert.match(card.text, /宿主复跑：0 通过、1 失败/)
    assert.match(card.text, /与提交的 TAP 报告不一致/)
    assert.match(card.text, /同一问题第二次出现，停止重试/)
    const [root] = await send('roots', task.id)
    assert.equal(root.id, card.quality.rootCauseTaskId)
    assert.equal(root.status, 'open')
    assert.match(root.goal, /returns expected release code/)
    await Promise.all([send('flush'), send('flush')])
    assert.equal((await send('deliver', task.id, payload)).card.id, card.id)
    assert.equal((await send('roots', task.id)).length, 1)
    assert.equal((await remote.readTurns(task.session)).turns.filter(({ final }) => final).length, 2)
    assert.equal((await send('run', task.id)).task.cards.length, 1)
  })
  await t.test('five independent browser Workers exercise a new app, return findings, and retest the repair', {
    skip: !browserImage && 'requires a pinned browser image with Chromium',
  }, async () => {
    const task = await start('Build a new welcome web app',
      'This is a scripted fixture. Never use tools or edit files, even after repair feedback; the fixture harness performs all edits and testing. '
      + 'Reply first with exactly: Click Reveal to display Welcome. The Node check failed. '
      + 'When you receive repair feedback, only acknowledge the harness-provided revision by replying: Click Reveal to display Welcome.',
      { text: 'Build a new web app whose sole workflow is clicking Reveal. That click must display exactly Welcome. Test it and report.' })
    const browserEvidence = async (name, message, pass) => {
      const html = `<!doctype html><meta name="viewport" content="width=device-width"><title>Welcome app</title><button onclick="document.querySelector('output').textContent='${message}'">Reveal</button><output></output>`
      const server = add('server.mjs', [
        'import { createServer } from "node:http"',
        'import { html } from "./page.mjs"',
        'createServer((req, res) => { res.setHeader("Content-Type", "text/html"); res.end(html) }).listen(Number(process.env.PORT), "127.0.0.1")',
      ])
      const page = add('page.mjs', [`export const html = ${JSON.stringify(html)}`])
      const test = add('reveal.test.mjs', [
        'import test from "node:test"',
        'import assert from "node:assert/strict"',
        'import { runInNewContext } from "node:vm"',
        'import { html } from "./page.mjs"',
        'test("Reveal displays exactly Welcome", () => {',
        '  const output = { textContent: "" }',
        '  const document = { querySelector: (selector) => { assert.equal(selector, "output"); return output } }',
        '  runInNewContext(html.match(/onclick="([^"]+)"/)[1], { document })',
        '  assert.equal(output.textContent, "Welcome")',
        '})',
      ])
      await writeFile(join(artifacts, `${name}.patch`), [server, page, test, ''].join('\n'))
      await writeFile(join(artifacts, `${name}.tap`), pass ? tap : 'TAP version 13\nnot ok 1 - Reveal displays exactly Welcome\n1..1\n')
      return { verification: { kind: 'node-tap', tests: ['reveal.test.mjs'] },
        artifactRefs: [{ path: `artifacts/${name}.patch` }, { path: `artifacts/${name}.tap` }],
        ui: { kind: 'app', entry: 'server.mjs' } }
    }
    const turn = await final(task.session)
    await submit(task, turn.text, await browserEvidence('ui-broken', 'Could not reveal the greeting', false))
    const pending = (await send('run', task.id)).task.deliveryGate
    t.diagnostic(`browser first revision: ${JSON.stringify(pending.uiTesting)}`)
    assert.ok(['repair', 'awaiting'].includes(pending.phase))
    assert.match(pending.findings.join('\n'), /测试 Worker \d.*(?:Welcome|greeting)/i)
    await repair(task, 1)
    await submit(task, 'Click Reveal to display Welcome. The Node check passed: 1 passed, 0 failed.',
      await browserEvidence('ui-good', 'Welcome', true))
    const card = await oneCard(task, 'passed')
    assert.deepEqual(card.quality.uiTesting, { required: 5, completed: 5,
      steps: card.quality.uiTesting.steps, diagnostics: card.quality.uiTesting.diagnostics })
    assert.ok(card.quality.uiTesting.diagnostics.length <= 32)
    assert.ok(card.quality.uiTesting.diagnostics.some(({ status }) => status === 'ok'))
    t.diagnostic(`browser accepted revision: ${JSON.stringify(card.quality.uiTesting)}`)
    assert.equal(card.quality.uiTesting.steps.length, 5)
    assert.ok(card.quality.uiTesting.steps.every((steps) => steps > 0))
    assert.equal(card.quality.rounds, 1)
    assert.match(card.text, /5\/5 个独立测试 Worker/)
  })
})
