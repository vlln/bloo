import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ExtensionRegistry } from '../host/plugins/extensions/index.mjs'
import { approveExtension } from './fixtures/approve-extension.mjs'
import { createConfirmationGate, decideConfirmation } from '../host/protocol/confirmation.mjs'
import { extensionVersion } from '../host/protocol/extension.mjs'
import { createClaudeWorkerDriver } from '../host/plugins/worker-claude/index.mjs'
import { createCodexWorkerDriver } from '../host/plugins/worker-codex/index.mjs'
import { Context } from '@deepseek-ai/cordis'
import * as extensionAgent from '../host/plugins/extensions/agent.mjs'

const manifest = { id: 'mcp', kind: 'connector', transport: 'mcp', entrypoint: 'fake-mcp --readonly' }
test('Cordis extension agent declares the confirmation services it reads', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'grants-cordis-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const reg = new ExtensionRegistry(home)
  const ctx = new Context()
  const tools = new Map()
  const memory = {}
  ctx.provide('tools', { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name) } })
  ctx.provide('extensions', reg)
  ctx.provide('memory', memory)
  ctx.provide('userQuestions', { ask: () => new Promise(() => {}) })
  const fiber = await ctx.plugin(extensionAgent)
  t.after(() => fiber.dispose())
  let finish
  const completed = new Promise((resolve) => { finish = resolve })
  const card = await tools.get('capability_register').execute(manifest, { agent: { followup: finish } })
  assert.equal(card.status, 'needs_confirmation')
  decideConfirmation(memory, { cardId: card.cardId, approve: true })
  await completed
  assert.equal((await reg.get('mcp')).status, 'active')
})

test('extension lifecycle, host-only receipts, scopes, expiry and append-only ledger', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'grants-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const reg = new ExtensionRegistry(home)
  assert.deepEqual((await reg.resolveForTask(['mcp'])).capabilities, [])
  assert.equal((await reg.register(manifest)).status, 'proposed')
  await assert.rejects(reg.approve('mcp', { cardId: 'forged' }), /receipt/)
  await assert.rejects(reg.approve('mcp', 'card-id'), /receipt/)
  assert.equal((await approveExtension(reg, 'mcp')).status, 'active')
  assert.equal((await reg.resolveForTask(['mcp'])).capabilities.length, 1)
  await reg.revoke('mcp', { actor: 'test', reason: 'done' })
  assert.equal((await reg.resolveForTask(['mcp'])).capabilities.length, 0)
  await reg.register({ ...manifest, scope: { type: 'task', taskId: 'task-1' } })
  await approveExtension(reg, 'mcp')
  assert.equal((await reg.resolveForTask(['mcp'])).capabilities.length, 0)
  assert.equal((await reg.resolveForTask({ id: 'task-1', requiredCapabilities: ['mcp'] })).capabilities.length, 1)
  assert.equal((await reg.resolveForTask({ id: 'other', requiredCapabilities: ['mcp'] })).capabilities.length, 0)
  await reg.register(manifest)
  assert.equal((await approveExtension(reg, 'mcp', false)).status, 'rejected')
  await reg.register({ ...manifest, expiresAt: new Date(Date.now() - 1000).toISOString() })
  assert.equal((await reg.get('mcp')).status, 'expired')
  const ledger = await reg.readLedger()
  for (const transition of ['proposed', 'approved', 'activated', 'rejected', 'revoked', 'expired', 'superseded']) assert.ok(ledger.some((row) => row.transition === transition), transition)
  assert.ok(ledger.every((row) => row.id && row.at && row.actor && row.scope && row.riskLevel))
  await reg.register({ ...manifest, entrypoint: '', endpoint: 'not-a-url' })
  const unhealthy = await approveExtension(reg, 'mcp')
  assert.equal(unhealthy.status, 'approved')
  assert.equal(unhealthy.health.ok, false)
})

