import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

let vite
let MarkdownText
let WhaleNavProvider
let parseWhaleUri
let MemoryView
let resolveMemoryPath
let memoryAddressToPath
let notesAddressToSelection
let filesAddressToSelection
let FilesView

before(async () => {
  vite = await createServer({ root: new URL('.', import.meta.url).pathname, logLevel: 'error', server: { middlewareMode: true, ws: false } })
  ;({ MarkdownText } = await vite.ssrLoadModule('/src/components/chat/MarkdownText.tsx'))
  ;({ WhaleNavProvider, parseWhaleUri } = await vite.ssrLoadModule('/src/lib/whale-nav.tsx'))
  ;({ MemoryView, resolveMemoryPath, memoryAddressToPath } = await vite.ssrLoadModule('/src/components/memory/MemoryView.tsx'))
  ;({ notesAddressToSelection } = await vite.ssrLoadModule('/src/components/library/NotesView.tsx'))
  ;({ FilesView, filesAddressToSelection } = await vite.ssrLoadModule('/src/components/library/FilesView.tsx'))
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
  assert.equal(parseWhaleUri('whale://memory/../x'), null)
  assert.equal(parseWhaleUri('whale://library/memory/MEMORY.md'), null, 'the old library address is gone')
})

test('whale://memory, whale://notes and whale://files open their own L1 views', () => {
  const at = (uri) => parseWhaleUri(uri)
  assert.equal(memoryAddressToPath(at('whale://memory')), 'MEMORY.md')
  assert.equal(memoryAddressToPath(at('whale://memory/notes/2026-12-03.md')), 'notes/2026-12-03.md')
  assert.equal(memoryAddressToPath(at('whale://goal/g_1')), null)
  assert.deepEqual(notesAddressToSelection(at('whale://notes/obsidian/daily/a.md')), { source: 'vault:obsidian', path: 'daily/a.md' })
  assert.deepEqual(notesAddressToSelection(at('whale://notes/obsidian')), { source: 'vault:obsidian', path: '' })
  assert.deepEqual(filesAddressToSelection(at('whale://files/attachments/sha-a')), { source: 'attachments', id: 'sha-a' })
  assert.equal(filesAddressToSelection(at('whale://files')), null, 'no file named: the grid')
  assert.equal(filesAddressToSelection(at('whale://memory')), undefined)
})

test('a memory file that is gone falls back to core memory (no null state)', () => {
  const memory = { notes: [{ name: '2026-12-03.md', path: 'x' }], topics: [{ slug: 'fe', name: 'fe.md', path: 'y' }] }
  assert.equal(resolveMemoryPath(null, memory), 'MEMORY.md')
  assert.equal(resolveMemoryPath('notes/2026-12-03.md', memory), 'notes/2026-12-03.md')
  assert.equal(resolveMemoryPath('topics/fe.md', memory), 'topics/fe.md')
  assert.equal(resolveMemoryPath('notes/gone.md', memory), 'MEMORY.md')
  assert.equal(resolveMemoryPath('MEMORY.md', null), 'MEMORY.md')
})

