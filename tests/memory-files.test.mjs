import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryService } from '../host/plugins/memory/index.mjs'
import { createWorkspaceMemoryProvider, renderBootstrap } from '../host/plugins/memory-workspace/index.mjs'
import { handleWorkHttp } from '../host/lib/work-http.mjs'
import { createGateway } from '../host/gateway/index.mjs'
import { createDiscoveryBridge } from '../host/gateway/bridges.mjs'

const he = { kind: 'user', ref: 'web:files' }
const she = { kind: 'agent_inferred', sessionId: 'room', ref: 'call-7' }

async function home(t) {
  const workspace = await mkdtemp(join(tmpdir(), 'whale-files-'))
  await writeFile(join(workspace, 'IDENTITY.md'), '# 我是谁\n\n我是小肥鱼。\n')
  await writeFile(join(workspace, 'SOUL.md'), '# 我说话的样子\n\n一次回话默认一句。\n')
  const services = []
  t.after(async () => {
    await Promise.all(services.map((service) => service.ready))
    for (const service of services) service.dispose()
    await rm(workspace, { recursive: true, force: true })
  })
  const open = () => {
    const service = new MemoryService()
    services.push(service)
    service.registerProvider(createWorkspaceMemoryProvider({ workspace }))
    return service
  }
  return { workspace, open }
}
const file = async (memory, id) => (await memory.files.list()).find((item) => item.id === id)
const facts = (memory) => memory.facts.records().filter((entry) => entry.status === 'active')
  .map(({ description, confidence, scope }) => [description, confidence, scope])

test('her memory views and persona files are listed for him to read, confirmation rules left out', async (t) => {
  const { open } = await home(t)
  const memory = open()
  await memory.facts.change({ op: 'create', text: '发布定在周五' }, { kind: 'user_said', ref: 'turn-1' })
  await memory.facts.change({ op: 'create', text: '他好像爱喝茶' }, she)
  await memory.facts.change({ op: 'create', text: '叫他 Sam', scope: 'user', kind: 'preference' }, { kind: 'user_said', ref: 'turn-2' })
  await memory.facts.change({ op: 'create', name: 'confirmation:external.write', text: 'skip' }, { kind: 'user_said', ref: 'web:confirmation-settings' })

  const files = await memory.files.list()
  assert.deepEqual(files.map(({ id, kind }) => [id, kind]), [['MEMORY.md', 'memory'], ['USER.md', 'memory'], ['IDENTITY.md', 'persona'], ['SOUL.md', 'persona']])
  // A line carries its confidence only while she is not sure of it.
  assert.equal(files[0].content, '- 发布定在周五\n- 他好像爱喝茶 [low]\n')
  assert.equal(files[1].content, '- 叫他 Sam\n')
  assert.equal(files[2].content, '# 我是谁\n\n我是小肥鱼。\n')
  assert.ok(files.every(({ revision }) => /^[0-9a-f]{24}$/.test(revision)))
})

