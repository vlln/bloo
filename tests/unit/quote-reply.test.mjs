import test from 'node:test'
import assert from 'node:assert/strict'
import { findQuotedMessage, formatMarkdownQuote } from 'whale-girl-bot/protocol/quote-reply'
import { createGateway } from 'whale-girl-bot/gateway'
import { channelToolSpecs } from 'whale-girl-bot/gateway/channel-tools'

test('findQuotedMessage resolves most-recent match, role filter, whitespace normalization, and miss', () => {
  const timeline = [
    { id: 'in_1', kind: 'inbound', text: '好的' },
    { id: 'host:ut_1', kind: 'outbound', text: '我先去查一下\n明天的天气' },
    { id: 'in_2', kind: 'inbound', text: '顺便帮我订个提醒' },
    { id: 'ut_2', kind: 'outbound', text: '好的' },
    { id: 'in_3', kind: 'inbound', text: '好的' },
  ]

  // Most-recent match wins when duplicate text exists.
  const latest = findQuotedMessage(timeline, '好的')
  assert.deepEqual(latest, { id: 'in_3', envelopeId: 'in_3', role: 'user', excerpt: '好的' })

  // Role filter disambiguates assistant vs user identical text.
  const assistantOk = findQuotedMessage(timeline, '好的', { role: 'assistant' })
  assert.deepEqual(assistantOk, { id: 'ut_2', envelopeId: 'ut_2', role: 'assistant', excerpt: '好的' })

  // Cross-line whitespace normalization + stripping `host:` prefix.
  const weather = findQuotedMessage(timeline, '查一下 明天的天气')
  assert.deepEqual(weather, {
    id: 'host:ut_1',
    envelopeId: 'ut_1',
    role: 'assistant',
    excerpt: '我先去查一下 明天的天气',
  })

  // Miss returns null.
  assert.equal(findQuotedMessage(timeline, '不存在的句子'), null)
  assert.equal(findQuotedMessage(timeline, '   '), null)
})

test('formatMarkdownQuote uses standard Markdown quote with zero message IDs', () => {
  assert.equal(
    formatMarkdownQuote('帮我看看\n部署脚本', '我引用了什么'),
    '> 帮我看看 部署脚本\n\n我引用了什么',
  )
  assert.equal(formatMarkdownQuote('', '普通消息'), '普通消息')
  assert.equal(formatMarkdownQuote('原文', '> 已经手写了引用\n\n问题'), '> 已经手写了引用\n\n问题')
  assert.equal(
    formatMarkdownQuote('写周报', '帮我拆一下', 'whale://matter/mat_1'),
    '> [写周报](whale://matter/mat_1)\n\n帮我拆一下',
  )
  assert.equal(
    formatMarkdownQuote('写周报', '', 'whale://matter/mat_1'),
    '> [写周报](whale://matter/mat_1)',
  )
})

