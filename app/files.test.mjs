import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

let vite, FileCard, PersonaChanges, SettingsPanel, text, gateway
before(async () => {
  vite = await createServer({ server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' })
  ;({ FileCard, PersonaChanges } = await vite.ssrLoadModule('/src/components/settings/MemoryFiles.tsx'))
  ;({ SettingsPanel } = await vite.ssrLoadModule('/src/components/settings/SettingsPanel.tsx'))
  text = await vite.ssrLoadModule('/src/components/settings/memory-files-text.ts')
  gateway = await vite.ssrLoadModule('/src/lib/gateway.ts')
})
after(async () => { await vite?.close() })

// The shape `GET /whale/work/files` returns (plugins/memory/index.mjs:files.list).
const memory = { id: 'MEMORY.md', kind: 'memory', content: '- 发布定在周五\n- 他好像爱喝茶 [low]\n', revision: 'aaaaaaaaaaaaaaaaaaaaaaaa' }
const soul = { id: 'SOUL.md', kind: 'persona', content: '# 我说话的样子\n\n一次回话默认一句。\n', revision: 'bbbbbbbbbbbbbbbbbbbbbbbb' }
const card = (file, props = {}) => renderToStaticMarkup(createElement(FileCard, { file, onSave: async () => file, onReload: () => {}, locale: 'zh', ...props }))

test('each file shows what it is for at its top, in Chinese and English, before it is opened', () => {
  const zh = card(memory)
  assert.match(zh, /data-file="MEMORY\.md"[\s\S]*aria-expanded="false"[\s\S]*aria-label="打开 MEMORY\.md"[\s\S]*MEMORY\.md[\s\S]*2 行[\s\S]*她记住的事：[^<]*写回账本，并记为确定。/)
  assert.doesNotMatch(zh, /<pre|<textarea|发布定在周五/)
  const en = card(soul, { locale: 'en' })
  assert.match(en, /aria-label="Open SOUL\.md"[\s\S]*2 lines[\s\S]*How she talks:[^<]*She reads your edit from her next reply\./)
  for (const locale of ['zh', 'en']) {
    for (const id of ['MEMORY.md', 'USER.md', 'IDENTITY.md', 'SOUL.md']) assert.ok(text.filesMessages[locale].purpose[id], `${locale} ${id}`)
  }
})

test('an opened file is read as written, and editing shows the whole file in one text box', () => {
  const read = card(memory, { defaultOpen: true })
  assert.match(read, /aria-expanded="true"[\s\S]*<pre[^>]*>- 发布定在周五\n- 他好像爱喝茶 \[low\]<\/pre>[\s\S]*编辑/)
  assert.doesNotMatch(read, /<textarea/)
  assert.match(card({ ...memory, content: '' }, { defaultOpen: true }), /0 行[\s\S]*<pre[^>]*>（空）<\/pre>/)

  const edit = card(memory, { defaultEditing: true })
  assert.match(edit, /一行一件事。[^<]*就算你确认了。[^<]*<\/p><textarea aria-label="编辑 MEMORY\.md"[^>]*>- 发布定在周五\n- 他好像爱喝茶 \[low\]\n<\/textarea>/)
  // Nothing to save until he changes something.
  assert.match(edit, /<button type="submit"[^>]*disabled=""[^>]*>保存<\/button>[\s\S]*取消/)
  const persona = card(soul, { defaultEditing: true, locale: 'en' })
  assert.match(persona, /<textarea aria-label="Edit SOUL\.md"[\s\S]*Save[\s\S]*Cancel/)
  assert.doesNotMatch(persona, /One thing per line/)
})

test('every label has a Chinese and an English wording', () => {
  const { zh, en } = text.filesMessages
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  assert.deepEqual(Object.keys(zh.purpose).sort(), Object.keys(en.purpose).sort())
  assert.equal(text.filesLocale('en-GB'), 'en')
  assert.equal(text.filesLocale('zh-CN'), 'zh')
})

test('a save is reported in his words: what went back to the ledger, and why the host refused', () => {
  const { zh, en } = text.filesMessages
  assert.equal(zh.savedMemory({ created: 1, corrected: 2, revoked: 0 }), '已写回账本：新增 1 条，改动 2 条，删除 0 条。')
  assert.equal(en.savedMemory({ created: 1, corrected: 2, revoked: 0 }), 'Written back to the ledger: 1 added, 2 changed, 0 removed.')
  assert.equal(zh.savedMemory({ created: 0, corrected: 0, revoked: 0 }), '没有改动。')
  // Statuses and messages as `/whale/work/files` answers them.
  const secret = { status: 400, message: 'Likely secret, verification code or identity number cannot be remembered: 门禁密码：482913' }
  assert.match(text.describeSaveError(secret, 'zh'), /整份都没有保存：门禁密码：482913$/)
  assert.match(text.describeSaveError(secret, 'en'), /Nothing was saved: 门禁密码：482913$/)
  assert.equal(text.describeSaveError({ status: 409, message: 'Memory changed; reload first' }, 'zh'), zh.conflict)
  assert.equal(text.describeSaveError({ status: 409, message: 'File changed; reload first' }, 'en'), en.conflict)
  assert.equal(text.describeSaveError({ status: 413, message: 'Persona file is too long' }, 'zh'), zh.tooLong)
  assert.equal(text.describeSaveError({ status: 400, message: 'Persona file cannot be empty' }, 'en'), en.emptyPersona)
  assert.equal(text.describeSaveError({ status: 400, message: 'Too many memory lines' }, 'zh'), '没有保存：Too many memory lines')
})

test('files are read and saved only through the authenticated gateway path, and a refusal keeps its status', async () => {
  const calls = []
  globalThis.window = {
    location: { search: '', origin: 'http://127.0.0.1:5173' }, localStorage: { getItem: () => null },
    sessionStorage: { getItem: () => 'owner-key', setItem() {}, removeItem() {} },
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ path: new URL(url).pathname, method: init.method ?? 'GET', auth: init.headers.authorization, body: init.body && JSON.parse(init.body) })
    return calls.length === 3 ? Response.json({ ok: false, error: 'Memory changed; reload first' }, { status: 409 })
      : Response.json(init.method === 'POST' ? { ok: true, file: { ...memory, changes: { created: 0, corrected: 1, revoked: 0 } } } : { ok: true, files: [memory, soul] })
  }
  try {
    assert.deepEqual((await gateway.fetchFiles()).files.map(({ id }) => id), ['MEMORY.md', 'SOUL.md'])
    const edit = { id: 'MEMORY.md', content: '- 发布改到下周一\n', revision: memory.revision }
    assert.deepEqual((await gateway.saveFile(edit)).changes, { created: 0, corrected: 1, revoked: 0 })
    await assert.rejects(gateway.saveFile(edit), (error) => error.status === 409 && error.message === 'Memory changed; reload first')
    assert.deepEqual(calls, [
      { path: '/gateway/work/files', method: 'GET', auth: 'Bearer owner-key', body: undefined },
      { path: '/gateway/work/files', method: 'POST', auth: 'Bearer owner-key', body: edit },
      { path: '/gateway/work/files', method: 'POST', auth: 'Bearer owner-key', body: edit },
    ])
  } finally {
    globalThis.fetch = realFetch
    delete globalThis.window
  }
})

