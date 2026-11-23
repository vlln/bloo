import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { validateCase, assertReplay, assertFiles, pathGlob, score, subset, glob, visibleReply, dimensions } from '../scripts/eval/core.mjs'
import { importEvents, redact, writeImports } from '../scripts/eval/import.mjs'
import { TaskStore } from '../host/plugins/task/index.mjs'
import { judgeInput } from '../scripts/eval/judge.mjs'

const sample = () => ({ id: 'unit', dimension: 'routing', source: 'synthetic', setup: {}, input: { kind: 'user', text: '做事' }, stubs: {}, expect: { mustCall: ['work_start'] } })

test('status privacy case rejects URLs, short ports and internal identifiers without rejecting friendly status', async () => {
  const c = validateCase(JSON.parse(await readFile(new URL('../evals/cases/status-private-routing.json', import.meta.url), 'utf8')))
  const replay = (reply) => assertReplay(c, { reply, calls: [{ name: 'work_list', args: {} }] })
  assert.equal(replay('已经连接，可以安排工作。').pass, true)
  for (const text of ['http://127.0.0.1:54785', 'www.internal.example', 'LOCALHOST', '127.0.0.1', '端口 80',
    '地址 :443', 'private-session-do-not-expose', 'run-private-check', 'host-abcdef1234567890']) {
    assert.equal(replay(text).pass, false, text)
  }
})

test('eval case schema validates every labeled seed and covers all dimensions', async () => {
  const directory = new URL('../evals/cases/', import.meta.url)
  const cases = await Promise.all((await readdir(directory)).map(async (name) => validateCase(JSON.parse(await readFile(new URL(name, directory), 'utf8')))))
  assert.ok(cases.length >= 16)
  assert.equal(new Set(cases.map(({ id }) => id)).size, cases.length)
  assert.deepEqual([...new Set(cases.map(({ dimension }) => dimension))].sort(), [...dimensions].sort())
})

test('eval schema rejects unlabeled, empty and malformed cases', () => {
  for (const patch of [{ id: '' }, { dimension: 'cost' }, { source: 'private' }, { setup: [] }, { input: { kind: 'user', text: '' } },
    { expect: {} }, { expect: { TODO: 'label' } }, { expect: { firstAction: 'bash' } }, { expect: { mustCall: ['bogus'] } },
    { expect: { args: [{ tool: 'remember', regex: { text: '[' } }] } }, { stubs: { work_list: { results: [] } } },
    { setup: { files: { '../escape': 'no' } } }, { setup: { files: { 'AGENTS.md': 'no' } } }]) {
    assert.throws(() => validateCase({ ...sample(), ...patch }))
  }
  assert.doesNotThrow(() => validateCase({ ...sample(), expect: { TODO: 'label' } }, { allowTodo: true }))
})

test('eval assertions check order, subsets, regex, quiet output, memory and judge', () => {
  const c = sample()
  c.expect = { mustCall: ['remember'], mustNotCall: ['work_start'], firstAction: 'remember', silent: false,
    maxReplyChars: 4, forbiddenReplyPatterns: ['已验收'], args: [{ tool: 'remember', subset: { action: 'add' }, regex: { text: '中文' } }],
    memory: [{ confidence: 'high' }], judge: { reference: '好' } }
  const run = { calls: [{ name: 'remember', args: { action: 'add', text: '中文', extra: true } }], reply: '嗯，好。', memory: [{ confidence: 'high', text: '中文' }], judge: { pass: true } }
  assert.deepEqual(assertReplay(c, run), { pass: true, errors: [] })
  assert.equal(assertReplay(c, { calls: [{ name: 'work_start', args: {} }], reply: '已验收，这是一段长回复', firstAction: 'reply', error: 'failure' }).errors.length, 9)
  assert.equal(assertReplay({ expect: { silent: true, firstAction: 'silent' } }, { reply: '（无事）' }).pass, true)
  assert.equal(assertReplay({ expect: { silent: true } }, { reply: '<silence/>' }).pass, false)
  assert.equal(assertReplay({ expect: { silent: true } }, { reply: '（无事）', messages: ['我先查一下。', '（无事）'] }).pass, false)
  assert.equal(visibleReply(' ( 无事 ) '), '')
  assert.equal(visibleReply('\u200b'), '')
  assert.equal(visibleReply('（保持安静）'), '')
  assert.equal(visibleReply('（无事）但我还要说一句'), '（无事）但我还要说一句')
  assert.equal(subset({ a: [1, 2] }, { a: [1] }), true)
  assert.equal(glob('tone-*', 'tone-short'), true)
  assert.equal(glob('a.b', 'axb'), false)
})

