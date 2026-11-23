import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryService } from '../host/plugins/memory/index.mjs'
import { createWorkspaceMemoryProvider } from '../host/plugins/memory-workspace/index.mjs'
import { prepareMemoryChange } from '../host/protocol/memory.mjs'
import { normalizeArtifactRefs } from '../host/protocol/task.mjs'
import { WorkerRegistry } from '../host/plugins/worker/registry.mjs'
import { WorkStore } from '../host/plugins/worker/store.mjs'

const user = { kind: 'user_said', ref: 'web:memory' }
const agent = { kind: 'agent_inferred', sessionId: 'room', ref: 'call-42' }

test('explicit re-add reuses corrected and revoked history; repeated revoke is idempotent across restart', async (t) => {
  const { open } = await isolated(t)
  const mem = open()
  const first = await mem.facts.change({ op: 'create', text: 'Prefer jade tea' }, user)
  const corrected = await mem.facts.change({ op: 'correct', id: first.id, revision: first.revision, text: 'Prefer amber tea' }, user)
  const restored = await mem.facts.change({ op: 'create', text: 'Prefer jade tea' }, user)
  assert.equal(restored.id, first.id)
  assert.equal(restored.revision, corrected.revision + 1)
  const revoked = await mem.facts.change({ op: 'revoke', id: first.id, revision: restored.revision }, user)
  const repeat = await mem.facts.change({ op: 'revoke', id: first.id, revision: restored.revision }, user)
  assert.equal(repeat.outcome, 'already_revoked')
  assert.equal(repeat.revision, revoked.revision)
  const inferred = await mem.facts.change({ op: 'correct', id: first.id, revision: revoked.revision, text: 'Prefer jade tea' }, agent)
  assert.equal(inferred.outcome, 'revoked')
  const revived = await mem.facts.change({ op: 'correct', id: first.id, revision: revoked.revision, text: 'Prefer jade tea' }, user)
  const restarted = open()
  assert.deepEqual(restarted.facts.list(), ['Prefer jade tea'])
  assert.equal(restarted.facts.records().length, 1)
  assert.equal(restarted.facts.records()[0].revision, revived.revision)
  assert.deepEqual(revived.history.map(v => v.status), ['active', 'active', 'active', 'revoked', 'active'])
  await assert.rejects(mem.facts.change({ op: 'correct', id: 'missing', revision: 1, text: 'test' }, user), /not found/)
  await assert.rejects(mem.facts.change({ op: 'correct', id: first.id, revision: 1, text: 'stale' }, user), /reload/)
})

test('correcting to an existing active value links identities without duplicate active facts', async () => {
  const mem = new MemoryService()
  const first = await mem.facts.change({ op: 'create', text: 'Prefer jade tea' }, user)
  const other = await mem.facts.change({ op: 'create', text: 'Prefer amber tea' }, user)
  const result = await mem.facts.change({ op: 'correct', id: other.id, revision: other.revision, text: 'Prefer jade tea' }, user)
  assert.equal(result.id, first.id)
  assert.equal(mem.facts.records().filter(e => e.status === 'active').length, 1)
  assert.equal(mem.facts.records().find(e => e.id === other.id).mergedInto, first.id)
  assert.equal((await mem.facts.change({ op: 'create', text: 'Prefer jade tea' }, user)).id, first.id)
})

async function isolated(t) {
  const home = await mkdtemp(join(tmpdir(), 'whale-ledger-'))
  const services = []
  t.after(async () => {
    await Promise.all(services.map((service) => service.ready))
    for (const service of services) service.dispose()
    await rm(home, { recursive: true, force: true })
  })
  const open = () => {
    const service = new MemoryService()
    services.push(service)
    service.registerProvider(createWorkspaceMemoryProvider({ workspace: home }))
    return service
  }
  return { home, open }
}

test('legacy facts migrate with stable identity; corrections are revision checked, durable, searchable, and cannot be silently resurrected', async (t) => {
  const { home, open } = await isolated(t)
  await writeFile(join(home, '.facts.json'), JSON.stringify({ global: ['Release color is copper.'] }))
  const mem = open()
  const [first] = mem.facts.records()
  assert.equal(first.source.kind, 'agent_inferred')
  assert.equal(first.confidence, 'medium')
  assert.equal(open().facts.records()[0].id, first.id)
  const edit = { op: 'correct', id: first.id, revision: 1, name: 'Release color', description: 'Release color is titanium.' }
  const [winner, stale] = await Promise.allSettled([mem.facts.change(edit, user), mem.facts.change(edit, user)])
  assert.equal(winner.value.revision, 2)
  assert.equal(stale.reason.statusCode, 409)
  const [hit] = await mem.experiences.search('titanium')
  assert.equal(hit.id, first.id)
  assert.equal(hit.revision, 2)
  assert.deepEqual(hit.provenance, user)
  await mem.facts.merge('global', ['Release color is copper.'], agent)
  assert.deepEqual(mem.facts.list(), ['Release color is titanium.'])
  await mem.facts.change({ op: 'revoke', id: first.id, revision: 2 }, user)
  const restarted = open()
  assert.deepEqual(restarted.facts.list(), [])
  assert.deepEqual(await restarted.experiences.search('titanium'), [])
  const [entry] = restarted.facts.records()
  assert.equal(entry.status, 'revoked')
  assert.deepEqual(entry.history.map((v) => v.revision), [1, 2, 3])
  const before = restarted.facts.snapshot({ id: 'work' })
  assert.equal(before.facts.length, 0)
  assert.doesNotMatch(restarted.facts.updates({ id: 'work' }, winner.value.seq).lines.join(), /titanium|copper/)
})

