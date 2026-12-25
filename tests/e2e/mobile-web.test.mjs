import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, resolve, sep } from 'node:path'
import test from 'node:test'
import { createGateway } from 'whale-girl-bot/gateway'
import { createWebClientAdapter } from 'whale-girl-bot/gateway/adapters/client-web'
import { connectWebSocket } from '../../host/protocol/ws-codec.mjs'
import { createRelayServer } from '../../relay/server.mjs'

const REPO = resolve(new URL('../..', import.meta.url).pathname)
const DIST_DIR = join(REPO, 'app/dist')
const CHROME_BIN = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
}

function startStaticServer(rootDir) {
  return new Promise((resolveStart) => {
    const srv = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '')
      let filePath = resolve(rootDir, rel)
      if (!filePath.startsWith(rootDir + sep) && filePath !== rootDir) {
        res.writeHead(403)
        res.end('forbidden')
        return
      }
      if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
        filePath = join(rootDir, 'index.html')
      }
      const ext = extname(filePath).toLowerCase()
      res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': 'no-store' })
      res.end(readFileSync(filePath))
    })
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      resolveStart({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((done) => { srv.close(() => done()); srv.closeAllConnections?.() }),
      })
    })
  })
}

async function waitForCondition(fn, label, timeoutMs = 12_000, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs
  let lastErr = null
  while (Date.now() < deadline) {
    try {
      const val = await fn()
      if (val) return val
    } catch (err) {
      lastErr = err
    }
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  throw new Error(`Timed out waiting for ${label}${lastErr ? `: ${lastErr.message}` : ''}`)
}

async function launchHeadlessChrome(userDataDir) {
  const proc = spawn(CHROME_BIN, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] })

  const port = await new Promise((resolvePort, rejectPort) => {
    let buf = ''
    const timer = setTimeout(() => rejectPort(new Error(`Chrome DevTools timeout. stderr=${buf}`)), 15_000)
    proc.stderr.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      const m = buf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)
      if (m) {
        clearTimeout(timer)
        resolvePort(Number(m[1]))
      }
    })
    proc.once('exit', (code) => {
      clearTimeout(timer)
      rejectPort(new Error(`Chrome exited early (${code}). stderr=${buf}`))
    })
  })

  const targets = await waitForCondition(async () => {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`)
    const list = await res.json()
    const page = list.find((item) => item.type === 'page' && item.webSocketDebuggerUrl)
    return page || null
  }, 'Chrome page target')

  const ws = await connectWebSocket(targets.webSocketDebuggerUrl, { timeoutMs: 10_000 })
  let nextId = 1
  const pending = new Map()
  const exceptions = []
  ws.on('message', (raw) => {
    let msg
    try { msg = JSON.parse(raw) } catch { return }
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)))
      else p.resolve(msg.result)
      return
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      exceptions.push(msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || 'exception')
    }
  })

  const send = (method, params = {}) => new Promise((resolveSend, rejectSend) => {
    const id = nextId++
    pending.set(id, { resolve: resolveSend, reject: rejectSend })
    ws.sendJson({ id, method, params })
  })

  const evalJs = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'JS eval error')
    }
    return res.result?.value
  }

  return {
    send,
    evalJs,
    exceptions,
    close: async () => {
      ws.close(1000, 'done')
      proc.kill('SIGTERM')
      await new Promise((done) => {
        const t = setTimeout(() => { proc.kill('SIGKILL'); done() }, 3_000)
        proc.once('exit', () => { clearTimeout(t); done() })
      })
    },
  }
}

async function startFixtureGateway({ runtimeDir, secret, relayUrl, inboundLog }) {
  const gw = createGateway({
    runtimeDir,
    disableLanAutoStart: true,
    enableRelayAutoStart: true,
    hyperAgent: {
      async submitInput(env) {
        const text = env.content?.[0]?.text || ''
        inboundLog.push(text)
        setTimeout(() => {
          void gw.sendToChannel({ channelId: 'web', text: `echo:${text}` }).catch(() => {})
        }, 40)
        return { messageId: `mw-${inboundLog.length}`, text: `echo:${text}` }
      },
    },
  })
  await gw.registerChannel(createWebClientAdapter({ id: 'web' }))
  const started = await gw.startServer({ host: '127.0.0.1', port: 0, runtimeDir, secret, relayUrl })
  return { gw, started }
}

test('Mobile web E2E: real Chromium X25519 pairing over Relay, cross-tab share, keepalive bridge, and offline queue flush', {
  skip: (!existsSync(CHROME_BIN) || !existsSync(join(DIST_DIR, 'index.html'))) && 'Requires Chrome and built app/dist',
}, async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'bloo-mobile-e2e-'))
  const relayDir = join(tmp, 'relay')
  const runtimeDir = join(tmp, 'runtime')
  const chromeDir = join(tmp, 'chrome')
  const secret = 'mobile-web-e2e-owner-secret'
  const inboundLog = []

  const relay = await createRelayServer({ dataDir: relayDir }).start({ host: '127.0.0.1', port: 0 })
  const staticSrv = await startStaticServer(DIST_DIR)
  let gw1 = await startFixtureGateway({ runtimeDir, secret, relayUrl: relay.url, inboundLog })
  let gw2 = null
  const chrome = await launchHeadlessChrome(chromeDir)

  t.after(async () => {
    await chrome.close().catch(() => {})
    await gw2?.started?.close?.().catch(() => {})
    await gw1?.started?.close?.().catch(() => {})
    await staticSrv.close().catch(() => {})
    await relay.close().catch(() => {})
    rmSync(tmp, { recursive: true, force: true })
  })

  await waitForCondition(async () => {
    const res = await fetch(`${gw1.started.url}/gateway/devices`, { headers: { authorization: `Bearer ${secret}` } })
    const body = await res.json()
    return body.relayConnected === true
  }, 'Brain relay connection')

  const ticket = await (await fetch(`${gw1.started.url}/gateway/devices/pair-ticket`, {
    method: 'POST',
    headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
    body: JSON.stringify({ relayUrl: relay.url }),
  })).json()
  assert.ok(ticket.pairToken?.startsWith('bloo1_'))

  await chrome.send('Page.enable')
  await chrome.send('Runtime.enable')
  await chrome.send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 3,
    mobile: true,
  })
  await chrome.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `
      window.__BLOO_ANDROID__ = true;
      window.__blooSpy = { notifications: [], keepalive: false };
      window.BlooAndroid = {
        notify(title, body) { window.__blooSpy.notifications.push({ title, body }); },
        isKeepaliveEnabled() { return window.__blooSpy.keepalive; },
        setKeepalive(on) { window.__blooSpy.keepalive = Boolean(on); },
      };
    `,
  })

  const pairUrl = `${staticSrv.url}/?surface=mobile#pair=${encodeURIComponent(ticket.pairToken)}`
  await chrome.send('Page.navigate', { url: pairUrl })

  // 1. Auto-pairing scrubs #pair= and mounts mobile 4-tab shell with enabled composer.
  await waitForCondition(() => chrome.evalJs(`
    !window.location.href.includes('#pair=')
    && Boolean(document.querySelector('[data-layout="mobile"]'))
    && document.querySelectorAll('nav[aria-label] button').length === 4
    && document.querySelector('[role="textbox"]')?.getAttribute('contenteditable') === 'true'
  `), 'mobile shell auto-paired and ready', 15_000)

  // 2. Switch to Feed tab -> trigger __blooReceiveShare -> switches back to Chat & injects text -> click Send -> sees echo.
  await chrome.evalJs(`(() => {
    const btns = Array.from(document.querySelectorAll('nav[aria-label] button'));
    btns[1]?.click();
  })()`)
  await waitForCondition(() => chrome.evalJs(`(() => {
    const mainDiv = document.querySelector('main')?.parentElement;
    return Boolean(mainDiv && mainDiv.className.includes('hidden'));
  })()`), 'Feed tab active')

  const shareText = '浏览器E2E分享测试'
  await chrome.evalJs(`window.__blooReceiveShare(${JSON.stringify(shareText)});`)
  await waitForCondition(() => chrome.evalJs(`(() => {
    const mainDiv = document.querySelector('main')?.parentElement;
    const editor = document.querySelector('[role="textbox"]');
    const sendBtn = document.querySelector('button[aria-label="发送"], button[aria-label="Send"]');
    return Boolean(mainDiv && !mainDiv.className.includes('hidden') && editor?.textContent?.includes(${JSON.stringify(shareText)}) && sendBtn);
  })()`), 'share switched to Chat and populated composer with send button')

  await chrome.evalJs(`document.querySelector('button[aria-label="发送"], button[aria-label="Send"]')?.click();`)
  await waitForCondition(() => chrome.evalJs(`
    document.body.innerText.includes(${JSON.stringify(`echo:${shareText}`)})
  `), 'encrypted round-trip reply rendered via Relay SSE', 12_000)
  assert.ok(inboundLog.includes(shareText))

  // 3. Open More -> Settings -> verify fingerprints match brainFingerprint & toggle Android keepalive switch + __blooAndroidBack.
  await chrome.evalJs(`(() => {
    const btns = Array.from(document.querySelectorAll('nav[aria-label] button'));
    btns[3]?.click();
  })()`)
  await waitForCondition(() => chrome.evalJs(`
    Array.from(document.querySelectorAll('button')).some((b) => /设置|Settings/.test(b.textContent || ''))
  `), 'More hub opened')
  await chrome.evalJs(`
    Array.from(document.querySelectorAll('button')).find((b) => /设置|Settings/.test(b.textContent || ''))?.click();
  `)
  await waitForCondition(() => chrome.evalJs(`
    Boolean(document.querySelector('[role="switch"]'))
    && Boolean(document.querySelector('[data-testid="host-fingerprint"]'))
    && Boolean(document.querySelector('[data-testid="device-fingerprint"]'))
  `), 'Settings keepalive switch and fingerprints rendered')
  const hostFpText = await chrome.evalJs(`document.querySelector('[data-testid="host-fingerprint"]')?.textContent?.trim() || ''`)
  const devFpText = await chrome.evalJs(`document.querySelector('[data-testid="device-fingerprint"]')?.textContent?.trim() || ''`)
  assert.equal(hostFpText, ticket.brainFingerprint)
  assert.match(devFpText, /^[0-9A-F]{4}( [0-9A-F]{4}){3}$/)
  await chrome.evalJs(`
    document.querySelector('[role="switch"]')?.click();
  `)
  assert.equal(await chrome.evalJs(`window.__blooSpy.keepalive`), true)
  const backHandled = await chrome.evalJs(`typeof window.__blooAndroidBack === 'function' ? window.__blooAndroidBack() : null`)
  assert.equal(typeof backHandled, 'boolean')

  // Verify zero horizontal overflow across mobile tabs (Chat / Feed / Matters / More / Settings).
  for (const [label, tabIdx] of [['Settings', null], ['Feed', 1], ['Matters', 2], ['More', 3], ['Chat', 0]]) {
    if (tabIdx !== null) {
      await chrome.evalJs(`document.querySelectorAll('nav[aria-label] button')[${tabIdx}]?.click()`)
      await new Promise((r) => setTimeout(r, 150))
    }
    const overflow = await chrome.evalJs(`document.documentElement.scrollWidth > window.innerWidth`)
    assert.equal(overflow, false, `Horizontal overflow detected on mobile ${label} view`)
  }
  await waitForCondition(() => chrome.evalJs(`(() => {
    const mainDiv = document.querySelector('main')?.parentElement;
    return Boolean(mainDiv && !mainDiv.className.includes('hidden'));
  })()`), 'back to Chat tab')

  // 4. Close Brain -> send offline message -> shows queued_offline clock icon -> restart Brain -> flushes & clears badge.
  await gw1.started.close()
  gw1 = null
  await new Promise((r) => setTimeout(r, 400))

  const offlineText = '离线暂存E2E'
  await chrome.evalJs(`window.__blooReceiveShare(${JSON.stringify(offlineText)});`)
  await waitForCondition(() => chrome.evalJs(`
    Boolean(document.querySelector('button[aria-label="发送"], button[aria-label="Send"]'))
  `), 'send button visible for offline message')
  await chrome.evalJs(`document.querySelector('button[aria-label="发送"], button[aria-label="Send"]')?.click();`)

  await waitForCondition(() => chrome.evalJs(`
    Boolean(document.querySelector('[aria-label="待上线送达"], [aria-label="Queued until online"]'))
  `), 'queued_offline clock badge rendered', 10_000)

  gw2 = await startFixtureGateway({ runtimeDir, secret, relayUrl: relay.url, inboundLog })
  await waitForCondition(() => inboundLog.includes(offlineText), 'offline message flushed to restarted Brain', 15_000)
  await waitForCondition(() => chrome.evalJs(`
    !document.querySelector('[aria-label="待上线送达"], [aria-label="Queued until online"]')
  `), 'queued_offline clock badge cleared after inbox_flushed', 15_000)

  assert.deepEqual(chrome.exceptions, [], `Unexpected uncaught browser exceptions: ${chrome.exceptions.join('; ')}`)
})
