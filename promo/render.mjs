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
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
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
for (const key of ['scene', 'seg', 'shot', 'fixture', 'w', 'h', 'seed', 'cues', 'gaze', 'theme', 'lang', 'now']) if (args[key]) query.set(key, args[key])
const sceneMode = Boolean(args.scene)
const dpr = Number(args.dpr ?? 1)

const profile = mkdtempSync(join(tmpdir(), 'bloo-promo-'))
const proc = spawn(chrome, [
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

async function main() {
  await waitForDevtools()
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

  mkdirSync(out, { recursive: true })
  const total = await evaluate('window.__promo.frames')
  const frames = parseFrames(args.frames ?? (total ? `0-${total - 1}` : '0'))
  const started = Date.now()
  for (const n of frames) {
    const url = await evaluate(`window.__promo.frame(${n})`)
    const data = sceneMode
      ? (await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 1920, height: 1080, scale: 1 } })).data
      : url.split(',')[1]
    writeFileSync(join(out, `f${String(n).padStart(5, '0')}.png`), Buffer.from(data, 'base64'))
  }
  console.log(`wrote ${frames.length} frame(s) to ${out} in ${((Date.now() - started) / 1000).toFixed(1)}s`)
  ws.close()
}

main()
  .catch((err) => { console.error(err.message); process.exitCode = 1 })
  .finally(() => proc.kill())
