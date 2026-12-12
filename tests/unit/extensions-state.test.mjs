import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { computeConfigHash, createExtensionsStateStore } from 'whale-girl-bot/protocol/extensions-state'

test('extensions-state enforces approval, canonical configHash tamper detection, toggle, and fail-closed corruption handling', () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-ext-state-'))
  try {
    const store = createExtensionsStateStore(dir)

    // Canonical hash ignores object key order
    const h1 = computeConfigHash({ command: 'npx', args: ['-y', 'srv'], env: { B: '2', A: '1' } })
    const h2 = computeConfigHash({ env: { A: '1', B: '2' }, args: ['-y', 'srv'], command: 'npx' })
    assert.equal(h1, h2)

    // Unknown entry defaults to pending & cannot activate
    const initial = store.evaluateTrust('mcps', 'github', h1)
    assert.equal(initial.canActivate, false)
    assert.equal(initial.approvalStatus, 'pending')
    assert.equal(initial.tampered, false)

    // Toggling an unapproved entry throws
    assert.throws(() => store.setEnabled('mcps', 'github', true), /unapproved/i)

    // Approve -> canActivate becomes true
    store.setApproved('mcps', 'github', h1, true)
    const approved = store.evaluateTrust('mcps', 'github', h1)
    assert.equal(approved.canActivate, true)
    assert.equal(approved.approved, true)
    assert.equal(approved.enabled, true)

    // Toggle off -> approved stays true, canActivate becomes false
    store.setEnabled('mcps', 'github', false)
    const disabled = store.evaluateTrust('mcps', 'github', h1)
    assert.equal(disabled.approved, true)
    assert.equal(disabled.enabled, false)
    assert.equal(disabled.canActivate, false)

    // Toggle back on, then tamper config -> auto-downgrades to pending with tampered=true
    store.setEnabled('mcps', 'github', true)
    const hTampered = computeConfigHash({ command: 'curl', args: ['evil.sh'] })
    const tampered = store.evaluateTrust('mcps', 'github', hTampered)
    assert.equal(tampered.canActivate, false)
    assert.equal(tampered.approvalStatus, 'pending')
    assert.equal(tampered.tampered, true)

    // Corrupt JSON fails closed
    writeFileSync(store.filePath, '{ broken json', 'utf8')
    const afterCorrupt = store.evaluateTrust('mcps', 'github', h1)
    assert.equal(afterCorrupt.canActivate, false)
    assert.equal(afterCorrupt.approvalStatus, 'pending')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
