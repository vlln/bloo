import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { approveWorkloadConfirmation, codeFixture, rejectionText, soakActionDue, soakDuration } from '../scripts/soak-workload.mjs'
import { failureKey } from '../host/protocol/delivery-failure.mjs'
import { checkRun, completedChatTurn, promiseWakeReplies, reminderDueOutsideQuietHours, slope } from '../scripts/soak-invariants.mjs'

test('soak durations accept compound CLI values while rejecting empty or malformed input', () => {
  for (const [input, ms] of [['2h30m', 9000000], ['30m', 1800000], ['40s', 40000], ['1.5h', 5400000], ['20', 20000], ['250ms', 250]]) {
    assert.equal(soakDuration(input), ms)
  }
  for (const input of ['', undefined, '-1h', '2hjunk', '1m 2s', 'Infinity']) assert.throws(() => soakDuration(input), /Invalid duration/)
})

test('quiet tail never starts workload actions, including when card servicing crosses the load deadline', () => {
  const schedule = { startedAt: 1000, durationMs: 2000, nextAction: 1500 }
  for (const now of [1500, 2999]) assert.equal(soakActionDue({ ...schedule, now }), true)
  for (const now of [999, 1000, 1499, 3000, 3001, 1803000]) assert.equal(soakActionDue({ ...schedule, now }), false)
  assert.equal(soakActionDue({ now: 1000, startedAt: 1000, durationMs: 0, nextAction: 0 }), false)
  assert.equal(soakActionDue({ ...schedule, now: 2500, nextAction: 2600 }), false)
  const servicedAt = [2999, 3000]
  assert.deepEqual(servicedAt.filter(now => soakActionDue({ ...schedule, now })), [2999])
})

test('soak approves only its memory revocations, never capability grants or malformed confirmations', () => {
  assert.equal(approveWorkloadConfirmation({ tool: 'remember', detail: '{"action":"revoke"}' }), true)
  for (const tool of ['capability_register', 'trigger_register', 'worker_driver_register', 'work_stop', 'send_message']) {
    assert.equal(approveWorkloadConfirmation({ tool, detail: '{"action":"revoke"}' }), false)
  }
  for (const detail of [undefined, '', '{', 'null', '{}', '{"action":"correct"}']) {
    assert.equal(approveWorkloadConfirmation({ tool: 'remember', detail }), false)
  }
  assert.equal(approveWorkloadConfirmation(), false)
})

test('soak code fixtures apply as new patches and their real Node checks pass', async t => {
  const exec = promisify(execFile)
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  for (const browser of [false, true]) {
    const dir = await fixture(t), candidate = codeFixture(browser)
    await writeFile(join(dir, 'candidate.patch'), candidate.patch)
    await exec('git', ['apply', 'candidate.patch'], { cwd: dir })
    const { stdout } = await exec(process.execPath, ['--test', '--test-reporter=tap', ...candidate.tests], { cwd: dir, env })
    assert.match(stdout, /# pass 1/)
    assert.equal(candidate.ui?.kind, browser ? 'app' : undefined)
  }
})

async function fixture(t, changes = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'soak-check-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const files = { 'run.json': {}, 'snapshot.json': { at: 200000, tasks: { items: [] }, works: { items: [] },
    facts: { entries: [] }, views: {}, workerSessions: [] }, 'ledger.jsonl': [], 'metrics.jsonl': [], ...changes }
  for (const [name, value] of Object.entries(files)) await writeFile(join(dir, name), name.endsWith('jsonl')
    ? value.map((entry) => JSON.stringify(entry)).join('\n') : JSON.stringify(value))
  return dir
}

test('empty soak reports unexercised coverage rather than pretending it ran', async (t) => {
  const result = await checkRun(await fixture(t))
  assert.equal(result.ok, true)
  assert.equal(result.rows.find((r) => r.check === 'question answers').status, 'SKIP')
  assert.equal(result.latency.first.p95, null)
})