test('the memory page offers the files next to the facts list', (t) => {
  const browser = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  t.after(() => browser ? Object.defineProperty(globalThis, 'navigator', browser) : delete globalThis.navigator)
  const page = (language) => {
    Object.defineProperty(globalThis, 'navigator', { value: { language }, configurable: true })
    return renderToStaticMarkup(createElement(SettingsPanel, {
      page: 'internal', navigate() {}, state: null, tasks: [], hostSettings: null, hostStatus: null,
      usageStatus: null, memoryRefresh: 0, locate() {}, onSetWorkKey() {},
    }))
  }
  assert.match(page('zh-CN'), /aria-pressed="true"[^>]*>事实<\/button><button[^>]*aria-pressed="false"[^>]*>文件<\/button><button[^>]*>夜间整理<\/button>/)
  assert.match(page('en-US'), />Files<\/button>/)
})

// The shape `GET /whale/work/files` returns in `changes` (protocol/persona-changes.mjs:list), newest first.
const diff = { added: ['一次回话默认两句。'], removed: ['一次回话默认一句。'], addedCount: 1, removedCount: 1 }
const herChanges = [
  { id: 6, file: 'SOUL.md', state: 'accepted', undoable: true, origin: 'tool', createdAt: '2026-11-22T07:05:00.000Z', settledAt: '2026-11-22T07:05:00.000Z', diff },
  { id: 5, file: 'SOUL.md', state: 'rejected', origin: 'direct', createdAt: '2026-11-22T07:04:00.000Z', settledAt: '2026-11-22T07:04:00.000Z', diff, report: { reason: 'secret' } },
  { id: 4, file: 'SOUL.md', state: 'reverted', origin: 'tool', createdAt: '2026-11-22T07:00:00.000Z', settledAt: '2026-11-22T07:00:00.000Z', diff },
  { id: 3, file: 'SOUL.md', state: 'accepted', origin: 'tool', createdAt: '2026-11-22T06:50:00.000Z', settledAt: '2026-11-22T06:55:00.000Z',
    diff: { added: Array.from({ length: 12 }, (_, n) => `新的一行 ${n}`), removed: [], addedCount: 15, removedCount: 0 } },
  { id: 2, file: 'SOUL.md', state: 'superseded', origin: 'tool', createdAt: '2026-11-22T06:40:00.000Z', settledAt: '2026-11-22T06:41:00.000Z', diff, report: { reason: 'owner-edit' } },
  // A record an earlier release left waiting for its replay; the host settles it when it starts.
  { id: 1, file: 'SOUL.md', state: 'pending', origin: 'tool', createdAt: '2026-11-22T06:30:00.000Z', diff },
]
const hers = (props = {}) => renderToStaticMarkup(createElement(PersonaChanges, { changes: herChanges, locale: 'zh', limit: 6, onUndo: async () => {}, ...props }))

