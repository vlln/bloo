import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  TASK_STATUS,
  deriveTaskStatus,
  isStalled,
  needsAttention,
  normalizeWorkerCapabilities,
  validateWorkerDriver,
} from '../host/protocol/task.mjs'
import { apply as applyWorkerHost, WorkStore } from '../host/plugins/worker/index.mjs'
import { apply as applyWorkerAgent } from '../host/plugins/worker/agent.mjs'
import { TaskStore } from '../host/plugins/task/index.mjs'
import { apply as applyDshPlugin } from '../host/plugins/worker-dsh/index.mjs'
import { apply as applyClaudePlugin, createClaudeWorkerDriver } from '../host/plugins/worker-claude/index.mjs'
import { apply as applyCodexPlugin, createCodexWorkerDriver } from '../host/plugins/worker-codex/index.mjs'
import { approveExtension } from './fixtures/approve-extension.mjs'

function createMockCordisHost() {
  const services = {}
  const cleanups = []
  const tools = new Map()
  const ctx = {
    tools: {
      definitions() { return [{ name: 'team_task_create' }] },
      restrict({ deny }) {
        assert.deepEqual(deny, ['team_task_create'])
        return () => {}
      },
      register(tool) {
        tools.set(tool.name, tool)
        return () => tools.delete(tool.name)
      },
    },
    provide(name, value) {
      services[name] = value
      ctx[name] = value
    },
    effect(fn) {
      const dispose = typeof fn === 'function' ? fn() : undefined
      if (typeof dispose === 'function') cleanups.push(dispose)
    },
  }
  return {
    ctx,
    services,
    tools,
    dispose() {
      while (cleanups.length) {
        const fn = cleanups.pop()
        fn()
      }
    },
  }
}

function createScriptedRunner() {
  const runs = []
  const runner = (invocation, handlers) => {
    let killed = false
    const entry = {
      invocation,
      handlers,
      emit(line) {
        if (!killed) handlers.onLine(typeof line === 'string' ? line : JSON.stringify(line))
      },
      exit(code = 0, signal = null, stderr = '') {
        handlers.onExit({ code, signal, stderr })
      },
      fail(err) {
        handlers.onError(err)
      },
      get killed() {
        return killed
      },
    }
    runs.push(entry)
    return {
      kill() {
        killed = true
      },
    }
  }
  return { runner, runs }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 15))

test('protocol/task validates drivers, normalizes capabilities, and derives task states', () => {
  const caps = normalizeWorkerCapabilities({ steer: 1, streamingEvents: true })
  assert.deepEqual(caps, {
    steer: true,
    followup: false,
    askUser: false,
    streamingEvents: true,
    artifacts: false,
    supportedTransports: ['skill', 'cli', 'http'],
  })

  assert.throws(() => validateWorkerDriver(null), TypeError)
  assert.throws(() => validateWorkerDriver({ kind: '' }), TypeError)
  assert.throws(() => validateWorkerDriver({ kind: 'broken', spawn() {} }), TypeError)

  const valid = validateWorkerDriver({
    kind: 'custom',
    capabilities: { steer: true },
    async spawn() {},
    async send() {},
    async read() {},
    async abort() {},
  })
  assert.equal(valid.kind, 'custom')
  assert.equal(valid.capabilities.steer, true)

  assert.equal(deriveTaskStatus({}), TASK_STATUS.PENDING)
  assert.equal(deriveTaskStatus({ session: 's1' }), TASK_STATUS.DISPATCHED)
  assert.equal(deriveTaskStatus({ running: true }), TASK_STATUS.RUNNING)
  assert.equal(deriveTaskStatus({ blocked: { reason: 'question', prompt: 'yes?' } }), TASK_STATUS.WAITING_INPUT)
  assert.equal(deriveTaskStatus({ pending: [{ endSeq: 2 }] }), TASK_STATUS.DELIVERED)
  assert.equal(deriveTaskStatus({ stall: { polls: 3 } }), TASK_STATUS.INTERRUPTED)
  assert.equal(isStalled({ status: TASK_STATUS.INTERRUPTED }), true)
  assert.equal(needsAttention({ active: true, status: TASK_STATUS.WAITING_INPUT, pending: [] }), true)
  assert.equal(deriveTaskStatus({}, { explicitStatus: TASK_STATUS.ACCEPTED }), TASK_STATUS.ACCEPTED)
  assert.throws(() => deriveTaskStatus({}, { explicitStatus: 'bogus' }), /Unsupported/)
})

