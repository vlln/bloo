import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendJournal, compactJournal, appendRotatingLog, writeRecoveryState } from '../host/protocol/durable-log.mjs'
import { GatewayOutbox } from '../host/gateway/outbox.mjs'
import { PersistentInbox } from '../host/plugins/persistent-agent/index.mjs'

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'wg-retention-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  return home
}

test('compaction serializes against appends and never drops unacknowledged entries', async t => {
  const path = join(await fixture(t), 'journal.jsonl')
  await compactJournal(path, 0)
  await Promise.all(Array.from({ length: 8 }, (_, i) => appendJournal(path, { seq: i + 1 })))
  await Promise.all([compactJournal(path, 3, 2), appendJournal(path, { seq: 9 })])
  assert.deepEqual((await readFile(path, 'utf8')).trim().split('\n').map(JSON.parse).map(e => e.seq), [4, 5, 6, 7, 8, 9])
  await compactJournal(path, 9, 2)
  assert.deepEqual((await readFile(path, 'utf8')).trim().split('\n').map(JSON.parse).map(e => e.seq), [8, 9])
  await assert.rejects(appendJournal(join(path, 'invalid'), {}), /ENOTDIR/)
})

test('recovery state replaces atomically in call order and serialization failures preserve the prior watermark', async t => {
  const path = join(await fixture(t), 'state.json')
  await Promise.all(Array.from({ length: 20 }, (_, lastSeq) => writeRecoveryState(path, { lastSeq })))
  assert.equal(JSON.parse(await readFile(path, 'utf8')).lastSeq, 19)
  const circular = {}
  circular.self = circular
  assert.throws(() => writeRecoveryState(path, circular), /circular/i)
  assert.equal(JSON.parse(await readFile(path, 'utf8')).lastSeq, 19)
})

test('a completed wake cannot roll back the watermark or forget arrivals received while it was running', async t => {
  const home = await fixture(t)
  const inbox = new PersistentInbox(home)
  await inbox.append('test', 'first')
  const before = { ...await inbox.readState() }
  await inbox.append('test', 'second')
  await inbox.writeState({ ...before, lastSeq: 1 })
  await inbox.writeState(before)
  const reopened = new PersistentInbox(home)
  assert.equal((await reopened.readState()).lastSeq, 1)
  assert.equal((await reopened.append('test', 'second')).duplicate, true)
  assert.deepEqual((await reopened.readNew(1)).map(entry => entry.raw), ['second'])
})

test('rotating diagnostic logs remain capped, valid JSONL and append safely after reopen', async t => {
  const path = join(await fixture(t), 'audit.jsonl')
  for (let i = 0; i < 20; i++) await appendRotatingLog(path, `${JSON.stringify({ i, text: 'x'.repeat(20) })}\n`, { maxBytes: 120 })
  await appendRotatingLog(path, `${JSON.stringify({ last: true })}\n`, { maxBytes: 120 })
  for (const suffix of ['', '.1', '.2']) {
    assert.ok((await stat(path + suffix)).size <= 120)
    for (const line of (await readFile(path + suffix, 'utf8')).trim().split('\n')) JSON.parse(line)
  }
  assert.match(await readFile(path, 'utf8'), /last/)
})

test('inbox restart after compaction retains pending messages, watermarks and recent content dedup', async t => {
  const home = await fixture(t)
  let inbox = new PersistentInbox(home)
  for (let i = 1; i <= 205; i++) await inbox.append('test', `entry-${i}`)
  await inbox.writeState({ ...await inbox.readState(), lastSeq: 204 })
  assert.equal((await readFile(inbox.inboxPath, 'utf8')).trim().split('\n').length, 200)
  inbox = new PersistentInbox(home)
  assert.deepEqual((await inbox.readNew(204)).map(e => e.raw), ['entry-205'])
  assert.equal((await inbox.append('test', 'entry-205')).duplicate, true)
  assert.equal((await inbox.append('test', 'next')).entry.seq, 206)
})

test('gateway records and live IDs are capped without replaying evicted deliveries after restart', async t => {
  const workspace = await fixture(t)
  let outbox = new GatewayOutbox({ workspace, maxRecords: 3 })
  t.after(() => outbox.close())
  let sends = 0
  const channels = new Map([['web', { id: 'web', capabilities: {}, deliver: async () => { sends++; return { delivered: true } } }]])
  const send = id => outbox.deliver({ id, sourceChannelId: 'web', text: id }, channels)
  for (let i = 0; i < 10; i++) await send(`id-${i}`)
  assert.equal(outbox.records.length, 3)
  assert.equal(outbox.deliveredIds.size, 3)
  assert.ok((await readFile(outbox.outboxPath, 'utf8')).trim().split('\n').length < 6)
  outbox.close()
  outbox = new GatewayOutbox({ workspace, maxRecords: 3 })
  assert.equal((await send('id-0')).deduplicated, true)
  assert.equal((await send('id-9')).deduplicated, true)
  assert.equal(sends, 10)
  assert.equal((await send('new')).seq, 11)
})
