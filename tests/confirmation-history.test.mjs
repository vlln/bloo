import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryService } from '../host/plugins/memory/index.mjs'
import { handleWorkHttp } from '../host/lib/work-http.mjs'
import {
  bindConfirmationHistory, createConfirmationGate, decideConfirmation, decidedConfirmations, pendingConfirmations,
} from '../host/protocol/confirmation.mjs'

const grant = (id) => ({ id, kind: 'connector', name: `Docs ${id}`, transport: 'mcp', entrypoint: 'npx docs-mcp' })

function raise(gate, id, events) {
  return gate.run({ name: 'capability_register', args: grant(id),
    execution: { agent: { followup: (message) => events.push(message.content[0].text) } },
    effect: { category: 'capability-grant', prepare: (args) => args, version: () => 1, reject: async () => {} },
    invoke: async () => ({ ok: true }),
  })
}

async function http(memory, method = 'GET', input) {
  let status, body
  const res = { writeHead: (code) => { status = code }, end: (text) => { body = JSON.parse(text) } }
  await handleWorkHttp({ method }, res, new URL('http://host/whale/work/confirmations'), { memory, readBody: async () => input })
  return { status, ...body }
}

test('decided confirmations keep their final state across reloads and host restarts', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'confirmation-history-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const file = join(home, 'confirmations', 'history.jsonl')
  const memory = new MemoryService()
  bindConfirmationHistory(memory, file)
  const gate = createConfirmationGate({ memory })
  const events = []
  const [approved, rejected, expired] = [await raise(gate, 'a', events), await raise(gate, 'b', events), await raise(gate, 'c', events)]

  const before = await http(memory)
  assert.deepEqual(before.cards.map(({ cardId }) => cardId), [approved.cardId, rejected.cardId, expired.cardId])
  assert.deepEqual(before.history, [])
  assert.ok(before.cards.every(({ raisedAt }) => !Number.isNaN(Date.parse(raisedAt))))

  assert.equal((await http(memory, 'POST', { cardId: approved.cardId, approve: true })).status, 200)
  assert.equal((await http(memory, 'POST', { cardId: rejected.cardId, approve: false })).status, 200)
  gate.dispose()
  await new Promise(setImmediate)
  assert.equal((await http(memory, 'POST', { cardId: approved.cardId, approve: true })).status, 409, 'a decided card is single-use')
  assert.equal((await http(memory, 'POST', { cardId: expired.cardId, approve: true })).status, 409, 'a lapsed card cannot be approved')

  // A page reload asks the same host again: nothing pending, the three cards with how they ended.
  const reloaded = await http(memory)
  assert.deepEqual(reloaded.cards, [])
  assert.deepEqual(reloaded.history.map(({ card, status }) => [card.cardId, status]),
    [[approved.cardId, 'approved'], [rejected.cardId, 'rejected'], [expired.cardId, 'gone']])
  for (const { card, raisedAt, decidedAt } of reloaded.history) {
    assert.equal(card.tool, 'capability_register')
    assert.equal(card.summary.key, 'confirmation.capability.grant')
    assert.equal(JSON.parse(card.detail).kind, 'connector')
    assert.ok(Date.parse(decidedAt) >= Date.parse(raisedAt))
  }
  assert.equal((await stat(file)).mode & 0o777, 0o600)

  // A host restart loses the in-memory pending map; a card left open by the old process is shown as lapsed.
  const stale = createConfirmationGate({ memory })
  const open = await raise(stale, 'd', events)
  const restarted = new MemoryService()
  bindConfirmationHistory(restarted, file)
  assert.deepEqual(pendingConfirmations(restarted), [])
  assert.deepEqual(decidedConfirmations(restarted).map(({ card, status }) => [card.cardId, status]),
    [[approved.cardId, 'approved'], [rejected.cardId, 'rejected'], [expired.cardId, 'gone'], [open.cardId, 'gone']])
  assert.throws(() => decideConfirmation(restarted, { cardId: open.cardId, approve: true }), /no longer pending/)
  stale.dispose()

  // A damaged line is skipped instead of hiding the rest; an unwritable journal never blocks a decision.
  await writeFile(file, `${await readFile(file, 'utf8')}{"event":"raised"\n`)
  const tolerant = new MemoryService()
  bindConfirmationHistory(tolerant, file)
  assert.equal(decidedConfirmations(tolerant).length, 4)
  const detached = new MemoryService()
  bindConfirmationHistory(detached, join(file, 'not-a-directory', 'history.jsonl'))
  const last = createConfirmationGate({ memory: detached })
  t.after(() => last.dispose())
  const card = await raise(last, 'e', events)
  decideConfirmation(detached, { cardId: card.cardId, approve: true })
  await new Promise(setImmediate)
  assert.deepEqual(decidedConfirmations(detached).map(({ status }) => status), ['approved'])
  assert.match(events.at(-1), /"status":"executed"/)
})

test('the journal keeps the latest 200 decided cards and lists the latest 50', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'confirmation-history-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const file = join(home, 'history.jsonl')
  const memory = new MemoryService()
  bindConfirmationHistory(memory, file)
  const gate = createConfirmationGate({ memory })
  t.after(() => gate.dispose())
  const ids = []
  for (let index = 0; index < 450; index += 1) {
    const { cardId } = await raise(gate, `n${index}`, [])
    decideConfirmation(memory, { cardId, approve: index % 2 === 0 })
    ids.push(cardId)
  }
  assert.deepEqual(decidedConfirmations(memory).map(({ card }) => card.cardId), ids.slice(-50))
  assert.ok((await readFile(file, 'utf8')).trim().split('\n').length <= 800)
  const restarted = new MemoryService()
  bindConfirmationHistory(restarted, file)
  assert.deepEqual(decidedConfirmations(restarted).map(({ card }) => card.cardId), ids.slice(-50))
  assert.equal((await readFile(file, 'utf8')).trim().split('\n').length, 400)
})

test('the stock whale preset mounts M2 goal/head tools in the Agent scope and excludes retired legacy agent plugins', async () => {
  const patch = await readFile(new URL('../host/cordis.patch.yml', import.meta.url), 'utf8')
  const [host, preset] = patch.split(/^ {4}- id: preset-whale$/m)
  assert.ok(preset, 'preset row')
  assert.match(host, /^ {6}name: whale-girl-bot\/plugins\/goal$/m, 'host goal plugin')
  assert.match(host, /^ {6}name: whale-girl-bot\/plugins\/head$/m, 'host head plugin')
  assert.match(preset, /^ {10}- id: goal-agent\n {12}name: whale-girl-bot\/plugins\/goal\/agent$/m, 'goal agent tools')
  assert.match(preset, /^ {10}- id: head-agent\n {12}name: whale-girl-bot\/plugins\/head\/agent$/m, 'head agent tools')
  assert.doesNotMatch(host, /plugins\/(goal|head)\/agent/, 'agent tools stay out of the shared host tool registry')
  assert.doesNotMatch(preset, /plugins\/(extensions|notes|skills|usages)\/agent/, 'retired legacy agent tools removed from preset')
  const goalAgent = await import('whale-girl-bot/plugins/goal/agent')
  const headAgent = await import('whale-girl-bot/plugins/head/agent')
  assert.equal(goalAgent.name, 'whale-goal-agent')
  assert.equal(headAgent.name, 'whale-head-agent')
})
