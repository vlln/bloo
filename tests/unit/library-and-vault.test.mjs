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
import { createArtifactSource } from 'whale-girl-bot/lib/artifact-source'
import { createWhaleHttpRouter } from 'whale-girl-bot/plugins/http-router'
import { findDelivery } from 'whale-girl-bot/lib/head-chain'
import { createAttachmentSource, projectAttachments } from 'whale-girl-bot/plugins/attachment-library'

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
  assert.throws(() => reg.register({ id: 'memory', section: 'files', ...noop }), /vault:<name>, attachments or artifacts/)
  assert.throws(() => reg.register({ id: 'attachments', ...noop }), /section files or notes/)
  const off = reg.register({ id: 'vault:notes', title: 'Notes', section: 'notes', ...noop })
  assert.deepEqual(reg.list(), [{ id: 'vault:notes', title: 'Notes', section: 'notes' }])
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
    assert.deepEqual((await call('GET', '/whale/library/sources')).json.sources, [{ id: 'vault:notes', title: 'Notes', section: 'notes', root: reg.get('vault:notes').root }])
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

test('「文件」 sources: deliverables with their goal, attachments one entry per send', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-files-'))
  try {
    writeFileSync(join(dir, 'report.md'), '# Weekly report\nAll green.')
    writeFileSync(join(dir, 'shot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    const artifacts = createArtifactSource(() => [
      { artifact_id: 'a1', path: join(dir, 'report.md'), name: 'report.md', title: '周报', goal_id: 'g1', goal_title: '周报目标', created_at: '2026-12-06T01:00:00.000Z' },
      { artifact_id: 'a2', path: join(dir, 'gone.md'), name: 'gone.md' },
    ])
    const [report] = artifacts.list()
    assert.equal(artifacts.list().length, 1, 'a deliverable whose file is gone is not listed')
    assert.deepEqual([report.path, report.type, report.origin, report.goal.title], ['a1', 'text', 'delivered', '周报目标'])
    assert.match(report.excerpt, /^# Weekly report/, 'text cards carry an excerpt')
    assert.equal((await artifacts.read('a1')).origins[0].goal.id, 'g1')
    await assert.rejects(artifacts.read('a2'), (err) => err.status === 404)
    const chain = [{ sessionId: 's1', events: [
      { seq: 7, type: 'tool/result', data: { message: { content: 'not json a1' } } },
      { seq: 8, type: 'tool/result', data: { message: { content: [{ type: 'text', text: JSON.stringify({ artifact_id: 'a1', path: '/x' }) }] } } },
    ] }]
    assert.deepEqual(findDelivery(chain, 'a1'), { sessionId: 's1', seq: 8 }, 'the tool result that returned it')
    assert.equal(findDelivery(chain, 'a9'), null)
    const located = createArtifactSource(() => [{ artifact_id: 'a1', path: join(dir, 'report.md'), name: 'report.md' }], async (id) => findDelivery(chain, id))
    assert.deepEqual((await located.read('a1')).origins[0].ref, { sessionId: 's1', seq: 8 }, 'a deliverable leads back to the message she delivered it with')

    const said = (parts) => ({ content: parts, source: { kind: 'user' } })
    const file = (id, name) => ({ type: 'image', attachment: { attachmentId: id, name } })
    const sessions = [
      { sessionId: 's1', events: [
        { seq: 1, time: 1_000, type: 'user/message', data: { content: [{ type: 'text', text: 'm' }], source: { kind: 'whale:inbound', channel: 'feishu' } } },
        { seq: 2, time: 1_000, type: 'user/message', data: said([file('sha-a', 'shot.png')]) },
        { seq: 3, time: 2_000, type: 'user/message', data: said([file('sha-b', 'missing.png')]) },
      ] },
      { sessionId: 's2', events: [
        { seq: 5, time: 3_000, type: 'user/message', data: said([file('sha-a', 'shot.png')]) },
        { seq: 6, time: 4_000, type: 'user/message', data: { content: [file('sha-c', 'x.png')], source: { kind: 'context' } } },
      ] },
    ]
    const warned = []
    const hostPath = (_kind, ref) => (ref.attachmentId === 'sha-a' ? join(dir, 'shot.png') : undefined)
    const projected = projectAttachments(sessions, hostPath, (m) => warned.push(m))
    assert.deepEqual(projected.map((a) => [a.id, a.name, a.at, a.channel ?? null]), [
      ['s2~5~0', 'shot.png', new Date(3_000).toISOString(), null],
      ['s1~2~0', 'shot.png', new Date(1_000).toISOString(), 'feishu'],
    ], 'one entry per send, newest first, as in a chat file list; injected context is not his')
    assert.equal(projected[0].path, projected[1].path, 'both sends share the one read-only copy')
    assert.equal(warned.length, 0, 'a copy that does not resolve is skipped')
    const source = createAttachmentSource({ readChain: async () => sessions, hostPath })
    const [latest] = await source.list()
    assert.deepEqual([latest.path, latest.type, latest.origin, latest.addedAt], ['s2~5~0', 'image', 'received', new Date(3_000).toISOString()])
    const read = await source.read('s1~2~0')
    assert.match(read.dataUrl, /^data:image\/png/)
    assert.deepEqual(read.origins, [{ at: new Date(1_000).toISOString(), channel: 'feishu', ref: { sessionId: 's1', seq: 2 } }])
    await assert.rejects(source.read('s9~1~0'), (err) => err.status === 404)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a stored image copy without an extension is still an image (the store verified its type)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-objects-'))
  try {
    const copy = join(dir, 'ab12cd')
    writeFileSync(copy, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    const sessions = [{ sessionId: 's1', events: [
      { seq: 1, time: 1_000, type: 'user/message', data: { content: [{ type: 'image', attachment: { attachmentId: 'ab12cd', name: 'pasted', mediaType: 'image/png' } }], source: { kind: 'user' } } },
    ] }]
    const source = createAttachmentSource({ readChain: async () => sessions, hostPath: () => copy })
    const [entry] = await source.list()
    assert.equal(entry.type, 'image', 'the media type wins over the missing extension')
    assert.match((await source.read(entry.path)).dataUrl, /^data:image\/png;base64,/)
    assert.deepEqual(await source.locate(entry.path), { absPath: copy, mime: 'image/png' }, 'thumbnails are served with that type')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('attachment source caches archived sessions and avoids N+1 chain scans on locate/read', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-att-cache-'))
  try {
    const copy = join(dir, 'shot.png')
    writeFileSync(copy, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    const bySession = new Map([
      ['s-old', [{ seq: 1, time: 1_000, type: 'user/message', data: { content: [{ type: 'image', attachment: { attachmentId: 'a1', name: 'old.png', mediaType: 'image/png' } }], source: { kind: 'user' } } }]],
      ['s-cur', [{ seq: 2, time: 2_000, type: 'user/message', data: { content: [{ type: 'image', attachment: { attachmentId: 'a2', name: 'cur.png', mediaType: 'image/png' } }], source: { kind: 'user' } } }]],
    ])
    const reads = []
    const source = createAttachmentSource({
      getChainIds: () => ({ ids: ['s-old', 's-cur'], currentSessionId: 's-cur' }),
      readSession: async (id) => { reads.push(id); return bySession.get(id) ?? [] },
      hostPath: () => copy,
    })

    // Cold locate(id) before list() reads ONLY that single session.
    assert.deepEqual(await source.locate('s-old~1~0'), { absPath: copy, mime: 'image/png' })
    assert.deepEqual(reads, ['s-old'])

    // First list() reads both sessions once; subsequent locate/read hit memory with zero extra reads.
    reads.length = 0
    const listed = await source.list()
    assert.deepEqual(listed.map((e) => e.path), ['s-cur~2~0', 's-old~1~0'])
    assert.deepEqual(reads, ['s-old', 's-cur'])

    reads.length = 0
    await source.locate('s-cur~2~0')
    await source.read('s-old~1~0')
    assert.deepEqual(reads, [], 'locate/read after list must not re-scan sessions')

    // Second list() re-reads only the active currentSessionId, not archived s-old.
    await source.list()
    assert.deepEqual(reads, ['s-cur'], 'archived sessions must be served from cache')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('whaleHttp router dispatches self-registered plugin handlers and removes them on dispose', async () => {
  const router = createWhaleHttpRouter()
  let body = null
  const dispose = router.register((req, res, url) => {
    if (req.method === 'GET' && url.pathname === '/whale/demo/ping') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, pong: true }))
      return true
    }
    return false
  })
  const res = {
    status: 0,
    writeHead(s) { this.status = s },
    end(chunk) { body = JSON.parse(chunk) },
  }
  const handled = await router.dispatch({ method: 'GET' }, res, new URL('http://127.0.0.1/whale/demo/ping'), {})
  assert.equal(handled, true)
  assert.equal(res.status, 200)
  assert.deepEqual(body, { ok: true, pong: true })

  dispose()
  const afterDispose = await router.dispatch({ method: 'GET' }, res, new URL('http://127.0.0.1/whale/demo/ping'), {})
  assert.equal(afterDispose, false, 'disposed plugin route must no longer match')
})
