// 资源库 data sources and the owner's note library: read-only, contained, bounded; the
// sandbox grant follows the mount, and only the owner's settings route changes it.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDirectorySource, TEXT_LIMIT } from 'whale-girl-bot/lib/directory-source'
import { createLibrarySources } from 'whale-girl-bot/plugins/library'
import { resolveVault } from 'whale-girl-bot/plugins/vault'
import { apply as applyVaultAgent, vaultContext } from 'whale-girl-bot/plugins/vault/agent'
import { handleLibraryHttp } from 'whale-girl-bot/lib/library-http'

function makeVault() {
  const dir = mkdtempSync(join(tmpdir(), 'whale-vault-'))
  const root = join(dir, 'Notes')
  mkdirSync(join(root, 'daily'), { recursive: true })
  mkdirSync(join(root, '.obsidian'))
  mkdirSync(join(dir, 'outside'))
  writeFileSync(join(root, 'Home.md'), '# Home\n[[daily/2026-12-06]]')
  writeFileSync(join(root, 'daily', '2026-12-06.md'), 'today')
  writeFileSync(join(root, '.obsidian', 'app.json'), '{}')
  writeFileSync(join(root, '.hidden.md'), 'secret')
  writeFileSync(join(root, 'pic.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  writeFileSync(join(root, 'paper.pdf'), 'pdf')
  writeFileSync(join(dir, 'outside', 'secret.md'), 'outside')
  symlinkSync(join(dir, 'outside'), join(root, 'escape'))
  return { dir, root }
}

test('a directory source lists, reads and searches inside its root only', () => {
  const { dir, root } = makeVault()
  try {
    const src = createDirectorySource({ id: 'vault:notes', title: 'Notes', root })
    assert.deepEqual(src.list().map((e) => [e.name, e.kind]), [['daily', 'dir'], ['Home.md', 'file'], ['paper.pdf', 'file'], ['pic.png', 'file']],
      'folders first; hidden entries and links leaving the root are not listed')
    assert.deepEqual(src.list('daily').map((e) => e.path), ['daily/2026-12-06.md'])
    assert.equal(src.read('Home.md').kind, 'text')
    assert.match(src.read('Home.md').content, /\[\[daily/)
    assert.match(src.read('pic.png').dataUrl, /^data:image\/png;base64,/)
    assert.equal(src.read('paper.pdf').kind, 'other', 'other files are only located, for opening outside')
    for (const bad of ['../outside/secret.md', 'escape/secret.md', '.obsidian/app.json', '.hidden.md']) {
      assert.throws(() => src.read(bad), (err) => err.status === 400 || err.status === 404, bad)
    }
    writeFileSync(join(root, 'big.md'), 'x'.repeat(TEXT_LIMIT + 1))
    assert.throws(() => src.read('big.md'), (err) => err.status === 413)
    assert.deepEqual(src.search('2026').map((h) => h.path), ['daily/2026-12-06.md'])
    assert.deepEqual(src.search('secret'), [], 'search never reaches hidden files or outside the root')
    assert.equal(src.search('md', { scanLimit: 2 }).length <= 2, true, 'the walk is bounded')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the source registry accepts only known ids and names the known ones', () => {
  const reg = createLibrarySources()
  const noop = { list: () => [], read: () => ({}), search: () => [] }
  assert.throws(() => reg.register({ id: 'memory', ...noop }), /vault:<name> or attachments/)
  const off = reg.register({ id: 'vault:notes', title: 'Notes', ...noop })
  assert.deepEqual(reg.list(), [{ id: 'vault:notes', title: 'Notes' }])
  assert.throws(() => reg.get('vault:other'), (err) => err.status === 404 && /Known: vault:notes/.test(err.message))
  off()
  assert.deepEqual(reg.list(), [])
})

test('the mount is checked against the disk; the writable folder stays inside it', () => {
  const { dir, root } = makeVault()
  try {
    assert.equal(resolveVault({ vaults: [] }), null)
    assert.match(resolveVault({ vaults: [{ path: 'Notes' }] }).error, /absolute/)
    assert.match(resolveVault({ vaults: [{ path: join(dir, 'nope') }] }).error, /not found/)
    const ro = resolveVault({ vaults: [{ path: root }] })
    assert.deepEqual([ro.name, ro.writableDir, ro.error], ['Notes', null, undefined])
    const rw = resolveVault({ vaults: [{ path: root, writable: '鲸鱼娘' }] })
    assert.equal(rw.writableDir, join(rw.root, '鲸鱼娘'), 'the writable folder is created on mount')
    assert.match(resolveVault({ vaults: [{ path: root, writable: '../outside' }] }).error, /not allowed/)
    assert.match(resolveVault({ vaults: [{ path: root, writable: 'escape' }] }).error, /leaves the library/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('HEAD may write only where the owner allowed, and is told where the library is', async () => {
  let current = { name: 'Notes', root: '/n', writableDir: '/n/w' }
  const grants = []
  const handlers = []
  const ctx = {
    inject(names, cb) {
      if (names[0] === 'vault') cb({ vault: { current: () => current } })
      if (names[0] === 'sandboxPolicy') cb({ sandboxPolicy: { registerWritableRoot: (session, dir) => { const g = { session, dir, live: true }; grants.push(g); return () => { g.live = false } } } })
    },
    on(event, handler) { handlers.push(handler); return () => {} },
  }
  applyVaultAgent(ctx)
  const session = { id: 's1' }
  const step = () => Promise.all(handlers.map((h) => h({ agent: { session } }, async () => ({ kind: 'continue', messages: [] }))))
  await step()
  await step()
  assert.deepEqual(grants.map((g) => [g.dir, g.live]), [['/n/w', true]], 'registered once per session')
  current = { ...current, writableDir: '/n/other' }
  await step()
  assert.deepEqual(grants.map((g) => [g.dir, g.live]), [['/n/w', false], ['/n/other', true]], 'a changed folder replaces the old grant')
  current = { name: 'Notes', root: '/n', writableDir: null }
  await step()
  assert.equal(grants.every((g) => !g.live), true, 'read-only again: no grant left')

  assert.match(vaultContext({ name: 'Notes', root: '/n', writableDir: '/n/w' }).body, /You may write only in \/n\/w/)
  assert.match(vaultContext({ name: 'Notes', root: '/n', writableDir: null }).body, /read-only for you/)
  assert.equal(vaultContext(null), null)
})

test('library routes read through the registry; the mount route edits only the vault row', async () => {
  const { dir, root } = makeVault()
  try {
    const reg = createLibrarySources()
    reg.register(createDirectorySource({ id: 'vault:notes', title: 'Notes', root }))
    const edits = []
    const entry = { options: { id: 'whale-vault' } }
    const configEditor = { configuration: () => [{ entry }], edit: async (e, change) => { edits.push([e, change({ other: 1 })]) } }
    const call = async (method, path, body) => {
      let status = 0; let raw = ''
      const res = { writeHead(code) { status = code }, end(chunk) { raw += chunk } }
      const handled = await handleLibraryHttp({ method }, res, new URL(`http://h${path}`), { librarySources: reg, vault: { current: () => null }, configEditor, readBody: async () => body })
      return { handled, status, json: raw ? JSON.parse(raw) : null }
    }
    assert.deepEqual((await call('GET', '/whale/library/sources')).json.sources, [{ id: 'vault:notes', title: 'Notes', root: reg.get('vault:notes').root }])
    assert.equal((await call('GET', '/whale/library/list?source=vault:notes&dir=daily')).json.entries.length, 1)
    assert.equal((await call('GET', '/whale/library/read?source=vault:notes&path=../outside/secret.md')).status, 400)
    assert.equal((await call('GET', '/whale/library/read?source=vault:nope&path=x')).status, 404)
    assert.deepEqual((await call('GET', '/whale/library/search?q=home')).json.results.map((r) => [r.source, r.path]), [['vault:notes', 'Home.md']])
    assert.equal((await call('GET', '/whale/other')).handled, false)

    assert.equal((await call('POST', '/whale/vault', { path: join(dir, 'missing') })).status, 400, 'a bad folder is refused before anything is saved')
    assert.equal(edits.length, 0)
    const mounted = await call('POST', '/whale/vault', { path: root, writable: 'w' })
    assert.equal(mounted.status, 200)
    assert.deepEqual(edits[0][1], { other: 1, vaults: [{ name: '', path: root, writable: 'w' }] }, 'only the vaults key of the vault row changes')
    await call('POST', '/whale/vault', { remove: true })
    assert.deepEqual(edits[1][1].vaults, [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
