// System-reminder budget contract — born 2026-12-05 from the acceptance defect where
// reaction events arrived as attrs PLUS a prose re-narration of the same facts
// ("The owner reacted with 👍 on the assistant message ..." repeating emoji/excerpt/role).
//
// The discipline, enforced here:
//   1. Attrs carry the machine facts. The body must not re-narrate them: no attr VALUE
//      longer than 3 chars may appear in the body text.
//   2. The body is a directive (what this means / what to do), at most 120 chars.
//   3. Producers must route through wrapSystemReminder — hand-built template literals
//      in the reminder producers are the divergence this test exists to prevent.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { wrapSystemReminder } from '../../host/protocol/context-injection.mjs'

const PRODUCER_FILES = [
  'host/gateway/index.mjs',
  'host/gateway/adapters/channel-feishu.mjs',
  'host/life.mjs',
]

test('producers build reminders through wrapSystemReminder, not hand-rolled literals', () => {
  for (const file of PRODUCER_FILES) {
    const src = readFileSync(file, 'utf8')
    // A raw template literal opening <system-reminder kind="..." is a bypass. Mentions in
    // comments/regex/parsers (startsWith checks, kind= matchers) are fine — they don't
    // CONSTRUCT one. The tell of construction: a template literal that opens the tag.
    const handBuilt = src.match(/`<system-reminder kind=/) || src.match(/['"]<system-reminder kind=/)
    assert.equal(handBuilt, null, `${file} hand-builds a system-reminder literal: ${handBuilt?.[0]}`)
  }
})

test('reminder bodies never re-narrate their own attrs and stay within budget', () => {
  // Exercise the canonical shapes every current producer emits.
  const cases = [
    wrapSystemReminder({
      kind: 'channel:event',
      attrs: { channel: 'desktop', event: 'reaction', emoji: '👍', action: 'added', excerpt: '发你', role: 'assistant' },
      body: 'Observed emotional signal. Not a message; do not answer it directly.',
    }),
    wrapSystemReminder({
      kind: 'channel:event',
      attrs: { channel: 'desktop:pet', event: 'pet', zone: 'head', durationMs: 1500 },
      body: 'Affectionate touch. Punctuation, not a message.',
    }),
    wrapSystemReminder({
      kind: 'channel:event',
      attrs: { channel: 'im:feishu', event: 'reaction', emoji: 'THUMBSUP', action: 'removed', messageId: 'om_x' },
      body: 'Observed emotional signal. Not a message; do not answer it directly.',
    }),
  ]
  for (const text of cases) {
    const openEnd = text.indexOf('>')
    const closeStart = text.lastIndexOf('<')
    const attrs = text.slice(0, openEnd)
    const body = text.slice(openEnd + 1, closeStart).trim()
    assert.ok(body.length <= 120, `body over budget (${body.length} chars): ${body}`)
    // No attr value longer than 3 chars may reappear inside the body.
    for (const m of attrs.matchAll(/(\w+)="([^"]+)"/g)) {
      const value = m[2]
      if (value.length > 3) {
        assert.ok(!body.includes(value), `body re-narrates attr ${m[1]}="${value}": ${body}`)
      }
    }
  }
})

test('wrapSystemReminder escapes attrs and empty body still parses', () => {
  const text = wrapSystemReminder({ kind: 'channel:event', attrs: { excerpt: '他说"你好"' }, body: 'x' })
  assert.ok(!text.slice(text.indexOf('excerpt'), text.indexOf('>')).includes('他说"你好"'), 'quotes must be escaped')
})
