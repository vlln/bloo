#!/usr/bin/env node
// Real-device Android WebView E2E via adb reverse + WebView CDP (localabstract:webview_devtools_remote_<pid>).
// Drives local app/dist + ephemeral E2EE Relay + Gateway with ZERO dependency on production servers.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, resolve, sep } from 'node:path'
import { createGateway } from 'whale-girl-bot/gateway'
import { createWebClientAdapter } from 'whale-girl-bot/gateway/adapters/client-web'
import { connectWebSocket } from '../host/protocol/ws-codec.mjs'
import { createRelayServer } from '../relay/server.mjs'

const ROOT = resolve(new URL('..', import.meta.url).pathname)
const DIST_DIR = join(ROOT, 'app/dist')
const APK_PATH = join(ROOT, 'dist/bloo-android-debug.apk')
const OUT_DIR = join(ROOT, 'dist/android-e2e')
const PKG = 'com.whalegirl.bloo'
const ADB = process.env.ADB || (() => {
  try {
    return execFileSync('which', ['adb'], { encoding: 'utf8' }).trim()
  } catch {
    return join(process.env.HOME || '', '.local/share/android-sdk/platform-tools/adb')
  }
})()

const args = process.argv.slice(2)
let requestedSerial = ''
let skipInstall = false
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--serial' && args[i + 1]) {
    requestedSerial = args[++i]
  } else if (args[i] === '--skip-install') {
    skipInstall = true
  } else {
    console.error('Usage: node scripts/test-android-e2e.mjs [--serial <id>] [--skip-install]')
    process.exit(1)
  }
}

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

function adb(serial, cmdArgs, opts = {}) {
  const full = serial ? ['-s', serial, ...cmdArgs] : cmdArgs
  return execFileSync(ADB, full, { encoding: 'utf8', timeout: 30_000, ...opts })
}

function adbRaw(serial, cmdArgs) {
  const full = serial ? ['-s', serial, ...cmdArgs] : cmdArgs
  return execFileSync(ADB, full, { timeout: 30_000, maxBuffer: 32 * 1024 * 1024 })
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

async function waitFor(fn, label, timeoutMs = 15_000, intervalMs = 150) {
  const deadline = Date.now() + timeoutMs
  let lastErr = null
  while (Date.now() < deadline) {
    try {
      const val = await fn()
      if (val) return val
    } catch (err) {
      lastErr = err
    }
    await sleep(intervalMs)
  }
  throw new Error(`Timed out waiting for ${label}${lastErr ? `: ${lastErr.message}` : ''}`)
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
        port: addr.port,
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((done) => { srv.close(() => done()); srv.closeAllConnections?.() }),
      })
    })
  })
}

async function findFreeLocalPort() {
  return new Promise((resolvePort) => {
    const srv = createServer()
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => resolvePort(port))
    })
  })
}

function pickSerial() {
  if (!existsSync(ADB)) {
    console.error(`adb not found at ${ADB}`)
    process.exit(1)
  }
  const raw = adb('', ['devices'])
  const devices = raw
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length >= 2 && parts[1] === 'device')
    .map((parts) => parts[0])
  if (requestedSerial) {
    if (!devices.includes(requestedSerial)) {
      console.error(`Requested device "${requestedSerial}" not online. Devices: ${devices.join(', ') || '(none)'}`)
      process.exit(2)
    }
    return requestedSerial
  }
  if (devices.length === 0) {
    console.error('No authorized Android device connected.')
    process.exit(2)
  }
  return devices[0]
}

async function connectWebViewCdp(serial, pid) {
  const localPort = await findFreeLocalPort()
  const remoteSock = `localabstract:webview_devtools_remote_${pid}`
  adb(serial, ['forward', `tcp:${localPort}`, remoteSock])

  const page = await waitFor(async () => {
    const res = await fetch(`http://127.0.0.1:${localPort}/json/list`, { signal: AbortSignal.timeout(2_000) })
    const list = await res.json()
    return list.find((item) => item.type === 'page' && item.webSocketDebuggerUrl) || null
  }, `WebView CDP target on ${remoteSock}`, 15_000, 200)

  // Chrome WebView returns a ws:// URL pointing to 127.0.0.1 or abstract socket host; rewrite host/port to forwarded localPort.
  const parsed = new URL(page.webSocketDebuggerUrl)
  const wsUrl = `ws://127.0.0.1:${localPort}${parsed.pathname}${parsed.search}`
  const ws = await connectWebSocket(wsUrl, { timeoutMs: 10_000 })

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

  const send = (method, params = {}, timeoutMs = 4_000) => new Promise((resolveSend, rejectSend) => {
    const id = nextId++
    const timer = setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id)
        rejectSend(new Error(`CDP timeout waiting for ${method}`))
      }
    }, timeoutMs)
    pending.set(id, {
      resolve: (res) => { clearTimeout(timer); resolveSend(res) },
      reject: (err) => { clearTimeout(timer); rejectSend(err) },
    })
    ws.sendJson({ id, method, params })
  })

  const evalJs = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'JS eval error')
    }
    return res.result?.value
  }

  await send('Runtime.enable')
  await send('Page.enable')
  return {
    localPort,
    send,
    evalJs,
    exceptions,
    close: () => ws.close(1000, 'done'),
  }
}