test('conclusions link to the exact existing delivery and an optional artifact; correction preserves link history', async (t) => {
  const { open } = await isolated(t)
  const mem = open()
  const tasks = { get: async (id) => id === 'task-1' ? { cards: [
    { id: 'question', kind: 'question' },
    { id: 'prior', kind: 'delivery', artifactRefs: [{ path: 'report' }] },
    { id: 'current', kind: 'delivery', artifactRefs: [{ path: 'new-report' }] },
  ] } : null }
  const evidence = { taskId: 'task-1', cardId: 'prior', artifactPath: 'report' }
  const params = { op: 'create', scopeId: 'task-1', name: 'Build', description: 'Two assertions passed.', evidence }
  for (const bad of [{ ...evidence, cardId: 'question' }, { ...evidence, artifactPath: 'new-report' }]) {
    await assert.rejects(prepareMemoryChange({ ...params, evidence: bad }, tasks), { statusCode: 400 })
  }
  const conclusion = await mem.facts.change(await prepareMemoryChange(params, tasks), agent)
  assert.deepEqual((await mem.experiences.search('assertions'))[0].evidence, evidence)
  const fix = await mem.facts.change({ op: 'correct', id: conclusion.id, revision: 1, name: 'Build', description: 'Report only covers smoke tests.' }, user)
  assert.equal(fix.evidence, undefined)
  assert.deepEqual(fix.history[0].evidence, evidence)
})

test('a failed write does not update the effective fact or notify Workers', async () => {
  const mem = new MemoryService()
  mem.registerProvider({ saveFactLedger: async () => { throw Error('disk full') } })
  let notified = false
  mem.facts.onChange(() => { notified = true })
  await assert.rejects(mem.facts.change({ op: 'create', name: 'test', description: 'Not persisted.' }, user), /disk full/)
  assert.deepEqual(mem.facts.records(), [])
  assert.deepEqual(mem.facts.list(), [])
  assert.equal(notified, false)
})

test('scoped Worker update retries the original batch after restart with no duplicate send after history confirmation', async (t) => {
  const { home, open } = await isolated(t)
  let mem = open()
  const store = new WorkStore(home)
  const opts = { target: 'host', driver: 'dsh', goal: 'test', memorySeq: 0 }
  await store.track({ ...opts, id: 'work-1', taskId: 'task-1', session: 'same-session' })
  await store.track({ ...opts, id: 'work-2', taskId: 'task-2', session: 'unrelated-session' })
  const sent = []
  let fail = true
  let recoveredReceipt
  const initialize = (workStore) => {
    const reg = new WorkerRegistry(workStore)
    reg.registerDriver({
      kind: 'dsh', capabilities: { followup: true },
      async spawn() {}, async read() {}, async abort() {},
      async hasDispatchReceipt({ promptRequestId }) { return recoveredReceipt === promptRequestId },
      async send(handle, text, input) {
        sent.push({ session: handle.sessionId, text, requestId: input.requestId })
        if (fail) throw Error('response lost')
        return { accepted: true }
      },
    })
    return [reg, reg.setMemory(mem)]
  }
  const [original, dispose] = initialize(store)
  const first = await mem.facts.change({ op: 'create', scopeId: 'task-1', name: 'Label', description: 'Copper' }, user)
  await original.memoryFlush
  assert.equal(sent.length, 1)
  assert.equal(sent[0].session, 'same-session')
  assert.equal((await store.list())[0].pendingMemory.seq, first.seq)
  dispose()
  mem = open()
  recoveredReceipt = sent[0].requestId
  fail = false
  const [restart, cleanup] = initialize(new WorkStore(home))
  t.after(cleanup)
  await restart.flushMemory()
  assert.equal(sent.length, 1)
  assert.equal((await store.list())[0].pendingMemory, undefined)
  const revoked = await mem.facts.change({ op: 'revoke', id: first.id, revision: 1 }, user)
  await restart.flushMemory()
  assert.equal(sent.length, 2)
  assert.equal(sent[1].session, 'same-session')
  assert.match(sent[1].text, /已撤回/)
  assert.doesNotMatch(sent[1].text, /Copper/)
  assert.equal((await store.list())[0].memorySeq, revoked.seq)
})

test('delivery evidence preserves typed counts without promoting malformed numbers', () => {
  const evidence = { kind: 'patch', files: 1, added: 2, removed: 0 }
  const testEvidence = { kind: 'test', passed: 4, failed: 1, skipped: 2 }
  const recording = { kind: 'recording', passed: 2, failed: 0, skipped: 0 }
  assert.deepEqual(normalizeArtifactRefs([
    { path: 'fix.patch', evidence }, { path: 'test.txt', evidence: testEvidence }, { path: 'demo.mp4', evidence: recording },
    { path: 'bad.txt', evidence: { kind: 'test', passed: '99', failed: -1, skipped: 0 } },
  ]), [{ path: 'fix.patch', evidence }, { path: 'test.txt', evidence: testEvidence }, { path: 'demo.mp4', evidence: recording },
    { path: 'bad.txt' }])
})
