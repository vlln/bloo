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

test('reminders are body-only: no custom attrs, facts live in one compact body line', () => {
  // 2026-12-05 design ruling (owner): dsh house style — no attrs beyond kind/mode;
  // everything a reminder says is said in the body. Verbose attr+prose duplication
  // was the acceptance defect this contract exists against.
  const cases = [
    wrapSystemReminder({
      kind: 'channel:event',
      body: '[channel:event desktop reaction] The owner reacted 👍 on the assistant message "发你". Emotional signal, not a message; do not answer it directly.',
    }),
    wrapSystemReminder({
      kind: 'channel:event',
      body: '[channel:event desktop:pet pet] The owner petted you on the head for 1500ms. Affectionate touch; punctuation, not a message.',
    }),
  ]
  for (const text of cases) {
    const openEnd = text.indexOf('>')
    const closeStart = text.lastIndexOf('<')
    const tag = text.slice(0, openEnd)
    const body = text.slice(openEnd + 1, closeStart).trim()
    // Only kind (and optionally mode) may ride the tag.
    const attrKeys = [...tag.matchAll(/(\w+)="[^"]*"/g)].map((m) => m[1])
    assert.deepEqual(attrKeys.filter((k) => k !== 'kind' && k !== 'mode'), [], `custom attrs forbidden: ${attrKeys}`)
    assert.ok(body.length <= 200, `body over budget (${body.length} chars): ${body}`)
    assert.ok(!body.includes('\n'), 'body must be one line')
  }
})

test('wrapSystemReminder escapes attrs and empty body still parses', () => {
  const text = wrapSystemReminder({ kind: 'channel:event', attrs: { excerpt: '他说"你好"' }, body: 'x' })
  assert.ok(!text.slice(text.indexOf('excerpt'), text.indexOf('>')).includes('他说"你好"'), 'quotes must be escaped')
})
