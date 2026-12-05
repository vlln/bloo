import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HOST = resolve(dirname(fileURLToPath(import.meta.url)), '../../host')

// The .app ships host/gateway and host/protocol as a standalone process with no node_modules
// besides its own vendor/ directory; any other bare import only resolves when the .app happens
// to sit inside this repo (dev SDK link), and breaks once installed to /Applications.
test('the standalone Gateway reaches only node: built-ins and relative files through static imports', () => {
  const seen = new Set()
  const bare = []
  const visit = (file) => {
    if (seen.has(file)) return
    seen.add(file)
    const src = readFileSync(file, 'utf8')
    for (const [, spec] of src.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]/gm)) {
      if (spec.startsWith('node:')) continue
      if (spec.startsWith('.')) visit(join(dirname(file), spec))
      else bare.push(`${relative(HOST, file)} -> ${spec}`)
    }
  }
  visit(join(HOST, 'gateway/index.mjs'))
  assert.ok(seen.size > 10, 'the import graph was walked')
  assert.deepEqual(bare, [])
})