test('Cordis plugins mount ctx.workers, register/dispose drivers, and dispatch by driver kind', async () => {
  const home = await mkdtemp(join(tmpdir(), 'wg-cordis-'))
  const { ctx, tools, dispose } = createMockCordisHost()
  const claudeMock = createScriptedRunner()
  const codexMock = createScriptedRunner()

  const registry = applyWorkerHost(ctx, { dataDir: home })
  assert.equal(ctx.workers, registry)
  registry.tasks = new TaskStore(home)

  const unregDsh = applyDshPlugin(ctx, { home })
  const unregClaude = applyClaudePlugin(ctx, { runner: claudeMock.runner })
  const unregCodex = applyCodexPlugin(ctx, { runner: codexMock.runner })

  assert.deepEqual(
    registry.listDrivers().map((d) => d.kind).sort(),
    ['claude', 'codex', 'dsh'],
  )

  const disposeWorkerAgent = applyWorkerAgent(ctx, { dataDir: home })
  assert.deepEqual([...tools.keys()], [
    'work_start', 'work_send', 'work_read', 'work_update', 'work_stop', 'work_list', 'work_adopt',
    'deliver', 'ask_user', 'promise', 'send_message',
  ])

  const hostsRes = await tools.get('work_list').execute({ driver: 'claude' })
  assert.equal(hostsRes.ok, true)
  assert.equal(hostsRes.drivers.length, 3)

  const started = await tools.get('work_start').execute({
    driver: 'codex',
    goal: 'Refactor module',
    text: 'Update protocol helpers',
    facts: ['Keep zero deps'],
  })
  assert.equal(started.ok, true)
  assert.equal(started.driver, 'codex')
  assert.equal(codexMock.runs.length, 1)
  assert.match(codexMock.runs[0].invocation.prompt, /Keep zero deps/)

  const taskList = await tools.get('work_list').execute({})
  assert.equal(taskList.ok, true)
  assert.equal(taskList.works.length, 1)
  assert.equal(taskList.tasks[0].id, started.taskId)

  disposeWorkerAgent()
  unregCodex()
  assert.deepEqual(
    registry.listDrivers().map((d) => d.kind).sort(),
    ['claude', 'dsh'],
  )
  unregClaude()
  unregDsh()
  assert.equal(registry.listDrivers().length, 0)
  dispose()
})

