// Trusted browser controller, run in a separate filesystem from the submitted app.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

const origin = 'http://127.0.0.1:3000'
const width = Number(process.argv[2])
const height = width < 600 ? 800 : 900
let stage = 'browser_launch'
const failure = (reason, retryable = false) => Object.assign(new Error('Browser controller failed'), {
  browserFailure: { stage, reason, retryable },
})
const report = (error) => JSON.stringify({ failure: error.browserFailure ?? { stage, reason: 'unavailable', retryable: false } })
const browser = spawn('/usr/bin/chromium', ['--headless', '--no-sandbox', '--disable-dev-shm-usage',
  '--disable-background-networking', '--disable-extensions', '--disable-gpu', '--no-first-run',
  '--remote-debugging-pipe', '--user-data-dir=/tmp/chromium'],
{ stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
browser.on('exit', () => process.stdout.write(report(failure('chromium_exit', true)) + '\n', () => process.exit(1)))
browser.on('error', (error) => process.stdout.write(report(failure(error.code === 'ENOENT' ? 'chromium_missing' : 'unavailable')) + '\n', () => process.exit(1)))
let seq = 0
let sessionId
let buffer = ''
const pending = new Map()
browser.stdio[4].setEncoding('utf8').on('data', (chunk) => {
  buffer += chunk
  while (buffer.includes('\0')) {
    const i = buffer.indexOf('\0')
    const response = JSON.parse(buffer.slice(0, i))
    buffer = buffer.slice(i + 1)
    pending.get(response.id)?.(response)
  }
})
const command = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq
  pending.set(id, ({ result, error }) => {
    pending.delete(id)
    error ? reject(failure('command_failed')) : resolve(result)
  })
  browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0')
})
const read = async (expression) => {
  const { frameTree } = await command('Page.getFrameTree')
  const { executionContextId } = await command('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'whale-test' })
  const { result, exceptionDetails } = await command('Runtime.evaluate', { expression, contextId: executionContextId, returnByValue: true })
  if (exceptionDetails) throw failure('evaluation_failed')
  return result.value
}
const originOk = () => location.origin === 'http://127.0.0.1:3000'
function visibleControls() {
  return [...document.querySelectorAll('button, a[href], input, textarea, select, [role=button]')].filter((el) => {
    const { width, height } = el.getBoundingClientRect()
    return width > 0 && height > 0 && getComputedStyle(el).visibility === 'visible' && !el.disabled
      && el.type !== 'password' && el.type !== 'file'
  }).slice(0, 40)
}
const scoped = (operation, ...args) => read(`(() => {
  if (!(${originOk})()) return null;
  const controls = (${visibleControls})();
  return (${operation})(controls, ...${JSON.stringify(args)});
})()`)
const observe = () => scoped((controls) => ({
  path: (location.pathname + location.search).slice(0, 250),
  title: document.title.slice(0, 200), text: (document.body?.innerText ?? '').slice(0, 4_000),
  horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
  controls: controls.map((el, index) => ({ index, tag: el.tagName, type: el.type,
    label: (el.getAttribute('aria-label') || el.labels?.[0]?.innerText || el.innerText
      || el.getAttribute('placeholder') || el.name || '').trim().slice(0, 160),
    ...(el.value === undefined ? {} : { value: String(el.value).slice(0, 160) }) })),
}))

try {
  const { targetId } = await command('Target.createTarget', { url: 'about:blank' })
  ;({ sessionId } = await command('Target.attachToTarget', { targetId, flatten: true }))
  await command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 })
  stage = 'app_ready'
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(origin, { signal: AbortSignal.timeout(500), redirect: 'manual' })
      await response.body?.cancel()
      break
    } catch {
      if (attempt >= 30) throw failure('app_start_timeout', true)
      await delay(200)
    }
  }
  const navigation = await command('Page.navigate', { url: origin })
  if (navigation.errorText) throw failure('navigation_failed', true)
  await delay(400)
  stage = 'browser_interaction'
  for await (const line of createInterface({ input: process.stdin })) {
    try {
      const { action, index, text } = JSON.parse(line)
      if (action === 'click' || action === 'fill') {
        const target = await scoped((controls, index, fill) => {
          const el = controls[index]
          if (!el || (fill && !['INPUT', 'TEXTAREA'].includes(el.tagName))) return null
          el.scrollIntoView({ block: 'center', inline: 'center' })
          const r = el.getBoundingClientRect()
          const x = r.x + r.width / 2
          const y = r.y + r.height / 2
          return el.contains(document.elementFromPoint(x, y)) ? { x, y } : null
        }, index, action === 'fill')
        if (!target) throw failure('not_actionable')
        await command('Input.dispatchMouseEvent', { type: 'mousePressed', ...target, button: 'left', clickCount: 1 })
        await command('Input.dispatchMouseEvent', { type: 'mouseReleased', ...target, button: 'left', clickCount: 1 })
        if (action === 'fill') {
          for (const [type, key, code, modifiers] of [
            ['rawKeyDown', 'a', 'KeyA', 2], ['keyUp', 'a', 'KeyA', 2],
            ['rawKeyDown', 'Backspace', 'Backspace', 0], ['keyUp', 'Backspace', 'Backspace', 0],
          ]) await command('Input.dispatchKeyEvent', { type, key, code, modifiers })
          await command('Input.insertText', { text })
        }
        await delay(250)
      } else if (action !== 'observe') throw failure('invalid_action')
      const page = await observe()
      if (!page) throw failure('navigation_failed')
      console.log(JSON.stringify({ page }))
    } catch (error) {
      console.log(report(error))
    }
  }
} catch (error) {
  console.log(report(error))
  process.exitCode = 1
} finally {
  browser.removeAllListeners('exit')
  browser.kill()
}