test('her own changes to a persona file are listed under it as in effect, not applied or undone, in Chinese and English', () => {
  const zh = hers()
  assert.match(zh, /她自己的改动<\/h4>[^<]*<p[^>]*>她改自己的人设马上生效，宿主只检查不为空、不超长、没有密钥；改完她会告诉你。不想要就点「撤回」，文件回到她改之前。/)
  assert.match(zh, /data-change="6" data-state="accepted"[\s\S]*已生效<\/span>[\s\S]*第 6 次 · [\s\S]*已写进文件。<\/p>/)
  assert.match(zh, /data-change="5" data-state="rejected"[\s\S]*没生效<\/span>[\s\S]*里面有像密钥或密码的内容，文件已放回原样。（不是用写文件工具改的）/)
  assert.match(zh, /data-change="4" data-state="reverted"[\s\S]*已撤回<\/span>[\s\S]*你撤回了这次改动，文件回到她改之前。/)
  assert.match(zh, /data-change="3" data-state="accepted"[\s\S]*已生效<\/span>[\s\S]*已写进文件；之后文件又变过，要改回去请直接编辑。[\s\S]*新的一行 11[\s\S]*还有 3 行/)
  assert.match(zh, /data-change="2" data-state="superseded"[\s\S]*已作废<\/span>[\s\S]*你在这之后自己改了这份文件，这次改动作废。/)
  assert.match(zh, /data-change="1" data-state="pending"[\s\S]*等待中<\/span>[\s\S]*旧版本留下的改动，宿主下次启动时处理。/)
  assert.doesNotMatch(zh, /回放|验证/, 'nothing she changes waits for a replay any more')
  // What she changed: open on the change the file stands on, folded on the rest.
  assert.match(zh, /data-change="6"[\s\S]*?<details[^>]* open=""[^>]*><summary[^>]*>看改了什么<\/summary>[\s\S]*?加了 <\/span>一次回话默认两句。[\s\S]*?去掉了 <\/span><del>一次回话默认一句。<\/del>/)
  assert.doesNotMatch(zh.slice(zh.indexOf('data-change="5"')), /<details[^>]* open=/)

  const en = hers({ locale: 'en' })
  assert.match(en, /Her own changes<\/h4>[\s\S]*takes effect at once[\s\S]*Click Undo to put the file back as it was before her change\./)
  assert.match(en, /In effect<\/span>[\s\S]*Change 6 · [\s\S]*Written to the file\.<\/p>/)
  assert.match(en, /Not applied<\/span>[\s\S]*It contained what looks like a key or password, so the file was put back\. \(not made with the file tools\)/)
  assert.match(en, /Undone<\/span>[\s\S]*You undid this change; the file is back as it was before it\./)
  assert.match(en, /The file has changed again since, so edit it directly to change it back\.[\s\S]*3 more lines/)
  assert.match(en, /Dropped<\/span>[\s\S]*You edited this file yourself afterwards, so this change was dropped\./)
  assert.match(en, /Waiting<\/span>[\s\S]*Left over from an earlier version/)
  assert.doesNotMatch(en, /replay/i)
  assert.doesNotMatch(en, /[\u4e00-\u9fff]{2,}(?![^<]*<\/(li|del)>)/, 'no Chinese label left in the English list')
})