test('worker-claude handles streaming progress, AskUserQuestion blocking, steer with factsDelta, acceptance, and abort', async () => {
  const home = await mkdtemp(join(tmpdir(), 'wg-claude-'))
  const store = new WorkStore(home)
  const { ctx, dispose } = createMockCordisHost()
  const { runner, runs } = createScriptedRunner()

  const registry = applyWorkerHost(ctx, { dataDir: home })
  // Replace registry store with isolated test store if global life existed.
  registry.store = store
  registry.registerDriver(createClaudeWorkerDriver({ runner }))

  const attentionEvents = []
  registry.onAttention((item, ev) => attentionEvents.push({ status: item.status, type: ev.type }))

  const dispatched = await registry.dispatch({
    driver: 'claude',
    goal: 'Write API doc',
    text: 'Draft API reference',
    facts: ['Target v1 schema'],
    cwd: '/tmp/repo',
  })
  assert.equal(runs.length, 1)
  assert.deepEqual(runs[0].invocation.args.slice(0, 4), [
    '-p',
    '[当前有效事实]\n- Target v1 schema\n\nDraft API reference',
    '--output-format',
    'stream-json',
  ])

  // Stream init, progress, and an AskUserQuestion block.
  runs[0].emit({ type: 'system', subtype: 'init', session_id: 'claude-sess-42' })
  runs[0].emit({
    type: 'assistant',
    message: {
      content: [
        { type: 'text', text: 'Checking existing docs' },
        { type: 'tool_use', name: 'AskUserQuestion', input: { question: 'Include internal endpoints?', options: ['Yes', 'No'] } },
      ],
    },
  })
  runs[0].exit(0)
  await settle()

  let read = await registry.read({ work: dispatched.work })
  assert.equal(read.work.status, TASK_STATUS.WAITING_INPUT)
  assert.equal(read.work.blocked.prompt, 'Include internal endpoints?')
  assert.deepEqual(read.work.blocked.options, ['Yes', 'No'])
  assert.ok(attentionEvents.some((e) => e.type === 'worker/blocked'))

  // User replies and adds a new fact constraint via steer.
  const steered = await registry.send({
    work: dispatched.work,
    text: 'No, public endpoints only',
    mode: 'steer',
    factsDelta: ['Exclude internal endpoints'],
  })
  assert.equal(steered.accepted, true)
  assert.equal(runs.length, 2)
  assert.ok(runs[1].invocation.args.includes('--resume'))
  assert.ok(runs[1].invocation.args.includes('claude-sess-42'))
  assert.match(runs[1].invocation.prompt, /Exclude internal endpoints/)

  // Second run completes and writes an artifact.
  runs[1].emit({
    type: 'assistant',
    message: {
      content: [{ type: 'tool_use', name: 'Write', input: { file_path: 'docs/api.md' } }],
    },
  })
  runs[1].emit({
    type: 'result',
    subtype: 'success',
    is_error: false,
    session_id: 'claude-sess-42',
    result: 'Created docs/api.md covering public endpoints.',
  })
  runs[1].exit(0)
  await settle()

  read = await registry.read({ work: dispatched.work })
  assert.equal(read.work.status, TASK_STATUS.DELIVERED)
  assert.equal(read.work.blocked, undefined)
  assert.deepEqual(read.work.artifacts, ['docs/api.md'])
  assert.deepEqual(read.work.facts, ['Target v1 schema', 'Exclude internal endpoints'])
  assert.equal(read.turns.at(-1).text, 'Created docs/api.md covering public endpoints.')

  const endSeq = read.turns.at(-1).endSeq
  const accepted = await registry.update({
    work: dispatched.work,
    handledThrough: endSeq,
    status: TASK_STATUS.ACCEPTED,
    handoffSummary: 'Public API doc accepted',
    active: false,
  })
  assert.equal(accepted.work.status, TASK_STATUS.ACCEPTED)
  assert.equal(accepted.work.pending.length, 0)

  // Verify abort kills active run.
  const second = await registry.dispatch({
    driver: 'claude',
    goal: 'Long check',
    text: 'Run full scan',
  })
  assert.equal(runs.length, 3)
  const aborted = await registry.stop({ work: second.work })
  assert.equal(aborted.stopped, true)
  assert.equal(runs[2].killed, true)

  dispose()
})

test('worker-codex parses JSONL items, artifacts, steer resume, and turn failure interruption', async () => {
  const home = await mkdtemp(join(tmpdir(), 'wg-codex-'))
  const store = new WorkStore(home)
  const { ctx, dispose } = createMockCordisHost()
  const { runner, runs } = createScriptedRunner()

  const registry = applyWorkerHost(ctx, { dataDir: home })
  registry.store = store
  registry.registerDriver(createCodexWorkerDriver({ runner }))

  const dispatched = await registry.dispatch({
    driver: 'codex',
    goal: 'Fix parser edge case',
    text: 'Handle empty payload cleanly',
  })
  assert.equal(runs.length, 1)
  assert.deepEqual(runs[0].invocation.args.slice(0, 2), ['exec', '--json'])

  runs[0].emit({ type: 'thread.started', thread_id: 'thread-99' })
  runs[0].emit({ type: 'turn.started' })
  runs[0].emit({
    type: 'item.completed',
    item: { type: 'file_change', changes: [{ path: 'src/parser.mjs' }, { path: 'tests/parser.test.mjs' }] },
  })
  runs[0].emit({
    type: 'item.completed',
    item: { type: 'agent_message', text: 'Updated parser and tests.' },
  })
  runs[0].emit({ type: 'turn.completed' })
  runs[0].exit(0)
  await settle()

  let read = await registry.read({ work: dispatched.work })
  assert.equal(read.work.status, TASK_STATUS.DELIVERED)
  assert.deepEqual(read.work.artifacts, ['src/parser.mjs', 'tests/parser.test.mjs'])
  assert.equal(read.turns[0].text, 'Updated parser and tests.')
  assert.equal(read.turns[0].final, true)

  // Followup / steer resumes the same Codex thread, then simulates failure -> interrupted.
  await registry.send({
    work: dispatched.work,
    text: 'Run lint as well',
    mode: 'followup',
  })
  assert.equal(runs.length, 2)
  assert.deepEqual(runs[1].invocation.args.slice(0, 4), ['exec', 'resume', 'thread-99', '--json'])

  runs[1].emit({ type: 'turn.failed', error: { message: 'lint binary missing' } })
  runs[1].exit(1, null, 'lint binary missing')
  await settle()

  read = await registry.read({ work: dispatched.work })
  assert.equal(read.work.status, TASK_STATUS.INTERRUPTED)
  assert.equal(read.interrupted, true)
  assert.match(read.work.error, /lint binary missing/)

  dispose()
})

