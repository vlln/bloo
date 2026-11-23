import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { confirmationMessages, describeConfirmation } from './src/components/work/confirmation-text.ts'
import { confirmationMessageId, isOpenConfirmation, mergeConfirmations, setConfirmationStatus } from './src/components/work/confirmation-flow.ts'

let vite, HostConfirmationCard, MessageStream
before(async () => {
  vite = await createServer({ server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' })
  ;({ HostConfirmationCard } = await vite.ssrLoadModule('/src/components/work/HostConfirmationCard.tsx'))
  ;({ MessageStream } = await vite.ssrLoadModule('/src/components/chat/MessageStream.tsx'))
})
after(async () => { await vite?.close() })

const grant = {
  cardId: 'grant', tool: 'capability_register', summary: { key: 'confirmation.capability.grant', text: 'Docs MCP' },
  detail: JSON.stringify({ id: 'docs', kind: 'connector', name: 'Docs MCP', description: 'Search team docs', transport: 'mcp',
    entrypoint: 'npx docs-mcp', permissions: ['docs:read'], riskLevel: 'grants-capability', scope: { type: 'task', taskId: 'task-demo' }, expiresAt: '2026-11-27T02:00:00.000Z' }),
}
const cards = [
  grant,
  { cardId: 'stop', tool: 'work_stop', detail: JSON.stringify({ work: 'task-demo' }), summary: { key: 'confirmation.work.stop', text: 'Nightly backup' } },
  { cardId: 'send', tool: 'send_message', detail: JSON.stringify({ channel: 'dingtalk', to: 'group', text: 'hello team' }), summary: { key: 'confirmation.message.send', text: 'group: hello team' } },
  { cardId: 'promise', tool: 'promise', detail: JSON.stringify({ action: 'withdraw', work: 'task-demo', reason: 'Site is down' }), summary: { key: 'confirmation.promise.withdraw', text: 'Site is down' } },
  { cardId: 'memory', tool: 'remember', detail: JSON.stringify({ action: 'revoke', id: 'mem-1' }), summary: { key: 'confirmation.memory.revoke', text: 'Likes green tea' } },
]
const create = (card, id, at) => ({ id, at, confirmation: { card, status: 'pending' } })

test('every host confirmation states request, effect, risk, scope and expiry in plain words', () => {
  const kinds = cards.map((card) => describeConfirmation(card, 'zh'))
  assert.deepEqual(kinds.map(({ kind }) => kind), ['capability', 'work_stop', 'send_message', 'promise_withdraw', 'memory_revoke'])
  for (const locale of ['zh', 'en']) {
    for (const card of cards) {
      const info = describeConfirmation(card, locale, 'Whale')
      for (const field of ['title', 'request', 'allows', 'scope', 'expiry']) assert.ok(info[field].trim(), `${card.tool} ${field}`)
      assert.ok(info.risk.label && info.risk.text, card.tool)
      assert.match(info.request, /Whale/)
      assert.doesNotMatch(JSON.stringify(info), /undefined|\{who\}|Invalid Date/)
    }
  }
  const [capability, stop, send, promise, memory] = kinds
  assert.match(capability.request, /连接器「Docs MCP」/)
  assert.equal(capability.risk.level, 'high')
  assert.equal(capability.scope, '仅限任务 task-demo')
  assert.match(capability.expiry, /2026/)
  assert.deepEqual(capability.facts, [['权限', 'docs:read'], ['启动命令', 'npx docs-mcp']])
  assert.match(stop.request, /Nightly backup/)
  assert.equal(send.quote, 'hello team')
  assert.equal(send.risk.level, 'high')
  assert.deepEqual(send.facts, [['收件人', 'group'], ['渠道', '钉钉']])
  assert.equal(promise.quote, 'Site is down')
  assert.equal(memory.quote, 'Likes green tea')
  for (const once of [stop, send, promise, memory]) assert.equal(once.expiry, confirmationMessages.zh['confirmation.once'])
})

test('grant descriptions fall back safely on missing, unknown or malformed host data', () => {
  const describe = (detail) => describeConfirmation({ cardId: 'x', tool: 'capability_register', detail }, 'zh')
  const open = describe(JSON.stringify({ id: 'shell', kind: 'skill', riskLevel: 'read', scope: { type: 'global' }, expiresAt: null }))
  assert.equal(open.risk.level, 'low')
  assert.match(open.scope, /全局/)
  assert.match(open.expiry, /没有到期时间/)
  const odd = describe(JSON.stringify({ id: 'odd', kind: 'future', riskLevel: 'future-risk', scope: { type: 'task' }, expiresAt: 'bad' }))
  assert.equal(odd.risk.level, 'high')
  assert.match(odd.risk.text, /没有提供风险等级/)
  assert.equal(odd.scope, '未提供')
  assert.match(odd.expiry, /到期时间无效/)
  assert.doesNotMatch(JSON.stringify([odd, describe('not json'), describe('[]')]), /future-risk|undefined|Invalid Date/)
  const unknown = describeConfirmation({ cardId: 'y', tool: 'new_tool', detail: '{}' }, 'zh')
  assert.equal(unknown.kind, 'generic')
  assert.equal(unknown.risk.level, 'high')
})

test('pending confirmations join the chat flow once, stay in place, and are marked when the host drops them', () => {
  const chat = [{ id: 'hello' }]
  const first = mergeConfirmations(chat, [grant], create, 't1')
  assert.deepEqual(first.map(({ id }) => id), ['hello', confirmationMessageId('grant')])
  assert.equal(mergeConfirmations(first, [grant], create, 't2'), first)
  const withReply = [...first, { id: 'reply' }]
  const second = mergeConfirmations(withReply, [grant, cards[1]], create, 't3')
  assert.deepEqual(second.map(({ id }) => id), ['hello', 'confirmation-grant', 'reply', 'confirmation-stop'])

  const approving = setConfirmationStatus(second, 'grant', { status: 'approving' })
  assert.equal(isOpenConfirmation(approving[1].confirmation), true)
  assert.equal(mergeConfirmations(approving, [cards[1]], create, 't4'), approving, 'an in-flight decision is not overwritten by a poll')
  const approved = setConfirmationStatus(approving, 'grant', { status: 'approved', decidedAt: 't5' })
  assert.deepEqual(approved[1].confirmation, { card: grant, status: 'approved', decidedAt: 't5' })
  assert.equal(isOpenConfirmation(approved[1].confirmation), false)
  assert.equal(mergeConfirmations(approved, [grant, cards[1]], create, 't6'), approved, 'a stale poll does not reopen a decided card')

  const dropped = mergeConfirmations(approved, [], create, 't7')
  assert.equal(dropped[1].confirmation.status, 'approved')
  assert.deepEqual(dropped[3].confirmation, { card: cards[1], status: 'gone', decidedAt: 't7' })
  const failed = setConfirmationStatus(second, 'stop', { status: 'pending', error: 'offline' })
  assert.equal(failed[3].confirmation.error, 'offline')
})

test('decided cards from the host history come back after a reload, in place, with their final state', () => {
  const at = (minute) => `2026-11-20T02:0${minute}:00.000Z`
  const chat = [{ id: 'ask', at: at(1) }, { id: 'reply', at: at(3) }, { id: 'later', at: at(6) }]
  const history = [
    { card: grant, status: 'approved', raisedAt: at(2), decidedAt: at(4) },
    { card: cards[1], status: 'rejected', raisedAt: at(5), decidedAt: at(5) },
    { card: cards[2], status: 'gone', raisedAt: at(7), decidedAt: at(8) },
  ]
  const pending = { ...cards[3], raisedAt: at(9) }
  const reloaded = mergeConfirmations(chat, [pending], create, at(9), history)
  assert.deepEqual(reloaded.map(({ id }) => id),
    ['ask', 'confirmation-grant', 'reply', 'confirmation-stop', 'later', 'confirmation-send', 'confirmation-promise'])
  assert.deepEqual(reloaded[1], { id: 'confirmation-grant', at: at(2), confirmation: { card: grant, status: 'approved', decidedAt: at(4) } })
  assert.deepEqual(reloaded.filter(({ confirmation }) => confirmation).map(({ confirmation }) => confirmation.status),
    ['approved', 'rejected', 'gone', 'pending'])
  assert.equal(reloaded[6].at, at(9))
  assert.equal(mergeConfirmations(reloaded, [pending], create, at(9), history), reloaded, 'polling again changes nothing')

  // Answered in another window: the host's record replaces the local guess, but never a decision in flight.
  const elsewhere = mergeConfirmations(reloaded, [], create, at(9), [...history, { card: pending, status: 'approved', raisedAt: at(9), decidedAt: at(9) }])
  assert.equal(elsewhere[6].confirmation.status, 'approved')
  const guessed = mergeConfirmations(reloaded, [], create, at(9))
  assert.equal(guessed[6].confirmation.status, 'gone')
  assert.equal(mergeConfirmations(guessed, [], create, at(9), [{ card: pending, status: 'rejected' }])[6].confirmation.status, 'rejected')
  const submitting = setConfirmationStatus(reloaded, 'promise', { status: 'approving' })
  assert.equal(mergeConfirmations(submitting, [], create, at(9), [{ card: pending, status: 'gone' }]), submitting)
  assert.equal(mergeConfirmations(chat, [], create, at(9), undefined), chat, 'a host without history behaves as before')
})

test('the chat card shows clear buttons while pending and a resolved state after the decision', (t) => {
  const language = Object.getOwnPropertyDescriptor(navigator, 'language')
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'zh-CN' })
  t.after(() => { if (language) Object.defineProperty(navigator, 'language', language); else delete navigator.language })
  const render = (state, props = {}) => renderToStaticMarkup(createElement(HostConfirmationCard, { state, onDecide: () => {}, ...props }))
  const pending = render({ card: grant, status: 'pending' })
  assert.match(pending, /授予能力[\s\S]*需要你确认[\s\S]*确认后[\s\S]*风险[\s\S]*范围[\s\S]*仅限任务 task-demo[\s\S]*有效期[\s\S]*查看原始参数[\s\S]*<button[^>]*>拒绝<\/button>[\s\S]*<button[^>]*>确认<\/button>/)
  assert.match(pending, /10 分钟内未处理会自动按拒绝处理/)
  assert.doesNotMatch(pending, /underline|disabled=""/)
  assert.match(render({ card: grant, status: 'approving' }), /正在提交[\s\S]*disabled=""/)
  assert.match(render({ card: grant, status: 'pending', error: 'offline' }), /role="alert"[^>]*>提交失败，请重试：offline/)
  for (const [status, label] of [['approved', '已确认'], ['rejected', '已拒绝'], ['gone', '已失效']]) {
    const html = render({ card: grant, status, decidedAt: '2026-11-20T02:00:00Z' })
    assert.match(html, new RegExp(`data-confirmation-status="${status}"[\\s\\S]*role="status"[\\s\\S]*${label}`))
    assert.doesNotMatch(html, /<button/)
    assert.match(html, /Docs MCP/)
  }
  const stream = renderToStaticMarkup(createElement(MessageStream, {
    connected: true, highlightedCardId: null, onRetryConnect: () => {}, onCardAction: () => {}, onConfirmationDecide: () => {},
    messages: [
      { id: 'u', role: 'user', text: '用 Docs MCP', at: '2026-11-20T02:00:00Z' },
      { id: 'confirmation-grant', role: 'assistant', text: '', at: '2026-11-20T02:00:01Z', confirmation: { card: grant, status: 'pending' } },
      { id: 'a', role: 'assistant', text: '等你确认', at: '2026-11-20T02:00:02Z' },
    ],
  }))
  assert.match(stream, /用 Docs MCP[\s\S]*id="msg-confirmation-grant"[\s\S]*授予能力[\s\S]*>确认<\/button>[\s\S]*等你确认/)
})
