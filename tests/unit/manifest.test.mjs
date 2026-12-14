import test from 'node:test'
import assert from 'node:assert/strict'
import { APP_VIEWS, SETTINGS_MAP, resolveSettingsTarget } from 'whale-girl-bot/protocol/app-map'
import { assertSafeState, defineDescriptor, findSensitiveStateKeys, validateDescriptor } from 'whale-girl-bot/protocol/manifest'
import { parseWhaleUri } from 'whale-girl-bot/protocol/whale-uri'
import { createGateway } from 'whale-girl-bot/gateway'
import { createManifestHttpHandler, createManifestRegistry } from 'whale-girl-bot/plugins/manifest'
import { bindLifeManifest } from 'whale-girl-bot/plugins/manifest/runtime-descriptors'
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

  const withTools = defineDescriptor({
    id: 'with-tools',
    category: 'runtime',
    summary: '带工具声明的域',
    tools: ['demo_tool', 'demo_tool'],
    doc: '验证 tools 去重与格式校验',
  })
  assert.deepEqual(withTools.tools, ['demo_tool'])
  assert.throws(() => defineDescriptor({ id: 'bad-tools', category: 'runtime', summary: 'x', doc: 'y', tools: ['Bad-Tool'] }), /tool name/)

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

test('createManifestHttpHandler serves loopback-only JSON & Markdown views for index, single topic, and all', async () => {
  const reg = createManifestRegistry()
  reg.register({
    id: 'demo-live',
    category: 'runtime',
    summary: '测试动态状态',
    doc: '用于验证 HTTP 端点同时输出静态 doc 与动态 state。',
    state: () => ({ healthy: true, count: 2 }),
  })
  const handler = createManifestHttpHandler(reg)

  const call = async (url, { method = 'GET', remoteAddress = '127.0.0.1' } = {}) => {
    let status = 0
    let headers = {}
    let body = ''
    await handler(
      { method, url, socket: { remoteAddress } },
      {
        writeHead(code, hdrs) { status = code; headers = hdrs },
        end(chunk = '') { body += String(chunk) },
      },
    )
    return { status, headers, body }
  }

  // Non-loopback rejected
  const denied = await call('/whale-manifest', { remoteAddress: '192.168.1.9' })
  assert.equal(denied.status, 403)

  // Non-GET rejected
  const badMethod = await call('/whale-manifest', { method: 'POST' })
  assert.equal(badMethod.status, 405)

  // Index JSON
  const idx = await call('/whale-manifest')
  assert.equal(idx.status, 200)
  const idxJson = JSON.parse(idx.body)
  assert.equal(idxJson.mode, 'index')
  assert.ok(idxJson.topics.some((t) => t.id === 'demo-live'))

  // Single topic with live state
  const detail = await call('/whale-manifest?topic=demo-live')
  assert.equal(detail.status, 200)
  const detailJson = JSON.parse(detail.body)
  assert.equal(detailJson.mode, 'detail')
  assert.deepEqual(detailJson.state, { healthy: true, count: 2 })

  // All topics as Markdown
  const allMd = await call('/whale-manifest?topic=all&format=md')
  assert.equal(allMd.status, 200)
  assert.match(allMd.headers['content-type'], /text\/markdown/)
  assert.match(allMd.body, /## `demo-live` — 测试动态状态/)
  assert.match(allMd.body, /"healthy": true/)

  // Unknown topic returns 404
  const notFound = await call('/whale-manifest?topic=does-not-exist')
  assert.equal(notFound.status, 404)
})

test('bindLifeManifest falls back to installed skills scan when getSkills is omitted', async () => {
  const reg = createManifestRegistry()
  const dispose = bindLifeManifest(reg, { dir: '/tmp/nonexistent-whale-test-dir' })
  try {
    const res = await reg.inspect('skills')
    assert.equal(res.ok, true)
    assert.ok(res.state.count >= 1, `expected bundled skills to be discovered, got ${res.state.count}`)
    assert.ok(res.state.skills.some((s) => s.id === 'im' || s.name === 'im'))
  } finally {
    dispose()
  }
})

test('gateway registerBodySurface stores normalized screen geometry for point_at and preserves it across updates', () => {
  const gw = createGateway({ dir: '/tmp/nonexistent-gw-geo-test' })
  const validGeo = {
    displayPx: { width: 3024, height: 1964 },
    workAreaPx: { left: 0, top: 74, width: 3024, height: 1890 },
    scale: 2,
    petFootPx: { x: 2680, y: 1840 },
  }
  const first = gw.registerBodySurface({ surfaceId: 'desktop:pet', capabilities: {}, geometry: validGeo })
  assert.deepEqual(first.geometry, validGeo)

  // Re-registering without geometry preserves previous snapshot
  const second = gw.registerBodySurface({ surfaceId: 'desktop:pet', capabilities: { supportsWhisper: true } })
  assert.deepEqual(second.geometry, validGeo)

  // Invalid geometry is ignored without clobbering valid snapshot
  const third = gw.registerBodySurface({ surfaceId: 'desktop:pet', capabilities: {}, geometry: { scale: -1 } })
  assert.deepEqual(third.geometry, validGeo)
})
