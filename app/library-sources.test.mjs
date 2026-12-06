// The note library in the App: `@` finds notes as absolute paths; Settings mounts one folder.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

let vite, mentions, vaultGroup, t
const esc = (s) => new RegExp(String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))

before(async () => {
  vite = await createServer({ root: new URL('.', import.meta.url).pathname, logLevel: 'error', server: { middlewareMode: true } })
  mentions = await vite.ssrLoadModule('/src/components/chat/mention-candidates.ts')
  vaultGroup = await vite.ssrLoadModule('/src/components/settings/VaultSettingsGroup.tsx')
  const text = await vite.ssrLoadModule('/src/components/settings/settings-text.ts')
  t = text.settingsMessages[text.settingsLocale()]
})
after(async () => { await vite?.close() })

test('@ hits from the note library become file mentions she can read directly', () => {
  const hits = [{ source: 'vault:notes', name: 'Home.md', path: 'Home.md', kind: 'file', mtime: '', absPath: '/n/Home.md' }]
  const [ref] = mentions.libraryHitCandidates(hits, [{ id: 'vault:notes', title: 'Notes' }])
  assert.deepEqual(ref, { id: 'vault:notes:Home.md', kind: 'file', label: 'Home', detail: 'Notes · Home.md', target: '/n/Home.md' })
})

test('Settings offers to mount a folder when none is mounted', () => {
  const html = renderToStaticMarkup(React.createElement(vaultGroup.VaultSettingsGroup, { connected: false, isTauri: false }))
  assert.match(html, esc(`aria-label="${t.vaultGroup}"`))
  assert.match(html, esc(`aria-label="${t.vaultPath}"`), 'outside the desktop shell the path is typed')
  const desktop = renderToStaticMarkup(React.createElement(vaultGroup.VaultSettingsGroup, { connected: false, isTauri: true }))
  assert.match(desktop, esc(t.vaultChoose), 'the desktop shell uses the system folder chooser')
})
