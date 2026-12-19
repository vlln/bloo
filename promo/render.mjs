#!/usr/bin/env node
// 宣传片逐帧渲染：无头 Chrome 打开开发态 ?surface=promo，按帧号取图。
//   桌宠模式：取画布 PNG（带透明通道）；整场景模式（--scene N）：1920×1080 整页截图。
// 只用 Node 内置 fetch / WebSocket 驱动 Chrome DevTools Protocol，不引入第三方依赖。
//
// 用法（先在 app/ 起开发服务器：npm --prefix app run dev）：
//   node promo/render.mjs --frames 0-89 --cues 20:wave --out promo/out/test
//   node promo/render.mjs --frames 0,30,60 --gaze 0.4,0.1
//   node promo/render.mjs --scene 5 --out promo/out/scene5        # 帧数取场景自带
import { spawn } from 'node:child_process'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, all) => {
    if (cur.startsWith('--')) acc.push([cur.slice(2), all[i + 1]?.startsWith('--') ? 'true' : all[i + 1] ?? 'true'])
    return acc
  }, []),
)
const base = args.base ?? 'http://127.0.0.1:5173'
const out = resolve(args.out ?? 'promo/out/frames')
const port = Number(args.port ?? 9333)
const chrome = args.chrome ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const gpu = args.gpu ?? 'metal' // metal | swiftshader

function parseFrames(spec = '0') {
  return spec.split(',').flatMap((part) => {
    const [a, b] = part.split('-').map(Number)
    return Number.isFinite(b) ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : [a]
  }).sort((x, y) => x - y)
}

const query = new URLSearchParams({ surface: 'promo' })
for (const key of ['scene', 'seg', 'shot', 'fixture', 'w', 'h', 'seed', 'cues', 'gaze', 'theme', 'lang', 'now', 'handheld']) if (args[key]) query.set(key, args[key])
const sceneMode = Boolean(args.scene)
const dpr = Number(args.dpr ?? 1)
// Temporal supersampling: N evenly spaced sub-frame poses per output frame, averaged offline.
const moSamples = Math.max(1, Number(args.mosamples ?? 1))
// Shutter span in output frames: 1.0 = 180 degrees, 0.5 = 90 degrees. A narrower shutter
// trades blur strength for legibility of fast-moving fine content (text).
const shutter = Math.min(1, Math.max(0.05, Number(args.shutter ?? 1)))

// Chrome instances sporadically boot with broken texturing under ANGLE Metal: the pet
// mesh renders its unlit shadow-black base instead of the decoded skin palette, for the
// whole lifetime of the process. One instance either renders every frame dark or every
// frame lit (measured 2026-12-18), so validating one early frame identifies it. The
// launch is a factory and the pipeline restarts the browser until a healthy one is found.
let proc
const launch = () => {
  const profile = mkdtempSync(join(tmpdir(), 'bloo-promo-'))
  proc = spawn(chrome, [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--ignore-gpu-blocklist',
    '--enable-gpu',
    gpu === 'swiftshader' ? '--use-angle=swiftshader' : '--use-angle=metal',
    ...(gpu === 'swiftshader' ? ['--enable-unsafe-swiftshader'] : []),
    '--hide-scrollbars',
    '--window-size=1200,1400',
    'about:blank',
  ], { stdio: 'ignore' })
}
launch()

async function waitForDevtools() {
  for (let i = 0; i < 100; i++) {
    try {
      return await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()
    } catch {
      await new Promise((r) => setTimeout(r, 100))
    }
  }
  throw new Error('Chrome DevTools did not come up')
}

// A frame that never comes back (a stalled page) must fail loudly, not hang the whole render.
const withTimeout = (p, ms, label) =>
  Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error(`timed out after ${ms / 1000}s: ${label}`)), ms))])