test('channel_send & channel_action resolve quote by content and fail cleanly on miss', async () => {
  const delivered = []
  const actions = []
  const streamWrites = []
  const gw = createGateway({
    hyperAgent: {
      async submitInput() {
        return '收到，我记住了部署脚本的事情。'
      },
    },
    // The unified react path writes to the session stream before mirroring to the
    // platform; the fake host answers the toggle contract for that leg only.
    workBridge: { async fetchWhale(path, init) {
      if (String(path).startsWith('/whale/react') && init?.body) {
        const body = JSON.parse(init.body)
        streamWrites.push(body)
        return { ok: true, async json() { return { ok: true, target: body.target, emoji: body.emoji, action: 'added', actor: 'agent' } } }
      }
      return { ok: false, async json() { return { ok: false } } }
    } },
  })
  gw.registerChannel({
    id: 'web',
    kind: 'web',
    deliver: async (env) => {
      delivered.push(env)
      return { delivered: true, externalId: env.id }
    },
  })
  gw.registerChannel({
    id: 'im:feishu',
    kind: 'im',
    deliver: async (env) => {
      delivered.push(env)
      return { delivered: true, externalId: 'om_out_1' }
    },
    performAction: async (action, params) => {
      actions.push({ action, params })
      return { ok: true }
    },
  })

  // Seed inbound & outbound messages in timeline via normal handleInbound.
  await gw.handleInbound({
    id: 'in_user_1',
    channelId: 'web',
    triggerType: 'message',
    text: '请帮我检查部署脚本',
  })

  const tools = Object.fromEntries(channelToolSpecs(gw).map((t) => [t.name, t]))

  // 1. Explicit channel, quoting the assistant's own message.
  const sent = await tools.channel_send.execute({
    channel: 'desktop',
    text: '补充一下细节',
    quote: '记住了部署脚本',
    quote_role: 'assistant',
  })
  assert.equal(sent.delivered, true)
  assert.equal(sent.channel_id, 'desktop')
  const quotedEnv = delivered.at(-1)
  assert.ok(quotedEnv?.replyTo?.envelopeId)
  assert.match(quotedEnv.replyTo.excerpt, /记住了部署脚本/)

  // 2. Miss on channel_send returns structured error without sending.
  const beforeCount = delivered.length
  const missed = await tools.channel_send.execute({
    channel: 'desktop',
    text: '这条不该发出去',
    quote: '完全不存在的历史内容',
  })
  assert.equal(missed.delivered, false)
  assert.match(missed.error, /未匹配到/)
  assert.equal(delivered.length, beforeCount)

  // 3. channel_action resolves quote to underlying envelopeId as message_id.
  const reacted = await tools.channel_action.execute({
    channel: 'feishu',
    action: 'react',
    params: { quote: '检查部署脚本', quote_role: 'user', emoji: 'THUMBSUP' },
  })
  assert.equal(reacted.ok, true)
  assert.equal(actions.length, 1)
  assert.equal(actions[0].params.message_id, 'in_user_1')
  assert.equal(actions[0].params.emoji, 'THUMBSUP')
  assert.equal(streamWrites.length, 1)
  assert.equal(streamWrites[0].target, 'in_user_1')
  assert.equal(streamWrites[0].channel, 'im:feishu')
  assert.equal(streamWrites[0].actor, 'agent')

  // 4. Miss on channel_action fails cleanly without calling adapter.
  const missedAct = await tools.channel_action.execute({
    channel: 'feishu',
    action: 'react',
    params: { quote: '不存在的句子', emoji: 'THUMBSUP' },
  })
  assert.equal(missedAct.ok, false)
  assert.match(missedAct.reason, /未匹配到/)
  assert.equal(actions.length, 1)
})

test('channel_send falls back to HEAD session chain (/whale/talk/recent) across restarts and rotations', async () => {
  const delivered = []
  const gw = createGateway({
    workBridge: {
      async fetchWhale(path) {
        assert.match(path, /^\/whale\/talk\/recent\?limit=/)
        return {
          ok: true,
          async json() {
            return {
              items: [
                { kind: 'message', id: 'prev_session_msg_1', role: 'user', text: '上一个 HEAD 会话里提到的架构决策' },
                { kind: 'transcript', id: 'transcript-feishu-x-1', channel: 'feishu', lines: [{ who: 'owner', text: '架构决策在飞书里也说过' }] },
                { kind: 'message', id: 'prev_session_msg_2', role: 'her', text: '好的，我记下了那个架构决策' },
              ],
            }
          },
        }
      },
    },
  })
  gw.registerChannel({
    id: 'web',
    kind: 'web',
    deliver: async (env) => {
      delivered.push(env)
      return { delivered: true, externalId: env.id }
    },
  })

  // Timeline is empty (simulating fresh restart or post-rotation lookup).
  const res = await gw.sendToChannel({
    channelId: 'desktop',
    text: '顺着上次的架构决策继续说',
    quote: '架构决策',
    quoteRole: 'user',
  })
  assert.equal(res.delivered, true)
  assert.equal(delivered.at(-1)?.replyTo?.envelopeId, 'prev_session_msg_1')
  assert.match(delivered.at(-1)?.replyTo?.excerpt, /上一个 HEAD 会话/)

  // The host names her `her`; quoting her own earlier words must still resolve.
  const hers = await gw.sendToChannel({ channelId: 'desktop', text: '接着说', quote: '记下了那个架构决策', quoteRole: 'assistant' })
  assert.equal(hers.delivered, true)
  assert.equal(delivered.at(-1)?.replyTo?.envelopeId, 'prev_session_msg_2')
})
