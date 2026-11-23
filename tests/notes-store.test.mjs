import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NotesStore, notePath, parseNote, formatNote } from '../host/protocol/notes.mjs'
import { notesRoot } from '../host/protocol/home.mjs'
import { registerNoteTool } from '../host/plugins/notes/agent.mjs'

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'whale-notes-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const root = join(dir, 'vault')
  await mkdir(join(root, 'Projects'), { recursive: true })
  await writeFile(join(root, 'Projects/dsh-im.md'), '---\ntags:\n  - project\naliases: [im]\n---\n# dsh-im\n\n## 想法\n\n- 配对向导\n')
  return { dir, root, notes: new NotesStore({ root, historyDir: join(dir, 'history') }) }
}

test('notes store only accepts visible relative Markdown paths inside its root', async (t) => {
  const { dir, root, notes } = await fixture(t)
  for (const path of ['../outside.md', '/etc/passwd.md', 'C:/x.md', '.obsidian/app.md', 'Projects/.hidden.md', 'Projects/../../x.md', 'config.json', 'Projects/a', '']) {
    assert.throws(() => notePath(path), /Note path|Notes are Markdown/, path)
    await assert.rejects(notes.append({ path, text: 'x' }))
  }
  await writeFile(join(dir, 'secret.md'), 'outside\n')
  await symlink(dir, join(root, 'escape'))
  await symlink(join(dir, 'secret.md'), join(root, 'link.md'))
  await assert.rejects(notes.append({ path: 'escape/secret.md', text: 'x' }), /outside the notes store/)
  await assert.rejects(notes.append({ path: 'link.md', text: 'x' }), /not a regular file/)
  await assert.rejects(notes.read('escape/secret.md'), /outside the notes store/)
  assert.equal(await readFile(join(dir, 'secret.md'), 'utf8'), 'outside\n')
  await assert.rejects(notes.append({ path: 'Projects/dsh-im.md', text: 'api_key: sk-abcdefghijklmnopqrstuv' }), /credential/)
  await assert.rejects(notes.append({ path: 'Projects/missing.md', text: 'x' }), /Note not found/)
})

test('append keeps an existing vault note byte for byte and versions every write', async (t) => {
  const { dir, root, notes } = await fixture(t)
  const first = await notes.append({ path: 'Projects/dsh-im.md', text: '- 企业微信通道\n', source: 'session:s1' })
  assert.deepEqual({ version: first.version, op: first.op }, { version: 1, op: 'append' })
  assert.equal(await readFile(join(root, 'Projects/dsh-im.md'), 'utf8'),
    '---\ntags:\n  - project\naliases: [im]\n---\n# dsh-im\n\n## 想法\n\n- 配对向导\n- 企业微信通道\n')
  await notes.update({ path: 'Projects/dsh-im.md', text: '# dsh-im\n\n重写了' })
  const { versions } = await notes.history('Projects/dsh-im.md')
  assert.deepEqual(versions.map(({ version, op }) => [version, op]), [[1, 'append'], [2, 'update']])
  assert.equal(versions[0].source, 'session:s1')
  const restored = await notes.restore({ path: 'Projects/dsh-im.md', version: 1 })
  assert.equal(restored.version, 3)
  assert.match(await readFile(join(root, 'Projects/dsh-im.md'), 'utf8'), /- 企业微信通道\n$/)
  assert.deepEqual((await notes.read('Projects/dsh-im.md')).frontmatter, { tags: ['project'], aliases: ['im'] })
  assert.equal((await readFile(join(dir, 'history/journal.jsonl'), 'utf8')).trim().split('\n').length, 3)
})