test('「记忆」 shows 3 unified folder tabs (知识/日志/人格); 「文件」 explains itself when empty', async () => {
  const html = renderToStaticMarkup(React.createElement(MemoryView, { connected: false, path: 'MEMORY.md', onSelectPath: () => {} }))
  const mem = await vite.ssrLoadModule('/src/components/memory/memory-text.ts')
  const words = mem.memoryMessages[mem.memoryLocale()]
  const esc = (t) => t.replace(/'/g, '&#x27;')
  assert.ok(html.includes(words.title))
  assert.ok(html.includes(words.tabKnowledge))
  assert.ok(html.includes(words.tabLogs))
  assert.ok(html.includes(words.tabPersona))
  assert.doesNotMatch(html, /vault/i)
  const lib = await vite.ssrLoadModule('/src/components/library/library-text.ts')
  const lw = lib.libraryMessages[lib.libraryLocale()]
  const st = await vite.ssrLoadModule('/src/lib/state-text.ts')
  const sw = st.stateMessages[st.stateLocale()]
  const filesOffline = renderToStaticMarkup(React.createElement(FilesView, { connected: false, sources: [], selection: null, onSelect: () => {}, onOpenExternal: () => {}, onOpenGoal: () => {}, onOpenMessage: () => {} }))
  assert.ok(filesOffline.includes(esc(sw.offlineTitle)))
  for (const f of [lw.filterAll, lw.filterImage, lw.filterText, lw.filterOther]) assert.ok(filesOffline.includes(f))
})

test('ViewStateGate enforces mutually exclusive offline > error > loading > empty > ready states', async () => {
  const { ViewStateGate } = await vite.ssrLoadModule('/src/components/ui/view-state.tsx')
  const st = await vite.ssrLoadModule('/src/lib/state-text.ts')
  const sw = st.stateMessages[st.stateLocale()]

  const offlineHtml = renderToStaticMarkup(
    React.createElement(ViewStateGate, { connected: false, loading: true, empty: true, emptyTitle: 'Empty' }, 'CONTENT'),
  )
  assert.match(offlineHtml, new RegExp(sw.offlineTitle))
  assert.doesNotMatch(offlineHtml, /CONTENT|Empty/)

  const errorHtml = renderToStaticMarkup(
    React.createElement(ViewStateGate, { connected: true, loading: false, error: 'Boom', empty: true, emptyTitle: 'Empty' }, 'CONTENT'),
  )
  assert.match(errorHtml, /Boom/)

  const loadingHtml = renderToStaticMarkup(
    React.createElement(ViewStateGate, { connected: true, loading: true, empty: true, loadingLabel: 'WAIT', emptyTitle: 'Empty' }, 'CONTENT'),
  )
  assert.match(loadingHtml, /WAIT/)

  const emptyHtml = renderToStaticMarkup(
    React.createElement(ViewStateGate, { connected: true, loading: false, empty: true, emptyTitle: 'Nothing here' }, 'CONTENT'),
  )
  assert.match(emptyHtml, /Nothing here/)

  const readyHtml = renderToStaticMarkup(
    React.createElement(ViewStateGate, { connected: false, loading: false, empty: false, emptyTitle: 'Empty' }, 'CACHED_CONTENT'),
  )
  assert.match(readyHtml, /CACHED_CONTENT/)
})

test('MarkdownText renders GFM tables, nested bullets, ordered/task lists, hr, blockquote, italic, strike and file:// links', () => {
  const sample = [
    '# Title',
    '#### Subhead',
    '',
    '| Col A | Col B | Col C |',
    '| :--- | :---: | ---: |',
    '| `a\\|b` | *mid* | ~~old~~ |',
    '',
    '- top bullet',
    '  - nested bullet',
    '    * deep bullet',
    '',
    '1. first ordered',
    '   1. nested ordered',
    '',
    '- [ ] open task',
    '- [x] done task',
    '',
    '---',
    '> line one',
    '> line two',
    '',
    '文件：[desk-cleanup-plan.md](file:///Users/vlln/Library/Application%20Support/whale-girl/desk-cleanup-plan.md)',
  ].join('\n')
  const html = renderToStaticMarkup(React.createElement(MarkdownText, { text: sample }))
  assert.match(html, /<h1[^>]*>Title<\/h1>/)
  assert.match(html, /<h4[^>]*>Subhead<\/h4>/)
  assert.match(html, /<table[^>]*>[\s\S]*<th[^>]*text-center[^>]*>Col B<\/th>[\s\S]*<th[^>]*text-right[^>]*>Col C<\/th>/)
  assert.match(html, /<code[^>]*>a\|b<\/code>/)
  assert.match(html, /<em[^>]*>mid<\/em>/)
  assert.match(html, /<del[^>]*>old<\/del>/)
  assert.match(html, /<ul[^>]*>[\s\S]*top bullet[\s\S]*<ul[^>]*>[\s\S]*nested bullet[\s\S]*<ul[^>]*>[\s\S]*deep bullet/)
  assert.match(html, /<ol[^>]*>[\s\S]*first ordered[\s\S]*<ol[^>]*>[\s\S]*nested ordered/)
  assert.match(html, /open task/)
  assert.match(html, /done task/)
  assert.match(html, /<hr /)
  assert.match(html, /<blockquote[^>]*>[\s\S]*line one[\s\S]*line two[\s\S]*<\/blockquote>/)
  assert.match(
    html,
    /<a href="file:\/\/\/Users\/vlln\/Library\/Application%20Support\/whale-girl\/desk-cleanup-plan\.md" title="\/Users\/vlln\/Library\/Application Support\/whale-girl\/desk-cleanup-plan\.md"[^>]*>desk-cleanup-plan\.md<\/a>/,
  )
})

test('MentionKindIcon keeps shrink-0 and buildMentionCandidates caps finished workers', async () => {
  const { MentionKindIcon } = await vite.ssrLoadModule('/src/components/chat/PromptComposer.tsx')
  const { buildMentionCandidates } = await vite.ssrLoadModule('/src/components/chat/mention-candidates.ts')
  for (const kind of ['goal', 'worker', 'file', 'skill', 'command']) {
    const html = renderToStaticMarkup(React.createElement(MentionKindIcon, { kind }))
    assert.match(html, /shrink-0/, `${kind} icon must include shrink-0 to avoid flexbox squishing`)
  }
  const candidates = buildMentionCandidates(
    {
      goals: [],
      memory: null,
      artifacts: [],
      skills: [{ id: 'im', name: 'im', description: 'Send via chat channel', path: '/tmp/im/SKILL.md' }],
      sources: [],
      workers: [
        { id: 'wrk_run1', status: 'running', currentTask: 'active 1' },
        { id: 'wrk_done1', status: 'completed', currentTask: 'old 1' },
        { id: 'wrk_busy2', status: 'busy', currentTask: 'active 2' },
        { id: 'wrk_done2', status: 'completed', currentTask: 'old 2' },
        { id: 'wrk_done3', status: 'failed', currentTask: 'old 3' },
        { id: 'wrk_done4', status: 'cancelled', currentTask: 'old 4' },
      ],
    },
    '核心记忆',
  )
  const workerIds = candidates.filter((c) => c.kind === 'worker').map((c) => c.id)
  assert.deepEqual(workerIds, ['wrk_run1', 'wrk_busy2', 'wrk_done1', 'wrk_done2'])
})

test('Dumb Renderer invariant: outboundToChatMessage and MessageStream preserve message text losslessly', async () => {
  const { outboundToChatMessage } = await vite.ssrLoadModule('/src/lib/timeline.ts')
  const { MessageStream } = await vite.ssrLoadModule('/src/components/chat/MessageStream.tsx')

  // 1. User/assistant text starting with `[图片]` is never stripped even when native media blocks exist.
  const msg = outboundToChatMessage({
    id: 'out_1',
    seq: 1,
    at: '2026-12-14T00:00:00Z',
    text: '[图片] 这是正文里的正常说明\n第二行',
    envelope: { blocks: [{ type: 'image', url: '/media/1.png' }] },
  })
  assert.equal(msg.text, '[图片] 这是正文里的正常说明\n第二行')

  // 2. User text starting with `> ...` renders as an inline Markdown blockquote inside the bubble (never sliced into a fake replyTo); structured `replyTo` renders the whale:// ref card.
  const html = renderToStaticMarkup(
    React.createElement(MessageStream, {
      messages: [
        {
          id: 'u_quote_plain',
          role: 'user',
          text: '> 这是普通手写引用\n\n这是我的正文',
          at: '2026-12-14T00:00:01Z',
        },
        {
          id: 'u_quote_matter',
          role: 'user',
          text: '帮我拆一下',
          replyTo: { envelopeId: 'whale://matter/mat_1', excerpt: '写周报' },
          at: '2026-12-14T00:00:02Z',
        },
      ],
      busy: false,
      personaName: '蓝莓鲸',
    }),
  )
  assert.match(html, /<blockquote[^>]*>这是普通手写引用<\/blockquote>/)
  assert.match(html, /这是我的正文/)
  assert.match(html, /帮我拆一下/)
  assert.match(html, /写周报/)
})
