import test from 'node:test'
import assert from 'node:assert/strict'
import {
  formatInboundQuotePrefix,
  parseQuoteReplies,
  withInboundQuoteContext,
} from 'whale-girl-bot/protocol/quote-reply'

test('formatInboundQuotePrefix includes message id and quoted excerpt', () => {
  assert.equal(formatInboundQuotePrefix({ id: 'env-1' }), '[msg:env-1]')
  assert.equal(
    formatInboundQuotePrefix({ id: 'env-2', replyTo: { envelopeId: 'env-1', excerpt: '第一句话' } }),
    '[msg:env-2 引用 env-1: "第一句话"]',
  )
})

test('withInboundQuoteContext prepends prefix without mutating original content', () => {
  const original = [{ type: 'text', text: '收到' }]
  const next = withInboundQuoteContext(original, { id: 'env-2', replyTo: { envelopeId: 'env-1', excerpt: '早安' } })
  assert.equal(original[0].text, '收到')
  assert.equal(next[0].text, '[msg:env-2 引用 env-1: "早安"]\n收到')
})

test('parseQuoteReplies keeps plain text untouched and splits tagged quote replies', () => {
  assert.deepEqual(parseQuoteReplies('普通回复'), [{ text: '普通回复' }])
  assert.deepEqual(
    parseQuoteReplies('[[reply:env-1]] 回复第一句\n[[reply:env-2]] 回复第二句'),
    [
      { text: '回复第一句', replyTo: { envelopeId: 'env-1' } },
      { text: '回复第二句', replyTo: { envelopeId: 'env-2' } },
    ],
  )
})