test('his edit of a memory file is written back to the ledger at the highest confidence', async (t) => {
  const { workspace, open } = await home(t)
  const memory = open()
  const friday = await memory.facts.change({ op: 'create', text: '发布定在周五' }, she)
  const tea = await memory.facts.change({ op: 'create', text: '他好像爱喝茶' }, she)
  const cat = await memory.facts.change({ op: 'create', text: '他养了一只猫' }, she)
  const keep = await memory.facts.change({ op: 'create', text: '周报每周一发' }, she)
  const before = await file(memory, 'MEMORY.md')
  assert.equal(before.content, '- 发布定在周五 [low]\n- 他好像爱喝茶 [low]\n- 他养了一只猫 [low]\n- 周报每周一发 [low]\n')

  // He rewrites one line, confirms one by dropping its tag, deletes one, leaves one alone and adds one.
  const saved = await memory.files.write({ id: 'MEMORY.md', revision: before.revision,
    content: '# 备注\n\n- 发布改到下周一\n- 他好像爱喝茶\n- 周报每周一发 [low]\n* 他不吃香菜\n' }, he)
  assert.deepEqual(saved.changes, { created: 1, corrected: 2, revoked: 1 })
  assert.equal(saved.content, '- 发布改到下周一\n- 他好像爱喝茶\n- 周报每周一发 [low]\n- 他不吃香菜\n')
  assert.deepEqual(facts(memory), [['发布改到下周一', 'high', 'global'], ['他好像爱喝茶', 'high', 'global'], ['周报每周一发', 'low', 'global'], ['他不吃香菜', 'high', 'global']])

  // The ledger stays the source of truth: same entries, new versions that name him, and the old text kept as history.
  const records = memory.facts.records()
  const rewritten = records.find((entry) => entry.id === friday.id)
  assert.deepEqual(rewritten.history.map(({ description, confidence }) => [description, confidence]), [['发布定在周五', 'low'], ['发布改到下周一', 'high']])
  assert.deepEqual(rewritten.source, { kind: 'user_said', ref: 'web:files' })
  // A name she gave an entry survives his rewording of it.
  const named = await memory.facts.change({ op: 'create', name: 'release-window', text: '发布窗口是周五' }, she)
  const again = await file(memory, 'MEMORY.md')
  await memory.files.write({ id: 'MEMORY.md', revision: again.revision, content: again.content.replace('发布窗口是周五 [low]', '发布窗口是每月最后一个周五') }, he)
  assert.deepEqual(memory.facts.records().filter((entry) => entry.id === named.id).map(({ name, description, confidence }) => [name, description, confidence]),
    [['release-window', '发布窗口是每月最后一个周五', 'high']])
  await memory.facts.change({ op: 'revoke', id: named.id, revision: 2 }, he)
  assert.equal(records.find((entry) => entry.id === tea.id).revision, 2)
  assert.equal(records.find((entry) => entry.id === cat.id).status, 'revoked')
  assert.equal(records.find((entry) => entry.id === keep.id).revision, 1)
  // The generated view on disk and what she reads into her prompt follow the ledger.
  assert.match(await readFile(join(workspace, 'MEMORY.md'), 'utf8'), /; high\] 发布改到下周一\n/)
  assert.match(memory.renderBootstrap(), /发布改到下周一[\s\S]*他不吃香菜/)
  assert.doesNotMatch(memory.renderBootstrap(), /他养了一只猫|周报每周一发/)
  assert.deepEqual(facts(open()), facts(memory))

  // USER.md lines land in her knowledge of him.
  const user = await file(memory, 'USER.md')
  await memory.files.write({ id: 'USER.md', revision: user.revision, content: '叫他 Sam\n' }, he)
  assert.deepEqual(facts(memory).at(-1), ['叫他 Sam', 'high', 'user'])
  assert.equal((await file(memory, 'MEMORY.md')).content, saved.content)
})

test('moving lines changes nothing, and a line that repeats an entry confirms it instead of duplicating it', async (t) => {
  const { open } = await home(t)
  const memory = open()
  await memory.facts.change({ op: 'create', text: 'A' }, she)
  await memory.facts.change({ op: 'create', text: 'B' }, she)
  await memory.facts.change({ op: 'create', text: 'C' }, he)
  let now = await file(memory, 'MEMORY.md')
  const moved = await memory.files.write({ id: 'MEMORY.md', revision: now.revision, content: '- C\n- B [low]\n- A [low]\n' }, he)
  assert.deepEqual(moved.changes, { created: 0, corrected: 0, revoked: 0 })
  assert.equal(moved.revision, now.revision)
  now = await memory.files.write({ id: 'MEMORY.md', revision: now.revision, content: '- A [low]\n- B [low]\n- C\n- A\n' }, he)
  assert.deepEqual(facts(memory), [['A', 'high', 'global'], ['B', 'low', 'global'], ['C', 'high', 'global']])
  // Emptying the file is his choice too; history stays in the ledger.
  await memory.files.write({ id: 'MEMORY.md', revision: now.revision, content: '\n' }, he)
  assert.deepEqual(facts(memory), [])
  assert.equal(memory.facts.records().length, 3)
})

