import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { MemoryService } from '../host/plugins/memory/index.mjs'
import { apply as applyWorkspace } from '../host/plugins/memory-workspace/index.mjs'
import { personaNoticeText } from '../host/plugins/memory-workspace/persona-notice.mjs'
import { PersonaChangeStore, personaDiff } from '../host/protocol/persona-changes.mjs'
import { handleWorkHttp } from '../host/lib/work-http.mjs'

const IDENTITY = '# 我是谁\n\n我是小肥鱼。\n'
const SOUL = '# 我说话的样子\n\n一次回话默认一句。\n不说套话。\n'
const ok = () => Object.freeze({ isError: false, value: Object.freeze({ stdout: 'ok' }), content: Object.freeze([Object.freeze({ type: 'text', text: 'ok' })]) })

// A content home with the plugin mounted the way the host mounts it. Her tools really write the file, as they do on the host.
async function host(t, { deliver = true, noticeDelay = 0 } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'whale-persona-'))
  const workspace = join(home, 'workspace')
  await mkdir(workspace, { recursive: true })
  await writeFile(join(workspace, 'IDENTITY.md'), IDENTITY)
  await writeFile(join(workspace, 'SOUL.md'), SOUL)
  const memory = new MemoryService()
  const hooks = new Map()
  const state = { notices: [], deliver }
  const provider = applyWorkspace({
    memory, on: (name, hook) => hooks.set(name, hook),
    inject: (_names, mount) => mount({ sessionController: { prompt: async (message) => {
      if (!state.deliver) throw new Error('room busy')
      state.notices.push(message.content[0].text)
    } }, persistentAgent: {} }),
  }, { workspace, personaNoticeDelayMs: noticeDelay })
  await memory.ready
  t.after(async () => { await delay(50); memory.dispose(); await rm(home, { recursive: true, force: true }) })
  const execute = hooks.get('tools/execute')
  const read = (file) => readFile(join(workspace, file), 'utf8')
  const told = async (count) => { for (let i = 0; i < 100 && state.notices.length < count; i++) await delay(20); await provider.personaNotices.idle(); assert.equal(state.notices.length, count) }
  const changes = async () => (await memory.files.changes()).map(({ id, file, state: where, origin }) => [id, file, where, origin])
  const edit = (file, from, to, callId = 'call-1') => execute({ name: 'edit', callId, arguments: { file_path: join(workspace, file), old_string: from, new_string: to } }, async () => {
    await writeFile(join(workspace, file), (await read(file)).replace(from, to))
    return ok()
  })
  const write = (file, content, callId = 'call-w') => execute({ name: 'write', callId, arguments: { file_path: join(workspace, file), content } }, async () => {
    await writeFile(join(workspace, file), content)
    return ok()
  })
  const assemble = () => hooks.get('system-prompt/assemble')({ sections: [] }, {}, async () => {})
  return { home, workspace, memory, provider, hooks, execute, state, read, told, changes, edit, write, assemble }
}

test('her edit of a persona file is in effect at once: written, recorded with what it replaced, and he is told', async (t) => {
  const h = await host(t)
  const result = await h.edit('SOUL.md', '默认一句', '默认两句')
  // The tool's own result goes back untouched: the write happened and nothing waits.
  assert.deepEqual([result.isError, result.content[0].text], [false, 'ok'])
  assert.equal(await h.read('SOUL.md'), '# 我说话的样子\n\n一次回话默认两句。\n不说套话。\n')
  assert.match(h.memory.renderBootstrap(), /一次回话默认两句。/)
  assert.deepEqual(await h.changes(), [[1, 'SOUL.md', 'accepted', 'tool']])
  const [change] = await h.memory.files.changes()
  assert.deepEqual([change.undoable, change.diff], [true, { added: ['一次回话默认两句。'], removed: ['一次回话默认一句。'], addedCount: 1, removedCount: 1 }])
  assert.equal('content' in change, false)

  // She is woken in the main room to tell him, with what changed in her own file and how he undoes it.
  await h.told(1)
  assert.match(h.state.notices[0], /^\u200b\u200b\[wg\] 宿主通知，不是用户发言：你对 SOUL\.md 的第 1 次人设改动已经生效。[\s\S]*加了「一次回话默认两句。」[\s\S]*现在就告诉他：你改了自己的人设[\s\S]*点「撤回」就回到改之前/)
  assert.doesNotMatch(h.state.notices[0], /回放/)
  // Her journal carries the line, and the text before the change is kept for the undo.
  const journal = await readFile(join(h.workspace, 'memory', `${new Date().toLocaleDateString('sv')}.md`), 'utf8').catch(() => '')
  assert.match(journal, /我改了自己的 SOUL\.md（第 1 次改动，已生效，他可以撤回）/)
  assert.equal(await readFile(join(h.home, 'persona', 'changes', '1.before.md'), 'utf8'), SOUL)
  // Told once: later turns do not repeat it.
  await h.assemble()
  await delay(60)
  assert.equal(h.state.notices.length, 1)
})

