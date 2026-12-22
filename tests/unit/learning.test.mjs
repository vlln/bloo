import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply as applyLearning, createLearningService, handleLearningHttp, normalizeTargetName } from 'whale-girl-bot/plugins/learning'

function makeTmpDir() {
  return mkdtempSync(join(tmpdir(), 'whale-learning-test-'))
}

function makeRes() {
  let status = 0
  let raw = ''
  return {
    writeHead(code) { status = code },
    end(body) { raw = String(body || '') },
    get status() { return status },
    json() { return JSON.parse(raw) },
  }
}

test('learning target name boundary table: rejects traversal, uppercase, spaces, and empty slugs', () => {
  const cases = [
    { kind: 'skill', input: 'weekly-digest', ok: true, expected: 'weekly-digest' },
    { kind: 'skill', input: '../escape', ok: false },
    { kind: 'skill', input: 'a/b', ok: false },
    { kind: 'skill', input: 'UpperCase', ok: false },
    { kind: 'skill', input: 'has space', ok: false },
    { kind: 'skill', input: '-leading-dash', ok: false },
    { kind: 'skill', input: '', ok: false },
    { kind: 'skill', input: 'a'.repeat(64), ok: false },
  ]
  for (const tc of cases) {
    if (tc.ok) {
      assert.equal(normalizeTargetName(tc.kind, tc.input), tc.expected)
    } else {
      assert.throws(() => normalizeTargetName(tc.kind, tc.input), /Invalid/)
    }
  }
})

test('learning draft-confirmed contract: propose leaves live skills untouched; accept writes atomically with backup; discard is terminal', () => {
  const dir = makeTmpDir()
  try {
    const deliveredCards = []
    const learning = createLearningService({ whaleHome: dir, onDeliverCard: (c) => deliveredCards.push(c) })

    // 1. Propose new skill -> live dir stays untouched, delivers approval card for main chat
    const { draft, card } = learning.propose({
      kind: 'skill',
      name: 'daily-brief',
      summary: 'Daily briefing skill',
      content: '---\nname: daily-brief\n---\n# Daily Brief',
      reason: 'Ran this exact workflow 3 times.',
      refs: ['whale://goal/g1'],
    })
    const liveSkillPath = join(dir, 'skills', 'daily-brief', 'SKILL.md')
    assert.equal(existsSync(liveSkillPath), false, 'unaccepted draft must not touch live skills')
    assert.equal(deliveredCards.length, 1)
    assert.equal(card.card_id, `crd_learn_${draft.draftId}`)
    assert.equal(card.actions.length, 2)
    assert.equal(card.actions[1].id, 'accept')

    // 2. Accept -> writes live SKILL.md
    const accepted = learning.accept(draft.draftId)
    assert.equal(accepted.status, 'accepted')
    assert.equal(accepted.appliedPath, liveSkillPath)
    assert.match(readFileSync(liveSkillPath, 'utf8'), /# Daily Brief/)

    // Re-accepting or discarding a resolved draft fails
    assert.throws(() => learning.accept(draft.draftId), /already accepted/)
    assert.throws(() => learning.discard(draft.draftId), /already accepted/)

    // 3. Overwriting existing skill creates backup first
    const { draft: v2 } = learning.propose({
      kind: 'skill',
      name: 'daily-brief',
      summary: 'Daily briefing skill v2',
      content: '---\nname: daily-brief\n---\n# Daily Brief v2',
      reason: 'Add summary section.',
    })
    assert.match(learning.getDraft(v2.draftId).existingContent, /# Daily Brief/)
    const acceptedV2 = learning.accept(v2.draftId)
    assert.ok(acceptedV2.backupPath && existsSync(acceptedV2.backupPath), 'must back up previous live file')
    assert.match(readFileSync(acceptedV2.backupPath, 'utf8'), /# Daily Brief\n/)
    assert.match(readFileSync(liveSkillPath, 'utf8'), /# Daily Brief v2/)

    // 4. Discarding a skill draft leaves live skills untouched and blocks re-accept
    const { draft: dDraft } = learning.propose({
      kind: 'skill',
      name: 'paper-check',
      summary: 'Paper checker skill',
      content: '---\nname: paper-check\n---\n# Paper Check',
      reason: 'Frequent check.',
    })
    const discarded = learning.discard(dDraft.draftId)
    assert.equal(discarded.status, 'discarded')
    assert.equal(existsSync(join(dir, 'skills', 'paper-check', 'SKILL.md')), false)
    assert.throws(() => learning.accept(dDraft.draftId), /already discarded/)
    assert.throws(() => learning.propose({
      kind: 'worker-template',
      name: 'legacy',
      summary: 'Deprecated',
      content: '# legacy',
      reason: 'Should reject',
    }), /Invalid learning kind/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('learning chat-card roundtrip: propose emits card/deliver, card/action accept writes live SKILL.md', async () => {
  const dir = makeTmpDir()
  try {
    const listeners = new Map()
    const delivered = []
    const ctx = {
      on(event, fn) {
        const list = listeners.get(event) || []
        list.push(fn)
        listeners.set(event, list)
      },
      emit(event, payload) {
        if (event === 'card/deliver') delivered.push(payload)
        for (const fn of listeners.get(event) || []) fn(payload)
      },
    }
    const learning = applyLearning(ctx, { whaleHome: dir })
    const { draft, card } = learning.propose({
      kind: 'skill',
      name: 'release-check',
      summary: 'Release verifier skill',
      content: '---\nname: release-check\n---\n# Release Check\nVerify build artifacts.',
      reason: 'Used on every milestone.',
    })
    assert.match(card.markdown, /Used on every milestone\./)
    assert.match(card.markdown, /# Release Check/)
    assert.equal(card.actions.find((a) => a.id === 'discard')?.style, 'secondary')
    assert.equal(card.actions.find((a) => a.id === 'accept')?.style, 'primary')

    // Preview draft over HTTP
    const rDraft = makeRes()
    await handleLearningHttp(
      { method: 'GET' },
      rDraft,
      new URL(`http://127.0.0.1/whale/learning/draft?id=${draft.draftId}`),
      { learning },
    )
    assert.equal(rDraft.status, 200)
    assert.equal(rDraft.json().draft.name, 'release-check')
    assert.equal(delivered.length, 1)

    // Accept through main chat card/action event
    ctx.emit('card/action', { card, actionId: 'accept' })
    const applied = join(dir, 'skills', 'release-check', 'SKILL.md')
    assert.equal(existsSync(applied), true)
    assert.match(readFileSync(applied, 'utf8'), /Verify build artifacts/)
    assert.equal(learning.getDraft(draft.draftId).status, 'accepted')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
