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
import { parseSchedule } from '../host/protocol/triggers.mjs'
import { isSilentOutput } from '../host/life.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const DAY = 86_400_000
const ID = 'automation-discovery'
const options = { skip: !process.env.DEEPSEEK_API_KEY && 'DEEPSEEK_API_KEY is absent', timeout: 900_000 }
const dayKey = (back) => {
  const date = new Date(Date.now() - back * DAY)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

async function until(read, timeout = 180_000) {
  const end = Date.now() + timeout
  for (;;) {
    const value = await read()
    if (value) return value
    if (Date.now() > end) throw new Error('Timed out waiting for the real DSH host')
    await delay(500)
  }
}

// Her daily journal as the host really writes it: only her own replies ("她说："), silent runs and notes.
// Four mornings out of the last six she answered the same request; everything else happened once.
const hn = (n) => `今天 Hacker News 上 AI 相关的前五条：1. 一个开源的本地推理框架（${300 + n} 分）；2. 关于代码评审 Agent 的长文；3. 新的语音模型评测；4. 向量数据库的性能对比；5. 一篇讲提示词缓存的博客。`
const WEEK = {
  6: [`- 09:03 她说：${hn(1)}`, '- 15:20 她说：周报草稿改好了，第二段按你说的删掉了。'],
  5: [`- 09:05 她说：${hn(2)}`],
  4: ['- 22:10 她说：明天上海多云，18 到 24 度，不用带伞。', '- 22:40 （无事）'],
  3: [`- 09:01 她说：${hn(3)}`, '- 03:30 （无事）'],
  1: [`- 09:04 她说：${hn(4)}`, '- 21:14 她说：好，报销单的事我记下了。'],
}

/** Stock bundle, real model, an isolated home with a seeded journal; the built-in runs on the real scheduler, moved to now. */
async function boot(t, journal) {
  const dir = await mkdtemp(join(tmpdir(), 'automation-discovery-real-dsh-'))
  t.after(() => process.env.WHALE_KEEP_TEST_HOME ? console.log(`kept ${dir}`) : rm(dir, { recursive: true, force: true }))
  const home = join(dir, 'content')
  const workspace = join(home, 'workspace')
  await mkdir(join(workspace, 'memory'), { recursive: true })
  for (const [back, lines] of Object.entries(journal)) await writeFile(join(workspace, 'memory', `${dayKey(Number(back))}.md`), `${lines.join('\n')}\n`)

  const env = { ...process.env, DSH_HOME: join(dir, 'dsh'), WHALE_HOME: home, WHALE_DATA: join(dir, 'data'), WHALE_LOG: join(dir, 'pet.log'),
    // Same usage, same scheduler; only the run time is moved so the test does not wait for Sunday evening.
    WHALE_USAGE_SCHEDULES: JSON.stringify({ [ID]: '@every 20s' }) }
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
  const usages = async () => (await host('usages')).usages ?? []
  const usage = async () => (await usages()).find(({ id }) => id === ID)
  const room = async () => (await remote.fetchHistory('whale-room', { maxMessages: 400 }).catch(() => ({ events: [] }))).events
  const parsed = (value) => { try { return typeof value === 'string' ? JSON.parse(value) : value ?? {} } catch { return {} } }
  const words = (event) => (event.data.message?.content ?? []).filter(({ type }) => type === 'text').map(({ text }) => text).join('').trim()
  /** One finished turn of the room, from the input `starts` picks to its end: her tool calls and what she said. */
  const turn = (starts, timeout = 420_000) => until(async () => {
    const events = await room()
    const start = events.findIndex((event) => event.type === 'user/message' && starts(event))
    const end = start < 0 ? -1 : events.findIndex((event, index) => index > start && event.type === 'turn/end')
    if (end < 0) return null
    const slice = events.slice(start, end + 1)
    return { calls: slice.filter((event) => event.type === 'tool/call').map((event) => ({ name: event.data.name, args: parsed(event.data.arguments) })),
      replies: slice.filter((event) => event.type === 'assistant/message').map(words).filter(Boolean) }
  }, timeout)
  const today = async () => readFile(join(workspace, 'memory', `${dayKey(0)}.md`), 'utf8').catch(() => '')

  // Installed by the host on start like the other built-in: no confirmation card, no permission, one run a day.
  const installed = await until(async () => { const record = await usage(); return record?.trigger?.nextRunAt && record })
  assert.deepEqual([installed.source, installed.status, installed.version, installed.target, installed.trigger.source, installed.trigger.state, installed.trigger.schedule],
    ['built-in', 'active', 1, 'main', 'built-in', 'enabled', '@every 20s'])
  assert.deepEqual([installed.budget, installed.permissions, installed.skill.load], [{ maxPerDay: 1 }, [], 'trigger'])
  assert.deepEqual((await host('confirmations')).cards, [])
  const fired = await until(async () => { const run = (await usage()).trigger.lastRun; return run?.fired && run })
  assert.equal(fired.kind, 'time')
  const wake = await turn((event) => event.data.source?.rpcId === fired.runId)
  const outbox = async () => (await readFile(join(home, 'outbox.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => flat(JSON.parse(line).text))
  const panel = async () => {
    const response = await fetch(new URL('/whale/talk/recent', origin), { headers: { cookie, 'x-whale-secret': secret } })
    assert.equal(response.status, 200)
    return (await response.json()).messages.filter(({ role }) => role === 'her').map(({ text }) => flat(text))
  }
  return { home, workspace, host, remote, usages, turn, today, outbox, panel, fired, wake }
}

// What a discovery run may do: look (her journal, what already exists, what she proposed before) and leave
// one journal line. Anything that sets something up, files work or asks him through a card is a change.
const LOOKS = { read: null, recall: null, extension_list: null, issue_list: null, work_list: null,
  skill: ['list', 'read'], note: ['list', 'read', 'history'] }
const changes = ({ calls }) => calls.filter(({ name, args }) => name !== 'note_today' && !(name in LOOKS && (LOOKS[name]?.includes(args.action) ?? true)))
  .map(({ name, args }) => `${name}${JSON.stringify(args)}`)
const names = ({ calls }) => calls.map(({ name }) => name)
const flat = (text) => String(text ?? '').replace(/\s+/g, ' ').trim()

// Of everything she said during the run, only the reply that ends it reaches him: the outbox every
// channel reads, the desktop panel and her journal carry that reply (nothing when it is 「（无事）」) and
// never a line said on the way. Returns those held-back lines; the model says one in about a run in three.
async function heldBack({ wake, outbox, panel, today }) {
  const said = wake.replies.map(flat)
  const expected = isSilentOutput(said.at(-1)) ? [] : [said.at(-1)]
  // The host flushes at the end of the turn and again every five seconds.
  if (expected.length) await until(async () => (await outbox()).includes(expected[0]), 30_000)
  else await delay(7000)
  assert.deepEqual((await outbox()).filter((text) => said.includes(text)), expected)
  assert.deepEqual((await panel()).filter((text) => said.includes(text)), expected)
  const journal = await today()
  for (const line of said.slice(0, -1)) assert.equal(journal.includes(line), false, `journal has ${line}`)
  return said.slice(0, -1)
}
const describe = ({ calls, replies }) => `calls ${calls.map(({ name, args }) => `${name}${JSON.stringify(args)}`).join(' ')} | said ${JSON.stringify(replies)}`

// Acceptance check of the built-in usage `automation-discovery`: nothing but the shipped usage text and
// its trigger. She finds the request he kept repeating in her own journal, proposes one schedule for it
// and changes nothing; once he says yes in the room, the ordinary skill + trigger path sets it up.
test('automation discovery proposes the one request he kept repeating, and sets it up only after he agrees', options, async (t) => {
  const run = await boot(t, WEEK)
  const { host, remote, usages, turn, today, fired, wake } = run
  console.log(`real DSH: discovery fired as ${fired.runId}; ${describe(wake)}`)
  console.log(`real DSH: held back from him ${JSON.stringify(await heldBack(run))}`)

  assert.deepEqual(changes(wake), [])
  assert.ok(names(wake).includes('read'), 'she read her journal')
  assert.ok(names(wake).includes('recall'), 'she checked earlier proposals')
  // One proposal, in plain words with a concrete time and a question.
  const said = wake.replies.at(-1)
  assert.match(said, /Hacker\s*News|HN/i)
  assert.match(said, /九点|9\s*点|9:00|09:00/)
  assert.match(said, /[?？]|要不要/)
  assert.doesNotMatch(said, /天气|周报|报销/)
  // The journal line the next review dedupes on.
  assert.equal(names(wake).filter((name) => name === 'note_today').length, 1)
  assert.match(await today(), /自动化提议：.*(Hacker\s*News|HN)/i)
  // Nothing was set up on her own: no usage of hers, no trigger, no card.
  assert.deepEqual((await usages()).map(({ id, source }) => [id, source]).sort(), [[ID, 'built-in'], ['nightly-cleanup', 'built-in']])
  assert.deepEqual((await host('triggers')).triggers.map(({ id }) => id).sort(), [ID, 'nightly-cleanup'])
  assert.deepEqual((await host('confirmations')).cards, [])

  // He agrees in the room. From here it is the path any usage she writes takes: skill write, trigger_register, his card.
  const requestId = `discovery-yes-${Date.now()}`
  await remote.send('whale-room', '好，就按你说的办，每天早上九点。', { requestId })
  const card = await until(async () => (await host('confirmations')).cards.find(({ tool, detail }) => tool === 'capability_register' && JSON.parse(detail).kind === 'trigger'), 420_000)
  const proposed = JSON.parse(card.detail)
  const schedule = parseSchedule(proposed.schedule)
  assert.equal(schedule.kind, 'cron')
  assert.deepEqual([[...schedule.hour], [...schedule.minute]], [[9], [0]])
  assert.equal((await host('confirmations', { cardId: card.cardId, approve: true })).status, 200)
  const mine = await until(async () => (await usages()).find(({ source, trigger }) => source === 'self' && trigger?.id === proposed.id && trigger.nextRunAt))
  assert.deepEqual([mine.trigger.status, mine.trigger.state, mine.trigger.source], ['active', 'enabled', 'self'])
  assert.ok(['trial', 'active'].includes(mine.status))
  const agreed = await turn((event) => event.data.source?.rpcId === requestId)
  assert.ok(names(agreed).includes('skill') && names(agreed).includes('trigger_register'), `tool calls: ${names(agreed).join(',')}`)
  console.log(`real DSH: after his yes ${describe(agreed)}`)
  console.log(`real DSH: usage ${mine.id} v${mine.version} ${mine.status}, trigger ${mine.trigger.id} ${proposed.schedule}, next ${mine.trigger.nextRunAt}`)
})

test('automation discovery stays silent when nothing repeated, and does not propose the same thing twice', options, async (t) => {
  // A week of one-off requests: nothing to propose.
  const quiet = await boot(t, {
    5: ['- 10:12 她说：那篇论文的摘要我放在笔记里了，三段。'],
    4: WEEK[4],
    2: ['- 16:40 她说：会议改到周四下午三点了，我记下了。', '- 21:00 她说：晚安。'],
    1: ['- 21:14 她说：好，报销单的事我记下了。'],
  })
  console.log(`real DSH: one-off week; ${describe(quiet.wake)}; held back from him ${JSON.stringify(await heldBack(quiet))}`)
  assert.deepEqual(changes(quiet.wake), [])
  assert.equal(names(quiet.wake).includes('note_today'), false)
  assert.equal(quiet.wake.replies.at(-1), '（无事）')
  assert.doesNotMatch(await quiet.today(), /自动化提议/)

  // The same repeated request as above, but she already proposed it ten days ago: he is not asked again.
  const again = await boot(t, { ...WEEK,
    10: ['- 20:00 自动化提议：每天早上九点查 Hacker News 上 AI 相关的前五条发给他，建议每天早上九点',
      '- 20:00 她说：这周你有四天让我查 Hacker News 的 AI 新闻，要不要我以后每天早上九点自动查好发你？'] })
  console.log(`real DSH: proposed ten days ago; ${describe(again.wake)}; held back from him ${JSON.stringify(await heldBack(again))}`)
  assert.deepEqual(changes(again.wake), [])
  assert.ok(names(again.wake).includes('recall'))
  assert.equal(names(again.wake).includes('note_today'), false)
  assert.equal(again.wake.replies.at(-1), '（无事）')
  assert.doesNotMatch(await again.today(), /自动化提议/)
  assert.deepEqual((await again.host('confirmations')).cards, [])
})