test('created notes carry a validated header; move, link and list keep it consistent', async (t) => {
  const { root, notes } = await fixture(t)
  await assert.rejects(notes.create({ title: '没类型', domain: '写作', text: 'x' }), /Note type/)
  await assert.rejects(notes.create({ title: '没领域', type: 'idea', text: 'x' }), /domain/)
  const made = await notes.create({ title: '周报模板', type: 'doc', domain: '写作', text: '正文', status: 'inbox' })
  assert.equal(made.path, '写作/周报模板.md')
  const { frontmatter, body } = parseNote(await readFile(join(root, made.path), 'utf8'))
  assert.match(frontmatter.id, /^note-[0-9a-f]{12}$/)
  assert.deepEqual([frontmatter.type, frontmatter.domain, frontmatter.status], ['doc', '写作', 'inbox'])
  assert.equal(body, '# 周报模板\n\n正文\n')
  await assert.rejects(notes.create({ path: made.path, type: 'doc', domain: '写作', text: 'again' }), /already exists/)
  await assert.rejects(notes.link({ path: made.path, links: ['Projects/nope.md'] }), /Note not found/)
  await notes.link({ path: made.path, links: ['Projects/dsh-im.md', 'task:task-1'] })
  const moved = await notes.move({ path: made.path, to: 'Archive/周报模板.md', status: 'filed', domain: '归档' })
  assert.equal(moved.from, made.path)
  await assert.rejects(readFile(join(root, made.path), 'utf8'), /ENOENT/)
  const after = parseNote(await readFile(join(root, 'Archive/周报模板.md'), 'utf8')).frontmatter
  assert.deepEqual([after.id, after.status, after.domain, after.links], [frontmatter.id, 'filed', '归档', ['Projects/dsh-im.md', 'task:task-1']])
  await assert.rejects(notes.move({ path: 'Archive/周报模板.md', status: 'done' }), /status/)
  const { notes: listed } = await notes.list({ query: '周报' })
  assert.deepEqual(listed.map(({ path, type, status }) => [path, type, status]), [['Archive/周报模板.md', 'doc', 'filed']])
  assert.equal((await notes.list()).notes.length, 2)
  // A hand-edited header that breaks the structure is refused on the next write.
  await writeFile(join(root, 'Archive/周报模板.md'), formatNote({ body: 'x\n' }, { ...after, type: 'todo' }))
  await assert.rejects(notes.append({ path: 'Archive/周报模板.md', text: 'y' }), /Note type/)
})

test('notes root comes from config, environment, the in-product setting, then the content home', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'whale-notes-root-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const saved = process.env.WHALE_NOTES_DIR
  t.after(() => { if (saved === undefined) delete process.env.WHALE_NOTES_DIR; else process.env.WHALE_NOTES_DIR = saved })
  delete process.env.WHALE_NOTES_DIR
  assert.equal(notesRoot(dir), join(dir, 'notes'))
  await writeFile(join(dir, 'notes.json'), JSON.stringify({ root: join(dir, 'vault') }))
  assert.equal(notesRoot(dir), join(dir, 'vault'))
  process.env.WHALE_NOTES_DIR = join(dir, 'env')
  assert.equal(notesRoot(dir), join(dir, 'env'))
  assert.equal(notesRoot(dir, { notesDir: join(dir, 'config') }), join(dir, 'config'))
})

test('note tool reports rejections to the model instead of throwing and has no delete', async (t) => {
  const { notes } = await fixture(t)
  let tool
  registerNoteTool({ tools: { register(definition) { tool = definition; return () => {} } } }, notes)
  assert.equal(tool.name, 'note')
  for (const action of ['delete', 'remove']) await assert.rejects(async () => tool.execute({ action, path: 'Projects/dsh-im.md' }, {}), /must be one of/)
  const denied = await tool.execute({ action: 'append', path: '../x.md', text: 'x' }, {})
  assert.equal(denied.ok, false)
  assert.match(denied.error, /cannot leave the notes store/)
  const ok = await tool.execute({ action: 'append', path: 'Projects/dsh-im.md', text: '- 新点子' },
    { agent: { session: { header: { id: 'room' }, snapshotEvents: () => [{ type: 'user/message', data: { id: 'm1' } }] } } })
  assert.deepEqual([ok.ok, ok.version], [true, 1])
  assert.equal((await notes.history('Projects/dsh-im.md')).versions[0].source, 'session:room message:m1')
  assert.equal((await tool.execute({ action: 'list' }, {})).notes.length, 1)
})