test('one click undoes the change the file stands on, and only that one', () => {
  const zh = hers()
  assert.equal((zh.match(/data-undo=/g) ?? []).length, 1)
  assert.match(zh, /data-change="6"[\s\S]*?<button[^>]*data-undo="6"[^>]*>撤回<\/button>/)
  assert.match(hers({ locale: 'en' }), /<button[^>]*data-undo="6"[^>]*>Undo<\/button>/)
  // The page without an undo handler (an older caller) only lists the changes.
  assert.doesNotMatch(hers({ onUndo: undefined }), /data-undo/)
  for (const locale of ['zh', 'en']) {
    const words = text.filesMessages[locale]
    for (const key of ['undo', 'undoing', 'undoFailed']) assert.ok(words[key], `${locale} ${key}`)
    for (const reason of ['empty', 'too-long', 'secret']) {
      assert.equal(text.describeChange({ ...herChanges[1], report: { reason } }, locale), words.stateNote.rejected[reason])
    }
    // A reason from another release still reads as a sentence.
    assert.equal(text.describeChange({ ...herChanges[1], report: { summary: '基线退步：thanks-silent' } }, locale), words.stateNote.rejectedOther)
  }
})

test('only the newest changes are shown, a file with none shows no section, and nothing in a row is wider than the card', () => {
  assert.equal((hers({ limit: undefined }).match(/data-change=/g) ?? []).length, 4)
  assert.equal(hers({ changes: [] }), '')
  assert.doesNotMatch(card(memory), /data-persona-changes/)
  const soulCard = card(soul, { changes: herChanges, onUndo: async () => {} })
  assert.match(soulCard, /data-file="SOUL\.md"[\s\S]*她怎么说话：[\s\S]*data-persona-changes[\s\S]*已生效[\s\S]*data-undo="6"/)
  // Long lines wrap inside the box; the row wraps its two labels instead of pushing the card wider at 390px.
  assert.match(hers(), /<li[^>]*class="min-w-0"/)
  assert.match(hers(), /<p class="flex flex-wrap items-baseline/)
  assert.match(hers(), /<p class="mt-1\.5 flex flex-wrap items-center gap-2"><button[^>]*data-undo/)
  assert.match(hers(), /<ul class="[^"]*whitespace-pre-wrap break-words/)
  for (const locale of ['zh', 'en']) {
    const words = text.filesMessages[locale]
    for (const state of ['pending', 'blocked', 'accepted', 'rejected', 'superseded', 'reverted']) assert.ok(words.state[state], `${locale} ${state}`)
    for (const reason of ['owner-edit', 'newer-change', 'file-replaced']) assert.ok(words.stateNote.superseded[reason], `${locale} ${reason}`)
    assert.equal(text.describeChange({ ...herChanges[4], report: { reason: 'something-new' } }, locale), words.stateNote.superseded['file-replaced'])
    assert.match(text.changeTime('2026-11-22T07:05:00.000Z', locale), /\d{1,2}[\/月]\d{1,2}.*\d{2}:\d{2}/)
    assert.equal(text.changeTime(undefined, locale), '')
  }
})

test('the files answer carries her changes to the page, and an older host without them still loads', async () => {
  globalThis.window = {
    location: { search: '', origin: 'http://127.0.0.1:5173' }, localStorage: { getItem: () => null },
    sessionStorage: { getItem: () => 'owner-key', setItem() {}, removeItem() {} },
  }
  const realFetch = globalThis.fetch
  let body = { ok: true, files: [soul], changes: herChanges.slice(0, 2) }
  globalThis.fetch = async () => Response.json(body)
  try {
    const now = await gateway.fetchFiles()
    assert.deepEqual([now.files.map(({ id }) => id), now.changes.map(({ id, state }) => [id, state])], [['SOUL.md'], [[6, 'accepted'], [5, 'rejected']]])
    body = { ok: true, files: [soul] }
    assert.deepEqual((await gateway.fetchFiles()).changes, [])
    // Undo goes through the same authenticated path and answers with the file as it stands again.
    const calls = []
    globalThis.fetch = async (url, init) => {
      calls.push([String(url), init?.method, init?.body, new Headers(init?.headers).get('authorization')])
      return Response.json({ ok: true, change: { ...herChanges[0], state: 'reverted', undoable: undefined }, file: soul })
    }
    const undone = await gateway.undoPersonaChange(6)
    assert.deepEqual([undone.change.state, undone.file.id], ['reverted', 'SOUL.md'])
    assert.match(calls[0][0], /\/gateway\/work\/files$/)
    assert.deepEqual(calls[0].slice(1), ['POST', '{"undo":6}', 'Bearer owner-key'])
  } finally {
    globalThis.fetch = realFetch
    delete globalThis.window
  }
})