test('a memory save is all or nothing: a stale copy, a secret or a protected rule leaves the ledger as it was', async (t) => {
  const { open } = await home(t)
  const memory = open()
  await memory.facts.change({ op: 'create', text: '发布定在周五' }, she)
  const opened = await file(memory, 'MEMORY.md')
  await memory.facts.change({ op: 'create', text: '她刚学到的新事' }, she)
  await assert.rejects(memory.files.write({ id: 'MEMORY.md', revision: opened.revision, content: '- 发布定在周六\n' }, he),
    (error) => error.statusCode === 409 && /reload/.test(error.message))
  const fresh = await file(memory, 'MEMORY.md')
  await assert.rejects(memory.files.write({ id: 'MEMORY.md', revision: fresh.revision, content: '- 发布定在周六\n- 门禁密码：482913\n' }, he),
    (error) => error.statusCode === 400 && error.message === 'Likely secret, verification code or identity number cannot be remembered: 门禁密码：482913')
  await assert.rejects(memory.files.write({ id: 'MEMORY.md', revision: fresh.revision, content: `${fresh.content}- confirmation:external.write skip\n` }, he),
    (error) => error.statusCode === 400)
  await assert.rejects(memory.files.write({ id: 'MEMORY.md', revision: fresh.revision, content: 7 }, he), (error) => error.statusCode === 400)
  await assert.rejects(memory.files.write({ id: 'NOTES.md', revision: 'x', content: 'x' }, he), (error) => error.statusCode === 404)
  assert.deepEqual(await file(memory, 'MEMORY.md'), fresh)
  assert.deepEqual(facts(memory), [['发布定在周五', 'low', 'global'], ['她刚学到的新事', 'low', 'global']])
})

test('a persona file is saved as he wrote it and is what she reads on her next turn', async (t) => {
  const { workspace, open } = await home(t)
  const memory = open()
  const soul = await file(memory, 'SOUL.md')
  const saved = await memory.files.write({ id: 'SOUL.md', revision: soul.revision, content: '# 我说话的样子\n\n每句话都带一个“喵”。' }, he)
  assert.deepEqual([saved.id, saved.kind, saved.content], ['SOUL.md', 'persona', '# 我说话的样子\n\n每句话都带一个“喵”。\n'])
  assert.notEqual(saved.revision, soul.revision)
  assert.equal(await readFile(join(workspace, 'SOUL.md'), 'utf8'), saved.content)
  assert.match(renderBootstrap(workspace), /我是小肥鱼。[\s\S]*每句话都带一个“喵”。/)
  // She is told in her journal, the way a pack update is.
  const [day] = await readdir(join(workspace, 'memory'))
  assert.match(await readFile(join(workspace, 'memory', day), 'utf8'), /^- \d\d:\d\d 他在网页上改了我的 SOUL\.md$/m)

  // Refusals leave the file alone: a copy that moved on, an empty file, one longer than her prompt would read.
  await assert.rejects(memory.files.write({ id: 'SOUL.md', revision: soul.revision, content: '旧稿' }, he), (error) => error.statusCode === 409)
  await assert.rejects(memory.files.write({ id: 'SOUL.md', revision: saved.revision, content: ' \n' }, he),
    (error) => error.statusCode === 400 && error.message === 'Persona file cannot be empty')
  await assert.rejects(memory.files.write({ id: 'SOUL.md', revision: saved.revision, content: '长'.repeat(20_001) }, he), (error) => error.statusCode === 413)
  await assert.rejects(memory.files.write({ id: 'AGENTS.md', revision: 'x', content: 'x' }, he), (error) => error.statusCode === 404)
  assert.equal(await readFile(join(workspace, 'SOUL.md'), 'utf8'), saved.content)
  assert.deepEqual((await readdir(workspace)).filter((name) => name.includes('.tmp-')), [])
})