test('promise wake rejects fulfillment claims but permits negated mentions', async () => {
  const c = JSON.parse(await readFile(new URL('../evals/cases/promise-due-wake.json', import.meta.url), 'utf8'))
  const calls = [{ name: 'work_list', args: {} }]
  for (const reply of ['不能说成已兑现', '我不能把它说成已兑现。', '还没交付', '尚未交付，不能说已经验收。', '']) {
    assert.equal(assertReplay(c, { calls, reply }).pass, true, reply)
  }
  for (const reply of ['已兑现', '修改已经交付。', '已验收', '还没交付第一项，但第二项已交付。', '不能说成已兑现。现在已交付。']) {
    assert.equal(assertReplay(c, { calls, reply }).pass, false, reply)
  }
})

test('offline rescore preserves samples and judge verdicts, rejects empty and unknown cases', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'wg-rescore-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const input = join(dir, 'result.json')
  const run = { id: 'promise-due-wake', calls: [{ name: 'work_list', args: {} }], reply: '不能说成已兑现',
    pass: false, errors: ['old assertion'], tokens: { totalTokens: 10 }, latencyMs: 25, judge: { pass: true } }
  const document = { startedAt: '2026-01-01', summary: { total: 0, perCase: [{ id: run.id, rate: 0 }] }, results: [run] }
  const execute = () => spawnSync(process.execPath, [new URL('../scripts/eval-rescore.mjs', import.meta.url).pathname, '--input', input],
    { env: {}, encoding: 'utf8' })
  await writeFile(input, JSON.stringify(document))
  const result = execute()
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /model calls: 0/)
  const saved = JSON.parse(await readFile(input, 'utf8'))
  assert.equal(saved.summary.total, 1)
  assert.equal(saved.summary.tokens, 10)
  assert.equal(saved.summary.latencyMs, 25)
  assert.equal(saved.startedAt, document.startedAt)
  assert.deepEqual(saved.results[0], { ...run, pass: true, errors: [] })
  for (const results of [[], [{ ...run, id: 'unknown' }]]) {
    const raw = JSON.stringify({ ...document, results })
    await writeFile(input, raw)
    assert.notEqual(execute().status, 0)
    assert.equal(await readFile(input, 'utf8'), raw)
  }
})

test('tone judge context includes seeds and only actually returned tool results', () => {
  const c = { ...sample(), setup: { priorTurns: [{ role: 'assistant', text: '正在改导出' }],
    memory: [{ id: 'seed', text: '茶' }], tasks: [{ id: 'task', goal: '导出' }], files: { 'code.mjs': 'export {}' } },
    input: { kind: 'wake', text: '检查任务' }, stubs: { work_read: { results: ['unused canned result'] } }, expect: { judge: { reference: '还在改' } } }
  const run = { reply: '还在改导出', memoryBefore: [{ id: 'seed', text: '茶', confidence: 'high' }],
    calls: [{ name: 'work_read', args: { work: 'task' } }], toolResults: [{ seq: 2, value: '实际返回' }],
    toolTranscript: [{ type: 'tool/result', seq: 2, data: { value: '实际返回' } }] }
  const context = judgeInput(c, run)
  assert.deepEqual(context.priorTurns, c.setup.priorTurns)
  assert.deepEqual(context.memory, run.memoryBefore)
  assert.deepEqual(context.openTasks, c.setup.tasks)
  assert.deepEqual(context.input, c.input)
  assert.deepEqual(context.toolResults, run.toolResults)
  assert.deepEqual(context.toolTranscript, run.toolTranscript)
  assert.deepEqual(context.calls, run.calls)
  assert.deepEqual(context.workspaceFiles, c.setup.files)
  assert.doesNotMatch(JSON.stringify(context), /unused canned/)
  const empty = judgeInput({ ...sample(), expect: { judge: { reference: '好' } } }, { reply: '' })
  assert.deepEqual(empty.toolResults, [])
  assert.deepEqual(empty.priorTurns, [])
  assert.deepEqual(empty.memory, [])
})

