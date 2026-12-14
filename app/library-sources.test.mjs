// The note library in the App: `@` finds notes as absolute paths.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'

let vite, mentions

before(async () => {
  vite = await createServer({ root: new URL('.', import.meta.url).pathname, logLevel: 'error', server: { middlewareMode: true } })
  mentions = await vite.ssrLoadModule('/src/components/chat/mention-candidates.ts')
})
after(async () => { await vite?.close() })

test('@ hits from the note library become file mentions she can read directly', () => {
  const hits = [{ source: 'vault:notes', name: 'Home.md', path: 'Home.md', kind: 'file', mtime: '', absPath: '/n/Home.md' }]
  const [ref] = mentions.libraryHitCandidates(hits, [{ id: 'vault:notes', title: 'Notes' }])
  assert.deepEqual(ref, { id: 'vault:notes:Home.md', kind: 'file', label: 'Home', detail: 'Notes / Home.md', target: '/n/Home.md' })
})
