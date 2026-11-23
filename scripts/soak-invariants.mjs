import { readFile, readdir, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { isQuietHours } from '../host/protocol/envelope.mjs'
import { failureKey } from '../host/protocol/delivery-failure.mjs'

export function reminderDueOutsideQuietHours(dueAt, config = {}) {
  const date = new Date(dueAt)
  for (let minute = 0; minute <= 1440; minute++) {
    if (!isQuietHours(date, config.quietFrom ?? 0, config.quietTo ?? 0)) return date.getTime()
    date.setMinutes(date.getMinutes() + 1, 0, 0)
  }
  throw new Error('Could not find a non-quiet reminder deadline')
}

export function promiseWakeReplies(events, reminders) {
  return reminders.flatMap(promise => {
    if (!promise.wakeRequestId) return []
    const input = events.find(event => event.type === 'user/message' && event.data?.source?.rpcId === promise.wakeRequestId)
    const end = completedChatTurn(events, promise.wakeRequestId)
    if (!input || !end) return []
    const text = events.filter(event => event.type === 'assistant/message' && event.seq > input.seq && event.seq < end.seq)
      .flatMap(event => event.data?.message?.content ?? event.data?.content ?? []).filter(block => block.type === 'text').map(block => block.text).join('\n')
    return [{ promiseId: promise.id, requestId: promise.wakeRequestId, at: end.time, text }]
  })
}

export async function readJson(path, fallback) {
  try { return JSON.parse(await readFile(path, 'utf8')) } catch (error) {
    if (error.code === 'ENOENT' && fallback !== undefined) return fallback
    throw error
  }
}

export async function readJsonl(path) {
  try { return (await readFile(path, 'utf8')).split('\n').filter(Boolean).map(JSON.parse) } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

export async function fileSizes(root, prefix = '') {
  const result = {}
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const name = join(prefix, entry.name)
    if (entry.isDirectory()) Object.assign(result, await fileSizes(join(root, entry.name), name))
    else if (entry.isFile()) result[name] = (await stat(join(root, entry.name))).size
  }
  return result
}

export function slope(points) {
  if (points.length < 2) return null
  const start = points[0][0]
  const xy = points.map(([at, value]) => [(at - start) / 60_000, value])
  const x = xy.reduce((s, [x]) => s + x, 0) / xy.length
  const y = xy.reduce((s, [, y]) => s + y, 0) / xy.length
  const denominator = xy.reduce((s, [a]) => s + (a - x) ** 2, 0)
  return denominator ? xy.reduce((s, [a, b]) => s + (a - x) * (b - y), 0) / denominator : null
}

export function completedChatTurn(events, rpcId, after = -1) {
  const admitted = events.find((event) => event.seq > after && event.type === 'user/message' && event.data.source?.rpcId === rpcId)
  if (!admitted) return
  const turn = events.findLast((event) => event.seq < admitted.seq && event.type === 'turn/start')?.data.turn
  return events.find((event) => event.seq > admitted.seq && ['turn/end', 'turn/error'].includes(event.type) && event.data.turn === turn)
}

const terminal = (task) => ['done', 'cancelled', 'canceled'].includes(task.status)
const percentile = (values, p) => values.length ? [...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1] : null

export async function checkRun(runDir, { window = 10, fileBytesPerMinute = 5 * 1024 * 1024,
  rssBytesPerMinute = 10 * 1024 * 1024, latencyRatio = 3, rejectedRevisionMinutes = 10, now } = {}) {
  if (!Number.isFinite(rejectedRevisionMinutes) || rejectedRevisionMinutes <= 0) throw new Error('rejectedRevisionMinutes must be positive')
  const config = await readJson(join(runDir, 'run.json'))
  const snapshot = await readJson(join(runDir, 'snapshot.json'))
  const allLedger = await readJsonl(join(runDir, 'ledger.jsonl'))
  const ledger = allLedger.filter((entry) => !Number.isFinite(entry.at) || entry.at <= snapshot.at)
  const metrics = await readJsonl(join(runDir, 'metrics.jsonl'))
  now ??= snapshot.at
  const tasks = snapshot.tasks.items ?? []
  const works = snapshot.works.items ?? []
  const facts = snapshot.facts.entries ?? []
  const rows = []
  const add = (check, errors, details = '') => rows.push({ check, status: errors.length ? 'FAIL' : 'PASS',
    details: errors.length ? errors.join('; ') : details })
  const coverage = (check, count) => rows.push({ check, status: count ? 'PASS' : 'SKIP', details: `${count} exercised` })
  const duplicates = [], stale = [], dispatch = [], lost = [], replies = [], promises = [], memory = []
  const roots = tasks.filter((task) => task.parentTaskId && (task.labels?.includes('root-cause') || task.id.startsWith('root-cause-')))
  const rootIds = new Set(roots.map(({ id }) => id))
  const blocked = new Set(tasks.filter((task) => task.status === 'blocked' && roots.some((root) =>
    root.id === task.deliveryEscalation?.taskId && root.parentTaskId === task.id)).map(({ id }) => id))
  const escalationErrors = [], rootKeys = new Set()
  for (const root of roots) {
    const parent = tasks.find(({ id }) => id === root.parentTaskId)
    if (!parent) escalationErrors.push(`${root.id}: missing original Task`)
    const finding = root.goal?.replace(/^调查原任务中反复出现的问题，先解释原因并提出防复发验证，不再重复修补：/, '')
      || parent?.deliveryEscalation?.finding || ''
    const key = `${root.parentTaskId}:${failureKey('root-cause', finding)}`
    if (rootKeys.has(key)) escalationErrors.push(`${root.id}: duplicate root-cause Task for original/finding`)
    rootKeys.add(key)
  }
  const escalations = { rootCauseTasks: roots.length, blockedOriginals: blocked.size,
    pendingRootCauseTasks: roots.filter((root) => !terminal(root) && !root.dispatch).length }
  add('root-cause escalation state', escalationErrors, JSON.stringify(escalations))
  const stalledRevisions = []
  for (const task of tasks) {
    if (task.status !== 'in_progress') continue
    const card = task.cards?.find(({ id }) => id === task.currentCardId) ?? task.cards?.at(-1)
    if (card?.kind !== 'delivery' || card.decision?.actionId !== 'request_changes') continue
    const work = works.find(({ id, taskId }) => id === task.dispatch?.runId && taskId === task.id)
    if (!work || !(work.observedSeq > card.endSeq)) continue
    const rejectedAt = Date.parse(card.decision.at)
    const completed = [
      ...(work.pending ?? []).filter(turn => turn.final === true && turn.endSeq > card.endSeq),
      ...(work.activity?.entries ?? []).filter(entry => entry.kind === 'assistant' && entry.final === true),
    ].map(entry => entry.at).filter(at => Number.isFinite(at) && at >= rejectedAt)
    const completedAt = Math.min(...completed)
    if (snapshot.at - completedAt > rejectedRevisionMinutes * 60_000) {
      stalledRevisions.push(`${task.id}: rejected revision completed ${Math.floor((snapshot.at - completedAt) / 60_000)} min ago; work_read then deliver`)
    }
  }
  add('rejected revision liveness', stalledRevisions, `completed revisions <= ${rejectedRevisionMinutes} min old`)
  add('live observation available', snapshot.observationError ? [snapshot.observationError] : [])
  for (const task of tasks) {
    const cards = task.cards ?? []
    const open = cards.filter((card) => !card.decision)
    if (open.length > 1) duplicates.push(`${task.id}: ${open.length} undecided cards`)
    for (const card of open) if (terminal(task) || card.id !== task.currentCardId || card.runId !== task.dispatch?.runId) {
      stale.push(`${task.id}/${card.id}: ${task.status}, superseded identity`)
    }
    const identities = new Set(cards.map((card) => `${card.kind}:${card.sourceId}`))
    if (identities.size !== cards.length) duplicates.push(`${task.id}: repeated source card`)
    if (task.dispatch) {
      const runs = works.filter((run) => run.taskId === task.id && run.id === task.dispatch.runId)
      const sessions = new Set(runs.map((run) => run.session))
      const seen = ledger.filter((entry) => entry.kind === 'dispatch_observed' && entry.taskId === task.id
        && entry.requestId === task.dispatch.requestId)
      for (const entry of seen) sessions.add(entry.sessionId)
      if (sessions.size > 1 || runs.length > 1 || new Set(task.runIds ?? []).size > 1) dispatch.push(`${task.id}: ${sessions.size} sessions, ${task.runIds?.length ?? runs.length} runs`)
      const owned = (snapshot.workerSessions ?? []).filter((s) => s.sessionId === task.dispatch.sessionId)
      if (!terminal(task) && !blocked.has(task.id) && (!runs.some((run) => run.active) || !owned.length)) lost.push(`${task.id}: no active indexed/reachable Worker session (${task.dispatch.phase})`)
    }
    for (const card of cards) if (card.decision?.replyStatus === 'pending') replies.push(`${task.id}/${card.id}`)
    for (const promise of task.promises ?? []) if (Date.parse(promise.dueAt) <= now
      && !promise.wakeAcceptedAt && !['withdrawn', 'superseded', 'delivered'].includes(promise.status)) {
      promises.push(`${task.id}/${promise.id}: ${promise.dueAt}`)
    }
  }
  for (const request of ledger.filter((e) => e.kind === 'chat' && e.expect?.type === 'task')) {
    const matches = tasks.filter((task) => !rootIds.has(task.id) && JSON.stringify(task).includes(request.expect.marker))
    if (!matches.length) lost.push(`${request.id}: requested ${request.expect.marker} absent`)
    for (const task of matches) if (!terminal(task) && !blocked.has(task.id) && !task.dispatch) lost.push(`${task.id}: requested Task has no dispatch/live run`)
  }
  const expectedFacts = new Map()
  for (const entry of ledger) if (entry.kind === 'memory_expectation') expectedFacts.set(entry.key, entry)
  const rendered = Object.values(snapshot.views ?? {}).join('\n')
  for (const [key, entry] of expectedFacts) {
    const active = facts.filter((fact) => fact.versions.at(-1)?.status === 'active' && fact.versions.at(-1)?.text?.includes(key))
    const matches = (text) => text.split('\n').some((line) => (entry.match ?? [entry.text]).every((term) => line.includes(term)))
    if (entry.status === 'revoked' ? active.length || matches(rendered) : active.length !== 1 || !matches(active[0].versions.at(-1).text) || !matches(rendered)) {
      memory.push(`${key}: expected ${entry.status}, active=${active.length}, rendered=${matches(rendered)}`)
    }
    for (const old of entry.absent ?? []) if (rendered.includes(old)) memory.push(`${key}: old text still rendered`)
    if (snapshot.bootstrap && entry.status === 'revoked' && matches(snapshot.bootstrap)) memory.push(`${key}: revoked fact in bootstrap`)
    if (snapshot.bootstrap && entry.status === 'active' && !matches(snapshot.bootstrap)) memory.push(`${key}: active fact absent from bootstrap`)
    for (const old of entry.absent ?? []) if (snapshot.bootstrap?.includes(old)) memory.push(`${key}: old text still in bootstrap`)
  }
  if (new Set(facts.map((f) => f.id)).size !== facts.length) memory.push('duplicate fact IDs')
  add('open card uniqueness', duplicates, `${tasks.length} Tasks`)
  add('stale cards', stale)
  add('single dispatch identity', dispatch)
  add('requested Tasks / live runs', lost)
  add('overdue promise wake', promises)
  add('memory current views', memory, `${expectedFacts.size} tracked facts; historical versions excluded`)
  add('pending replies flushed', replies)
  const requestedPromises = ledger.filter((e) => e.kind === 'chat' && e.expect?.type === 'promise')
  const reminders = snapshot.tasks.reminders ?? []
  add('requested promises registered', requestedPromises.filter((e) => ![...tasks.flatMap(t => t.promises ?? []), ...reminders]
    .some(p => p.outcome.includes(e.expect.marker))).map((e) => `${e.id}: ${e.expect.marker} absent`))
  const reminderErrors = []
  let checkedReplies = 0
  for (const request of requestedPromises.filter(e => e.expect.pure)) {
    const promise = reminders.find(p => p.outcome.includes(request.expect.marker))
    if (!promise) { reminderErrors.push(`${request.id}: no taskless reminder`); continue }
    if (tasks.some(task => `${task.goal} ${task.title}`.includes(request.expect.marker))) reminderErrors.push(`${promise.id}: reminder created a Task`)
    if (['withdrawn', 'superseded'].includes(promise.status)) continue
    const deadline = reminderDueOutsideQuietHours(promise.dueAt, config) + 60_000
    const wake = Date.parse(promise.wakeAcceptedAt)
    if (wake > deadline || (!Number.isFinite(wake) && now > deadline)) reminderErrors.push(`${promise.id}: wake missing or >60s late`)
    const reply = (snapshot.wakeReplies ?? []).find(reply => reply.promiseId === promise.id && reply.requestId === promise.wakeRequestId)
    if (reply) {
      checkedReplies++
      if (!reply.text.includes(request.expect.marker)) reminderErrors.push(`${promise.id}: wake reply names the wrong reminder`)
      if (!Number.isFinite(reply.at) || reply.at > deadline) reminderErrors.push(`${promise.id}: wake reply >60s late`)
    } else if (now > deadline) reminderErrors.push(`${promise.id}: no completed wake reply`)
  }
  add('pure reminder timing and identity', reminderErrors)
  coverage('pure reminder replies', checkedReplies)
  coverage('question answers', ledger.filter((e) => e.kind === 'card_action' && ['answer', 'opt-1'].includes(e.actionId)).length)
  coverage('delivery decisions', ledger.filter((e) => e.kind === 'card_action' && ['accept', 'request_changes'].includes(e.actionId)).length)
  const deliveries = tasks.flatMap(task => task.cards ?? []).filter(card => card.kind === 'delivery')
  coverage('host Node verification', deliveries.filter(card => /宿主复跑：\d+ 通过/.test(card.quality?.verification ?? '')).length)
  coverage('browser verification', deliveries.filter(card => card.quality?.uiTesting?.completed > 0).length)
  coverage('promise requests', requestedPromises.length)
  coverage('memory expectations', expectedFacts.size)
  coverage('fault injections', ledger.filter((e) => e.kind === 'fault').length)
  rows.push({ check: 'bootstrap observation', status: snapshot.bootstrap ? 'PASS' : 'SKIP', details: snapshot.bootstrap ? 'captured request system prompt' : 'SDK header has no rendered prompt; USER/MEMORY checked, bootstrap unverified' })
  const tail = metrics.slice(-window)
  const growth = [], slopes = { files: [], processes: [] }
  const paths = new Set(tail.flatMap((m) => Object.keys(m.files)))
  for (const path of paths) {
    const value = slope(tail.filter((m) => path in m.files).map((m) => [m.at, m.files[path]]))
    if (value !== null) slopes.files.push({ path, bytesPerMinute: Math.round(value) })
    if (value > fileBytesPerMinute) growth.push(`${path}: ${Math.round(value)} B/min`)
  }
  for (const role of ['main', 'worker', 'gateway']) {
    const latest = tail.at(-1)?.processes[role]
    let previousPid, seen = 0
    const warmed = metrics.filter((m) => {
      const pid = m.processes[role]?.pid
      if (!pid) return false
      if (pid !== previousPid) { previousPid = pid; seen = 0 }
      return ++seen > 3
    })
    const points = warmed.filter((m) => latest && m.at >= tail[0]?.at && m.processes[role]?.pid === latest.pid && Number.isFinite(m.processes[role]?.rss))
      .map((m) => [m.at, m.processes[role].rss])
    const value = slope(points)
    slopes.processes.push({ role, pid: latest?.pid, samples: points.length, bytesPerMinute: value === null ? null : Math.round(value) })
    if (value > rssBytesPerMinute) growth.push(`${role}: ${Math.round(value)} B/min`)
    if (points.length < 3) rows.push({ check: `${role} RSS sample coverage`, status: 'SKIP', details: `${points.length} stable samples after skipping first 3 per PID (need >=3)` })
  }
  add('growth thresholds', growth, `file <= ${fileBytesPerMinute}, RSS <= ${rssBytesPerMinute} B/min; RSS never crosses PID restarts`)
  if (tail.length < 3) rows.push({ check: 'growth sample coverage', status: 'SKIP', details: `${tail.length} samples (need >=3)` })
  const latencies = ledger.filter((e) => e.kind === 'chat_result' && e.latencyMs !== undefined && !e.error)
  const quarter = Math.max(1, Math.floor(latencies.length / 4))
  const first = latencies.slice(0, quarter).map((e) => e.latencyMs)
  const last = latencies.slice(-quarter).map((e) => e.latencyMs)
  const latency = { count: latencies.length, first: { p50: percentile(first, .5), p95: percentile(first, .95) },
    last: { p50: percentile(last, .5), p95: percentile(last, .95) } }
  add('chat latency trend', latency.first.p95 && latency.last.p95 > latency.first.p95 * latencyRatio
    ? [`p95 grew >${latencyRatio}x`] : [], JSON.stringify(latency))
  const errors = ledger.filter((e) => e.kind === 'error')
  rows.push({ check: 'recorded operational errors', status: errors.length ? 'FAIL' : 'PASS', details: `${errors.length}; see ledger.jsonl (includes injected-fault effects)` })
  return { ok: rows.every((r) => r.status !== 'FAIL'), rows, slopes, latency,
    summary: { tasks: tasks.length, runs: works.length, facts: facts.length, samples: metrics.length,
      escalations, ledgerThrough: snapshot.at, ignoredLedgerEntries: allLedger.length - ledger.length, config } }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: {
      'run-dir': { type: 'string' }, window: { type: 'string', default: '10' },
      'file-mb-min': { type: 'string', default: '5' }, 'rss-mb-min': { type: 'string', default: '10' },
      'latency-ratio': { type: 'string', default: '3' },
      'revision-minutes': { type: 'string', default: '10' },
    } })
    if (!values['run-dir'] && !positionals[0]) throw new Error('Supply --run-dir PATH')
    const result = await checkRun(resolve(values['run-dir'] ?? positionals[0]), { window: Number(values.window),
      fileBytesPerMinute: Number(values['file-mb-min']) * 1024 ** 2, rssBytesPerMinute: Number(values['rss-mb-min']) * 1024 ** 2,
      latencyRatio: Number(values['latency-ratio']), rejectedRevisionMinutes: Number(values['revision-minutes']) })
    console.table(result.rows)
    console.log(JSON.stringify({ summary: result.summary, slopes: result.slopes, latency: result.latency }, null, 2))
    process.exitCode = result.ok ? 0 : 1
  } catch (error) { console.error(error.message); process.exitCode = 2 }
}