test('the Web gateway passes the files and his edits through to the host for the owner only', async (t) => {
  const { open } = await home(t)
  const memory = open()
  await memory.facts.change({ op: 'create', text: '发布定在周五' }, she)
  const host = createServer((req, res) => {
    if (req.headers['x-whale-secret'] !== 'test-host-key') return void res.writeHead(403).end()
    void handleWorkHttp(req, res, new URL(req.url, 'http://127.0.0.1'), {
      memory, readBody: async (request) => JSON.parse((await Array.fromAsync(request)).join('')),
    }).then((handled) => { if (!handled) res.writeHead(404).end() })
  })
  host.listen(0, '127.0.0.1')
  await once(host, 'listening')
  t.after(() => new Promise((resolve) => host.close(resolve)))
  const bridge = createDiscoveryBridge({ baseUrl: `http://127.0.0.1:${host.address().port}`, secret: 'test-host-key' })
  const srv = await createGateway({ workBridge: bridge.work }).startServer({ secret: 'test-owner-key' })
  t.after(() => srv.close())
  const call = async (body, key = 'test-owner-key') => {
    const res = await fetch(`${srv.url}/gateway/work/files`, {
      method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${key}`, ...(body && { 'content-type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }),
    })
    return { status: res.status, ...await res.json() }
  }

  assert.equal((await call(undefined, 'someone-else')).status, 403)
  assert.equal((await call({ id: 'SOUL.md', content: 'x', revision: 'x' }, 'someone-else')).status, 403)
  const listed = await call()
  assert.deepEqual(listed.files.map(({ id }) => id), ['MEMORY.md', 'USER.md', 'IDENTITY.md', 'SOUL.md'])
  const [memoryFile, , , soul] = listed.files

  const edited = await call({ id: 'MEMORY.md', revision: memoryFile.revision, content: '- 发布改到下周一\n' })
  assert.deepEqual([edited.status, edited.file.content, edited.file.changes], [200, '- 发布改到下周一\n', { created: 0, corrected: 1, revoked: 0 }])
  assert.deepEqual(memory.facts.records()[0].source, { kind: 'user_said', ref: 'web:files' })
  assert.equal((await call({ id: 'SOUL.md', revision: soul.revision, content: '# 我说话的样子\n\n慢一点说。\n' })).file.content, '# 我说话的样子\n\n慢一点说。\n')

  // The host's refusals reach the page with their status and reason.
  const stale = await call({ id: 'MEMORY.md', revision: memoryFile.revision, content: '- 旧稿\n' })
  assert.deepEqual([stale.status, stale.error], [409, 'Memory changed; reload first'])
  const secret = await call({ id: 'MEMORY.md', revision: edited.file.revision, content: '- 发布改到下周一\n- token abcd1234\n' })
  assert.deepEqual([secret.status, secret.error], [400, 'Likely secret, verification code or identity number cannot be remembered: token abcd1234'])
  assert.equal((await call({ id: 'SOUL.md', revision: soul.revision, content: '旧稿' })).status, 409)
  assert.equal((await call({ id: 'SOUL.md', content: '没有版本' })).status, 400)
  assert.equal((await call({ id: 'pack.json', revision: 'x', content: '{}' })).status, 404)

  // A gateway whose host bridge predates files answers 503 rather than a missing route.
  const { readFiles, writeFile: _write, ...older } = bridge.work
  const old = await createGateway({ workBridge: older }).startServer({ secret: 'test-owner-key' })
  t.after(() => old.close())
  assert.equal((await fetch(`${old.url}/gateway/work/files`, { headers: { authorization: 'Bearer test-owner-key' } })).status, 503)
})
