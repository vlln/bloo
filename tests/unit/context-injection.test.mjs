import test from 'node:test'
import assert from 'node:assert/strict'
import {
  wrapSystemReminder,
  escapeReminderBody,
  computeUnifiedDiff,
  registerContextInjector,
} from 'whale-girl-bot/protocol/context-injection'

test('wrapSystemReminder escapes closing tags and formats attributes cleanly', () => {
  const escaped = escapeReminderBody('hello </system-reminder> world </SYSTEM-REMINDER>')
  assert.ok(!escaped.includes('</system-reminder>'))
  assert.ok(!escaped.includes('</SYSTEM-REMINDER>'))

  const out = wrapSystemReminder({
    kind: 'whale:memory',
    mode: 'baseline',
    attrs: { root: '/tmp/mem', empty: '' },
    body: 'line 1\n</system-reminder>\nline 2',
  })
  assert.ok(out.startsWith('<system-reminder kind="whale:memory" mode="baseline" root="/tmp/mem">\n'))
  assert.ok(out.endsWith('\n</system-reminder>'))
  assert.equal((out.match(/<\/system-reminder>/gi) || []).length, 1)
})

test('computeUnifiedDiff returns compact diff on small edits and null on full rewrite', () => {
  const base = Array.from({ length: 20 }, (_, i) => `- item ${i + 1}: stable memory fact line`).join('\n')
  const edited = base.replace('- item 10: stable memory fact line', '- item 10: updated memory fact line')
  const diff = computeUnifiedDiff(base, edited)
  assert.ok(typeof diff === 'string' && diff.includes('@@ '))
  assert.ok(diff.includes('-- item 10: stable memory fact line'))
  assert.ok(diff.includes('+- item 10: updated memory fact line'))
  assert.ok(diff.length < edited.length * 0.7)

  const rewritten = Array.from({ length: 20 }, (_, i) => `completely different line #${i}`).join('\n')
  assert.equal(computeUnifiedDiff(base, rewritten), null)
})

test('registerContextInjector emits baseline -> no-op -> diff -> compaction re-baseline', async () => {
  let handler = null
  const ctx = {
    on(event, fn) {
      if (event === 'agent/pre-step') handler = fn
      return () => { handler = null }
    },
  }

  let currentBody = Array.from({ length: 18 }, (_, i) => `line ${i + 1}: memory content`).join('\n')
  registerContextInjector(ctx, {
    kind: 'whale:memory',
    mode: 'diff',
    read: () => ({ attrs: { root: '/mem' }, body: currentBody }),
  })
  assert.ok(handler)

  const events = []
  let surfaceNodes = []
  const agent = {
    id: 'agent-1',
    session: {
      id: 'sess-1',
      surface: { get nodes() { return surfaceNodes } },
      snapshotEvents: () => events,
    },
  }

  const runStep = async () => {
    const res = await handler({ agent, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [] }))
    for (const msg of res.messages) {
      const seq = events.length + 1
      events.push({ seq, type: 'user/message', data: msg })
      surfaceNodes.push(seq)
    }
    return res.messages
  }

  // Step 1: initial baseline
  const m1 = await runStep()
  assert.equal(m1.length, 1)
  assert.equal(m1[0].source.kind, 'whale:memory')
  assert.equal(m1[0].source.mode, 'baseline')
  assert.ok(m1[0].content[0].text.startsWith('<system-reminder kind="whale:memory" mode="baseline" root="/mem">'))

  // Step 2: unchanged -> zero injection
  const m2 = await runStep()
  assert.equal(m2.length, 0)

  // Step 3: small edit -> unified diff
  currentBody = currentBody.replace('line 9: memory content', 'line 9: updated memory content')
  const m3 = await runStep()
  assert.equal(m3.length, 1)
  assert.equal(m3[0].source.mode, 'diff')
  assert.ok(m3[0].content[0].text.includes('-line 9: memory content'))
  assert.ok(m3[0].content[0].text.includes('+line 9: updated memory content'))

  // Step 4: compaction removes prior nodes from surface -> re-emits full baseline
  surfaceNodes = [999]
  const m4 = await runStep()
  assert.equal(m4.length, 1)
  assert.equal(m4[0].source.mode, 'baseline')
  assert.ok(m4[0].content[0].text.includes('line 1: memory content'))
})
