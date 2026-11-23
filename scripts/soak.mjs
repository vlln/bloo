import { spawn, execFile } from 'node:child_process'
import { promisify, parseArgs } from 'node:util'
import { mkdir, writeFile, appendFile, readFile, readdir, symlink, realpath, rename } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { pairUrl, RemoteTarget } from '../host/plugins/worker-dsh/remote.mjs'
import { checkRun, completedChatTurn, promiseWakeReplies, fileSizes, readJson } from './soak-invariants.mjs'
import { approveWorkloadConfirmation, codeFixture, rejectionText, soakActionDue, soakDuration as duration } from './soak-workload.mjs'

const exec = promisify(execFile)
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const { values } = parseArgs({ options: {
  duration: { type: 'string', default: '4h' }, seed: { type: 'string', default: '42' },
  pace: { type: 'string', default: '30s' }, 'run-dir': { type: 'string' }, 'no-faults': { type: 'boolean' },
  'quiet-tail': { type: 'string', default: '0s' },
  'fault-every': { type: 'string', default: '90s' },
} })
const durationMs = duration(values.duration), paceMs = duration(values.pace)
const quietTailMs = duration(values['quiet-tail'])
const faultEveryMs = duration(values['fault-every'])
const dockerImage = process.env.WGB_DELIVERY_TEST_IMAGE, browserImage = process.env.WGB_DELIVERY_BROWSER_IMAGE
if (durationMs < 1000 || paceMs < 1000 || faultEveryMs < 1000 || !Number.isSafeInteger(Number(values.seed))) throw new Error('duration/pace/fault-every >=1s and integer seed required')
const key = process.env.DEEPSEEK_API__KEY ?? process.env.DEEPSEEK_API_KEY
if (!key) throw new Error('Bind DEEPSEEK_API__KEY or DEEPSEEK_API_KEY in the environment')
const runDir = resolve(values['run-dir'] ?? join(homedir(), 'wgb/soak-runs', new Date().toISOString().replaceAll(':', '-')))
await mkdir(dirname(runDir), { recursive: true })
await mkdir(runDir, { recursive: true, mode: 0o700 })
if ((await readdir(runDir)).some(name => !['console.log', 'driver.pid'].includes(name))) throw new Error(`Refusing to reuse nonempty run directory: ${runDir}`)
const homes = { main: join(runDir, 'main'), worker: join(runDir, 'worker'), gateway: join(runDir, 'gateway') }
await Promise.all(Object.values(homes).map((path) => mkdir(path, { recursive: true })))
const log = async (kind, data = {}) => appendFile(join(runDir, 'ledger.jsonl'), `${JSON.stringify({ at: Date.now(), kind, ...data })}\n`, { mode: 0o600 })
const save = async (name, data) => {
  await writeFile(join(runDir, `${name}.tmp`), `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 })
  await rename(join(runDir, `${name}.tmp`), join(runDir, name))
}
let rng = Number(values.seed) >>> 0
const random = () => { rng += 0x6D2B79F5; let t = rng; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296 }
const processes = {}, remotes = {}
const chatMetrics = []
const secret = randomBytes(24).toString('hex')
let interrupted = false, sequence = 0, gatewayUrl, startedAt, metricTimer, sampling
process.on('SIGINT', () => { interrupted = true })
process.on('SIGTERM', () => { interrupted = true })
const cli = await realpath((await exec('which', ['dsh'])).stdout.trim())
const require = createRequire(join(dirname(dirname(cli)), 'package.json'))
const yaml = require('js-yaml')
const ports = {}
async function port() {
  const server = createServer()
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const value = server.address().port
  await new Promise((resolve) => server.close(resolve))
  return value
}
for (const role of Object.keys(homes)) ports[role] = await port()
function environment(role) {
  const env = { ...process.env, DEEPSEEK_API_KEY: key, DSH_HOME: join(homes[role], 'dsh'),
    WHALE_HOME: join(homes[role], 'content'), WHALE_DATA: join(homes[role], 'data'), WHALE_LOG: join(homes[role], 'pet.log') }
  for (const name of Object.keys(env)) if (/^WGB_|^WHALE_FEISHU_|^WHALE_HYPERAGENT_|^WHALE_GATEWAY_/.test(name)) delete env[name]
  delete env.DEEPSEEK_API__KEY
  return env
}
async function until(read, timeout = 120_000) {
  const end = Date.now() + timeout
  let last
  while (Date.now() < end && !interrupted) {
    try { const value = await read(); if (value) return value } catch (error) { last = error.message }
    await delay(250)
  }
  throw new Error(`Readiness timeout${last ? `: ${last}` : ''}`)
}
function launch(role, command, args, options) {
  let startup = ''
  const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] })
  const state = { child, pid: child.pid, startedAt: Date.now(), startup: null, exited: null, pendingLogs: Promise.resolve() }
  processes[role] = state
  state.exited = new Promise((resolve) => child.once('exit', (code, signal) => {
    void log('process_exit', { role, pid: child.pid, code, signal }); resolve()
  }))
  child.on('error', (error) => { void log('error', { role, error: error.message }) })
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => {
    startup = (startup + chunk).slice(-100_000)
    state.startup = startup.match(/dsh web: (https?:\/\/\S+)/)?.[1] ?? state.startup
    const text = String(chunk).replaceAll(key, '[REDACTED]').replace(/(https?:\/\/[^\s?]+)\?[^\s]+/g, '$1?[REDACTED]')
    state.pendingLogs = state.pendingLogs.then(() => appendFile(join(runDir, `${role}.log`), text, { mode: 0o600 }))
  })
  void log('process_start', { role, pid: child.pid, port: ports[role] })
  return state
}
async function prepare(role) {
  const env = environment(role), cwd = join(env.WHALE_HOME, 'workspace')
  await mkdir(cwd, { recursive: true })
  await exec('dsh', ['--profile', 'web', '--dump-config'], { cwd, env, maxBuffer: 8_000_000 })
  if (role === 'main') {
    const modules = join(env.DSH_HOME, 'profiles/web/node_modules')
    await mkdir(modules, { recursive: true })
    await symlink(join(root, 'host'), join(modules, 'whale-girl-bot'))
  }
  const overlay = [
    { id: 'agent-default-model', config: { provider: 'deepseek-official', model: 'deepseek-chat' } },
    { id: 'session-title-llm', disabled: true },
    ...(role === 'main' ? [
      { id: 'whale-girl-bot', config: { quietFrom: '00:00', quietTo: '00:00', workerPollSeconds: 3, intervalMinutes: 90, jitterMinutes: 0 } },
      { id: 'whale-persona-whale', config: { quietFrom: '00:00', quietTo: '00:00' } },
      ...(dockerImage ? [{ id: 'whale-worker', config: { deliveryVerification: { dockerImage, browserImage } } }] : []),
    ] : []),
  ]
  await writeFile(join(homes[role], 'overlay.yml'), yaml.dump(overlay))
}
async function startHost(role) {
  const env = environment(role)
  const state = launch(role, 'dsh', ['--profile', 'web', ...(role === 'main' ? ['--patch', join(root, 'host/cordis.patch.yml')] : []),
    '--patch', join(homes[role], 'overlay.yml'), '--no-open', '--port', String(ports[role])],
  { cwd: join(env.WHALE_HOME, 'workspace'), env })
  const startup = await until(() => {
    if (state.child.exitCode !== null) throw new Error(`${role} exited before ready`)
    return state.startup
  })
  const response = await fetch(startup, { redirect: 'manual', signal: AbortSignal.timeout(10_000) })
  const cookie = response.headers.getSetCookie().map((line) => line.split(';', 1)[0]).join('; ')
  if (!cookie) throw new Error(`${role}: missing auth cookie`)
  remotes[role] = new RemoteTarget({ origin: new URL(startup).origin, cookie, timeoutMs: 10_000 })
  await until(async () => (await remotes[role].probe(undefined, { force: true })).connected)
  if (role === 'worker') await pairUrl(startup, { home: join(homes.main, 'dsh') })
  if (role === 'main') await until(async () => (await readJson(join(env.WHALE_HOME, 'ui.json'), {})).origin)
}
async function startGateway() {
  launch('gateway', process.execPath, [join(root, 'host/gateway/index.mjs'), '--host', '127.0.0.1', '--port', String(ports.gateway),
    '--data-dir', homes.gateway], { cwd: root, env: { ...environment('gateway'), WHALE_GATEWAY_SECRET: secret } })
  gatewayUrl = `http://127.0.0.1:${ports.gateway}`
  await until(() => api('/gateway/work/settings'))
}
async function stop(role, signal = 'SIGTERM') {
  const state = processes[role]
  if (!state || state.child.exitCode !== null || state.child.signalCode !== null) return
  state.child.kill(signal)
  await Promise.race([state.exited, delay(8000)])
  if (state.child.exitCode === null && state.child.signalCode === null) { state.child.kill('SIGKILL'); await state.exited }
  await state.pendingLogs
}
async function api(path, body) {
  const response = await fetch(`${gatewayUrl}${path}`, { method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
    ...(body !== undefined && { body: JSON.stringify(body) }), signal: AbortSignal.timeout(35_000) })
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`)
  return response.json()
}
async function chat(text, expect) {
  const id = `soak-${++sequence}`, start = Date.now()
  const before = (await remotes.main.fetchHistory('whale-room').catch(() => ({ events: [] }))).events.at(-1)?.seq ?? -1
  await log('chat', { id, text, expect })
  try {
    await api('/gateway/inbound', { id, channelId: 'web', senderId: 'soak-user', text })
    const turn = await until(async () => {
      const result = await remotes.main.fetchHistory('whale-room')
      return completedChatTurn(result.events, id, before)
    }, 90_000)
    if (turn.type === 'turn/error' || turn.data?.reason?.kind !== 'completed') throw new Error(`Chat turn ended: ${JSON.stringify(turn.data)}`)
    const result = { id, latencyMs: Date.now() - start, outcome: turn.data?.reason?.kind }
    chatMetrics.push(result)
    await log('chat_result', result)
  } catch (error) {
    const result = { id, latencyMs: Date.now() - start, error: error.message }
    chatMetrics.push(result)
    await log('chat_result', result)
    throw error
  }
}
const observedDispatches = new Set()
async function snapshot() {
  const content = join(homes.main, 'content')
  const tasks = await readJson(join(content, 'tasks/index.json'), { items: [] })
  const works = await readJson(join(content, 'work-index.json'), { items: [] })
  const facts = await readJson(join(content, 'workspace/.facts.json'), { entries: [] })
  const views = {}
  for (const name of ['USER.md', 'MEMORY.md']) views[name] = await readFile(join(content, 'workspace', name), 'utf8').catch(() => '')
  let workerSessions = [], observationError, bootstrap, wakeReplies = []
  try { workerSessions = await remotes.worker.list() } catch (error) { observationError = error.message }
  try {
    const { events } = await remotes.main.fetchHistory('whale-room')
    wakeReplies = promiseWakeReplies(events, tasks.reminders ?? [])
    const message = events.findLast((e) => e.type === 'system/message')?.data?.message
    if (message) bootstrap = typeof message.content === 'string' ? message.content
      : (message.content ?? []).filter((part) => part.type === 'text').map((part) => part.text).join('\n')
  } catch (error) { observationError = [observationError, error.message].filter(Boolean).join('; ') }
  for (const task of tasks.items) if (task.dispatch?.sessionId) {
    const entry = { taskId: task.id, requestId: task.dispatch.requestId, runId: task.dispatch.runId, sessionId: task.dispatch.sessionId }
    const identity = JSON.stringify(entry)
    if (!observedDispatches.has(identity)) { observedDispatches.add(identity); await log('dispatch_observed', entry) }
  }
  const value = { at: Date.now(), tasks, works, facts, views, workerSessions, observationError, bootstrap, wakeReplies }
  await save('snapshot.json', value)
  return value
}
async function sample() {
  const files = {}
  for (const [role, home] of Object.entries(homes)) for (const [path, size] of Object.entries(await fileSizes(home))) files[`${role}/${path}`] = size
  const measured = {}
  for (const [role, state] of Object.entries(processes)) {
    try {
      const status = await readFile(`/proc/${state.pid}/status`, 'utf8')
      measured[role] = { pid: state.pid, rss: Number(status.match(/^VmRSS:\s+(\d+)/m)?.[1] ?? 0) * 1024,
        fds: (await readdir(`/proc/${state.pid}/fd`)).length }
    } catch { measured[role] = { pid: state.pid, rss: null, fds: null } }
  }
  const state = await snapshot()
  const lengths = {}
  for (const name of ['inbox.jsonl', 'outbox.jsonl']) lengths[name] = (await readFile(join(homes.main, 'content', name), 'utf8').catch(() => '')).split('\n').filter(Boolean).length
  const metric = { at: Date.now(), processes: measured, files, chatLatencies: chatMetrics.splice(0), topFiles: Object.entries(files).sort((a, b) => b[1] - a[1]).slice(0, 20),
    counts: { tasks: state.tasks.items.length, works: state.works.items.length,
      activeWorks: state.works.items.filter((work) => work.active).length, facts: state.facts.entries.length,
      cards: state.tasks.items.reduce((n, t) => n + (t.cards?.length ?? 0), 0), ...lengths } }
  await appendFile(join(runDir, 'metrics.jsonl'), `${JSON.stringify(metric)}\n`, { mode: 0o600 })
}
const rejectionHistory = new Map()
async function serviceCards() {
  const page = await api('/gateway/work')
  if (page.events.length === 100) {
    let cursor = page.after
    for (;;) {
      const next = await api(`/gateway/work?after=${cursor}`)
      page.events.push(...next.events)
      if (!next.events.length || next.after <= cursor) break
      cursor = next.after
    }
  }
  for (const task of page.tasks) {
    if (task.deliveryReceipt) await api('/gateway/work/receipts', { receipts: [{ taskId: task.id, cardId: task.deliveryReceipt }] })
    const current = task.currentCard
    if (!current || current.decision) continue
    const card = page.events.find((card) => card.id === current.id)
    if (!card) continue
    const actionId = card.kind === 'question' ? (card.options?.length ? 'opt-1' : 'answer') : random() < .7 ? 'accept' : 'request_changes'
    const previous = rejectionHistory.get(task.id), revision = (previous?.revision ?? 0) + 1
    const comment = actionId === 'request_changes'
      ? rejectionText({ previous: previous?.text, revision, repeat: Boolean(previous) && random() < .15 })
      : card.kind === 'question' ? 'Use the number 7 and proceed.' : ''
    const deliberateRepeat = actionId === 'request_changes' && comment === previous?.text
    const action = { taskId: task.id, cardId: card.id, actionId, comment }
    await log('card_action_requested', { ...action, deliberateRepeat, expect: actionId === 'accept' ? 'done' : 'reply flushed to original run' })
    await api('/gateway/work/actions', action)
    if (actionId === 'request_changes') rejectionHistory.set(task.id, { text: comment, revision })
    await log('card_action', { ...action, deliberateRepeat })
  }
  for (const card of (await api('/gateway/work/confirmations')).cards) {
    const approve = approveWorkloadConfirmation(card)
    await log('confirmation_requested', { cardId: card.cardId, tool: card.tool, approve })
    await api('/gateway/work/confirmations', { cardId: card.cardId, approve })
    await log('confirmation', { cardId: card.cardId, tool: card.tool, approve })
  }
}
let factStep = 0, factOld = null
let taskCount = 0
async function codeTask(browser = false) {
  const marker = `code-${++sequence}`, fixture = codeFixture(browser)
  const dir = join(runDir, 'fixtures', marker), artifacts = join(homes.main, 'content', 'workspace', 'artifacts')
  await mkdir(dir, { recursive: true }); await mkdir(artifacts, { recursive: true })
  for (const [name, text] of Object.entries(fixture.files)) await writeFile(join(dir, name), text)
  const { stdout } = await exec(process.execPath, ['--test', '--test-reporter=tap', ...fixture.tests], { cwd: dir })
  await writeFile(join(artifacts, `${marker}.patch`), fixture.patch)
  await writeFile(join(artifacts, `${marker}.tap`), stdout)
  const supplied = { artifactRefs: [{ path: `artifacts/${marker}.patch` }, { path: `artifacts/${marker}.tap` }],
    verification: { kind: 'node-tap', tests: fixture.tests }, ...(fixture.ui ? { ui: fixture.ui } : {}) }
  await log('code_fixture', { marker, browser, supplied })
  await chat(`新任务 ${marker}：请交给已配对的 DSH Worker 审查这个用户提供的候选补丁。目标和交办内容保留 ${marker}。要求：${browser ? '这是一个新的小网页应用，点击 Reveal 必须显示 Welcome。' : '模块必须导出数字 42。'}核对补丁是否满足要求；Worker 只需审查提供的内容并简短报告，不修改文件，不宣称自己运行了测试。提供的 TAP 是用户测试结果，宿主仍须独立复跑。读取 Worker 完整结果后，deliver 必须带这些宿主产物和验证参数：${JSON.stringify(supplied)}。不要只交付口头答案。候选补丁：\n${fixture.patch}`, { type: 'task', marker, verification: browser ? 'browser' : 'node' })
}
async function reminder() {
  const marker = `reminder-${++sequence}`, dueAt = new Date(Date.now() + 120_000).toISOString()
  await chat(`请承诺在 ${dueAt} 提醒我喝水，提醒原文必须保留代号 ${marker}。这是独立提醒，用 promise 记录，不填 work；不要创建 Task、Worker 或 schedule。`,
    { type: 'promise', pure: true, marker, dueAt })
  const promise = (await api('/gateway/work')).reminders?.find(promise => promise.outcome.includes(marker))
  if (!promise) throw new Error(`Taskless reminder ${marker} was not registered`)
  await log('reminder_registered', { marker, promiseId: promise.id, dueAt: promise.dueAt })
}
async function action() {
  const choice = random()
  if (choice < .4) {
    if (++taskCount % 6 === 0 && dockerImage) return codeTask(Boolean(browserImage) && taskCount % 12 === 0)
    const marker = `haiku-${++sequence}`
    const question = random() < .4
    await chat(`新任务 ${marker}：请交给已配对的 DSH Worker，不要自己计算。目标和交办内容都保留 ${marker}。${question
      ? '让 Worker 先用 ask_user_question 问我选哪个数字（7 或 8），得到答复后计算该数字加一。'
      : '让 Worker 计算 7 加 8。'} Worker 最终只需回复一行，不读写文件不跑命令。收到最终结果后请读取并交付验收。`, { type: 'task', marker })
  } else if (choice < .67) {
    const key = 'soak-orchid'
    if (factStep % 3 === 0) {
      const text = `${key}: I prefer jade tea`
      await chat(`记住，以后都按这条偏好：${text}`, { type: 'memory', key, status: 'active', text })
      await log('memory_expectation', { key, status: 'active', text, match: [key, 'jade tea'], absent: ['amber tea'] }); factOld = 'jade tea'
    } else if (factStep % 3 === 1) {
      const text = `${key}: I prefer amber tea`
      await chat(`纠正同一条 ${key} 记忆，不要新增一条：${text}`, { type: 'memory', key, status: 'active', text })
      await log('memory_expectation', { key, status: 'active', text, match: [key, 'amber tea'], absent: [factOld] }); factOld = 'amber tea'
    } else {
      await chat(`忘掉并撤回 ${key} 那条偏好，不要再按它行事。`, { type: 'memory', key, status: 'revoked', text: factOld })
      await serviceCards()
      await log('memory_expectation', { key, status: 'revoked', text: factOld, match: [key] })
    }
    factStep++
  } else if (choice < .84) {
    await reminder()
  } else await chat('谢谢，辛苦了。', { type: 'smalltalk' })
}

console.log(`Soak run: ${runDir}`)
try {
  await save('run.json', { version: 1, seed: Number(values.seed), durationMs, quietTailMs, paceMs, faultEveryMs, dockerImage, browserImage, homes, ports, faults: !values['no-faults'], createdAt: Date.now() })
  await prepare('main'); await prepare('worker')
  await symlink(join(homes.main, 'content/ui.json'), join(homes.gateway, 'ui.json'))
  await startHost('worker'); await startHost('main'); await startGateway()
  const settings = await api('/gateway/work/settings')
  if (!settings.pairedHosts?.length) throw new Error('Main host has no paired Worker')
  await chat('请只用 work_list 查看已配对的 DSH Worker，简短确认你能看到它，不要派任务。', { type: 'pairing' })
  const history = await remotes.main.fetchHistory('whale-room')
  const listed = history.events.some((e) => e.type === 'tool/result' && JSON.stringify(e.data).includes('host-'))
  if (!listed) throw new Error('work_list did not return a paired host to the main Agent')
  await log('pairing_verified', { via: 'work_list', hosts: settings.pairedHosts })
  await reminder()
  startedAt = Date.now()
  metricTimer = setInterval(() => {
    sampling ??= sample().catch((error) => log('error', { phase: 'metrics', error: error.message })).finally(() => { sampling = null })
  }, 60_000)
  await sample()
  if (dockerImage) await codeTask(Boolean(browserImage))
  const faultEvery = Math.max(20_000, Math.min(faultEveryMs, durationMs / 7))
  let nextFault = startedAt + faultEvery, faultIndex = 0, nextAction = 0, quietTailStarted = false
  while (!interrupted && Date.now() - startedAt < durationMs + quietTailMs) {
    const inQuietTail = Date.now() - startedAt >= durationMs
    if (inQuietTail && !quietTailStarted) { quietTailStarted = true; await log('quiet_tail_start', { durationMs: quietTailMs }) }
    if (!inQuietTail && !values['no-faults'] && Date.now() >= nextFault) {
      const role = ['main', 'worker', 'gateway'][faultIndex % 3], signal = faultIndex % 6 < 3 ? 'SIGTERM' : 'SIGKILL'
      await log('fault', { role, signal, pid: processes[role].pid })
      await stop(role, signal)
      if (role === 'gateway') await startGateway()
      else await startHost(role)
      faultIndex++; nextFault = Date.now() + faultEvery
    }
    try {
      await serviceCards()
      if (soakActionDue({ now: Date.now(), startedAt, durationMs, nextAction })) { await action(); nextAction = Date.now() + paceMs }
    } catch (error) { await log('error', { phase: 'load', error: error.message }) }
    await delay(1000)
  }
  if (!interrupted) {
    await log('drain_start')
    const end = Date.now() + 90_000
    while (Date.now() < end && !interrupted) {
      try { await serviceCards() } catch (error) { await log('error', { phase: 'drain', error: error.message }) }
      await delay(3000)
    }
  }
  clearInterval(metricTimer)
  await sampling
  await sample()
  const result = await checkRun(runDir)
  await save('check.json', result)
  console.table(result.rows)
  process.exitCode = result.ok ? 0 : 1
} catch (error) {
  await log('error', { phase: 'driver', error: error.message })
  console.error(error.message)
  process.exitCode = interrupted ? 130 : 2
} finally {
  clearInterval(metricTimer)
  await sampling
  for (const role of ['gateway', 'main', 'worker']) await stop(role)
  await log('shutdown', { interrupted, loadDurationMs: startedAt ? Date.now() - startedAt : 0 })
}
