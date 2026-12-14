import test from 'node:test'
import assert from 'node:assert/strict'
import { APP_VIEWS, SETTINGS_MAP, resolveSettingsTarget } from 'whale-girl-bot/protocol/app-map'
import { assertSafeState, defineDescriptor, findSensitiveStateKeys, validateDescriptor } from 'whale-girl-bot/protocol/manifest'
import { parseWhaleUri } from 'whale-girl-bot/protocol/whale-uri'
import { createManifestRegistry } from 'whale-girl-bot/plugins/manifest'
import { manifestToolSpec } from 'whale-girl-bot/plugins/manifest/agent'

test('defineDescriptor enforces schema, summary length, and URI whitelist', () => {
  const valid = defineDescriptor({
    id: 'sample-domain',
    category: 'runtime',
    summary: '简短清晰的域摘要',
    uri: 'whale://settings/channels/feishu',
    doc: '详细说明',
  })
  assert.equal(valid.id, 'sample-domain')
  assert.equal(valid.uri, 'whale://settings/channels/feishu')

  assert.throws(() => defineDescriptor({ id: 'Bad_Id', category: 'runtime', summary: 'x', doc: 'y' }), /must match/)
  assert.throws(() => defineDescriptor({ id: 'ok', category: 'unknown', summary: 'x', doc: 'y' }), /category/)
  assert.throws(() => defineDescriptor({ id: 'ok', category: 'runtime', summary: 'a'.repeat(49), doc: 'y' }), /exceeds 48/)
  assert.throws(() => defineDescriptor({ id: 'ok', category: 'surface', summary: 'x', doc: 'y', uri: 'whale://settings/nonexistent' }), /VALID_APP_URIS/)
  assert.ok(validateDescriptor({ id: 'ok', category: 'surface', summary: 'x', doc: 'y', uri: 'https://example.com' }).length > 0)
})

test('createManifestRegistry supports 2-stage progressive disclosure, prefix matching, redaction, and timeout isolation', async () => {
  const reg = createManifestRegistry({ stateTimeoutMs: 60 })
  const index = await reg.inspect()
  assert.equal(index.ok, true)
  assert.equal(index.mode, 'index')
  assert.ok(index.topics.some((t) => t.id === 'ui'))
  assert.ok(index.topics.some((t) => t.id === 'settings'))
  assert.ok(index.topics.some((t) => t.id === 'architecture'))

  // Prefix matching
  const arch = await reg.inspect('arch')
  assert.equal(arch.ok, true)
  assert.equal(arch.id, 'architecture')
  assert.match(arch.doc, /HEAD/)

  // Unknown topic returns available ids
  const miss = await reg.inspect('nonexistent-xyz')
  assert.equal(miss.ok, false)
  assert.equal(miss.error, 'unknown_topic')
  assert.ok(Array.isArray(miss.available) && miss.available.includes('settings'))

  // Sensitive state key detection blocks secret leakage
  assert.deepEqual(findSensitiveStateKeys({ safe: true, nested: { apiKey: 'sk-123', app_secret: 'abc' } }), ['nested.apiKey', 'nested.app_secret'])
  assert.throws(() => assertSafeState('demo', { access_token: 'tok' }), /leaked sensitive keys/)

  reg.register({
    id: 'leaky',
    category: 'extensions',
    summary: '测试脱敏拦截',
    doc: '不应暴露密钥',
    state: () => ({ appSecret: 'top-secret' }),
  })
  const leakyRes = await reg.inspect('leaky')
  assert.equal(leakyRes.ok, true)
  assert.equal(leakyRes.state.available, false)
  assert.match(leakyRes.state.error, /leaked sensitive keys/)

  // Timeout isolation
  reg.register({
    id: 'slow',
    category: 'runtime',
    summary: '测试超时隔离',
    doc: '慢状态应降级',
    state: () => new Promise((r) => setTimeout(() => r({ ok: true }), 300)),
  })
  const slowRes = await reg.inspect('slow')
  assert.equal(slowRes.ok, true)
  assert.equal(slowRes.state.available, false)
  assert.match(slowRes.state.error, /timed out/)
})

test('self_inspect tool declares dsh 0.3 parameters and output { schema, render } and executes cleanly', async () => {
  const reg = createManifestRegistry()
  const tool = manifestToolSpec(reg)
  assert.equal(tool.name, 'self_inspect')
  assert.equal(tool.parameters?.type, 'object')
  assert.equal('inputSchema' in tool, false)
  assert.ok(tool.output && typeof tool.output.schema === 'object' && typeof tool.output.render === 'function')

  const res = await tool.execute({ topic: 'settings' })
  assert.equal(res.ok, true)
  assert.equal(res.id, 'settings')
  const rendered = tool.output.render({ topic: 'settings' }, res)
  assert.ok(Array.isArray(rendered) && rendered.length === 1 && rendered[0].type === 'text')
  assert.match(rendered[0].text, /whale:\/\/settings\/channels\/feishu/)
})

test('app-map.mjs resolves all SETTINGS_MAP deep links and aliases cleanly', () => {
  for (const v of APP_VIEWS) {
    assert.ok(parseWhaleUri(v.uri), `APP_VIEWS uri must parse: ${v.uri}`)
  }
  for (const s of SETTINGS_MAP) {
    const parsed = parseWhaleUri(s.uri)
    assert.ok(parsed, `SETTINGS_MAP uri must parse: ${s.uri}`)
    const target = resolveSettingsTarget(parsed)
    assert.equal(target.category, s.category)
    assert.equal(target.subView, s.subView)
    assert.equal(target.highlightItem, s.highlightItem ?? null)
  }
  // Friendly leaf alias
  assert.deepEqual(resolveSettingsTarget(parseWhaleUri('whale://settings/pet')), {
    category: 'channels',
    subView: 'pet',
    highlightItem: null,
  })
})