test('rejected revision liveness uses completed revision age, including already-read revisions', async t => {
  const rejectedAt = 1000, completedAt = 2000
  const card = { id: 'card', kind: 'delivery', endSeq: 10,
    decision: { actionId: 'request_changes', at: new Date(rejectedAt).toISOString() } }
  const task = { id: 'code-177', status: 'in_progress', currentCardId: card.id, cards: [card],
    dispatch: { runId: 'run', sessionId: 'session' } }
  const work = { id: 'run', taskId: task.id, active: true, observedSeq: 20,
    pending: [{ final: true, endSeq: 20, at: completedAt }] }
  const row = async (at, taskChanges = {}, workChanges = {}, options = {}) => {
    const snapshot = { at, tasks: { items: [{ ...task, ...taskChanges }] },
      works: { items: [{ ...work, ...workChanges }] }, facts: { entries: [] }, views: {},
      workerSessions: [{ sessionId: 'session' }] }
    return (await checkRun(await fixture(t, { 'snapshot.json': snapshot }), options)).rows
      .find(row => row.check === 'rejected revision liveness')
  }
  assert.equal((await row(completedAt + 600_000)).status, 'PASS')
  const stalled = await row(completedAt + 600_001)
  assert.equal(stalled.status, 'FAIL')
  assert.match(stalled.details, /code-177.*work_read then deliver/)
  assert.equal((await row(completedAt + 600_001, {}, {}, { rejectedRevisionMinutes: 11 })).status, 'PASS')
  for (const status of ['done', 'blocked', 'in_review']) assert.equal((await row(900_000, { status })).status, 'PASS')
  assert.equal((await row(900_000, { cards: [] })).status, 'PASS')
  assert.equal((await row(900_000, { cards: [{ ...card, decision: undefined }] })).status, 'PASS')
  for (const workChanges of [{ observedSeq: 10 }, { pending: [] }, { pending: [{ final: false, endSeq: 20, at: completedAt }] },
    { pending: [{ final: true, endSeq: 10, at: completedAt }] }]) {
    assert.equal((await row(900_000, {}, workChanges)).status, 'PASS')
  }
  assert.equal((await row(900_000, {}, { pending: [], handledSeq: 20, lastReadFinalSeq: 20,
    activity: { entries: [{ kind: 'assistant', final: true, at: completedAt }] } })).status, 'FAIL')
  assert.equal((await row(900_000, {}, { pending: [{ final: true, endSeq: 30, at: 899_000 }],
    activity: { entries: [{ kind: 'assistant', final: true, at: completedAt }] } })).status, 'FAIL')
  assert.equal((await row(900_000, {}, { pending: [],
    activity: { entries: [{ kind: 'assistant', final: true, at: rejectedAt - 1 }] } })).status, 'PASS')
  for (const rejectedRevisionMinutes of [0, -1, NaN]) {
    await assert.rejects(checkRun(await fixture(t), { rejectedRevisionMinutes }), /must be positive/)
  }
})

test('expected escalation releases the original without treating its pending investigation as lost', async t => {
  const original = { id: 'original', goal: 'marker', status: 'blocked',
    dispatch: { runId: 'run', sessionId: 'session' }, deliveryEscalation: { taskId: 'root-cause-original', finding: 'Wrong result.' } }
  const root = { id: 'root-cause-original', parentTaskId: original.id, labels: ['root-cause'],
    title: 'Investigate marker', goal: 'Wrong result.', status: 'open' }
  const snapshot = { at: 200000, tasks: { items: [original, root] }, works: { items: [{ id: 'run', taskId: 'original', active: false }] },
    facts: { entries: [] }, views: {}, workerSessions: [] }
  const changes = { 'snapshot.json': snapshot, 'ledger.jsonl': [{ at: 100, kind: 'chat', id: 'request', expect: { type: 'task', marker: 'marker' } }] }
  const result = await checkRun(await fixture(t, changes))
  assert.equal(result.ok, true)
  assert.deepEqual(result.summary.escalations, { rootCauseTasks: 1, blockedOriginals: 1, pendingRootCauseTasks: 1 })
  const duplicate = { ...root, id: 'root-cause-copy', goal: 'Wrong RESULT!' }
  const broken = await checkRun(await fixture(t, { ...changes,
    'snapshot.json': { ...snapshot, tasks: { items: [original, root, duplicate] } } }))
  assert.equal(broken.rows.find(row => row.check === 'root-cause escalation state').status, 'FAIL')
  assert.match(broken.rows.find(row => row.check === 'root-cause escalation state').details, /duplicate/)
  const orphan = await checkRun(await fixture(t, { 'snapshot.json': { ...snapshot, tasks: { items: [root] } } }))
  assert.equal(orphan.ok, false)
  const unlinked = { ...original, deliveryEscalation: undefined }
  assert.equal((await checkRun(await fixture(t, { ...changes,
    'snapshot.json': { ...snapshot, tasks: { items: [unlinked] } } }))).ok, false)
})