test('plugins/* maintain strict isolation with zero cross-plugin relative imports', async () => {
  const pluginsRoot = new URL('../host/plugins/', import.meta.url)
  const dirs = await readdir(pluginsRoot, { withFileTypes: true })
  const importPattern = /(?:from|import)\s*\(?['"](\.\.[^'"]+)['"]\)?/g

  for (const dir of dirs) {
    if (!dir.isDirectory()) continue
    const pluginDir = new URL(`${dir.name}/`, pluginsRoot)
    const files = await readdir(pluginDir)
    for (const file of files) {
      if (!file.endsWith('.mjs')) continue
      const source = await readFile(new URL(file, pluginDir), 'utf8')
      for (const match of source.matchAll(importPattern)) {
        const specifier = match[1]
        assert.match(
          specifier,
          /^\.\.\/\.\.\/protocol\//,
          `plugins/${dir.name}/${file} must not cross-import ${specifier}`,
        )
      }
    }
  }
})

test('package.json subpath exports and legacy agent/host entries resolve cleanly', async () => {
  const [taskMod, workerMod, workerAgentMod, dshMod, claudeMod, codexMod, legacyAgent, legacyHost] = await Promise.all([
    import('whale-girl-bot/protocol/task'),
    import('whale-girl-bot/plugins/worker'),
    import('whale-girl-bot/plugins/worker/agent'),
    import('whale-girl-bot/plugins/worker-dsh'),
    import('whale-girl-bot/plugins/worker-claude'),
    import('whale-girl-bot/plugins/worker-codex'),
    import('../host/agent.mjs'),
    import('../host/index.mjs'),
  ])
  assert.equal(typeof taskMod.validateWorkerDriver, 'function')
  assert.equal(workerMod.name, 'whale-worker')
  assert.equal(workerAgentMod.name, 'whale-worker-agent')
  assert.equal(dshMod.name, 'whale-worker-dsh')
  assert.equal(claudeMod.name, 'whale-worker-claude')
  assert.equal(codexMod.name, 'whale-worker-codex')
  assert.equal(legacyAgent.name, 'whale-girl-bot-agent')
  assert.equal(legacyHost.name, 'whale-girl-bot')
})

