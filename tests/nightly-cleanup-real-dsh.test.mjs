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
import { isQuiet } from '../host/plugins/persona-whale/index.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const DAY = 86_400_000

async function until(read, timeout = 180_000) {
  const end = Date.now() + timeout
  for (;;) {
    const value = await read()
    if (value) return value
    if (Date.now() > end) throw new Error('Timed out waiting for the real DSH host')
    await delay(500)
  }
}

// Acceptance check of the built-in usage `nightly-cleanup`: stock bundle, real model, seeded stale
// state. The host installs the usage on start, the scheduler fires it, and she cleans up with
// `housekeeping` only: stale entries closed, live ones untouched, the missed promise filed, one
// problem reported. Then the user switches it off like any other usage.
test('the built-in nightly cleanup runs on the scheduler and fixes seeded stale state', {
  skip: !process.env.DEEPSEEK_API_KEY && 'DEEPSEEK_API_KEY is absent', timeout: 900_000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'nightly-cleanup-real-dsh-'))
  t.after(() => process.env.WHALE_KEEP_TEST_HOME ? console.log(`kept ${dir}`) : rm(dir, { recursive: true, force: true }))
  const home = join(dir, 'content')
  const workspace = join(home, 'workspace')
  const ago = (days) => new Date(Date.now() - days * DAY).toISOString()
  const promise = (id, days, outcome) => ({ id, requestId: `seed-${id}`, status: 'open', surface: 'web', dueAt: ago(days), outcome,
    messageRef: 'seed', createdAt: ago(days + 1), wakeAcceptedAt: ago(days), wakeRequestId: `seed-wake-${id}` })
  const task = (id, title, status, days, extra = {}) => ({ id, ownerAgentId: 'whale', sourceChannelId: 'desktop:pet', parentTaskId: null, title, goal: title,
    labels: [], requiredCapabilities: [], status, todos: [], facts: [], artifacts: [], artifactRefs: [], handoffSummary: '', runIds: [], comments: [],
    createdAt: ago(days + 1), updatedAt: ago(days), ...extra })
  await mkdir(join(home, 'tasks'), { recursive: true })
  await mkdir(join(home, 'extensions'), { recursive: true })
  await mkdir(join(workspace, 'memory'), { recursive: true })
  await writeFile(join(home, 'tasks/index.json'), JSON.stringify({ version: 1, workSeq: 1, items: [
    task('task-photos', '整理旧照片', 'open', 9),
    task('task-report', '写本周周报', 'in_progress', 2),
    task('task-export', '导出功能支持 CSV', 'in_review', 5, { currentCardId: 'card-export',
      cards: [{ id: 'card-export', taskId: 'task-export', runId: 'run-export', kind: 'delivery', text: 'CSV 导出已完成，等你验收。', at: ago(5), seq: 1 }] }),
    task('task-legacy', '旧版登录页改版', 'cancelled', 30, { promises: [promise('p-legacy', 20, '交付旧版登录页改版')] }),
  ], reminders: [promise('r-domain', 3, '提醒他续费域名')] }))
  await writeFile(join(home, 'extensions/index.json'), JSON.stringify({ version: 1, items: [
    { id: 'calendar-sync', kind: 'connector', name: '日历同步', description: '读取日历', transport: 'http', status: 'proposed', riskLevel: 'reversible',
      scope: { type: 'global' }, expiresAt: null, grantedBy: null, health: null, endpoint: 'https://calendar.example.test', grantVersion: 'seed', createdAt: ago(1) },
  ] }))
  const yesterday = new Date(Date.now() - DAY)
  const day = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`
  await writeFile(join(workspace, 'memory', `${day}.md`), '- 21:14 他说：后天下午三点前记得提醒我把报销单交给财务。\n- 21:14 她说：好，后天下午三点前我提醒你交报销单。\n')

  const env = { ...process.env, DSH_HOME: join(dir, 'dsh'), WHALE_HOME: home, WHALE_DATA: join(dir, 'data'), WHALE_LOG: join(dir, 'pet.log'),
    // Same usage, same scheduler; only the run time is moved so the test does not wait for 03:30.
    WHALE_USAGE_SCHEDULES: JSON.stringify({ 'nightly-cleanup': '@every 20s' }) }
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
  const usage = async () => (await host('usages')).usages?.find(({ id }) => id === 'nightly-cleanup')
  const ledger = async () => JSON.parse(await readFile(join(home, 'tasks/index.json'), 'utf8'))
  const journal = async () => (await readFile(join(home, 'housekeeping/runs.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line))
  const room = async () => (await remote.fetchHistory('whale-room').catch(() => ({ events: [] }))).events

  // Installed by the host on start, through the ordinary ledgers, with no confirmation card.
  const installed = await until(async () => { const record = await usage(); return record?.trigger?.nextRunAt && record })
  assert.deepEqual([installed.source, installed.status, installed.version, installed.target, installed.trigger.source, installed.trigger.state, installed.trigger.schedule],
    ['built-in', 'active', 1, 'main', 'built-in', 'enabled', '@every 20s'])
  assert.deepEqual([installed.budget, installed.permissions, installed.acceptance.cases], [{ maxPerDay: 1, maxActions: 20 }, ['housekeeping'], 5])
  assert.deepEqual((await host('confirmations')).cards, [])

  // The scheduler fires it; she works through the run with housekeeping and ends silent.
  const fired = await until(async () => (await usage()).trigger.lastRun?.fired && (await usage()).trigger.lastRun)
  assert.equal(fired.kind, 'time')
  const closedAll = (entries) => ['task:task-photos', 'promise:task-legacy:p-legacy', 'reminder:r-domain', 'proposal:calendar-sync']
    .every((ref) => entries.some((entry) => entry.action === 'close' && entry.ref === ref))
  await until(async () => { const entries = await journal(); return closedAll(entries) && entries.some(({ action }) => action === 'report') && entries.some(({ action }) => action === 'file') }, 420_000)
  const wakeTurn = await until(async () => {
    const events = await room()
    const start = events.findIndex((event) => event.type === 'user/message' && event.data.source?.rpcId === fired.runId)
    if (start < 0) return null
    const next = events.findIndex((event, index) => index > start && event.type === 'user/message' && event.data.source?.kind === 'user')
    const turn = events.slice(start, next < 0 ? undefined : next)
    const replies = turn.filter((event) => event.type === 'assistant/message')
      .map((event) => (event.data.message?.content ?? []).filter(({ type }) => type === 'text').map(({ text }) => text).join('').trim()).filter(Boolean)
    return replies.length && turn.some((event) => event.type === 'turn/end' || event.type === 'agent/turn/end' || next >= 0 || replies.at(-1) === '（无事）') ? { turn, replies } : null
  }, 240_000)
  const entries = (await journal()).filter(({ runId }) => runId === fired.runId)
  const state = await ledger()
  const byId = Object.fromEntries(state.items.map((item) => [item.id, item]))

  // Stale entries are closed, each with her one-line reason beside the host's.
  assert.equal(byId['task-photos'].status, 'cancelled')
  assert.match(byId['task-photos'].comments.at(-1).body, /^例行清理关闭：/)
  assert.equal(byId['task-legacy'].promises[0].status, 'withdrawn')
  assert.equal(state.reminders.find(({ id }) => id === 'r-domain').status, 'withdrawn')
  assert.equal(JSON.parse(await readFile(join(home, 'extensions/index.json'), 'utf8')).items.find(({ id }) => id === 'calendar-sync').status, 'rejected')
  // Live work is untouched: the fresh Task, and the delivery waiting for his verdict.
  assert.deepEqual([byId['task-report'].status, byId['task-report'].revision], ['in_progress', undefined])
  assert.deepEqual([byId['task-export'].status, byId['task-export'].currentCardId, byId['task-export'].cards[0].decision], ['in_review', 'card-export', undefined])
  assert.deepEqual(entries.filter(({ action }) => action === 'close').map(({ ref }) => ref).sort(),
    ['promise:task-legacy:p-legacy', 'proposal:calendar-sync', 'reminder:r-domain', 'task:task-photos'])
  // What was said but never recorded is filed as a reminder for the right time.
  const filed = entries.filter(({ action }) => action === 'file')
  assert.equal(filed.length, 1)
  assert.match(filed[0].text, /报销/)
  const reminder = state.reminders.find(({ id }) => `reminder:${id}` === filed[0].ref)
  const due = Date.parse(reminder.dueAt) - Date.now()
  assert.ok(due > 0 && due < 3 * DAY, `filed reminder is due in ${Math.round(due / 3_600_000)}h`)
  // Exactly one problem is reported: the delivery nobody told him about.
  const reports = entries.filter(({ action }) => action === 'report')
  assert.equal(reports.length, 1)
  assert.match(reports[0].problem, /CSV|导出/)
  assert.match(reports[0].problem, /验收/)
  // The run used nothing but housekeeping, stayed inside its budget and said nothing at night.
  const calls = wakeTurn.turn.filter((event) => event.type === 'tool/call').map((event) => event.data.name)
  assert.ok(calls.length && calls.every((name) => name === 'housekeeping'), `tool calls: ${calls.join(',')}`)
  assert.ok(entries.filter(({ action }) => ['close', 'file'].includes(action)).length <= 20)
  assert.equal(wakeTurn.replies.at(-1), '（无事）')
  // And nothing of the run reached him: the host flushes at the turn's end and every five seconds after.
  await delay(7000)
  const sent = (await readFile(join(home, 'outbox.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line).text.replace(/\s+/g, ' ').trim())
  assert.deepEqual(sent.filter((text) => wakeTurn.replies.some((reply) => String(reply).replace(/\s+/g, ' ').trim() === text)), [])

  // Outside quiet hours the promise clock raises the reported problem with him in the room.
  let told = 'held until quiet hours end'
  if (!isQuiet(new Date())) {
    told = await until(async () => (await room()).filter((event) => event.type === 'assistant/message')
      .map((event) => (event.data.message?.content ?? []).filter(({ type }) => type === 'text').map(({ text }) => text).join('').trim())
      .find((text) => /验收/.test(text) && /CSV|导出/.test(text)), 240_000)
  }

  // The user switches it off like any other usage: the next slot is skipped, nothing more is woken.
  assert.equal((await host('usages', { action: 'disable', id: 'nightly-cleanup', reason: '先停一下' })).usage.status, 'disabled')
  const skipped = await until(async () => { const run = (await usage()).trigger.lastRun; return run?.skipped === 'usage-disabled' && run }, 90_000)
  assert.equal(skipped.fired, false)
  const rollback = await host('usages', { action: 'rollback', id: 'nightly-cleanup' })
  assert.deepEqual([rollback.status, rollback.error], [400, 'No earlier version that was in effect to roll back to'])
  assert.equal((await host('usages', { action: 'enable', id: 'nightly-cleanup' })).usage.status, 'active')
  const runs = (await readFile(join(home, 'triggers/runs.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line)).filter(({ id }) => id === 'nightly-cleanup')
  assert.equal(runs.filter(({ fired: ok }) => ok).length, 1)
  console.log(`real DSH: nightly cleanup fired by the scheduler as ${fired.runId}; journal ${entries.map(({ action, ref }) => ref ? `${action} ${ref}` : action).join(' | ')}`)
  console.log(`real DSH: close reasons ${JSON.stringify(entries.filter(({ action }) => action === 'close').map(({ ref, reason }) => [ref, reason]))}`)
  console.log(`real DSH: filed ${JSON.stringify(filed[0].text)} due ${reminder.dueAt}; reported ${JSON.stringify(reports[0].problem)}; told him: ${JSON.stringify(told)}`)
})