test('legacy migration never auto-grants executables', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'grants-legacy-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  await mkdir(join(home, 'extensions'))
  await writeFile(join(home, 'extensions/index.json'), JSON.stringify({ items: [manifest, { id: 'skill', kind: 'skill', transport: 'skill' }, { id: 'implicit-cli', kind: 'connector' }] }))
  const reg = new ExtensionRegistry(home)
  assert.equal((await reg.get('mcp')).status, 'proposed')
  assert.equal((await reg.get('skill')).status, 'active')
  assert.equal((await reg.get('skill')).grantedBy, 'legacy')
  assert.equal((await reg.get('implicit-cli')).status, 'proposed')
  assert.equal((await reg.readLedger()).length, 3)
})

test('host receipt is version-bound and single-use, even for identical re-registration', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'grants-receipt-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const reg = new ExtensionRegistry(home)
  const target = await reg.register(manifest)
  const memory = {}
  const gate = createConfirmationGate({ memory })
  t.after(() => gate.dispose())
  let finish
  const completed = new Promise((resolve) => { finish = resolve })
  let receipt
  const card = await gate.run({ name: 'capability_register', args: target,
    execution: { agent: { followup: finish } },
    effect: { category: 'capability-grant', prepare: (args) => args, version: extensionVersion },
    invoke: (_args, _target, minted) => { receipt = minted; return { ok: true } },
  })
  decideConfirmation(memory, { cardId: card.cardId, approve: true })
  await completed
  await reg.register(manifest)
  await assert.rejects(reg.approve('mcp', receipt), /receipt/)
  const current = await reg.get('mcp')
  let finishCurrent
  const currentCompleted = new Promise((resolve) => { finishCurrent = resolve })
  const currentCard = await gate.run({ name: 'capability_register', args: current,
    execution: { agent: { followup: finishCurrent } },
    effect: { category: 'capability-grant', prepare: (args) => args, version: extensionVersion },
    invoke: (_args, entry, minted) => { receipt = minted; return reg.approve(entry.id, minted) },
  })
  decideConfirmation(memory, { cardId: currentCard.cardId, approve: true })
  await currentCompleted
  assert.equal((await reg.get('mcp')).status, 'active')
  await assert.rejects(reg.approve('mcp', receipt), /not proposed/)
  assert.throws(() => reg.transition('mcp', 'active'), /Unsupported/)
})

for (const [name, create] of [['claude', createClaudeWorkerDriver], ['codex', createCodexWorkerDriver]]) {
  test(`${name} argv excludes proposed, revoked and expired MCP`, async (t) => {
    const home = await mkdtemp(join(tmpdir(), 'grants-argv-'))
    t.after(() => rm(home, { recursive: true, force: true }))
    const reg = new ExtensionRegistry(home)
    const calls = []
    const driver = create({ runner: (invocation) => { calls.push(invocation); return { kill() {} } } })
    const dispatch = async (capability) => {
      await driver.spawn({ goal: 'test', capabilities: [capability] })
      return JSON.stringify(calls.at(-1).args).includes('fake-mcp')
    }
    assert.equal(await dispatch(await reg.register(manifest)), false)
    assert.equal(await dispatch(await approveExtension(reg, 'mcp')), true)
    assert.equal(await dispatch(await reg.revoke('mcp')), false)
    const active = { ...await reg.register(manifest), status: 'active', expiresAt: new Date(Date.now() - 10).toISOString() }
    assert.equal(await dispatch(active), false)
    await reg.register(manifest)
    await approveExtension(reg, 'mcp')
    const handle = await driver.spawn({ goal: 'resume', capabilities: [await reg.get('mcp')],
      resolveCapabilities: async () => (await reg.resolveForTask(['mcp'])).capabilities })
    assert.ok(JSON.stringify(calls.at(-1).args).includes('fake-mcp'))
    await reg.revoke('mcp')
    await driver.send(handle, 'resume', { mode: 'followup' })
    assert.ok(!JSON.stringify(calls.at(-1).args).includes('fake-mcp'))
  })
}