async function attempt() {
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json()
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
  let seq = 0
  const pending = new Map()
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve: ok, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      msg.error ? reject(new Error(msg.error.message)) : ok(msg.result)
    }
  }
  const send = (method, params = {}) => new Promise((ok, reject) => {
    const id = ++seq
    pending.set(id, { resolve: ok, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text)
    return res.result.value
  }

  await send('Page.enable')
  await send('Runtime.enable')
  if (sceneMode) {
    await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: dpr, mobile: false })
  }
  await send('Page.navigate', { url: `${base}/?${query}` })
  for (let i = 0; i < 200; i++) {
    if (await evaluate('Boolean(window.__promo)')) break
    await new Promise((r) => setTimeout(r, 100))
  }
  await evaluate('window.__promo.ready')
  const renderer = await evaluate('window.__promo.renderer')
  console.log(`renderer: ${renderer}`)

  // Texture health probe, zero cost: the page draws one pose before frame zero and
  // counts skin-colored pixels straight from the GL readback. The decode fault freezes
  // at page load, so a low count here means every frame of this load renders the face
  // black. Healthy loads read in the thousands on this 2400x3200 buffer.
  if (sceneMode && args.validate !== 'false') {
    const skin = Number(await evaluate('window.__promoSkin ?? -1'))
    console.log(`validation: ${skin} skin pixels in GL probe`)
    if (skin < Number(args.probeMin ?? 500)) throw new Error('unhealthy browser instance: face texture renders black')
  }


  mkdirSync(out, { recursive: true })
  const total = await evaluate('window.__promo.frames')
  const frames = parseFrames(args.frames ?? (total ? `0-${total - 1}` : '0'))
  const started = Date.now()
  // Motion blur needs compositing outside the page; write sub-frame captures to <out>-sub first.
  const captureDir = moSamples > 1 ? `${out}-sub` : out
  rmSync(captureDir, { recursive: true, force: true })
  mkdirSync(captureDir, { recursive: true })
  let written = 0
  const capture = async (n, file) => {
    const url = await withTimeout(evaluate(`window.__promo.frame(${n})`), Number(args.timeout ?? 90) * 1000, `frame ${n}`)
    const data = sceneMode
      ? (await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 1920, height: 1080, scale: 1 } })).data
      : url.split(',')[1]
    writeFileSync(join(captureDir, file), Buffer.from(data, 'base64'))
    written++
  }
  if (moSamples > 1) {
    // s(n,k) covers (n - span/2, n + span/2] symmetric around the output frame.
    // k = 0..N-1, clamped below zero.
    let k = 0
    for (const n of frames) {
      for (let sub = 0; sub < moSamples; sub++, k++) {
        const pos = Math.max(0, n - shutter / 2 + ((sub + 1) * shutter) / moSamples)
        await capture(pos, `s${String(k).padStart(6, '0')}.png`)
      }
    }
    // tmix averages the trailing window of N inputs. Sub-frame k of output frame n is
    // s(n*N+k), whose window ends at input n*N+(N-1) — exactly where n mod N = N-1 — so
    // picking those outputs yields one temporally centred frame per output frame.
    // fps_mode passthrough is mandatory: ffmpeg 9's default sync duplicates frames and
    // silently breaks the mod-N cadence (measured 2026-12-18).
    execFileSync('ffmpeg', [
      '-v', 'error', '-y',
      '-framerate', '30',
      '-i', join(captureDir, 's%06d.png'),
      '-vf', `tmix=frames=${moSamples},select='eq(mod(n\\,${moSamples})\\,${moSamples - 1})'`,
      '-fps_mode', 'passthrough',
      '-frames:v', String(frames.length),
      '-start_number', String(frames[0]),
      join(out, 'f%05d.png'),
    ], { stdio: ['ignore', 'ignore', 'inherit'] })
    rmSync(captureDir, { recursive: true, force: true })
    console.log(`motion blur: ${moSamples} sub-frame samples per output frame`)
  } else {
    for (const n of frames) {
      await capture(n, `f${String(n).padStart(5, '0')}.png`)
    }
  }
  console.log(`wrote ${frames.length} frame(s) to ${out} in ${((Date.now() - started) / 1000).toFixed(1)}s (${written} captures)`)
  ws.close()
}

async function main() {
  const tries = Number(args.instanceTries ?? 4)
  await waitForDevtools()
  for (let i = 1; i <= tries; i++) {
    try {
      await attempt()
      return
    } catch (err) {
      const unhealthy = err.message.includes('unhealthy browser instance')
      if (!unhealthy || i === tries) throw err
      // A fresh page load re-creates the GL context and re-decodes every texture —
      // the fault lives in that per-load state, not the browser process. Re-navigating
      // is enough and resets the frame cursor, unlike a browser restart.
      console.log(`reloading page (attempt ${i} had the texturing fault)`)
    }
  }
}

main()
  .catch((err) => { console.error(err.message); process.exitCode = 1 })
  .finally(() => proc.kill())
