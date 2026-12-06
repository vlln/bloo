import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

let vite
let MarkdownText
let WhaleNavProvider
let parseWhaleUri
let LibraryView
let resolveLibrarySelection
let libraryAddressToSelection

before(async () => {
  vite = await createServer({ root: new URL('.', import.meta.url).pathname, logLevel: 'error', server: { middlewareMode: true, ws: false } })
  ;({ MarkdownText } = await vite.ssrLoadModule('/src/components/chat/MarkdownText.tsx'))
  ;({ WhaleNavProvider, parseWhaleUri } = await vite.ssrLoadModule('/src/lib/whale-nav.tsx'))
  ;({ LibraryView, resolveLibrarySelection, libraryAddressToSelection } = await vite.ssrLoadModule('/src/components/library/LibraryView.tsx'))
})
after(async () => { await vite?.close() })

const md = '看 [周报目标](whale://goal/g_1)，旧卡片 [设置](app://settings/model)，外链 [官网](https://example.com)'

test('whale:// and app:// Markdown links render as in-app anchors under the navigation provider', () => {
  const html = renderToStaticMarkup(
    React.createElement(WhaleNavProvider, { value: () => {} }, React.createElement(MarkdownText, { text: md })),
  )
  assert.match(html, /<a href="whale:\/\/goal\/g_1"[^>]*>周报目标<\/a>/)
  assert.match(html, /<a href="app:\/\/settings\/model"[^>]*>设置<\/a>/)
  assert.match(html, /<a href="https:\/\/example.com"[^>]*target="_blank"[^>]*>官网<\/a>/)
  assert.doesNotMatch(html, /target="_blank"[^>]*>周报目标/)
})

test('without a navigation provider whale:// links degrade to their title text', () => {
  const html = renderToStaticMarkup(React.createElement(MarkdownText, { text: md }))
  assert.match(html, /周报目标/)
  assert.doesNotMatch(html, /whale:\/\//)
})

test('the App resolves the same shared parser as the host', () => {
  assert.equal(parseWhaleUri('app://goals/g_1').uri, 'whale://goal/g_1')
  assert.equal(parseWhaleUri('whale://library/memory/../x'), null)
})

test('whale://library addresses map onto library selections', () => {
  const sel = (uri) => libraryAddressToSelection(parseWhaleUri(uri))
  const core = { kind: 'memory', path: 'MEMORY.md' }
  assert.deepEqual(sel('whale://library'), core)
  assert.deepEqual(sel('whale://library/memory'), core)
  assert.deepEqual(sel('whale://library/memory/notes/2026-12-03.md'), { kind: 'memory', path: 'notes/2026-12-03.md' })
  assert.deepEqual(sel('whale://library/artifacts/a_1'), { kind: 'artifact', id: 'a_1' })
  assert.deepEqual(sel('whale://library/vault:obsidian/daily/a.md'), { kind: 'source', source: 'vault:obsidian', path: 'daily/a.md' })
  assert.deepEqual(sel('whale://library/vault:obsidian'), { kind: 'source', source: 'vault:obsidian', path: '' })
  assert.equal(sel('whale://goal/g_1'), null)
})

test('library selection falls back to core memory whenever the entry is missing (no null state)', () => {
  const core = { kind: 'memory', path: 'MEMORY.md' }
  const memory = { notes: [{ name: '2026-12-03.md', path: 'x' }], topics: [{ slug: 'fe', name: 'fe.md', path: 'y' }] }
  const artifacts = [{ artifact_id: 'a_1' }]
  assert.deepEqual(resolveLibrarySelection(null, memory, artifacts), core)
  assert.deepEqual(resolveLibrarySelection({ kind: 'memory', path: 'notes/2026-12-03.md' }, memory, artifacts), { kind: 'memory', path: 'notes/2026-12-03.md' })
  assert.deepEqual(resolveLibrarySelection({ kind: 'memory', path: 'topics/fe.md' }, memory, artifacts), { kind: 'memory', path: 'topics/fe.md' })
  assert.deepEqual(resolveLibrarySelection({ kind: 'memory', path: 'notes/gone.md' }, memory, artifacts), core)
  assert.deepEqual(resolveLibrarySelection({ kind: 'artifact', id: 'a_1' }, memory, artifacts), { kind: 'artifact', id: 'a_1' })
  assert.deepEqual(resolveLibrarySelection({ kind: 'artifact', id: 'a_2' }, memory, []), core)
  assert.deepEqual(resolveLibrarySelection(core, null, []), core)
  const note = { kind: 'source', source: 'vault:notes', path: 'Home.md' }
  assert.deepEqual(resolveLibrarySelection(note, null, [], ['vault:notes']), note)
  assert.deepEqual(resolveLibrarySelection(note, null, [], []), core, 'a library that is no longer mounted falls back')
})

test('LibraryView always shows core memory under her name, with no empty external-vault placeholder', async () => {
  const html = renderToStaticMarkup(React.createElement(LibraryView, {
    connected: false,
    personaName: '鲸鱼娘',
    selection: { kind: 'memory', path: 'MEMORY.md' },
    onSelect: () => {},
    onOpenExternal: () => {},
    onOpenGoal: () => {},
  }))
  const { libraryMessages, libraryLocale } = await vite.ssrLoadModule('/src/components/library/library-text.ts')
  const words = libraryMessages[libraryLocale()]
  const esc = (t) => t.replace(/'/g, '&#x27;')
  assert.ok(html.includes(words.title))
  assert.ok(html.includes(esc(words.memorySource('鲸鱼娘'))))
  assert.ok(html.includes(words.hot))
  assert.ok(!html.includes(words.artifacts))
  assert.doesNotMatch(html, /vault/i)
})
