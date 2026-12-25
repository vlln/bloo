// phi-metrology Observer A: Mobile browser adversarial & lifecycle E2E.
// 5D coordinate: Dynamic · External · Temporal · Logical · Adversarial
// Uses real Chromium (390x844), real RelayServer, real Gateway, and built app/dist (zero internal mocks).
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
    return list.find((item) => item.type === 'page' && item.webSocketDebuggerUrl) || null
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

test('Mobile adversarial E2E (phi-metrology Observer A): bad token recovery, encrypted media, reload persistence, and live 4403 revocation', {
  skip: (!existsSync(CHROME_BIN) || !existsSync(join(DIST_DIR, 'index.html'))) && 'Requires Chrome and built app/dist',
}, async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'bloo-mobile-adv-'))
  const relayDir = join(tmp, 'relay')
  const runtimeDir = join(tmp, 'runtime')
  const chromeDir = join(tmp, 'chrome')
  const ownerSecret = 'mobile-adv-owner-secret'

  const relay = await createRelayServer({ dataDir: relayDir }).start({ host: '127.0.0.1', port: 0 })
  const staticSrv = await startStaticServer(DIST_DIR)
  const gw = createGateway({
    runtimeDir,
    disableLanAutoStart: true,
    enableRelayAutoStart: true,
    hyperAgent: {
      async submitInput(env) {
        const text = env.content?.[0]?.text || ''
        setTimeout(() => {
          void gw.sendToChannel({
            channelId: 'web',
            text: `adv-media:${text}`,
            sticker: 'laugh',
          }).catch(() => {})
        }, 40)
        return { messageId: 'adv-1', text: 'ok' }
      },
    },
  })
  await gw.registerChannel(createWebClientAdapter({ id: 'web' }))
  const started = await gw.startServer({ host: '127.0.0.1', port: 0, runtimeDir, secret: ownerSecret, relayUrl: relay.url })
  const chrome = await launchHeadlessChrome(chromeDir)

  t.after(async () => {
    await chrome.close().catch(() => {})
    await started.close().catch(() => {})
    await staticSrv.close().catch(() => {})
    await relay.close().catch(() => {})
    try { rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore busy chrome dir */ }
  })

  await waitForCondition(async () => {
    const res = await fetch(`${started.url}/gateway/devices`, { headers: { authorization: `Bearer ${ownerSecret}` } })
    const body = await res.json()
    return body.relayConnected === true
  }, 'Brain relay connection')

  const ticket = await (await fetch(`${started.url}/gateway/devices/pair-ticket`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ownerSecret}`, 'content-type': 'application/json' },
    body: JSON.stringify({ relayUrl: relay.url }),
  })).json()
  assert.ok(ticket.pairToken?.startsWith('bloo1_'))
  assert.match(ticket.brainFingerprint, /^[0-9A-F]{4}( [0-9A-F]{4}){3}$/)

  await chrome.send('Page.enable')
  await chrome.send('Runtime.enable')
  await chrome.send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  })

  // A1: Bad pairing link scrubs URL fragment, stays on SetupScreen with error banner, then manual paste recovers cleanly.
  await chrome.send('Page.navigate', { url: `${staticSrv.url}/?surface=mobile#pair=bloo1_tampered_invalid` })
  await waitForCondition(() => chrome.evalJs(`
    !window.location.href.includes('#pair=')
    && !document.querySelector('[data-layout="mobile"]')
    && Boolean(document.querySelector('form input'))
    && Boolean(document.querySelector('form')?.innerText?.trim())
  `), 'A1 bad pairing fallback to SetupScreen with scrubbed URL', 12_000)

  const badHasError = await chrome.evalJs(`
    Boolean(document.querySelector('form [class*="danger"]'))
  `)
  assert.equal(badHasError, true, 'A1 expected visible pairing error banner on invalid token')

  await chrome.evalJs(`(() => {
    const input = document.querySelector('form input');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(ticket.pairToken)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('form')?.requestSubmit();
  })()`)
  await waitForCondition(() => chrome.evalJs(`
    Boolean(document.querySelector('[data-layout="mobile"]'))
    && document.querySelectorAll('nav[aria-label] button').length === 4
    && document.querySelector('[role="textbox"]')?.getAttribute('contenteditable') === 'true'
  `), 'A1 manual valid token pairing recovered into mobile shell', 15_000)

  // A2: Encrypted media (sticker laugh) decrypts via Relay into a live blob: <img> with naturalWidth > 0.
  await chrome.evalJs(`window.__blooReceiveShare('解密贴纸验证');`)
  await waitForCondition(() => chrome.evalJs(`
    Boolean(document.querySelector('button[aria-label="发送"], button[aria-label="Send"]'))
  `), 'A2 send button visible')
  await chrome.evalJs(`document.querySelector('button[aria-label="发送"], button[aria-label="Send"]')?.click();`)
  await waitForCondition(() => chrome.evalJs(`
    document.body.innerText.includes('adv-media:解密贴纸验证')
    && Array.from(document.querySelectorAll('main img')).some((img) => img.complete && img.naturalWidth > 0 && img.src.startsWith('blob:'))
  `), 'A2 encrypted sticker decrypted to blob URL image over Relay', 12_000)

  // A3: Full page reload preserves paired mobile shell and verifies dual-side key fingerprints.
  await chrome.send('Page.reload', { ignoreCache: false })
  await waitForCondition(() => chrome.evalJs(`
    Boolean(document.querySelector('[data-layout="mobile"]'))
    && document.querySelectorAll('nav[aria-label] button').length === 4
  `), 'A3 reload persisted paired mobile session', 12_000)

  await chrome.evalJs(`document.querySelectorAll('nav[aria-label] button')[3]?.click();`)
  await waitForCondition(() => chrome.evalJs(`
    Array.from(document.querySelectorAll('button')).some((b) => /设置|Settings/.test(b.textContent || ''))
  `), 'A3 More menu opened')
  await chrome.evalJs(`Array.from(document.querySelectorAll('button')).find((b) => /设置|Settings/.test(b.textContent || ''))?.click();`)
  await waitForCondition(() => chrome.evalJs(`
    Boolean(document.querySelector('[data-testid="host-fingerprint"]'))
    && Boolean(document.querySelector('[data-testid="device-fingerprint"]'))
  `), 'A3 Settings fingerprints visible after reload')
  const hostFp = await chrome.evalJs(`document.querySelector('[data-testid="host-fingerprint"]')?.textContent?.trim()`)
  const devFp = await chrome.evalJs(`document.querySelector('[data-testid="device-fingerprint"]')?.textContent?.trim()`)
  assert.equal(hostFp, ticket.brainFingerprint, 'A3 host fingerprint mismatch')
  assert.match(devFp, /^[0-9A-F]{4}( [0-9A-F]{4}){3}$/, 'A3 device fingerprint format invalid')

  // A4: Live revocation via desktop API tears down 4403 socket and boots online phone back to SetupScreen.
  const devList = await (await fetch(`${started.url}/gateway/devices`, {
    headers: { authorization: `Bearer ${ownerSecret}` },
  })).json()
  assert.equal(devList.devices.length, 1, 'Expected exactly 1 paired device')
  const deviceId = devList.devices[0].deviceId

  const revokeRes = await fetch(`${started.url}/gateway/devices/revoke`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ownerSecret}`, 'content-type': 'application/json' },
    body: JSON.stringify({ deviceId }),
  })
  assert.equal(revokeRes.status, 200)

  await waitForCondition(() => chrome.evalJs(`
    !document.querySelector('[data-layout="mobile"]')
    && Boolean(document.querySelector('form input'))
  `), 'A4 live revoked phone kicked back to SetupScreen', 10_000)

  assert.deepEqual(chrome.exceptions, [], `Unexpected uncaught browser exceptions: ${chrome.exceptions.join('; ')}`)
})
