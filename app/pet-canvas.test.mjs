import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createServer } from 'vite'

test('the desktop WebView picks the visible VRM surface and delivers touches', {
  skip: process.platform !== 'darwin' && 'Requires macOS WKWebView',
}, async t => {
  const root = fileURLToPath(new URL('.', import.meta.url))
  const server = await createServer({
    root, configFile: false, cacheDir: 'node_modules/.vite-pet-canvas',
    optimizeDeps: { entries: ['scripts/pet-canvas.html'] },
    server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  })
  t.after(() => server.close())
  await server.listen()
  const page = new URL('scripts/pet-canvas.html', server.resolvedUrls.local[0])
  const { stdout } = await promisify(execFile)('swift', ['scripts/pet-canvas.swift', page.href], {
    cwd: root, timeout: 60000,
  })
  assert.equal(stdout.trim(), 'passed')
})