function capture(serial, filename) {
  const png = adbRaw(serial, ['exec-out', 'screencap', '-p'])
  writeFileSync(join(OUT_DIR, filename), png)
}

async function main() {
  if (!existsSync(join(DIST_DIR, 'index.html'))) {
    console.error('app/dist/index.html missing; run `npm --prefix app run build` first.')
    process.exit(1)
  }
  if (!existsSync(APK_PATH)) {
    console.error('dist/bloo-android-debug.apk missing; run `./scripts/build-android.sh --debug` first.')
    process.exit(1)
  }

  const serial = pickSerial()
  mkdirSync(OUT_DIR, { recursive: true })
  const tmp = mkdtempSync(join(tmpdir(), 'bloo-android-e2e-'))
  const relayDir = join(tmp, 'relay')
  const runtimeDir = join(tmp, 'runtime')
  const ownerSecret = 'android-e2e-owner-secret'
  const inboundLog = []

  const relay = await createRelayServer({ dataDir: relayDir }).start({ host: '127.0.0.1', port: 0 })
  const relayPort = Number(new URL(relay.url).port)
  const staticSrv = await startStaticServer(DIST_DIR)
  const gw = createGateway({
    runtimeDir,
    disableLanAutoStart: true,
    enableRelayAutoStart: true,
    hyperAgent: {
      async submitInput(env) {
        const text = env.content?.[0]?.text || ''
        inboundLog.push(text)
        setTimeout(() => {
          void gw.sendToChannel({
            channelId: 'web',
            text: `android-echo:${text}`,
            sticker: 'laugh',
          }).catch(() => {})
        }, 60)
        return { messageId: `and-${inboundLog.length}`, text: 'ok' }
      },
    },
  })
  await gw.registerChannel(createWebClientAdapter({ id: 'web' }))
  const started = await gw.startServer({ host: '127.0.0.1', port: 0, runtimeDir, secret: ownerSecret, relayUrl: relay.url })

  const reversedPorts = []
  let cdp = null

  try {
    console.log(`Using Android device: ${serial}`)
    adb(serial, ['reverse', `tcp:${staticSrv.port}`, `tcp:${staticSrv.port}`])
    reversedPorts.push(staticSrv.port)
    adb(serial, ['reverse', `tcp:${relayPort}`, `tcp:${relayPort}`])
    reversedPorts.push(relayPort)

    await waitFor(async () => {
      const res = await fetch(`${started.url}/gateway/devices`, { headers: { authorization: `Bearer ${ownerSecret}` } })
      const body = await res.json()
      return body.relayConnected === true
    }, 'Brain relay connection')

    const staticSrvUrl = `http://127.0.0.1:${staticSrv.port}`
    console.log(`Local test URL: ${staticSrvUrl}, Relay: ${relay.url}`)
    const ticket = await (await fetch(`${started.url}/gateway/devices/pair-ticket`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ownerSecret}`, 'content-type': 'application/json' },
      body: JSON.stringify({ relayUrl: relay.url }),
    })).json()
    assert.ok(ticket.pairToken?.startsWith('bloo1_'), 'Expected bloo1_ pairing token')

    if (!skipInstall) {
      console.log('[1/7] Installing APK and granting POST_NOTIFICATIONS...')
      adb(serial, ['install', '--no-incremental', '-r', APK_PATH])
    } else {
      console.log('[1/7] Skipping APK install (--skip-install)...')
    }
    try { adb(serial, ['shell', 'pm', 'grant', PKG, 'android.permission.POST_NOTIFICATIONS']) } catch { /* ignore */ }
    adb(serial, ['shell', 'am', 'force-stop', PKG])
    adb(serial, ['logcat', '-c'])

    const debugUrl = `http://127.0.0.1:${staticSrv.port}/?surface=mobile`
    adb(serial, ['shell', 'am', 'start', '-W', '-n', `${PKG}/.MainActivity`, '--es', 'debug_url', debugUrl])

    const pid = await waitFor(() => {
      try {
        const p = adb(serial, ['shell', 'pidof', PKG]).trim()
        return /^\d+$/.test(p) ? p : ''
      } catch {
        return ''
      }
    }, 'app PID', 10_000, 200)

    cdp = await connectWebViewCdp(serial, pid)

    // 1. SetupScreen + Android WindowInsets safe top + zero horizontal overflow
    console.log('[2/7] Verifying SetupScreen, safe areas, and zero overflow...')
    await waitFor(() => cdp.evalJs(`
      Boolean(document.querySelector('form'))
      && (document.body.innerText.includes('扫码配对') || document.body.innerText.includes('Scan QR'))
    `), 'SetupScreen with QR scan button', 15_000, 200)
    const layoutMetrics = await cdp.evalJs(`({
      safeTop: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--android-safe-top')) || 0,
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
    })`)
    assert.ok(layoutMetrics.safeTop > 0, `Expected --android-safe-top > 0px, got ${layoutMetrics.safeTop}`)
    assert.ok(layoutMetrics.scrollW <= layoutMetrics.innerW, `Horizontal overflow: ${layoutMetrics.scrollW} > ${layoutMetrics.innerW}`)
    await sleep(400)
    capture(serial, 'real-01-setup.png')

    // 2. Real bloo://pair deep link pairing
    console.log('[3/7] Verifying bloo://pair deep link X25519 pairing...')
    adb(serial, ['shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', `bloo://pair?pair=${encodeURIComponent(ticket.pairToken)}`, PKG])
    await sleep(800)
    // Refresh CDP connection safely in case WebView recreated the page frame on loadUrl.
    await waitFor(async () => {
      const state = await cdp.evalJs(`({
        href: window.location.href,
        mobile: Boolean(document.querySelector('[data-layout="mobile"]')),
        tabs: document.querySelectorAll('nav[aria-label] button').length,
        editable: document.querySelector('[role="textbox"]')?.getAttribute('contenteditable'),
        err: document.querySelector('form [class*="danger"]')?.textContent || '',
      })`)
      if (state.err) throw new Error(`Deep link pairing error on phone: ${state.err}`)
      return !state.href.includes('#pair=') && state.mobile && state.tabs === 4 && state.editable === 'true'
    }, 'deep link auto-pairing into mobile shell', 15_000, 300)
    await sleep(300)
    capture(serial, 'real-02-paired.png')

    // 3. Real ACTION_SEND share intent -> send -> encrypted reply + blob sticker image
    console.log('[4/7] Verifying ACTION_SEND intent, E2EE roundtrip, and blob image decryption...')
    const shareText = '真机E2E分享'
    adb(serial, ['shell', 'am', 'start', '-a', 'android.intent.action.SEND', '-t', 'text/plain', '-n', `${PKG}/.MainActivity`, '--es', 'android.intent.extra.TEXT', shareText])
    await waitFor(() => cdp.evalJs(`
      document.querySelector('[role="textbox"]')?.textContent?.includes(${JSON.stringify(shareText)})
      && Boolean(document.querySelector('button[aria-label="发送"], button[aria-label="Send"]'))
    `), 'ACTION_SEND text injected into composer', 10_000, 200)
    await cdp.evalJs(`document.querySelector('button[aria-label="发送"], button[aria-label="Send"]')?.click();`)
    await waitFor(() => cdp.evalJs(`
      document.body.innerText.includes(${JSON.stringify(`android-echo:${shareText}`)})
      && Array.from(document.querySelectorAll('main img')).some((img) => img.complete && img.naturalWidth > 0 && img.src.startsWith('blob:'))
    `), 'E2EE reply text and decrypted blob image on real phone', 15_000, 250)
    assert.ok(inboundLog.includes(shareText))
    await sleep(300)
    capture(serial, 'real-03-chat-media.png')

    // 4. Real ACTION_PROCESS_TEXT intent
    console.log('[5/7] Verifying ACTION_PROCESS_TEXT intent...')
    const procText = '真机划词E2E'
    adb(serial, ['shell', 'am', 'start', '-a', 'android.intent.action.PROCESS_TEXT', '-t', 'text/plain', '-n', `${PKG}/.MainActivity`, '--es', 'android.intent.extra.PROCESS_TEXT', procText])
    await waitFor(() => cdp.evalJs(`
      document.querySelector('[role="textbox"]')?.textContent?.includes(${JSON.stringify(procText)})
    `), 'ACTION_PROCESS_TEXT injected into composer', 10_000, 200)

    // 5. Public key fingerprint + real BlooKeepaliveService foreground service
    console.log('[6/7] Verifying fingerprints and BlooKeepaliveService foreground service...')
    await cdp.evalJs(`document.querySelectorAll('nav[aria-label] button')[3]?.click();`)
    await waitFor(() => cdp.evalJs(`Array.from(document.querySelectorAll('button')).some((b) => /设置|Settings/.test(b.textContent || ''))`), 'More menu')
    await cdp.evalJs(`Array.from(document.querySelectorAll('button')).find((b) => /设置|Settings/.test(b.textContent || ''))?.click();`)
    await waitFor(() => cdp.evalJs(`
      Boolean(document.querySelector('[data-testid="host-fingerprint"]'))
      && Boolean(document.querySelector('[data-testid="device-fingerprint"]'))
      && Boolean(document.querySelector('[role="switch"]'))
    `), 'Settings fingerprints and keepalive switch', 10_000, 200)

    const hostFp = await cdp.evalJs(`document.querySelector('[data-testid="host-fingerprint"]')?.textContent?.trim()`)
    const devFp = await cdp.evalJs(`document.querySelector('[data-testid="device-fingerprint"]')?.textContent?.trim()`)
    assert.equal(hostFp, ticket.brainFingerprint, `Host fingerprint mismatch: ${hostFp} !== ${ticket.brainFingerprint}`)
    assert.match(devFp, /^[0-9A-F]{4}( [0-9A-F]{4}){3}$/)

    await cdp.evalJs(`document.querySelector('[role="switch"]')?.click();`)
    await waitFor(() => {
      const dump = adb(serial, ['shell', 'dumpsys', 'activity', 'services', PKG])
      return dump.includes('BlooKeepaliveService')
    }, 'BlooKeepaliveService running in dumpsys', 8_000, 250)
    await sleep(300)
    capture(serial, 'real-04-settings.png')

    // Turn keepalive back off cleanly so device isn't left holding a notification
    await cdp.evalJs(`document.querySelector('[role="switch"]')?.click();`)

    // 6. Back button + live 4403 revocation
    console.log('[7/7] Verifying Back key stability and live 4403 revocation...')
    adb(serial, ['shell', 'input', 'keyevent', '4'])
    await sleep(500)
    assert.equal(adb(serial, ['shell', 'pidof', PKG]).trim(), pid, 'Process should remain alive after Back key')

    const devList = await (await fetch(`${started.url}/gateway/devices`, {
      headers: { authorization: `Bearer ${ownerSecret}` },
    })).json()
    assert.equal(devList.devices.length, 1)
    const revRes = await fetch(`${started.url}/gateway/devices/revoke`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ownerSecret}`, 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId: devList.devices[0].deviceId }),
    })
    assert.equal(revRes.status, 200)

    await waitFor(() => cdp.evalJs(`
      !document.querySelector('[data-layout="mobile"]')
      && Boolean(document.querySelector('form input'))
    `), 'real phone kicked back to SetupScreen after 4403 revocation', 12_000, 250)
    await sleep(300)
    capture(serial, 'real-05-revoked.png')

    // 7. Zero fatal AndroidRuntime crashes & zero uncaught JS exceptions
    const runtimeErr = adb(serial, ['logcat', '-d', '-s', 'AndroidRuntime:E'])
    assert.equal(runtimeErr.includes(PKG), false, `AndroidRuntime crash detected:\n${runtimeErr}`)
    assert.deepEqual(cdp.exceptions, [], `Uncaught WebView JS exceptions: ${cdp.exceptions.join('; ')}`)

    console.log(`PASS: Real-device Android WebView E2E succeeded on ${serial} (safeTop=${layoutMetrics.safeTop}px, hostFp=${hostFp}). Screenshots in ${OUT_DIR}`)
  } finally {
    cdp?.close?.()
    if (cdp?.localPort) {
      try { adb(serial, ['forward', '--remove', `tcp:${cdp.localPort}`]) } catch { /* ignore */ }
    }
    for (const port of reversedPorts) {
      try { adb(serial, ['reverse', '--remove', `tcp:${port}`]) } catch { /* ignore */ }
    }
    await started.close().catch(() => {})
    await staticSrv.close().catch(() => {})
    await relay.close().catch(() => {})
    try { rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore */ }
  }
}

main().catch((err) => {
  console.error('FAIL:', err?.stack || err)
  process.exit(1)
})
