import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

let vite
let App
let MobileMoreView
let transportMod
let nw

before(async () => {
  vite = await createServer({ root: new URL('.', import.meta.url).pathname, logLevel: 'error', server: { middlewareMode: true } })
  ;({ App } = await vite.ssrLoadModule('/src/App.tsx'))
  ;({ MobileMoreView } = await vite.ssrLoadModule('/src/components/nav/MobileMoreView.tsx'))
  transportMod = await vite.ssrLoadModule('/src/shared/api/transport.ts')
  { const m = await vite.ssrLoadModule('/src/components/nav/nav-text.ts'); nw = m.navMessages[m.navLocale()] }
})

after(async () => { await vite?.close() })

test('App with initialMobileShell renders bottom MobileTabBar and data-layout=mobile', () => {
  const html = renderToStaticMarkup(React.createElement(App, { initialMobileShell: true }))
  assert.match(html, new RegExp(`aria-label="${nw.mobileTabs}"`))
  assert.doesNotMatch(html, new RegExp(`aria-label="${nw.primary}"`))
  assert.match(html, /data-layout="mobile"/)
  assert.doesNotMatch(html, /data-surface="mobile"/)
  assert.match(html, new RegExp(nw.chat))
  assert.match(html, new RegExp(nw.feed))
  assert.match(html, new RegExp(nw.goals))
  assert.match(html, new RegExp(nw.more))
})

test('MobileMoreView exposes Memory, Background, Resources, and Settings entries', () => {
  const html = renderToStaticMarkup(React.createElement(MobileMoreView, {
    personaName: 'Bloo',
    connected: true,
    hasNotes: false,
    hasRunningAgents: true,
    dnd: false,
    onToggleDnd: () => {},
    onOpenView: () => {},
  }))
  assert.match(html, new RegExp(nw.memory))
  assert.match(html, new RegExp(nw.agents))
  assert.match(html, new RegExp(nw.files))
  assert.match(html, new RegExp(nw.settings))
  assert.doesNotMatch(html, new RegExp(nw.notes))
})

test('detectClientChannelId ignores viewport width and deviceToken never leaks across origins', () => {
  const store = new Map()
  const session = new Map()
  const origWindow = globalThis.window
  const origDoc = globalThis.document
  globalThis.document = { documentElement: { dataset: {} } }
  globalThis.window = {
    innerWidth: 390,
    location: { search: '', origin: 'https://host-a.example' },
    localStorage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, v),
      removeItem: (k) => store.delete(k),
      key: (i) => [...store.keys()][i] ?? null,
      get length() { return store.size },
    },
    sessionStorage: {
      getItem: (k) => session.get(k) ?? null,
      setItem: (k, v) => session.set(k, v),
      removeItem: (k) => session.delete(k),
      key: (i) => [...session.keys()][i] ?? null,
      get length() { return session.size },
    },
  }
  try {
    // Narrow window alone does NOT switch channel identity to mobile.
    assert.equal(transportMod.detectClientChannelId(), 'web')

    // Stale token stored for another origin does NOT leak or override workKey.
    store.set('whale.device.token:https://other-host.example', 'wgd_stale')
    session.set('whale.work.key:', 'owner-key-1')
    assert.equal(transportMod.deviceToken(), '')
    assert.equal(transportMod.activeAuthToken(), 'owner-key-1')

    // Valid token for current origin without workKey identifies as mobile.
    session.clear()
    transportMod.saveDeviceToken('wgd_current')
    assert.equal(transportMod.deviceToken(), 'wgd_current')
    assert.equal(transportMod.activeAuthToken(), 'wgd_current')
    assert.equal(transportMod.detectClientChannelId(), 'mobile')
  } finally {
    globalThis.window = origWindow
    globalThis.document = origDoc
  }
})

test('isAllowedGatewayUrl allows HTTPS, loopback, .local, RFC1918 LAN, Tailscale and blocks public HTTP', () => {
  const allowed = [
    'https://happy.paper2any.com',
    'http://127.0.0.1:4190',
    'http://localhost:4190',
    'http://192.168.1.24:4190',
    'http://10.0.0.5:4190',
    'http://172.16.8.9:4190',
    'http://100.88.12.34:4190',
    'http://mac-mini.local:4190',
  ]
  for (const raw of allowed) {
    assert.equal(transportMod.isAllowedGatewayUrl(new URL(raw)), true, `expected allowed: ${raw}`)
  }
  assert.equal(transportMod.isAllowedGatewayUrl(new URL('http://example.com:4190')), false)
  assert.equal(transportMod.isAllowedGatewayUrl(new URL('http://172.32.0.1:4190')), false)
  assert.equal(transportMod.isAllowedGatewayUrl(new URL('http://100.128.0.1:4190')), false)
})

test('createHttpGatewayTransport injects deviceToken header and resolves media as blob URL when authenticated', async () => {
  const store = new Map()
  const origWindow = globalThis.window
  const origFetch = globalThis.fetch
  const origCreateObj = URL.createObjectURL
  globalThis.window = {
    location: { search: '', origin: 'https://happy.paper2any.com' },
    localStorage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, v),
      removeItem: (k) => store.delete(k),
      key: (i) => [...store.keys()][i] ?? null,
      get length() { return store.size },
    },
    sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {}, key: () => null, length: 0 },
  }
  const seen = []
  globalThis.fetch = async (url, init) => {
    const auth = new Headers(init?.headers).get('authorization')
    seen.push({ url: String(url), auth })
    return new Response(new Blob(['img'], { type: 'image/png' }), { status: 200 })
  }
  URL.createObjectURL = () => 'blob:mock-123'
  try {
    transportMod.saveDeviceToken('wgd_test_token', 'https://happy.paper2any.com')
    const t = transportMod.createHttpGatewayTransport()
    assert.equal(t.peekMediaUrl('/gateway/file/abc'), null)
    const resolved = await t.resolveMediaUrl('/gateway/file/abc')
    assert.equal(resolved, 'blob:mock-123')
    assert.equal(t.peekMediaUrl('/gateway/file/abc'), 'blob:mock-123')
    assert.equal(seen[0].auth, 'Bearer wgd_test_token')
  } finally {
    globalThis.window = origWindow
    globalThis.fetch = origFetch
    URL.createObjectURL = origCreateObj
  }
})