test('whale-task + whale-task-agent manage Issue/PR Tasks with optional workspaceDir & multiple Worker runs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'whale-task-plugin-'))
  try {
    const [taskMod, taskAgentMod] = await Promise.all([
      import('whale-girl-bot/plugins/task'),
      import('whale-girl-bot/plugins/task/agent'),
    ])
    assert.equal(taskMod.name, 'whale-task')
    assert.equal(taskAgentMod.name, 'whale-task-agent')

    let providedTasks = null
    const tools = []
    const hostCtx = {
      provide(key, svc) {
        if (key === 'tasks') providedTasks = svc
      },
    }
    taskMod.apply(hostCtx, { dataDir: dir })
    assert.ok(providedTasks)

    const agentCtx = {
      tasks: providedTasks,
      tools: {
        register(tool) {
          tools.push(tool)
          return () => {}
        },
      },
    }
    taskAgentMod.apply(agentCtx)
    assert.deepEqual(tools.map((t) => t.name), [
      'issue_create', 'issue_update', 'issue_list', 'issue_comment', 'issue_promise', 'issue_withdraw_promise',
    ])
    for (const tool of tools) {
      assert.equal(tool.output.schema.type, 'object')
      assert.equal(typeof tool.output.render, 'function')
    }
    const tool = (name) => tools.find((entry) => entry.name === name)
    const toolTask = await tool('issue_create').execute({ goal: 'Fixture', todos: [{ text: 'Deliver' }] })
    assert.equal(toolTask.todos[0].text, 'Deliver')
    await providedTasks.prepareDispatch({ taskId: toolTask.id, text: 'Deliver', target: 'fixture' })
    const promiseArgs = { taskId: toolTask.id, dueAt: '2030-01-01T00:00:00Z', outcome: 'Fixture', messageRef: 'Promised' }
    const execution = { callId: 'promise-tool-fixture' }
    const promised = await tool('issue_promise').execute(promiseArgs, execution)
    assert.equal(promised.requestId, execution.callId)
    assert.deepEqual(await tool('issue_promise').execute(promiseArgs, execution), promised)

    const created = await providedTasks.create({
      id: 'issue-42',
      title: '重构 Task 模型',
      goal: '将 Task 独立为 Issue/PR 模型，支持绑定 workspaceDir',
      workspaceDir: '/tmp/project-x',
      labels: ['architecture'],
    })
    assert.equal(created.status, 'open')
    assert.equal(created.workspaceDir, '/tmp/project-x')

    const afterRun1 = await providedTasks.linkRun('issue-42', 'run-codex-1')
    assert.equal(afterRun1.status, 'in_progress')
    assert.deepEqual(afterRun1.runIds, ['run-codex-1'])

    const afterRun2 = await providedTasks.linkRun('issue-42', 'run-claude-2')
    assert.deepEqual(afterRun2.runIds, ['run-codex-1', 'run-claude-2'])

    const commented = await providedTasks.addComment('issue-42', { author: 'whale', body: 'codex 实现完成，转 claude review' })
    assert.equal(commented.comments.length, 1)

    const listed = await providedTasks.list({ workspaceDir: '/tmp/project-x', openOnly: true })
    assert.equal(listed.length, 1)
    assert.equal(listed[0].id, 'issue-42')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('whale-extensions + whale-extensions-agent register Capability/Trigger & resolve capability brief for Tasks', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'whale-ext-plugin-'))
  try {
    const [extMod, extAgentMod] = await Promise.all([
      import('whale-girl-bot/plugins/extensions'),
      import('whale-girl-bot/plugins/extensions/agent'),
    ])
    assert.equal(extMod.name, 'whale-extensions')
    assert.equal(extAgentMod.name, 'whale-extensions-agent')

    let providedExt = null
    const tools = []
    extMod.apply(
      {
        provide(key, svc) {
          if (key === 'extensions') providedExt = svc
        },
      },
      { dataDir: dir },
    )
    assert.ok(providedExt)

    extAgentMod.apply({
      extensions: providedExt,
      tools: {
        register(tool) {
          tools.push(tool)
          return () => {}
        },
      },
    })
    assert.deepEqual(tools.map((t) => t.name), [
      'capability_register',
      'trigger_register',
      'worker_driver_register',
      'extension_revoke',
      'extension_list',
      'extension_remove',
    ])
    for (const tool of tools) {
      assert.equal(tool.output.schema.type, 'object')
      assert.equal(typeof tool.output.render, 'function')
    }
    const registerCapability = tools.find(({ name }) => name === 'capability_register')
    const capability = await registerCapability.execute({ id: 'test', kind: 'connector', transport: 'http' }, { agent: { followup() {} } })
    assert.equal(capability.status, 'needs_confirmation')
    assert.equal((await providedExt.get('test')).status, 'proposed')
    const remove = tools.find(({ name }) => name === 'extension_remove')
    assert.equal((await remove.execute({ id: 'test' })).removed, true)

    await providedExt.register({
      id: 'device-a',
      kind: 'device',
      name: '测试手机 A',
      description: '通过本地 CLI 截屏和点击',
      transport: 'cli',
      entrypoint: 'whale-cap device-a',
      skillPath: 'skills/device-a/SKILL.md',
      permissions: ['screen.read'],
    })
    await approveExtension(providedExt, 'device-a')
    await providedExt.register({
      id: 'cron-daily',
      kind: 'trigger',
      name: '每日巡检',
      schedule: '0 9 * * *',
    })

    const resolved = await providedExt.resolveForTask({ requiredCapabilities: ['device-a', 'cron-daily'] })
    assert.equal(resolved.capabilities.length, 1)
    assert.equal(resolved.capabilities[0].id, 'device-a')
    assert.match(resolved.brief, /whale-cap device-a/)
    assert.match(resolved.brief, /skills\/device-a\/SKILL\.md/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('WorkerRegistry.dispatch inherits Task.workspaceDir, injects Extension capability brief, and links runIds', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'whale-task-worker-link-'))
  try {
    const [taskMod, extMod, workerMod] = await Promise.all([
      import('whale-girl-bot/plugins/task'),
      import('whale-girl-bot/plugins/extensions'),
      import('whale-girl-bot/plugins/worker'),
    ])

    let tasks = null
    let extensions = null
    let workers = null
    taskMod.apply({ provide: (k, v) => { if (k === 'tasks') tasks = v } }, { dataDir: dir })
    extMod.apply({ provide: (k, v) => { if (k === 'extensions') extensions = v } }, { dataDir: dir })
    workerMod.apply({ provide: (k, v) => { if (k === 'workers') workers = v } }, { dataDir: dir })

    workers.setTasks(tasks)
    workers.setExtensions(extensions)

    await extensions.register({
      id: 'device-b',
      kind: 'device',
      name: '桌面设备 B',
      description: '执行 GUI 点击',
      transport: 'cli',
      entrypoint: 'whale-cap device-b',
    })
    await approveExtension(extensions, 'device-b')

    await tasks.create({
      id: 'issue-99',
      goal: '在 repo-99 完成端到端点击验证',
      workspaceDir: '/tmp/repo-99',
      requiredCapabilities: ['device-b'],
    })

    let spawnedOpts = null
    workers.registerDriver({
      kind: 'mock-cap',
      capabilities: { streaming: false, canSteer: false, canAskUser: false, structuredArtifacts: false },
      async spawn(opts) {
        spawnedOpts = opts
        return { driverKind: 'mock-cap', workerId: 'w-99', sessionId: 's-99', receipt: { ok: true } }
      },
      async send() { return { ok: true } },
      async read() { return { running: false, turns: [] } },
      async abort() { return { ok: true } },
    })

    const dispatched = await workers.dispatch({
      driver: 'mock-cap',
      taskId: 'issue-99',
      goal: '执行点击验证',
      text: '请使用设备 B 验证主流程',
    })
    assert.equal(dispatched.taskId, 'issue-99')
    assert.equal(spawnedOpts.cwd, '/tmp/repo-99')
    assert.match(spawnedOpts.prompt, /whale-cap device-b/)

    const updatedTask = await tasks.get('issue-99')
    assert.equal(updatedTask.status, 'in_progress')
    assert.deepEqual(updatedTask.runIds, [dispatched.work])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('claude and codex drivers translate granted MCP capabilities into driver-specific CLI flags', async () => {
  const [{ createClaudeWorkerDriver }, { createCodexWorkerDriver }] = await Promise.all([
    import('whale-girl-bot/plugins/worker-claude'),
    import('whale-girl-bot/plugins/worker-codex'),
  ])

  const claudeInvocations = []
  const codexInvocations = []
  const claudeDriver = createClaudeWorkerDriver({
    runner: (inv, callbacks) => {
      claudeInvocations.push(inv)
      callbacks.onExit(0, '')
      return { kill() {} }
    },
  })
  const codexDriver = createCodexWorkerDriver({
    runner: (inv, callbacks) => {
      codexInvocations.push(inv)
      callbacks.onExit(0, '')
      return { kill() {} }
    },
  })

  assert.ok(claudeDriver.capabilities.supportedTransports.includes('mcp'))
  assert.ok(codexDriver.capabilities.supportedTransports.includes('mcp'))

  const capabilities = [
    { id: 'db-mcp', kind: 'connector', status: 'active', transport: 'mcp', endpoint: 'http://127.0.0.1:9100/mcp' },
    { id: 'dev-cli', kind: 'device', status: 'active', transport: 'mcp', entrypoint: 'npx -y dev-mcp' },
  ]

  await claudeDriver.spawn({ goal: 'check db', prompt: 'run query', capabilities })
  await codexDriver.spawn({ goal: 'check db', prompt: 'run query', capabilities })

  const mcpIdx = claudeInvocations[0].args.indexOf('--mcp-config')
  assert.ok(mcpIdx >= 0)
  const parsedMcp = JSON.parse(claudeInvocations[0].args[mcpIdx + 1])
  assert.equal(parsedMcp.mcpServers['db-mcp'].url, 'http://127.0.0.1:9100/mcp')
  assert.equal(parsedMcp.mcpServers['dev-cli'].command, 'npx')

  assert.ok(codexInvocations[0].args.includes('mcp_servers.db-mcp.url="http://127.0.0.1:9100/mcp"'))
  assert.ok(codexInvocations[0].args.includes('mcp_servers.dev-cli.command="npx"'))
})
