import assert from 'node:assert/strict'
import { readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

const ROOT = new URL('.', import.meta.url).pathname
const textFiles = (dir) => readdirSync(dir).flatMap((name) => {
  const full = join(dir, name)
  return statSync(full).isDirectory() ? textFiles(full) : name.endsWith('-text.ts') ? [full] : []
})

let vite
before(async () => { vite = await createServer({ server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' }) })
after(async () => { await vite?.close() })

test('every *-text.ts gives Chinese and English the same keys and the same kind of value', async () => {
  const files = textFiles(join(ROOT, 'src'))
  assert.ok(files.length >= 10, 'copy modules were found')
  let tables = 0
  for (const file of files) {
    const mod = await vite.ssrLoadModule('/' + relative(ROOT, file))
    for (const [name, value] of Object.entries(mod)) {
      if (!value || typeof value !== 'object' || !value.zh || !value.en) continue
      tables += 1
      const shape = (table) => Object.fromEntries(Object.entries(table).map(([k, v]) => [k, typeof v === 'function' ? `fn/${v.length}` : typeof v]))
      assert.deepEqual(shape(value.en), shape(value.zh), `${relative(ROOT, file)} ${name}`)
    }
  }
  assert.ok(tables >= 10, 'copy tables were checked')
})