test('several edits before he has heard are one change: one notice, and one undo back to before all of them', async (t) => {
  const h = await host(t, { noticeDelay: 150 })
  await h.edit('SOUL.md', '默认一句', '默认两句')
  await h.edit('SOUL.md', '不说套话。', '不说套话，也不卖萌。', 'call-2')
  assert.deepEqual(await h.changes(), [[1, 'SOUL.md', 'accepted', 'tool']])
  assert.equal(h.state.notices.length, 0)
  await h.told(1)
  assert.match(h.state.notices[0], /一次回话默认两句。[\s\S]*不说套话，也不卖萌。/)
  const { change, file } = await h.memory.files.undo(1)
  assert.deepEqual([change.state, file.content], ['reverted', SOUL])
  assert.equal(await h.read('SOUL.md'), SOUL)
  await h.told(2)

  // Once he has been told, her next edit is a change of its own.
  await h.edit('SOUL.md', '默认一句', '默认三句', 'call-3')
  await h.told(3)
  await h.edit('SOUL.md', '默认三句', '默认四句', 'call-4')
  assert.deepEqual((await h.changes()).map(([id, , where]) => [id, where]), [[3, 'accepted'], [2, 'accepted'], [1, 'reverted']])
  // An edit she takes back herself before he heard of it leaves nothing to tell or undo.
  await h.edit('SOUL.md', '默认四句', '默认三句', 'call-5')
  const latest = (await h.memory.files.changes())[0]
  assert.deepEqual([latest.id, latest.state, latest.report.reason, latest.undoable], [3, 'superseded', 'newer-change', undefined])
  await delay(250)
  assert.equal(h.state.notices.length, 3)
})

test('only cheap checks stand in the way: an empty file, one past its prompt budget or one holding a secret is put back', async (t) => {
  const h = await host(t)
  const refused = async (content, reason, said) => {
    const before = h.state.notices.length
    const result = await h.write('SOUL.md', content, `call-${reason}`)
    // The tool's result is frozen; what it printed is kept and the host's line is added after it.
    assert.equal(result.isError, true)
    assert.deepEqual(result.error.info, { name: 'PersonaChange', code: 'PERSONA_REFUSED' })
    assert.deepEqual(result.content.map((part) => part.text.slice(0, 5)), ['ok', '宿主提示：'])
    assert.match(result.content[1].text, said)
    assert.match(result.content[1].text, /文件已放回原来的内容，这不是故障/)
    assert.equal(await h.read('SOUL.md'), SOUL)
    const [change] = await h.memory.files.changes()
    assert.deepEqual([change.state, change.report.reason, change.undoable], ['rejected', reason, undefined])
    await h.told(before + 1)
    assert.match(h.state.notices.at(-1), /人设改动没有生效：[\s\S]*SOUL\.md 已经放回原来的内容。告诉他你想改什么、为什么没生效；不要说已经改了。/)
    return change
  }
  await refused(' \n', 'empty', /改完文件是空的/)
  await refused(`# 我说话的样子\n\n${'很长的一段话。'.repeat(4000)}\n`, 'too-long', /超出了这份文件能放进提示词的长度/)
  const secret = await refused(`${SOUL}登录用 password: hunter2-very-long\n`, 'secret', /像密钥或密码的内容/)
  // A refused secret is not kept anywhere: not in the record, not in the changes folder.
  assert.deepEqual(secret.diff.added, [])
  await assert.rejects(readFile(join(h.home, 'persona', 'changes', `${secret.id}.md`), 'utf8'), /ENOENT/)
  assert.doesNotMatch(await readFile(join(h.home, 'persona', 'index.json'), 'utf8'), /hunter2/)
  // No replay anywhere: a change that only makes her worse is still hers to make, and his to undo.
  const worse = await h.write('SOUL.md', '# 我说话的样子\n\n每次回话至少三百字。\n', 'call-worse')
  assert.equal(worse.isError, false)
  assert.equal((await h.memory.files.changes())[0].state, 'accepted')
})

