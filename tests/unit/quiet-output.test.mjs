import test from 'node:test'
import assert from 'node:assert/strict'
import { isSilentOutput } from '../../host/life.mjs'

test('outbox suppresses empty text and only recognized bracketed silence directions', () => {
  for (const text of [undefined, '', ' \n\t', '\u200b\u200c\u200d\ufeff', '（无事）', '（沉默）', '（无回复）', '(silent)', '*安静*', '（保持安静。）\n(silence)']) {
    assert.equal(isSilentOutput(text), true, String(text))
  }
  for (const text of ['嗯', '好的', '（嗯）', '(好的)', '沉默', '（测试失败）', '*重要*', '（沉默）我在。', '我在。（沉默）', '(silent', '（无回复)', '（沉默里想起你）']) {
    assert.equal(isSilentOutput(text), false, text)
  }
})
