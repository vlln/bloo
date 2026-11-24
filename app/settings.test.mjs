import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

let vite, SettingsPanel, gateway
before(async () => {
  // The panel localizes off navigator.language; pin zh so wording assertions are stable.
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'zh-CN' })
  vite = await createServer({ server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' })
  ;({ SettingsPanel } = await vite.ssrLoadModule('/src/components/settings/SettingsPanel.tsx'))
  gateway = await vite.ssrLoadModule('/src/lib/gateway.ts')
})
after(async () => { await vite?.close() })

const state = {
  extensions: [{ id: 'skills', kind: 'skill', name: 'Demo skill' }],
  runtime: {
    surfaces: [{ id: 'web', kind: 'web', name: 'Web', status: 'online', current: true }],
    workers: [{ id: 'worker', name: 'Demo Worker', kind: 'dsh', status: 'idle', enabled: true }],
  },
}
const hostSettings = {
  workerLimits: { maxConcurrent: 3, dispatchTimeoutMs: 1475 },
  drivers: ['dsh'], pairedHosts: ['Paired demos'],
  extensions: [
    { id: 'nightly', kind: 'trigger', schedule: '0 2 * * *', endpoint: 'https://example.test/?token=private-bearer' },
    { id: 'webhook', kind: 'trigger', eventType: 'ci.failed' },
    { id: 'docs', kind: 'connector', transport: 'mcp', name: 'Docs MCP' },
  ],
}
const noop = () => {}
const render = (page, props = {}) => renderToStaticMarkup(createElement(SettingsPanel, {
  page, navigate: noop, state, tasks: [], hostSettings, hostStatus: null, usageStatus: null,
  memoryRefresh: 0, locate: noop, onSetWorkKey: noop, ...props,
}))

test('the three top views are always there, and each view shows its sections', () => {
  for (const page of ['channels', 'capabilities', 'internal']) {
    const html = render(page)
    assert.match(html, /aria-selected="true"/)
    assert.match(html, /通道[\s\S]*能力[\s\S]*内部|Channels[\s\S]*Capabilities[\s\S]*Internal/)
  }
  const channels = render('channels')
  assert.match(channels, /aria-label="IM 渠道"[\s\S]*aria-label="飞书连接"/)
  assert.match(channels, /aria-label="表达表面"/)
  assert.doesNotMatch(channels, /aria-label="访问密钥"/)
  assert.doesNotMatch(render('capabilities'), /aria-label="飞书连接"/)
  const internal = render('internal')
  assert.match(internal, /aria-label="记忆"[\s\S]*事实[\s\S]*夜间整理/)
  assert.match(internal, /aria-label="用量限制"[\s\S]*aria-label="统计"[\s\S]*aria-label="访问密钥"/)
})

test('the dead desktop panel channel and this client itself never show in the surface list', () => {
  const html = render('channels', {
    state: {
      extensions: [],
      runtime: {
        surfaces: [
          { id: 'desktop:panel', kind: 'desktop', name: '桌面面板', status: 'offline' },
          { id: 'web', kind: 'web', name: '主 Client', status: 'online', current: true },
          { id: 'desktop:pet', kind: 'pet', name: '桌宠身体', status: 'online' },
        ],
        workers: [],
      },
    },
  })
  assert.doesNotMatch(html, /桌面面板|desktop:panel|主 Client/)
  assert.match(html, /桌宠身体/)
})

test('tools display Worker and extension entries, usages sit on the same view, and limits are not guessed', () => {
  const capabilities = render('capabilities')
  assert.match(capabilities, /Paired demos[\s\S]*Demo Worker[\s\S]*Demo skill[\s\S]*Docs MCP/)
  assert.match(capabilities, /aria-label="Worker 与宿主"[\s\S]*已配对宿主[\s\S]*Paired demos/)
  assert.doesNotMatch(capabilities, /private-bearer|example\.test/)
  // Triggers wait for the usage list before they may appear, even though the host knows them.
  assert.doesNotMatch(capabilities, /ci\.failed|nightly/)
  // Triggers stay off the page until the usage list has said which of them it already shows (usages.test.mjs).
  const noHost = render('capabilities', { hostStatus: 'Gateway 未连接', state: { ...state, extensions: hostSettings.extensions } })
  assert.match(noHost, /0 2 \* \* \*[\s\S]*ci\.failed/)
  // Even an unreachable host never leaks an extension's endpoint or secrets.
  assert.doesNotMatch(noHost, /private-bearer|example\.test/)
  assert.match(render('internal'), /3 个[\s\S]*1,?475 ms/)
  assert.match(render('internal', { hostSettings: null }), /宿主没有提供派发限制/)
})