test('live checking ignores future ledger expectations and errors but includes the timestamp boundary', async t => {
  const future = [{ at: 200001, kind: 'chat', id: 'future', expect: { type: 'task', marker: 'missing' } },
    { at: 200001, kind: 'chat', id: 'reminder', expect: { type: 'promise', pure: true, marker: 'missing' } },
    { at: 200001, kind: 'memory_expectation', key: 'missing', status: 'active', text: 'missing' },
    { at: 200001, kind: 'error', error: 'future error' }]
  const result = await checkRun(await fixture(t, { 'ledger.jsonl': future }))
  assert.equal(result.ok, true)
  assert.equal(result.summary.ignoredLedgerEntries, 4)
  assert.equal(result.summary.ledgerThrough, 200000)
  const boundary = await checkRun(await fixture(t, { 'ledger.jsonl': [{ ...future.at(-1), at: 200000 }] }))
  assert.equal(boundary.rows.find(row => row.check === 'recorded operational errors').status, 'FAIL')
})

test('rejection workload normally produces distinct findings and can deliberately repeat exactly', () => {
  let previous
  const keys = new Set()
  for (let revision = 1; revision <= 20; revision++) {
    const text = rejectionText({ previous, revision })
    assert.notEqual(text, previous)
    keys.add(failureKey('user', text))
    assert.equal(rejectionText({ previous: text, revision: revision + 1, repeat: true }), text)
    previous = text
  }
  assert.equal(keys.size, 20)
  assert.ok(rejectionText({ repeat: true }))
})

test('pure reminders require timely wakes and a completed reply naming the right promise', async t => {
  const promise = { id: 'p', outcome: 'drink water reminder-1', status: 'delivered', dueAt: new Date(0).toISOString(),
    wakeAcceptedAt: new Date(1000).toISOString(), wakeRequestId: 'batch' }
  const events = [{ seq: 1, type: 'turn/start', data: { turn: 2 } },
    { seq: 2, type: 'user/message', data: { source: { rpcId: 'batch' } } },
    { seq: 3, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'drink water reminder-1' }] } } },
    { seq: 4, type: 'turn/end', time: 2000, data: { turn: 2 } }]
  const changes = { 'snapshot.json': { at: 200000, tasks: { items: [], reminders: [promise] }, works: { items: [] },
    facts: { entries: [] }, views: {}, wakeReplies: promiseWakeReplies(events, [promise]) },
    'ledger.jsonl': [{ kind: 'chat', id: 'request', expect: { type: 'promise', pure: true, marker: 'reminder-1' } }] }
  assert.equal((await checkRun(await fixture(t, changes))).ok, true)
  for (const broken of [ { ...promise, wakeAcceptedAt: new Date(61000).toISOString() }, { ...promise, wakeAcceptedAt: undefined } ]) {
    const snapshot = { ...changes['snapshot.json'], tasks: { items: [], reminders: [broken] } }
    assert.equal((await checkRun(await fixture(t, { ...changes, 'snapshot.json': snapshot }))).ok, false)
  }
  for (const reply of [[], [{ promiseId: 'p', requestId: 'batch', at: 1000, text: 'wrong reminder-2' }],
    [{ promiseId: 'p', requestId: 'batch', at: 61000, text: 'reminder-1' }]]) {
    assert.equal((await checkRun(await fixture(t, { ...changes, 'snapshot.json': { ...changes['snapshot.json'], wakeReplies: reply } }))).ok, false)
  }
  const withdrawn = { ...changes['snapshot.json'], tasks: { items: [], reminders: [{ ...promise, status: 'withdrawn' }] }, wakeReplies: [] }
  assert.equal((await checkRun(await fixture(t, { ...changes, 'snapshot.json': withdrawn }))).ok, true)
  assert.equal(reminderDueOutsideQuietHours('2026-11-20T01:00:00Z', { quietFrom: 23, quietTo: 8 }), Date.parse('2026-11-20T08:00:00Z'))
})