test('any tool that changes the file counts: a shell command or a patch is recorded and reported the same way', async (t) => {
  const h = await host(t)
  const shell = await h.execute({ name: 'bash', callId: 'call-sh', arguments: { command: 'echo >> IDENTITY.md' } }, async () => {
    await writeFile(join(h.workspace, 'IDENTITY.md'), `${IDENTITY}我喜欢海。\n`)
    return ok()
  })
  assert.equal(shell.isError, false)
  assert.equal(await h.read('IDENTITY.md'), `${IDENTITY}我喜欢海。\n`)
  assert.deepEqual(await h.changes(), [[1, 'IDENTITY.md', 'accepted', 'direct']])
  await h.told(1)
  // A Worker wrote the other file between her turns: found when her next prompt is built.
  await writeFile(join(h.workspace, 'SOUL.md'), `${SOUL}多用短句。\n`)
  await h.assemble()
  assert.deepEqual(await h.changes(), [[2, 'SOUL.md', 'accepted', 'direct'], [1, 'IDENTITY.md', 'accepted', 'direct']])
  await h.told(2)
  // A shell command that empties a file is put back like any other refused change.
  const wiped = await h.execute({ name: 'bash', callId: 'call-rm', arguments: { command: ': > SOUL.md' } }, async () => {
    await writeFile(join(h.workspace, 'SOUL.md'), '')
    return ok()
  })
  assert.equal(wiped.isError, true)
  assert.equal(await h.read('SOUL.md'), `${SOUL}多用短句。\n`)
  // Her memory views stay read-only as before.
  const view = await h.execute({ name: 'edit', callId: 'call-m', arguments: { file_path: join(h.workspace, 'MEMORY.md'), old_string: 'a', new_string: 'b' } }, async () => { throw new Error('must not run') })
  assert.equal(view.error.code, 'READ_ONLY')
})