test('saved work keys remain masked and clearing the key removes the stored entry', () => {
  const storage = new Map()
  globalThis.window = {
    location: { search: '' },
    localStorage: { getItem: () => null },
    sessionStorage: {
      setItem: (key, value) => storage.set(key, value),
      getItem: (key) => storage.get(key),
      removeItem: (key) => storage.delete(key),
    },
  }
  try {
    gateway.saveWorkKey(' stored-test-secret ')
    assert.equal(gateway.workKey(), 'stored-test-secret')
    const html = render('internal')
    assert.match(html, /本标签页已保存，不回显[\s\S]*type="password"/)
    assert.doesNotMatch(html, /stored-test-secret|authorization|href=/)
    gateway.saveWorkKey('')
    assert.equal(gateway.workKey(), '')
    assert.equal(storage.size, 0)
  } finally {
    delete globalThis.window
  }
})

test('extension grants show localized lifecycle, risk, scope and expiry with safe fallbacks', (t) => {
  const language = Object.getOwnPropertyDescriptor(navigator, 'language')
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'zh-CN' })
  t.after(() => { if (language) Object.defineProperty(navigator, 'language', language); else delete navigator.language })
  const entries = ['proposed', 'active', 'revoked', 'expired'].map((status) => ({
    id: status, name: `Grant ${status}`, kind: 'connector', transport: 'mcp', status,
    riskLevel: 'grants-capability', scope: status === 'active' ? { type: 'task', taskId: 'task-demo' } : { type: 'global' },
    expiresAt: status === 'proposed' ? null : '2026-11-20T12:00:00Z',
  }))
  const html = render('capabilities', { state: null, hostSettings: { ...hostSettings, extensions: entries } })
  for (const label of ['待确认', '已生效', '已撤销', '已过期', '授予能力', '授权范围', '全局', '任务 · task-demo', '有效期', '无到期时间']) assert.ok(html.includes(label), label)
  assert.match(html, /2026/)
  assert.doesNotMatch(html, />grants-capability<|>proposed<|undefined|Invalid Date/)
  const fallback = render('capabilities', { state: null, hostSettings: { ...hostSettings, extensions: [
    { id: 'missing', kind: 'skill' },
    { id: 'unknown', kind: 'skill', status: 'future-status', riskLevel: 'future-risk', scope: { type: 'future' }, expiresAt: 'bad' },
    { id: 'health', kind: 'skill', status: 'approved', riskLevel: 'read', scope: { type: 'task' } },
  ] } })
  assert.match(fallback, /未提供/)
  assert.match(fallback, /到期时间无效/)
  assert.match(fallback, /已批准（尚未生效）/)
  assert.doesNotMatch(fallback, /future-status|future-risk|undefined|Invalid Date/)
  assert.match(render('capabilities', { state: null, hostSettings: { ...hostSettings, extensions: [] } }), /暂无已配置的连接|已注册 Worker/)
})

test('statistics show measured token fields, partial coverage and per-task timing and outcomes', () => {
  const makeTask = (id, counts, usage) => ({
    id, title: id, diagnostics: {
      counts, turns: Object.values(counts).reduce((a, b) => a + b, 0), successRate: 0.5,
      meanTurnDurationMs: 500, taskDurationMs: 1500, usage,
    },
  })
  const tasks = [
    makeTask('Measured task', { success: 1, error: 1, unknown: 2 }, { status: 'available', tokens: { inputTokens: 11, outputTokens: 4 } }),
    makeTask('Unmetered task', { success: 2 }, { status: 'unavailable' }),
  ]
  const html = render('internal', { tasks })
  assert.match(html, /75%/)
  assert.match(html, /1\/2 个工单有记录/)
  assert.match(html, /输入 token<\/dt>[^>]*[^<]*>11<\/dd>/)
  assert.doesNotMatch(html, /总 token/)
  assert.match(html, /按工单查看[\s\S]*Measured task[\s\S]*失败 1[\s\S]*平均回合耗时：0\.5 秒[\s\S]*工单总耗时：1\.5 秒/)
  assert.match(render('internal', { tasks: [tasks[1]] }), /暂无 token 数据/)
})