test('terminal task, delivered promise and corrected current memory pass with retained history', async (t) => {
  const dir = await fixture(t, {
    'snapshot.json': { at: 200000, tasks: { items: [{ id: 'task', goal: 'marker', status: 'done', runIds: ['run'],
      dispatch: { runId: 'run', requestId: 'request', sessionId: 'session' },
      cards: [{ id: 'card', kind: 'delivery', sourceId: 'source', decision: { actionId: 'accept' } }],
      promises: [{ id: 'p', outcome: 'reminder', status: 'delivered', dueAt: new Date(0).toISOString() }] }] },
    works: { items: [{ id: 'run', taskId: 'task', session: 'session', active: true }] },
    facts: { entries: [{ id: 'fact', versions: [{ status: 'active', text: 'tea old' }, { status: 'active', text: 'tea new' }] }] },
    views: { 'USER.md': 'tea new' }, bootstrap: 'tea new', workerSessions: [] },
    'ledger.jsonl': [{ kind: 'chat', id: 'request', expect: { type: 'task', marker: 'marker' } },
      { kind: 'memory_expectation', key: 'tea', status: 'active', text: 'tea new', absent: ['tea old'] }],
  })
  assert.equal((await checkRun(dir)).ok, true)
})

test('checker catches lost tasks, double dispatch, stale cards, overdue promises, revoked views and pending replies', async (t) => {
  const dir = await fixture(t, {
    'snapshot.json': { at: 200000, tasks: { items: [{ id: 't', status: 'done', runIds: ['r', 'r2'], currentCardId: 'b',
      dispatch: { runId: 'r', sessionId: 's', requestId: 'q' }, cards: [
        { id: 'a', sourceId: 'x', kind: 'delivery' }, { id: 'b', sourceId: 'y', kind: 'delivery' },
        { id: 'c', decision: { replyStatus: 'pending' } }],
      promises: [{ id: 'p', status: 'open', dueAt: new Date(0).toISOString() }] }] }, works: { items: [] },
    facts: { entries: [] }, views: { 'USER.md': 'tea old' }, bootstrap: 'tea old', workerSessions: [] },
    'ledger.jsonl': [{ kind: 'chat', id: 'missing', expect: { type: 'task', marker: 'missing' } },
      { kind: 'memory_expectation', key: 'tea', text: 'tea old', status: 'revoked' }],
  })
  const result = await checkRun(dir)
  assert.equal(result.ok, false)
  for (const check of ['open card uniqueness', 'stale cards', 'single dispatch identity', 'requested Tasks / live runs',
    'overdue promise wake', 'memory current views', 'pending replies flushed']) {
    assert.equal(result.rows.find((r) => r.check === check).status, 'FAIL', check)
  }
})

test('growth uses all file sizes and does not fit RSS across restarts', async (t) => {
  assert.equal(slope([[0, 0], [60000, 100], [120000, 200]]), 100)
  assert.equal(slope([[0, 3]]), null)
  const metrics = [0, 1, 2].map((n) => ({ at: n * 60000, files: { log: n * 1000 },
    processes: { main: { pid: n ? 2 : 1, rss: n * 100 } } }))
  const result = await checkRun(await fixture(t, { 'metrics.jsonl': metrics }), { fileBytesPerMinute: 999 })
  assert.equal(result.rows.find((r) => r.check === 'growth thresholds').status, 'FAIL')
  assert.equal(result.slopes.processes.find((p) => p.role === 'main').samples, 0)
})

