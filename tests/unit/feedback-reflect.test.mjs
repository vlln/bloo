import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { buildEvalSeedCandidate, collectRecentErrors, redactString } from '../../host/plugins/feedback/bundle.mjs'
import {
  createFeedbackService,
  feedbackToolSpecs,
  manifestDescriptor as feedbackDescriptor,
} from '../../host/plugins/feedback/index.mjs'
import { RUNTIME_DESCRIPTORS } from '../../host/plugins/manifest/runtime-descriptors.mjs'
import { manifestDescriptor as mcpsDescriptor } from '../../host/plugins/mcp-registry/index.mjs'
import { manifestDescriptor as routinesDescriptor } from '../../host/plugins/routines/index.mjs'
import { manifestDescriptor as workersDescriptor } from '../../host/plugins/worker/agent.mjs'

test('buildEvalSeedCandidate normalizes shape and hard-redacts paths and secrets', () => {
  const seed = buildEvalSeedCandidate(
    {
      id: 'My Weird Seed!',
      dimension: 'routing',
      setup: { now: '2026-12-25 10:00' },
      input: {
        kind: 'user',
        channel: 'desktop',
        text: 'Read /Users/alice/secret/note.md with Authorization: Bearer abcdef1234567890 and sk-proj-1234567890abcdef123456',
      },
      expect: {
        mustCall: ['self_inspect'],
        silent: false,
        requiredPatterns: ['whale://settings'],
      },
    },
    { homeDir: '/Users/alice', whaleHome: '/Users/alice/.whale' },
  )

  assert.ok(seed)
  assert.equal(seed.id, 'my-weird-seed')
  assert.equal(seed.dimension, 'routing')
  assert.equal(seed.input.text.includes('/Users/alice'), false)
  assert.equal(seed.input.text.includes('abcdef1234567890'), false)
  assert.equal(seed.input.text.includes('sk-proj-1234567890abcdef123456'), false)
  assert.match(seed.input.text, /<REDACTED>/)
  assert.deepEqual(seed.expect.mustCall, ['self_inspect'])
  assert.equal(seed.expect.silent, false)

  assert.equal(buildEvalSeedCandidate({ input: { text: '   ' } }), null)
})

test('feedback_inspect returns redacted diagnostic bundle and respects tier', async () => {
  const svc = createFeedbackService({
    logFiles: [],
    issueUrl: 'https://github.com/vlln/bloo/issues/new',
  })
  const [inspectSpec] = feedbackToolSpecs(svc, { whaleHome: '/tmp/unused-whale' })
  assert.equal(inspectSpec.name, 'feedback_inspect')

  const res = await inspectSpec.execute({
    tier: 0,
    userNote: 'Check token sk-1234567890abcdef12345678',
  })
  assert.equal(res.ok, true)
  assert.equal(res.bundle.tier, 0)
  assert.equal(res.bundle.userNote.includes('sk-1234567890abcdef12345678'), false)
  assert.match(res.bundle.userNote, /<REDACTED>/)
  assert.equal(typeof res.markdown, 'string')
})