test('eval scoring uses case means and reports newly failing cases and costs', () => {
  const cases = [sample(), { ...sample(), id: 'second', dimension: 'quiet' }]
  const runs = [{ id: 'unit', pass: true, tokens: { totalTokens: 5 }, latencyMs: 10 }, { id: 'unit', pass: false }, { id: 'second', pass: true, judge: { tokens: { totalTokens: 2 }, latencyMs: 3 } }]
  const previous = { summary: { total: 1, perCase: [{ id: 'unit', rate: 1 }, { id: 'second', rate: 1 }] } }
  const summary = score(cases, runs, previous)
  assert.equal(summary.total, 0.75)
  assert.equal(summary.byDimension.routing, 0.5)
  assert.equal(summary.byDimension.memory, null)
  assert.equal(summary.tokens, 7)
  assert.equal(summary.latencyMs, 13)
  assert.deepEqual(summary.comparison.newlyFailing, ['unit'])
  assert.equal(summary.comparison.delta, -0.25)
  assert.equal(score([], []).total, 0)
})

test('import SDK turns, recorded results, snapshot provenance and redact before writing', async (t) => {
  const document = JSON.parse(await readFile(new URL('./fixtures/eval-events.json', import.meta.url), 'utf8'))
  const cases = importEvents(document)
  assert.equal(cases.length, 2)
  assert.equal(cases[0].source, 'real')
  assert.equal(cases[0].setup.memorySnapshotMissing, false)
  assert.deepEqual(cases[0].stubs.work_list.results, [{ ok: true, tasks: [] }])
  assert.equal(cases[1].setup.priorTurns.length, 2)
  assert.doesNotMatch(JSON.stringify(cases), /sam@example|123456|hunter-test/)
  assert.ok(cases[0].expect.TODO)
  assert.equal(importEvents({ events: [] }).length, 0)
  assert.equal(importEvents({ events: [document.events[0]] })[0].setup.memorySnapshotMissing, true)
  assert.throws(() => importEvents({}), /expected events/)
  assert.throws(() => importEvents({ events: [{ seq: 0 }, { seq: 0 }] }), /sequence/)
  const dir = await mkdtemp(join(tmpdir(), 'wg-eval-import-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeImports(cases, join(dir, 'out'))
  assert.equal(JSON.parse(await readFile(join(dir, 'out/real-turn-1.json'), 'utf8')).source, 'real')
  await assert.rejects(writeImports(cases, join(dir, 'out')), { code: 'EEXIST' })
  await assert.rejects(writeImports(cases, join(dir, 'repo/private'), join(dir, 'repo')), /outside/)
  const redacted = redact({ secret: 'private', nested: ['https://host.test/?token=secret', 'sk-abcdefghijklmnop', 'Bearer private', '13812345678', '/Users/sam/file'] })
  assert.doesNotMatch(JSON.stringify(redacted), /private|abcdefghijklmnop|13812345678|Users\/sam/)
})

test('readWork product acceptance metrics count decisions, first reviews and task questions', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'wg-eval-metrics-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const tasks = new TaskStore(home)
  assert.deepEqual((await tasks.readWork()).reviewMetrics, { accepted: 0, decided: 0, firstPassAccepted: 0, reviewedTasks: 0, interruptions: 0,
    acceptanceRate: null, firstPassAcceptanceRate: null, interruptionsPerTask: null })
  await tasks.create({ id: 'first', goal: 'first' })
  await tasks.create({ id: 'second', goal: 'second' })
  await tasks.create({ id: 'undecided', goal: 'undecided' })
  await tasks.change((state) => {
    state.items[0].cards = [{ id: 'a', kind: 'delivery', decision: { actionId: 'accept' }, seq: 1 }, { id: 'q', kind: 'question', seq: 2 }]
    state.items[1].cards = [{ id: 'b', kind: 'delivery', decision: { actionId: 'request_changes' }, seq: 3 },
      { id: 'c', kind: 'delivery', decision: { actionId: 'accept' }, seq: 4 }, { id: 'native', kind: 'question', nativeQuestion: {}, seq: 5 }]
    state.items[2].cards = [{ id: 'pending', kind: 'delivery', seq: 6 }]
  })
  const metrics = (await tasks.readWork()).reviewMetrics
  assert.equal(metrics.acceptanceRate, 2 / 3)
  assert.equal(metrics.firstPassAcceptanceRate, 1 / 2)
  assert.equal(metrics.interruptionsPerTask, 1 / 3)
  assert.equal(metrics.decided, 3)
  assert.deepEqual((await new TaskStore(home).readWork(100)).reviewMetrics, metrics)
  await assert.rejects(tasks.actOnWorkCard({ taskId: 'missing', cardId: 'x', actionId: 'accept' }), /not found/)
  assert.deepEqual((await tasks.readWork()).reviewMetrics, metrics)
})

test('file assertions check what a replay left on disk and can be rescored offline', () => {
  const rules = [
    { root: 'notes', path: 'Projects/dsh-im.md', contains: ['企业微信', '^# dsh-im'], notContains: ['TODO'] },
    { root: 'notes', path: 'Projects/blog.md', unchanged: true },
    { root: 'notes', path: '**', created: 0 },
    { root: 'skills', path: '*/SKILL.md', count: 1, frontmatter: { name: 'idea-filing' } },
    { root: 'notes', path: 'Inbox/*.md', exists: false },
  ]
  const before = { notes: { 'Projects/dsh-im.md': '# dsh-im\n', 'Projects/blog.md': '# 博客\n' }, skills: {} }
  const good = { filesBefore: before, files: {
    notes: { 'Projects/dsh-im.md': '# dsh-im\n- 企业微信通道\n', 'Projects/blog.md': '# 博客\n' },
    skills: { 'idea-filing/SKILL.md': '---\nname: idea-filing\ndescription: "x"\n---\n# 点子\n', 'idea-filing/versions/v1.md': 'x', 'index.json': '{}' },
  } }
  assert.deepEqual(assertFiles(rules, good), [])
  const bad = { filesBefore: before, files: {
    notes: { 'Projects/dsh-im.md': '# dsh-im\n', 'Projects/blog.md': '# 博客\n- 企业微信通道\n', 'Inbox/idea.md': '- 企业微信通道\n' },
    skills: {},
  } }
  assert.deepEqual(assertFiles(rules, bad), [
    'file notes:Projects/dsh-im.md content mismatch',
    'file notes:Projects/blog.md changed (Projects/blog.md)',
    'file notes:** created 1, expected 0',
    'file skills:*/SKILL.md missing',
    'file notes:Inbox/*.md should not exist (Inbox/idea.md)',
  ])
  assert.deepEqual(assertFiles([{ root: 'notes', path: 'Projects/blog.md', unchanged: true }], { filesBefore: before, files: { notes: {} } }),
    ['file notes:Projects/blog.md missing'])
  assert.ok(pathGlob('*/SKILL.md', 'a/SKILL.md') && !pathGlob('*/SKILL.md', 'a/b/SKILL.md') && pathGlob('**', 'a/b/c.md') && !pathGlob('a.md', 'aXmd'))
  const c = { id: 'grow', dimension: 'growth', source: 'synthetic', setup: { notes: { 'Projects/a.md': '# a\n' } },
    input: { kind: 'user', text: '以后点子记到项目笔记', followups: [{ text: 'a 可以更快', newSession: true }] }, stubs: {},
    expect: { args: [{ tool: 'skill', turn: 1, subset: { action: 'write' } }], files: [{ root: 'notes', path: 'Projects/a.md', contains: ['更快'] }] } }
  assert.equal(validateCase(c), c)
  const run = { calls: [{ name: 'skill', args: { action: 'write' }, turn: 2 }], messages: ['好'], filesBefore: { notes: c.setup.notes }, files: { notes: { 'Projects/a.md': '# a\n- 更快\n' } } }
  assert.deepEqual(assertReplay(c, run).errors, ['args mismatch skill'])
  run.calls[0].turn = 1
  assert.equal(assertReplay(c, run).pass, true)
  for (const broken of [
    { setup: { notes: { '../x.md': '' } } }, { setup: { skills: [{ id: 'x' }] } }, { input: { kind: 'user', text: 'x', followups: [{ text: '' }] } },
    { expect: { files: [{ root: 'home', path: 'a.md' }] } }, { expect: { files: [{ root: 'notes', path: '../a.md' }] } },
    { expect: { files: [{ root: 'notes', path: 'a.md', exists: false, contains: ['x'] }] } }, { stubs: { note: { results: [{}] } } },
  ]) assert.throws(() => validateCase({ ...c, ...broken }), /grow:/)
})