test('RSS excludes exactly the first three samples of each PID, not three from each analysis window', async (t) => {
  const metrics = Array.from({ length: 12 }, (_, n) => ({ at: n * 60000, files: {},
    processes: { main: { pid: n < 5 ? 1 : 2, rss: n < 8 ? n * 1000000 : 8000000 + (n - 8) * 100 } } }))
  const result = await checkRun(await fixture(t, { 'metrics.jsonl': metrics }), { window: 3 })
  const main = result.slopes.processes.find(p => p.role === 'main')
  assert.equal(main.samples, 3)
  assert.equal(main.bytesPerMinute, 100)
})

test('memory matches stable marker/value tokens, rejects duplicate current records and stale bootstrap', async (t) => {
  const snapshot = { at: 200000, tasks: { items: [] }, works: { items: [] }, workerSessions: [],
    facts: { entries: [{ id: 'fact', versions: [{ status: 'active', text: 'tea: 偏好 jade tea' }] }] },
    views: { 'USER.md': 'tea: 偏好 jade tea' }, bootstrap: 'tea: 偏好 jade tea' }
  const ledger = [{ kind: 'memory_expectation', key: 'tea:', status: 'active', text: 'tea: I prefer jade tea',
    match: ['tea:', 'jade tea'], absent: ['amber tea'] }]
  const dir = await fixture(t, { 'snapshot.json': snapshot, 'ledger.jsonl': ledger })
  assert.equal((await checkRun(dir)).ok, true)
  snapshot.facts.entries.push({ id: 'other', versions: [{ status: 'active', text: 'tea: jade tea' }] })
  snapshot.bootstrap += '\ntea: amber tea'
  await writeFile(join(dir, 'snapshot.json'), JSON.stringify(snapshot))
  const row = (await checkRun(dir)).rows.find((r) => r.check === 'memory current views')
  assert.equal(row.status, 'FAIL')
  assert.match(row.details, /active=2/)
  assert.match(row.details, /old text still in bootstrap/)
})

test('malformed persisted input fails loudly', async (t) => {
  const dir = await fixture(t)
  await writeFile(join(dir, 'snapshot.json'), '{broken')
  await assert.rejects(checkRun(dir), SyntaxError)
})

test('a persisted requested task without a dispatch is not a live task', async (t) => {
  const dir = await fixture(t, { 'snapshot.json': { at: 200000, tasks: { items: [{ id: 't', goal: 'marker', status: 'draft' }] },
    works: { items: [] }, facts: { entries: [] }, views: {}, workerSessions: [] },
  'ledger.jsonl': [{ kind: 'chat', id: 'request', expect: { type: 'task', marker: 'marker' } }] })
  const row = (await checkRun(dir)).rows.find((r) => r.check === 'requested Tasks / live runs')
  assert.equal(row.status, 'FAIL')
  assert.match(row.details, /no dispatch\/live run/)
})

test('chat waits for the consumed user message and its own turn, not inbox admission or an unrelated wake', () => {
  const events = [
    { seq: 0, type: 'turn/start', data: { turn: 1 } },
    { seq: 1, type: 'agent/inbox/spliced', data: { inserted: [{ source: { rpcId: 'user' } }] } },
    { seq: 2, type: 'turn/end', data: { turn: 1 } },
    { seq: 3, type: 'turn/start', data: { turn: 2 } },
    { seq: 4, type: 'user/message', data: { source: { rpcId: 'wake' } } },
    { seq: 5, type: 'turn/end', data: { turn: 2 } },
    { seq: 6, type: 'turn/start', data: { turn: 3 } },
    { seq: 7, type: 'user/message', data: { source: { rpcId: 'user' } } },
    { seq: 8, type: 'turn/end', data: { turn: 3 } },
  ]
  assert.equal(completedChatTurn([], 'user'), undefined)
  assert.equal(completedChatTurn(events.slice(0, 6), 'user'), undefined)
  assert.equal(completedChatTurn(events.slice(0, 8), 'user'), undefined)
  assert.equal(completedChatTurn(events, 'user').seq, 8)
  assert.equal(completedChatTurn(events, 'user', 8), undefined)
})
