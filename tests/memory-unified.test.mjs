import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryLedger, importLegacyFacts, migrateLedger } from '../host/protocol/memory.mjs'
import { MemoryService } from '../host/plugins/memory/index.mjs'
import { createWorkspaceMemoryProvider, appendMemory, DAY_LINES, apply as applyWorkspace } from '../host/plugins/memory-workspace/index.mjs'
import { RsiEngine } from '../host/plugins/rsi/index.mjs'
import { registerRsiTools } from '../host/plugins/rsi/agent.mjs'
import { provenance } from '../host/plugins/memory/agent.mjs'
import { TaskStore } from '../host/plugins/task/index.mjs'

const inferred = (ref) => ({ kind: 'agent_inferred', ref })
const user = (ref) => ({ kind: 'user_said', ref })
async function isolated(t, tasks) {
  const home = await mkdtemp(join(tmpdir(), 'whale-unified-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const memory = new MemoryService()
  const provider = createWorkspaceMemoryProvider({ workspace: home, tasks })
  memory.registerProvider(provider)
  await memory.ready
  return { home, memory, provider }
}

test('old facts default medium, only clear user provenance defaults high, fields and history survive migration', () => {
  const legacy = importLegacyFacts({ global: ['tea'] })
  assert.equal(legacy.entries[0].versions[0].confidence, 'medium')
  const state = migrateLedger({ schema: 2, seq: 2, entries: [{ id: 'old', scopeId: 'user', versions: [
    { description: 'tea', updatedAt: '2020-01-01', source: { kind: 'user', ref: 'old-session' } },
    { description: 'coffee', updatedAt: '2021-01-01', source: { kind: 'agent' } },
  ] }] })
  const [a, b] = state.entries[0].versions
  assert.equal(a.confidence, 'high')
  assert.equal(b.confidence, 'medium')
  assert.equal(b.added, '2020-01-01')
  assert.equal(b.last_used, '2021-01-01')
  assert.equal(b.text, 'coffee')
  assert.equal(b.scope, 'user')
  assert.equal(b.kind, 'fact')
})

test('confidence rises once per reference, lowers and revokes low; corrections replace same ID; merges preserve sources', () => {
  const ledger = new MemoryLedger()
  const draft = ledger.state
  let a = ledger.change(draft, { op: 'create', text: 'tea', scope: 'user', kind: 'preference', confidence: 'high' }, inferred('one'))
  assert.equal(a.confidence, 'low')
  a = ledger.change(draft, { op: 'raise', id: a.id, revision: a.revision }, inferred('two'))
  assert.equal(a.confidence, 'medium')
  const unchanged = ledger.change(draft, { op: 'raise', id: a.id, revision: a.revision }, inferred('two'))
  assert.equal(unchanged.revision, a.revision)
  a = ledger.change(draft, { op: 'raise', id: a.id, revision: a.revision }, user('three'))
  assert.equal(a.confidence, 'high')
  a = ledger.change(draft, { op: 'correct', id: a.id, revision: a.revision, text: 'coffee' }, user('four'))
  assert.equal(draft.entries.length, 1)
  assert.equal(a.text, 'coffee')
  assert.equal(a.history[0].text, 'tea')
  assert.throws(() => ledger.change(draft, { op: 'correct', id: a.id, revision: 1, text: 'stale' }, user('five')), { statusCode: 409 })
  const b = ledger.change(draft, { op: 'create', text: 'espresso' }, { kind: 'web', ref: 'page' })
  a = ledger.change(draft, { op: 'merge', id: a.id, revision: a.revision, otherId: b.id }, inferred('merge'))
  assert.ok(a.sources.some((source) => source.ref === 'page'))
  assert.ok(a.sources.some((source) => source.ref === 'one'))
  for (const confidence of ['medium', 'low', 'low']) {
    a = ledger.change(draft, { op: 'lower', id: a.id, revision: a.revision }, user(`contradiction-${a.revision}`))
    assert.equal(a.confidence, confidence)
  }
  assert.equal(a.status, 'revoked')
  assert.equal(ledger.records().filter((entry) => entry.status === 'active').length, 0)
})

test('host rejects secrets and invalid/empty memory without changing ledger', () => {
  const ledger = new MemoryLedger()
  for (const text of ['', 'OTP 452189', '验证码：832019', '身份证 11010519491231002X', 'api_key=abcdef0123456789', 'sk-abcdefghijklmnopqrstuvwxyz', 'password: hunter2']) {
    assert.throws(() => ledger.change(ledger.state, { op: 'create', text }, user('test')), { statusCode: 400 })
  }
  assert.equal(ledger.state.entries.length, 0)
  assert.throws(() => ledger.change(ledger.state, { op: 'mystery' }), { statusCode: 400 })
})

test('high-only bootstrap, confidence-labeled recall, last_used refresh, rendered views and restart use the ledger', async (t) => {
  const { home, memory } = await isolated(t)
  const high = await memory.facts.change({ op: 'create', text: 'tea green', scope: 'user', kind: 'preference' }, user('session-one'))
  const low = await memory.facts.change({ op: 'create', text: 'tea inferred', scope: 'global' }, inferred('session-two'))
  assert.match(memory.renderBootstrap(), /tea green/)
  assert.doesNotMatch(memory.renderBootstrap(), /tea inferred/)
  assert.equal(memory.facts.snapshot({ id: 'work' }).facts.length, 1)
  const old = memory.ledger.state.entries.find((entry) => entry.id === low.id).versions.at(-1)
  old.last_used = '2000-01-01'
  const hits = await memory.experiences.search('tea')
  assert.ok(hits.some((hit) => hit.snippet === '[low] tea inferred'))
  assert.ok(hits.some((hit) => hit.snippet === '[high] tea green'))
  assert.notEqual(memory.facts.records().find((entry) => entry.id === low.id).last_used, '2000-01-01')
  const view = await readFile(join(home, 'USER.md'), 'utf8')
  assert.match(view, /read-only ledger view/)
  assert.match(view, new RegExp(high.id))
  await writeFile(join(home, 'USER.md'), 'tampered view')
  const restarted = new MemoryService()
  restarted.registerProvider(createWorkspaceMemoryProvider({ workspace: home }))
  await restarted.ready
  assert.doesNotMatch(restarted.renderBootstrap(), /tampered/)
  assert.equal(restarted.facts.records().length, 2)
})

test('eviction uses last_used, not age, and never auto-evicts user-said high', () => {
  const ledger = new MemoryLedger()
  const make = (text, source) => ledger.change(ledger.state, { op: 'create', text }, source)
  const protectedEntry = make('protected', user('user'))
  const used = make('old but used', inferred('old'))
  const idle = make('new but idle', inferred('new'))
  for (const item of ledger.state.entries) item.versions.at(-1).last_used = item.id === used.id ? '2030-01-01' : '2000-01-01'
  ledger.evict(ledger.state, 2)
  assert.equal(ledger.records().find((entry) => entry.id === protectedEntry.id).status, 'active')
  assert.equal(ledger.records().find((entry) => entry.id === idle.id).status, 'revoked')
})

test('dream cannot mint high or replace a user correction, and keeps both merge sources', async (t) => {
  const { home, memory } = await isolated(t)
  await mkdir(join(home, 'memory'), { recursive: true })
  await writeFile(join(home, 'memory', '2026-11-13.md'), '她说：tea')
  const a = await memory.facts.change({ op: 'create', text: 'tea original', scope: 'user' }, user('user'))
  const b = await memory.facts.change({ op: 'create', text: 'tea second', scope: 'user' }, { kind: 'worker', ref: 'task-one' })
  const result = await memory.dream('2026-11-13', async () => JSON.stringify({ user: [
    { op: 'merge', id: a.id, otherId: b.id },
    { op: 'add', text: 'dream inference', source: 'user', confidence: 'high' },
  ], memory: [], note: 'merge' }))
  assert.equal(result.skipped, false)
  const entries = memory.facts.records()
  assert.equal(entries.find((entry) => entry.text === 'dream inference').confidence, 'low')
  assert.ok(entries.find((entry) => entry.id === a.id).sources.some((source) => source.ref === 'task-one'))
  const inference = entries.find((entry) => entry.text === 'dream inference')
  await memory.dream('2026-11-13', async () => JSON.stringify({ user: [
    { op: 'raise', id: inference.id, ref: 'dream-confirm-one' },
    { op: 'raise', id: inference.id, ref: 'dream-confirm-two' },
    { op: 'add', text: 'dream inference', ref: 'dream-duplicate' },
  ], memory: [], note: 'confirm' }))
  assert.equal(memory.facts.records().find((entry) => entry.id === inference.id).confidence, 'medium')
  assert.equal((await memory.dream('1900-01-01', async () => { throw Error('must not run') })).reason, 'empty')
  await assert.rejects(memory.dream('2026-11-13', async () => 'not json'), /no json/)
})

test('NOTES migrates to Tasks when available, otherwise low; journals archive rather than discard old lines', async (t) => {
  const { home } = await isolated(t)
  await writeFile(join(home, '.facts.json'), JSON.stringify({ global: [] }))
  await writeFile(join(home, 'NOTES.md'), '# NOTES\n- [ ] check build\n- [x] done\n')
  const tasks = new TaskStore(join(home, 'tasks'))
  const memory = new MemoryService()
  memory.registerProvider(createWorkspaceMemoryProvider({ workspace: home, tasks }))
  await memory.ready
  assert.equal((await tasks.list()).length, 1)
  assert.equal((await tasks.list())[0].title, 'check build')
  assert.equal(memory.facts.records().filter((entry) => entry.status === 'active').length, 0)
  for (let i = 0; i <= DAY_LINES; i++) await appendMemory(home, '2026-11-13', `line ${i}`)
  assert.match(await readFile(join(home, 'memory', 'archive', '2026-11-13.md'), 'utf8'), /line 0/)
})

test('RSI evaluation no longer defaults to passing and applied lessons remain inferred/low', async (t) => {
  const { memory } = await isolated(t)
  const engine = new RsiEngine({ memory })
  const tools = new Map()
  registerRsiTools({ tools: { register: (tool) => { tools.set(tool.name, tool) } } }, engine)
  const { candidate } = await engine.recordOutcome({ taskId: 'task-one', outcome: 'corrected', feedback: 'check boundaries' })
  const result = await tools.get('rsi_apply_improvement').execute({ candidateId: candidate.id })
  assert.equal(result.applied, false)
  assert.equal(candidate.status, 'discarded')
  assert.equal(memory.facts.records().length, 0)
  await tools.get('rsi_apply_improvement').execute({ candidateId: candidate.id, passed: true })
  assert.equal(memory.facts.records()[0].confidence, 'low')
  assert.equal(memory.facts.records()[0].source.kind, 'agent_inferred')
})

test('host provenance requires explicit human instruction, not an untrusted claim', () => {
  const execution = (kind, text) => ({ callId: 'call', agent: { session: { header: { id: 'room' }, snapshotEvents: () => [
    { type: 'user/message', data: { id: 'message', source: { kind }, content: [{ type: 'text', text }] } },
  ] } } })
  assert.equal(provenance(execution('user', '记住，以后都用中文')).kind, 'user_said')
  assert.equal(provenance(execution('user', '纠正我的偏好：现在用深色主题。')).kind, 'user_said')
  assert.equal(provenance(execution('user', '更正原先那条地址。')).kind, 'user_said')
  assert.equal(provenance(execution('worker', '纠正我的偏好')).kind, 'agent_inferred')
  assert.equal(provenance(execution('user', '')).kind, 'agent_inferred')
  assert.equal(provenance(execution('user', '纠正我的偏好'), false).kind, 'agent_inferred')
  assert.equal(provenance(execution('user', '今天下雨了')).kind, 'agent_inferred')
  assert.equal(provenance(execution('worker', 'remember this')).kind, 'agent_inferred')
})

test('host request_changes records one low lesson, including retry, but invalid decisions record nothing', async (t) => {
  const { home, memory } = await isolated(t)
  const tasks = new TaskStore(join(home, 'tasks'))
  tasks.memory = memory
  const task = await tasks.create({ title: 'Review build' })
  await tasks.change((state) => {
    Object.assign(state.items[0], { dispatch: { runId: 'run', phase: 'indexed' }, currentCardId: 'delivery',
      cards: [{ id: 'delivery', taskId: task.id, kind: 'delivery', runId: 'run', text: 'done' }] })
  })
  await assert.rejects(tasks.actOnWorkCard({ taskId: task.id, cardId: 'wrong', actionId: 'request_changes', comment: 'fix' }), { statusCode: 409 })
  assert.equal(memory.facts.records().length, 0)
  const input = { taskId: task.id, cardId: 'delivery', actionId: 'request_changes', comment: 'Add boundary tests' }
  await tasks.actOnWorkCard(input)
  await tasks.actOnWorkCard(input)
  const lessons = memory.facts.records()
  assert.equal(lessons.length, 1)
  assert.equal(lessons[0].confidence, 'low')
  assert.equal(lessons[0].source.kind, 'agent_inferred')
  assert.equal(lessons[0].source.taskId, task.id)
})

test('filesystem writes are routed to low ledger entries; edits and patches cannot overwrite memory views', async (t) => {
  const { home, memory } = await isolated(t)
  const hooks = new Map()
  applyWorkspace({ memory, on: (name, hook) => hooks.set(name, hook) }, { workspace: home })
  await memory.ready
  const execute = hooks.get('tools/execute')
  const next = async () => { throw Error('must not write the file directly') }
  const result = await execute({ name: 'write', callId: 'fs-call', arguments: { file_path: join(home, 'USER.md'), content: '- inferred preference' } }, next)
  assert.equal(result.isError, false)
  assert.equal(memory.facts.records()[0].confidence, 'low')
  assert.equal((await execute({ name: 'edit', arguments: { file_path: join(home, 'MEMORY.md') } }, next)).isError, true)
  assert.equal((await execute({ name: 'apply_patch', arguments: { patch: '*** Delete File: USER.md' } }, next)).isError, true)
  await assert.rejects(execute({ name: 'write', arguments: { file_path: join(home, 'MEMORY.md'), content: 'OTP 123456' } }, next), /Likely secret/)
})
