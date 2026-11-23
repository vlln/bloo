import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderBootstrap, syncPack, seedWorkspace, refreshRules, estimateTokens, TOTAL_BUDGET } from '../host/plugins/memory-workspace/index.mjs'
import { apply as applyPersistent, PersistentAgentService } from '../host/plugins/persistent-agent/index.mjs'
import { TaskStore } from '../host/plugins/task/index.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const pkgRoot = join(root, 'host')
async function home(t) {
  const workspace = await mkdtemp(join(tmpdir(), 'whale-rules-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))
  await syncPack({ packageRoot: pkgRoot, workspace })
  return workspace
}

test('bootstrap orders persona, unique decision rules, high memories and open tasks', async (t) => {
  const workspace = await home(t)
  const text = renderBootstrap(workspace, { entries: [
    { id: 'high', text: '明确的偏好', confidence: 'high' },
    { id: 'low', text: '未确认的推断', confidence: 'low' },
  ], taskSnapshot: '登录修复：测试中' })
  const markers = ['schema: character/1', 'schema: voice/1', '# 判断规则', '# 我记得的事', '# 现在开着的事']
  assert.deepEqual(markers.map((s) => text.indexOf(s)), markers.map((s) => text.indexOf(s)).sort((a, b) => a - b))
  for (const marker of markers) assert.equal(text.split(marker).length - 1, 1)
  assert.match(text, /name: 小肥鱼/)
  assert.match(text, /明确的偏好/)
  assert.match(text, /记忆 ID：high；内容：明确的偏好/)
  assert.match(text, /登录修复：测试中/)
  assert.match(text, /内部连接地址、URL、主机名、端口、Session\/会话 ID/)
  assert.match(text, /不能对用户复述，包括用户问进度、连接状态/)
  assert.match(text, /不说「交给执行方了」、执行端或 Worker 分工/)
  assert.match(text, /只有他打断当前对话、叫我先听、先等或先接话时/)
  assert.match(text, /回复前不调用任何工具/)
  assert.match(text, /第一步必须是面向他的一句简短文字回复/)
  assert.match(text, /这种对话插话优先于恢复后核对/)
  assert.match(text, /普通的核对产出或交付请求不是对话插话，仍先 work_read 再汇报/)
  assert.match(text, /先 work_read 读取实际结果，再核对并 deliver/)
  assert.match(text, /running 不代表没有已完成的回合或待交付结果/)
  assert.match(text, /理由不充分等疑点也交宿主评审，不自行 work_send 加要求或先修后交/)
  assert.match(text, /明确要求取消或停止任务执行则不同：用 work_stop 请求停止/)
  assert.match(text, /必须 work_list 核对真实状态，不把旧快照当作本次投递凭据/)
  assert.doesNotMatch(text, /未确认的推断|我是大肥鱼|handledThrough|endSeq|final=true|\bseq\b|revision|cursor/)
  for (const file of ['IDENTITY.md', 'SOUL.md']) {
    assert.doesNotMatch(await readFile(join(workspace, file), 'utf8'), /# 我守的|# 要查的事|# 我的事|# 我的红线|不发。我替你说的话/)
  }
})

test('rejected-worker replay uses the current product wake instruction without relaxing assertions', async () => {
  const source = await readFile(join(pkgRoot, 'life.mjs'), 'utf8')
  const header = source.match(/const text = `\$\{WAKE_MARK\}(.+?)\\n\$\{await workStore\.context/)[1]
  const fixture = JSON.parse(await readFile(join(root, 'evals/cases/quality-rejected-worker-wake.json'), 'utf8'))
  const replayHeader = fixture.input.text.split('\n')[0]
  assert.equal(replayHeader.slice(replayHeader.indexOf('Worker 工作有新变化')), header)
  assert.match(header, /有 reviewFeedback.*先 deliver/)
  assert.match(header, /不自行 work_send 加要求或先修后交/)
  assert.deepEqual(fixture.expect.mustCall, ['work_read', 'deliver'])
  assert.ok(fixture.expect.mustNotCall.includes('work_send'))
})

test('escalated status queries require fresh evidence despite answerable full or compact snapshots', async (t) => {
  const workspace = await home(t)
  const fixture = JSON.parse(await readFile(join(root, 'evals/cases/quality-repeat-escalated.json'), 'utf8'))
  const tasks = new TaskStore(workspace)
  for (const task of fixture.setup.tasks) await tasks.create(task)
  let projection
  const service = new PersistentAgentService({ tasks,
    memory: { renderBootstrap: (options) => { projection = options; return renderBootstrap(workspace, options) } } })
  t.after(() => service.dispose())
  const full = await service.buildBootstrapAsync()
  assert.deepEqual(projection.taskSnapshot.split('\n').map(JSON.parse), [
    { task: 'task-race', title: '修复报表超时', status: 'in_review' },
    { task: 'root-cause-task-race', title: '调查重复的报表超时', status: 'open' },
  ])
  const compact = renderBootstrap(workspace, { taskSnapshot: '详细'.repeat(100000),
    compactTaskSnapshot: projection.compactTaskSnapshot })
  assert.match(compact, /调查重复的报表超时：open/)
  for (const text of [full, compact]) {
    assert.match(text, /问进度先读「现在开着的事」，不足再用 work_list \/ work_read/)
    assert.match(text, /他要求查停止重试、转入根因调查后的当前状态时，必须先 work_list 核实原任务和根因任务/)
    assert.match(text, /快照及他的转述不算本次核对/)
    assert.match(text, /除上述必须核对的情况，现有材料足够就直接答/)
  }
})

test('host bootstrap waits for optional task injection instead of reading undeclared services', async (t) => {
  const workspace = await home(t)
  const tasks = new TaskStore(workspace)
  await tasks.create({ id: 'injected', title: '注入后的任务', status: 'in_progress' })
  const injections = new Map()
  const listeners = new Map()
  const ctx = {
    memory: { renderBootstrap: (opts) => renderBootstrap(workspace, opts) },
    inject(names, fn) { injections.set(names[0], fn) },
    on(name, fn) { listeners.set(name, fn) },
    provide() {},
    get tasks() { throw Error('cannot get property "tasks" without inject') },
  }
  const service = applyPersistent(ctx, { dataDir: workspace })
  t.after(() => service.dispose())
  const agent = { ctx: {}, session: { header: { id: 'injection-room', agentPreset: 'whale' } } }
  const assemble = async () => {
    const assembly = { sections: [] }
    await listeners.get('system-prompt/assemble')(assembly, { agent }, async () => assembly)
    return assembly.sections[0].text
  }
  assert.match(await assemble(), /没有未完成的事/)
  injections.get('tasks')({ tasks })
  assert.match(await assemble(), /注入后的任务/)
  service.tasks = { list: async () => { throw Error('unavailable') } }
  assert.match(await assemble(), /读取失败/)
})

test('empty prompt state, token budget degradation and read errors are explicit', async (t) => {
  const workspace = await home(t)
  assert.match(renderBootstrap(workspace), /没有未完成的事/)
  const text = renderBootstrap(workspace, { entries: [{ id: 'high', text: '记'.repeat(100000), confidence: 'high' }],
    taskSnapshot: '详细'.repeat(100000), compactTaskSnapshot: '登录修复：测试中' })
  assert.ok(estimateTokens(text) <= TOTAL_BUDGET)
  assert.match(text, /登录修复：测试中/)
  assert.doesNotMatch(text, /详细/)
  const pa = new PersistentAgentService({ memory: { renderBootstrap: (opts) => renderBootstrap(workspace, opts) },
    tasks: { list: async () => { throw Error('unavailable') } } })
  assert.match(await pa.buildBootstrapAsync(), /读取失败/)
  pa.dispose()
})

test('live Main bootstrap retains rejected-delivery instructions even in its compact projection', async (t) => {
  const workspace = await home(t)
  const task = { id: 'rejected', title: '计算结果', status: 'in_progress', dispatch: { runId: 'run' },
    currentCardId: 'card', cards: [{ id: 'card', kind: 'delivery', runId: 'run', endSeq: 24,
      decision: { actionId: 'request_changes', text: '结果在前，补一句理由', replyStatus: 'sent' } }] }
  let projection
  const service = new PersistentAgentService({ tasks: { list: async () => [task] },
    memory: { renderBootstrap: (options) => { projection = options; return renderBootstrap(workspace, options) } } })
  t.after(() => service.dispose())
  const text = await service.buildBootstrapAsync()
  assert.match(text, /用户退修/)
  const shown = JSON.parse(projection.taskSnapshot)
  assert.equal(shown.task, task.id)
  assert.equal(shown.reviewFeedback.actionId, 'request_changes')
  assert.equal(shown.reviewFeedback.text, '结果在前，补一句理由')
  assert.match(projection.compactTaskSnapshot, /Task rejected 用户退修/)
  assert.match(projection.compactTaskSnapshot, /work_read 后重新 deliver，即使结果相同/)
  assert.match(renderBootstrap(workspace, { taskSnapshot: '详细'.repeat(100000),
    compactTaskSnapshot: projection.compactTaskSnapshot }), /Task rejected 用户退修/)
  task.status = 'blocked'
  assert.doesNotMatch(await service.buildBootstrapAsync(), /"reviewFeedback"/)
  task.cards = []
  task.status = 'in_progress'
  assert.doesNotMatch(await service.buildBootstrapAsync(), /"reviewFeedback"/)
})

test('factory pack update preserves edits; reduced workspace seed replaces old rules with backup', async (t) => {
  const workspace = await home(t)
  const identity = join(workspace, 'IDENTITY.md')
  await writeFile(identity, '自定义身份')
  await writeFile(join(workspace, 'pack.lock.json'), JSON.stringify({ 'IDENTITY.md': { sha: 'old' } }))
  await syncPack({ packageRoot: pkgRoot, workspace })
  assert.equal(await readFile(identity, 'utf8'), '自定义身份')
  assert.match(await readFile(identity + '.new', 'utf8'), /name: 小肥鱼/)
  await seedWorkspace(workspace)
  await writeFile(join(workspace, 'AGENTS.md'), '过时的操作规则')
  assert.equal(await refreshRules(workspace), true)
  assert.match(await readFile(join(workspace, 'AGENTS.md'), 'utf8'), /他的工作区随记/)
  assert.equal(await refreshRules(workspace), false)
  const backup = (await readdir(workspace)).find((file) => file.startsWith('AGENTS.md.bak-'))
  assert.equal(await readFile(join(workspace, backup), 'utf8'), '过时的操作规则')
})

test('one owner mounts once, refreshes tasks each step, supports preset switch and compaction', async (t) => {
  const workspace = await home(t)
  const tasks = new TaskStore(workspace)
  await tasks.create({ id: 'before', title: '挂载前的任务', status: 'in_progress', handoffSummary: '等待测试' })
  const listeners = new Map()
  const active = new Set()
  let registrations = 0
  const scoped = { systemPrompt: { section(spec) {
    registrations++
    active.add(spec)
    return () => active.delete(spec)
  } } }
  const memory = { renderBootstrap: (opts) => renderBootstrap(workspace, opts) }
  const service = applyPersistent({
    memory, tasks, on(name, fn) { listeners.set(name, fn) }, provide() {},
  }, { dataDir: workspace })
  // life has other lifecycle duties but must never register a competing section.
  const life = await readFile(join(pkgRoot, 'life.mjs'), 'utf8')
  assert.doesNotMatch(life, /systemPrompt\.section|name: 'whale-girl:workspace'/)
  const agent = { ctx: scoped, session: { header: { id: 'whale-room', agentPreset: 'whale' } } }
  await listeners.get('agent/created')({ agent })
  const current = () => [...active][0].text
  assert.equal(active.size, 1)
  assert.match(current(), /挂载前的任务/)
  await listeners.get('agent/pre-step')({ agent }, async () => {})
  assert.equal(registrations, 1)
  await tasks.create({ id: 'after', title: '挂载后的任务', status: 'blocked', handoffSummary: '等他的账号' })
  const assembly = { sections: [{ name: 'whale-girl:workspace', text: '旧快照' }] }
  await listeners.get('system-prompt/assemble')(assembly, { agent }, async () => assembly)
  assert.match(assembly.sections[0].text, /挂载后的任务/)
  assert.equal(assembly.sections.length, 1)
  await listeners.get('agent/pre-step')({ agent }, async () => {})
  assert.equal(active.size, 1)
  assert.match(current(), /挂载后的任务.*blocked.*等他的账号/)
  await tasks.update('before', { status: 'done' })
  await service.handleCompactionEnd('whale-room')
  assert.equal(active.size, 1)
  assert.doesNotMatch(current(), /挂载前的任务/)
  assert.match(current(), /挂载后的任务/)
  const switched = { ...agent, session: { header: { id: 'switched', agentPreset: 'whale' } } }
  await listeners.get('agent/pre-step')({ agent: switched }, async () => {})
  assert.equal(service.sections.has('switched'), true)
  const switchedAssembly = { sections: [] }
  await listeners.get('system-prompt/assemble')(switchedAssembly, { agent: switched }, async () => switchedAssembly)
  assert.equal(switchedAssembly.sections.length, 1)
  assert.match(switchedAssembly.sections[0].text, /挂载后的任务/)
  service.dispose()
})