test('feedback_propose enforces mandatory approval before writing drafts or eval seeds', async (t) => {
  const whaleHome = mkdtempSync(join(tmpdir(), 'whale-feedback-reflect-'))
  t.after(() => rmSync(whaleHome, { recursive: true, force: true }))

  const svc = createFeedbackService({
    logFiles: [],
    issueUrl: 'https://github.com/vlln/bloo/issues/new',
  })
  const draftArgs = {
    category: 'product_defect',
    title: 'Bad routing on reminder',
    rootCause: 'Token sk-1234567890abcdef12345678 leaked in /Users/bob/.whale/log',
    evalSeed: {
      id: 'routing-reminder-repro',
      dimension: 'routing',
      input: { text: '每天早上9点提醒我喝水' },
      expect: { mustCall: ['matter_create'] },
    },
  }

  // 1. No approval service -> zero writes
  const [, proposeNoAppr] = feedbackToolSpecs(svc, { whaleHome, approval: null })
  const r0 = await proposeNoAppr.execute(draftArgs)
  assert.equal(r0.ok, false)
  assert.equal(r0.approved, false)
  assert.equal(r0.reason, 'approval_unavailable')
  assert.equal(existsSync(join(whaleHome, 'feedback')), false)

  // 2. Rejected -> zero writes
  const [, proposeRejected] = feedbackToolSpecs(svc, {
    whaleHome,
    approval: { async request() { return 'rejected' } },
  })
  const r1 = await proposeRejected.execute(draftArgs)
  assert.equal(r1.ok, false)
  assert.equal(r1.approved, false)
  assert.equal(r1.reason, 'rejected')
  assert.equal(existsSync(join(whaleHome, 'feedback')), false)

  // 3. Approved -> atomic redacted write of draft & eval seed
  let seenSummary = ''
  const [, proposeApproved] = feedbackToolSpecs(svc, {
    whaleHome,
    approval: {
      async request(req) {
        seenSummary = req.summary
        return 'allowed-once'
      },
    },
  })
  const r2 = await proposeApproved.execute(draftArgs)
  assert.equal(r2.ok, true)
  assert.equal(r2.approved, true)
  assert.equal(existsSync(r2.draftPath), true)
  assert.equal(existsSync(r2.seedPath), true)
  assert.equal(seenSummary.includes('sk-1234567890abcdef12345678'), false)
  assert.equal(seenSummary.includes('/Users/bob'), false)

  const draftText = readFileSync(r2.draftPath, 'utf8')
  assert.equal(draftText.includes('sk-1234567890abcdef12345678'), false)
  assert.equal(draftText.includes('/Users/bob'), false)
  assert.match(draftText, /<REDACTED>/)

  const seedObj = JSON.parse(readFileSync(r2.seedPath, 'utf8'))
  assert.equal(seedObj.id, 'routing-reminder-repro')
  assert.deepEqual(seedObj.expect.mustCall, ['matter_create'])
})

test('manifest descriptors document extension schemas and feedback reflection tools', () => {
  assert.match(RUNTIME_DESCRIPTORS.channels.doc, /channels\/<id>\.json/)
  assert.match(mcpsDescriptor.doc, /mcps\/<name>\.json/)
  assert.match(mcpsDescriptor.doc, /streamable-http/)
  assert.match(workersDescriptor.doc, /workers\/<id>\.json/)
  assert.match(routinesDescriptor.doc, /routines\/<id>\.md/)
  assert.deepEqual(feedbackDescriptor.tools, ['feedback_inspect', 'feedback_propose'])
})

test('redactString scrubs wgd_ and bloo1_ tokens and collectRecentErrors tails >64KB logs safely', (t) => {
  const sample = 'dev=wgd_abcdefghijklmnopqrstuvwxyz0123456789 pair=bloo1_ABCDEFGH1234567890_xyz'
  const redacted = redactString(sample)
  assert.equal(redacted.includes('wgd_'), false)
  assert.equal(redacted.includes('bloo1_'), false)
  assert.match(redacted, /dev=<REDACTED> pair=<REDACTED>/)

  const dir = mkdtempSync(join(tmpdir(), 'whale-feedback-tail-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const logPath = join(dir, 'big.log')
  const earlyNoise = 'ERROR early_before_tail_window_should_not_appear\n' + 'filler_line_0123456789abcdef\n'.repeat(3000)
  const tailLine = 'ERROR recent_device_secret wgd_abcdefghijklmnopqrstuvwxyz0123456789\n'
  writeFileSync(logPath, earlyNoise + tailLine)
  const errors = collectRecentErrors({ logFiles: [{ path: logPath, source: 'host' }] })
  assert.ok(errors.length >= 1)
  assert.equal(errors.some((e) => e.message.includes('early_before_tail_window_should_not_appear')), false)
  assert.equal(errors.at(-1).message.includes('wgd_abcdefghijklmnopqrstuvwxyz0123456789'), false)
  assert.equal(errors.at(-1).message.includes('wgd_'), false)
  assert.match(errors.at(-1).message, /<REDACTED>/)
})