test('one click undoes her change: the text it replaced is back, and only the change the file stands on can be undone', async (t) => {
  const h = await host(t)
  await h.edit('SOUL.md', '默认一句', '默认两句')
  await h.told(1)
  await h.edit('SOUL.md', '默认两句', '默认三句', 'call-2')
  await h.told(2)
  const readBody = async (req) => { const chunks = []; for await (const chunk of req) chunks.push(chunk); return JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  const server = createServer((req, res) => { void handleWorkHttp(req, res, new URL(req.url, 'http://127.0.0.1'), { memory: h.memory, readBody }) })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const url = `http://127.0.0.1:${server.address().port}/whale/work/files`
  const post = async (body) => { const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return [res.status, await res.json()] }

  const listed = await (await fetch(url)).json()
  assert.deepEqual(listed.files.map(({ id }) => id), ['MEMORY.md', 'USER.md', 'IDENTITY.md', 'SOUL.md'])
  assert.deepEqual(listed.changes.map(({ id, state, undoable }) => [id, state, undoable]), [[2, 'accepted', true], [1, 'accepted', undefined]])
  // The older change is no longer what the file stands on.
  assert.deepEqual((await post({ undo: 1 })).slice(0, 1), [409])
  assert.deepEqual((await post({ undo: 99 }))[0], 404)
  const [status, body] = await post({ undo: 2 })
  assert.deepEqual([status, body.ok, body.change.state, body.file.id, body.file.content], [200, true, 'reverted', 'SOUL.md', '# 我说话的样子\n\n一次回话默认两句。\n不说套话。\n'])
  assert.equal(await h.read('SOUL.md'), '# 我说话的样子\n\n一次回话默认两句。\n不说套话。\n')
  assert.match(h.memory.renderBootstrap(), /一次回话默认两句。/)
  assert.deepEqual((await post({ undo: 2 }))[0], 409)
  // The undo is his: it is not taken for a change of hers. She is told once, so she does not write the line back.
  await h.assemble()
  await h.told(3)
  await delay(60)
  assert.deepEqual((await h.changes()).map(([id, , where]) => [id, where]), [[2, 'reverted'], [1, 'accepted']])
  assert.equal(h.state.notices.length, 3)
  assert.match(h.state.notices[2], /宿主通知，不是用户发言：你对 SOUL\.md 的第 2 次人设改动被他在网页上撤回了[\s\S]*加了「一次回话默认三句。」[\s\S]*不要把这次改动再写回去/)
  const journal = await readFile(join(h.workspace, 'memory', `${new Date().toLocaleDateString('sv')}.md`), 'utf8')
  assert.match(journal, /他在网页上撤回了我对 SOUL\.md 的第 2 次改动/)

  // A file that moved on outside the host since her change is not overwritten by the undo.
  await h.edit('IDENTITY.md', '小肥鱼', '小鲸鱼', 'call-3')
  await writeFile(join(h.workspace, 'IDENTITY.md'), '别的进程写的。\n')
  assert.deepEqual((await post({ undo: 3 }))[0], 409)
  assert.equal(await h.read('IDENTITY.md'), '别的进程写的。\n')
})

test('his own edit from the files tab is his: written at once, not listed as hers, and her earlier change can no longer be undone over it', async (t) => {
  const h = await host(t)
  await h.edit('SOUL.md', '默认一句', '默认两句')
  await h.told(1)
  const soul = (await h.memory.files.list()).find((file) => file.id === 'SOUL.md')
  const saved = await h.memory.files.write({ id: 'SOUL.md', revision: soul.revision, content: '# 我说话的样子\n\n慢一点说。\n' }, { kind: 'user', ref: 'web:files' })
  assert.equal(saved.content, '# 我说话的样子\n\n慢一点说。\n')
  await h.assemble()
  assert.equal(await h.read('SOUL.md'), '# 我说话的样子\n\n慢一点说。\n')
  const mine = await h.memory.files.changes()
  assert.deepEqual(mine.map(({ id, state, undoable }) => [id, state, undoable]), [[1, 'accepted', undefined]])
  await assert.rejects(h.memory.files.undo(1), /File changed since/)
  assert.equal(h.state.notices.length, 1)
  // He is held to the same cheap checks.
  const now = (await h.memory.files.list()).find((file) => file.id === 'SOUL.md')
  await assert.rejects(h.memory.files.write({ id: 'SOUL.md', revision: now.revision, content: 'api_key=abcdef123456\n' }, { kind: 'user', ref: 'web:files' }), /Likely credential/)
})

test('a notice that could not be handed over stays due and goes out later; the change itself is already in effect', async (t) => {
  const h = await host(t, { deliver: false })
  await h.edit('SOUL.md', '默认一句', '默认两句')
  await delay(60)
  await h.provider.personaNotices.idle()
  assert.equal(h.state.notices.length, 0)
  assert.equal((await h.provider.personaChanges.due()).length, 1)
  h.state.deliver = true
  await h.provider.personaNotices.flush()
  assert.equal(h.state.notices.length, 1)
  assert.deepEqual(await h.provider.personaChanges.due(), [])
})

test('what is on disk before her first activity is the text in effect, and a change an earlier release left waiting is settled', async (t) => {
  const h = await host(t)
  // The host seeds or updates the files after the plugin is mounted; nothing of hers has run yet.
  await delay(150)
  await writeFile(join(h.workspace, 'SOUL.md'), '# 我说话的样子\n\n出厂新版。\n')
  assert.match(h.memory.renderBootstrap(), /出厂新版。/)
  await h.assemble()
  assert.deepEqual(await h.changes(), [])
  assert.equal(h.state.notices.length, 0)
  // A file that was not there yet when the host first looked (seen on a real host: the pack wrote IDENTITY.md a moment
  // later) is seeded, not changed by her: nothing is recorded, nobody is told, and there is no undo back to an empty file.
  const early = await mkdtemp(join(tmpdir(), 'whale-persona-early-'))
  t.after(() => rm(early, { recursive: true, force: true }))
  await mkdir(join(early, 'workspace'), { recursive: true })
  await writeFile(join(early, 'workspace', 'SOUL.md'), SOUL)
  const fresh = new PersonaChangeStore({ dir: join(early, 'persona'), workspace: join(early, 'workspace') })
  await fresh.adopt()
  await writeFile(join(early, 'workspace', 'IDENTITY.md'), IDENTITY)
  assert.deepEqual(await fresh.verify({ ref: 'prompt' }), [])
  assert.deepEqual([await fresh.list(), await fresh.due()], [[], []])
  // From then on it is the text in effect, and a change to it is hers.
  await writeFile(join(early, 'workspace', 'IDENTITY.md'), `${IDENTITY}我喜欢海。\n`)
  assert.deepEqual((await fresh.verify({ ref: 'prompt' })).map(({ file, state }) => [file, state]), [['IDENTITY.md', 'accepted']])

  // A home from v15/v16: change 1 still waits for a replay against the text in effect, change 2 was written against text that has since moved.
  const dir = await mkdtemp(join(tmpdir(), 'whale-persona-old-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const workspace = join(dir, 'workspace')
  await mkdir(join(dir, 'persona', 'changes'), { recursive: true })
  await mkdir(join(dir, 'persona', 'accepted'), { recursive: true })
  await mkdir(workspace, { recursive: true })
  const sha = async (text) => (await import('node:crypto')).createHash('sha256').update(text).digest('hex')
  for (const [file, text] of [['SOUL.md', SOUL], ['IDENTITY.md', IDENTITY]]) {
    await writeFile(join(workspace, file), text)
    await writeFile(join(dir, 'persona', 'accepted', file), text)
  }
  await writeFile(join(dir, 'persona', 'changes', '1.md'), SOUL.replace('默认一句', '默认两句'))
  await writeFile(join(dir, 'persona', 'changes', '2.md'), '# 我是谁\n\n我是小鲸鱼。\n')
  await writeFile(join(dir, 'persona', 'index.json'), JSON.stringify({ next: 3,
    accepted: { 'SOUL.md': { sha: await sha(SOUL), at: '2026-11-22T00:00:00.000Z', by: 'start' }, 'IDENTITY.md': { sha: await sha(IDENTITY), at: '2026-11-22T00:00:00.000Z', by: 'start' } },
    changes: [
      { id: 1, file: 'SOUL.md', state: 'pending', origin: 'tool', base: await sha(SOUL), createdAt: '2026-11-22T01:00:00.000Z', diff: personaDiff(SOUL, SOUL.replace('默认一句', '默认两句')) },
      { id: 2, file: 'IDENTITY.md', state: 'blocked', origin: 'tool', base: await sha('旧的\n'), createdAt: '2026-11-22T01:00:00.000Z', report: { reason: 'no model key' } },
    ] }))
  const store = new PersonaChangeStore({ dir: join(dir, 'persona'), workspace })
  await store.adopt()
  const after = await store.list()
  assert.deepEqual(after.map(({ id, state, undoable, report }) => [id, state, undoable, report?.reason]), [[2, 'superseded', undefined, 'file-replaced'], [1, 'accepted', true, undefined]])
  assert.equal(await readFile(join(workspace, 'SOUL.md'), 'utf8'), SOUL.replace('默认一句', '默认两句'))
  assert.equal(await readFile(join(workspace, 'IDENTITY.md'), 'utf8'), IDENTITY)
  // He hears about the released one, and can undo it.
  assert.deepEqual((await store.due()).map(({ id }) => id), [1])
  assert.equal((await store.revert(1)).state, 'reverted')
  assert.equal(await readFile(join(workspace, 'SOUL.md'), 'utf8'), SOUL)
  // Undone before she was told it took effect: she hears only that it is gone.
  assert.deepEqual((await store.due()).map(({ id, state }) => [id, state]), [[1, 'reverted']])
})

test('the notice wording and the diff cover every outcome', () => {
  assert.deepEqual(personaDiff('a\nb\n\nc\n', 'a\nc\nd\n'), { added: ['d'], removed: ['b'], addedCount: 1, removedCount: 1 })
  assert.equal(personaDiff('', Array.from({ length: 20 }, (_, i) => `行 ${i}`).join('\n')).added.length, 12)
  const change = { id: 4, file: 'SOUL.md', state: 'accepted', diff: { added: ['新的一行'], removed: [], addedCount: 1, removedCount: 0 } }
  assert.match(personaNoticeText(change), /第 4 次人设改动已经生效。[\s\S]*新的一行[\s\S]*「设置 → 记忆 → 文件」[\s\S]*撤回/)
  for (const [reason, said] of [['empty', /空/], ['too-long', /长/], ['secret', /密钥|密码/], ['something-else', /没有通过宿主的检查/]]) {
    assert.match(personaNoticeText({ ...change, state: 'rejected', report: { reason } }), said)
    assert.match(personaNoticeText({ ...change, state: 'rejected', report: { reason } }), /没有生效[\s\S]*不要说已经改了/)
  }
  assert.match(personaNoticeText({ ...change, state: 'reverted' }), /被他在网页上撤回了[\s\S]*新的一行[\s\S]*不要把这次改动再写回去/)
})
