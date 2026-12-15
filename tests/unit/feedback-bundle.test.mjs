import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildFeedbackBundle,
  collectRecentErrors,
  FEEDBACK_SCHEMA_VERSION,
  redactString,
  redactValue,
} from 'whale-girl-bot/plugins/feedback/bundle'
import { createFeedbackService, handleFeedbackHttp } from 'whale-girl-bot/plugins/feedback'

function sampleSessions() {
  return [
    {
      sessionId: 'sess-alpha-001',
      events: [
        { seq: 1, type: 'turn/start', time: 1700000001000 },
        { seq: 2, type: 'user/message', time: 1700000001100, data: { content: '我的私人银行卡号 622202123456 密码不要外泄' } },
        {
          seq: 3,
          type: 'tool/call',
          time: 1700000001200,
          data: {
            callId: 'c1',
            name: 'channel_send',
            arguments: JSON.stringify({ channel: 'feishu', text: '私人内容', api_key: 'sk-proj-supersecretkey1234567890' }),
          },
        },
        {
          seq: 4,
          type: 'tool/result',
          time: 1700000001450,
          data: {
            toolCallId: 'c1',
            isError: true,
            content: JSON.stringify({ ok: false, error: 'feishu_offline at /Users/alice/.whale/secrets.json' }),
          },
        },
        { seq: 5, type: 'assistant/message', time: 1700000001800, data: { content: '飞书离线了，Bearer ghp_1234567890abcdefghij123456' } },
        { seq: 6, type: 'turn/end', time: 1700000002000, data: { reason: 'completed', usage: { inputTokens: 1200, outputTokens: 85 } } },
      ],
    },
  ]
}

test('Tier 0 includes diagnostics and omits trajectory completely', () => {
  const { bundle, markdown } = buildFeedbackBundle({
    tier: 0,
    appVersion: '0.12.1',
    route: 'whale://settings/channels/feishu',
    errorCode: 'ECONNREFUSED',
    userNote: '飞书连不上',
    sessions: sampleSessions(),
    recentErrors: [{ source: 'gateway', message: 'connect ECONNREFUSED /Users/alice/app.log' }],
    homeDir: '/Users/alice',
  })
  assert.equal(bundle.schemaVersion, FEEDBACK_SCHEMA_VERSION)
  assert.equal(bundle.tier, 0)
  assert.equal(bundle.trajectory, undefined)
  assert.equal(bundle.meta.appVersion, '0.12.1')
  assert.ok(!JSON.stringify(bundle).includes('/Users/alice'))
  assert.ok(markdown.includes('Tier 0'))
  assert.ok(markdown.includes('ECONNREFUSED'))
})

test('Tier 1 structural trajectory never leaks private chat text or secrets', () => {
  const { bundle, markdown } = buildFeedbackBundle({
    tier: 1,
    appVersion: '0.12.1',
    sessions: sampleSessions(),
    homeDir: '/Users/alice',
    whaleHome: '/Users/alice/.whale',
  })
  const serialized = JSON.stringify(bundle) + markdown
  assert.equal(bundle.tier, 1)
  assert.equal(bundle.trajectory.mode, 'structural')
  assert.equal(bundle.trajectory.includedTurns, 1)
  // Hard structural isolation: zero private message text, zero secret strings
  assert.ok(!serialized.includes('银行卡号'))
  assert.ok(!serialized.includes('私人内容'))
  assert.ok(!serialized.includes('sk-proj-'))
  assert.ok(!serialized.includes('ghp_'))
  assert.ok(!serialized.includes('/Users/alice'))
  // Preserves harness skeleton: tool name, argKeys, duration, error status
  const events = bundle.trajectory.turns[0].events
  const toolCall = events.find((e) => e.type === 'tool_call')
  const toolRes = events.find((e) => e.type === 'tool_result')
  assert.equal(toolCall.name, 'channel_send')
  assert.deepEqual(toolCall.argKeys, ['channel', 'text', 'api_key'])
  assert.equal(toolRes.ok, false)
  assert.equal(toolRes.durationMs, 250)
})

test('Tier 2 trajectory slice redacts paths, API keys, Bearer tokens, and sensitive object keys', () => {
  const { bundle } = buildFeedbackBundle({
    tier: 2,
    appVersion: '0.12.1',
    sessions: sampleSessions(),
    homeDir: '/Users/alice',
    whaleHome: '/Users/alice/.whale',
  })
  const serialized = JSON.stringify(bundle)
  assert.equal(bundle.trajectory.mode, 'slice')
  assert.ok(!serialized.includes('sk-proj-supersecretkey1234567890'))
  assert.ok(!serialized.includes('ghp_1234567890abcdefghij123456'))
  assert.ok(!serialized.includes('/Users/alice'))
  assert.ok(serialized.includes('<REDACTED>'))
  const toolCall = bundle.trajectory.turns[0].events.find((e) => e.type === 'tool_call')
  assert.equal(toolCall.args.api_key, '<REDACTED>')
  assert.equal(toolCall.args.channel, 'feishu')
})

test('redactString & redactValue strip common secret formats and home directories', () => {
  const raw = 'Authorization: Bearer secretToken123456 at /Users/bob/.whale/config app_secret="my_super_secret_val"'
  const clean = redactString(raw, { homeDir: '/Users/bob', whaleHome: '/Users/bob/.whale' })
  assert.ok(!clean.includes('secretToken123456'))
  assert.ok(!clean.includes('my_super_secret_val'))
  assert.ok(!clean.includes('/Users/bob'))
  assert.ok(clean.includes('<WHALE_HOME>'))

  const obj = redactValue({ password: 'abc', nested: { token: 'xyz', ok: 'keep' } })
  assert.equal(obj.password, '<REDACTED>')
  assert.equal(obj.nested.token, '<REDACTED>')
  assert.equal(obj.nested.ok, 'keep')
})

test('collectRecentErrors tails only error/warn lines and redacts paths', () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-fb-'))
  try {
    const logPath = join(dir, 'host.log')
    writeFileSync(
      logPath,
      [
        'INFO boot ok',
        'WARN slow request at /Users/bob/project',
        'ERROR failed to connect Bearer tok_abcdef12345678',
      ].join('\n'),
    )
    const errs = collectRecentErrors({ logFiles: [{ source: 'host', path: logPath }], redactCtx: { homeDir: '/Users/bob' } })
    assert.equal(errs.length, 2)
    assert.ok(!errs[0].message.includes('/Users/bob'))
    assert.ok(!errs[1].message.includes('tok_abcdef12345678'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('handleFeedbackHttp serves POST /whale/feedback/bundle cleanly', async () => {
  const feedback = createFeedbackService({
    appVersion: '0.12.1',
    issueUrl: 'https://example.com/issues/new',
    logFiles: [],
  })
  let status = 0
  let body = ''
  const res = {
    writeHead(code) { status = code },
    end(text) { body = text },
  }
  const handled = await handleFeedbackHttp(
    { method: 'POST' },
    res,
    new URL('http://127.0.0.1/whale/feedback/bundle'),
    // Host whaleHttp passes readJsonBody, which resolves to an already-parsed object.
    { feedback, readBody: async () => ({ tier: 1, userNote: 'test report' }) },
  )
  assert.equal(handled, true)
  assert.equal(status, 200)
  const parsed = JSON.parse(body)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.schemaVersion, FEEDBACK_SCHEMA_VERSION)
  assert.equal(parsed.issueUrl, 'https://example.com/issues/new')
  assert.equal(parsed.bundle.userNote, 'test report')
})
