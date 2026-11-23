import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TASK_STATUS } from '../host/protocol/task.mjs'
import { apply as applyWorkerHost } from '../host/plugins/worker/index.mjs'
import { apply as applyMemory, MemoryService } from '../host/plugins/memory/index.mjs'
import { memoryToolSpecs } from '../host/plugins/memory/agent.mjs'
import { registerMainTools } from '../host/plugins/worker/tools.mjs'
import {
  apply as applyMemoryWorkspace,
  createWorkspaceMemoryProvider,
  evict,
  formatEntry,
  syncPack,
} from '../host/plugins/memory-workspace/index.mjs'
import {
  HER_NAME,
  apply as applyPersonaWhale,
  derivePresenceState,
  isQuiet,
  mutedToday,
} from '../host/plugins/persona-whale/index.mjs'
import {
  apply as applyPersistentAgent,
  createPersistentAgent,
} from '../host/plugins/persistent-agent/index.mjs'

function createMockCordisHost() {
  const services = {}
  const cleanups = []
  const events = new Map()
  const tools = new Map()
  const ctx = {
    tools: {
      register(tool) {
        tools.set(tool.name, tool)
        return () => tools.delete(tool.name)
      },
    },
    provide(name, value) {
      services[name] = value
      ctx[name] = value
    },
    on(event, listener) {
      const list = events.get(event) ?? []
      list.push(listener)
      events.set(event, list)
      return () => {
        const current = events.get(event) ?? []
        const idx = current.indexOf(listener)
        if (idx >= 0) current.splice(idx, 1)
      }
    },
    emit(event, ...args) {
      for (const listener of events.get(event) ?? []) {
        listener(...args)
      }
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

const settle = () => new Promise((resolve) => setTimeout(resolve, 15))

test('memory + memory-workspace manage facts, preferences, search, dreaming, pack merge, and agent tools', async () => {
  const home = await mkdtemp(join(tmpdir(), 'whale-mem-test-'))
  const workspace = join(home, 'workspace')
  await mkdir(join(workspace, 'memory'), { recursive: true })
  await writeFile(join(workspace, 'IDENTITY.md'), '我是自定义鲸鱼娘。')
  await writeFile(join(workspace, 'USER.md'), '# 关于他\n- 喜欢喝绿茶 [observed: 2026-11-10; source: user]\n')
  await writeFile(join(workspace, 'MEMORY.md'), '# 长期记忆\n- 项目主库在 ~/Projects [observed: 2026-11-10; source: agent]\n')
  await writeFile(join(workspace, 'NOTES.md'), '# 备忘录\n- [ ] 周五前检查构建脚本\n')
  await writeFile(join(workspace, 'memory', '2026-11-13.md'), '- 14:00 她说：用户确认切换到 pnpm 构建。\n')

  const host = createMockCordisHost()
  try {
    const memory = applyMemory(host.ctx, { dataDir: home })
    const provider = applyMemoryWorkspace(host.ctx, { workspace })
    host.ctx.tasks = { get: async (id) => id === 'task-42' }
    registerMainTools(host.ctx, {}, { memorySpecs: memoryToolSpecs(host.ctx) })

    assert.ok(memory instanceof MemoryService)
    assert.ok(provider)
    assert.ok(host.tools.has('remember'))
    assert.ok(host.tools.has('recall'))
    assert.ok(host.tools.has('note_today'))

    // Working facts persist to .facts.json and render into frozen bootstrap.
    const merged = await memory.facts.merge('global', ['使用 pnpm 构建', '禁止运行真实 deploy'])
    const unified = ['项目主库在 ~/Projects', '周五前检查构建脚本', '使用 pnpm 构建', '禁止运行真实 deploy']
    assert.deepEqual(merged.facts, unified)
    assert.deepEqual(memory.facts.list('global'), unified)

    const bootstrap = memory.renderBootstrap()
    assert.match(bootstrap, /我是自定义鲸鱼娘/)
    assert.match(bootstrap, /# 我记得的事/)
    assert.match(bootstrap, /喜欢喝绿茶/)
    assert.doesNotMatch(bootstrap, /使用 pnpm 构建/)

    // A fresh provider rehydrates facts synchronously from .facts.json.
    const rehydrated = createWorkspaceMemoryProvider({ workspace })
    assert.deepEqual(rehydrated.loadFactsSync().global, unified)

    // Hybrid keyword search finds entries across facts, preferences, notes, and daily journals.
    const hits = await host.tools.get('recall').execute({ query: 'pnpm 构建', limit: 5 })
    assert.equal(hits.ok, true)
    assert.ok(hits.hits.some((h) => h.source === 'facts:global'))
    assert.ok(hits.hits.some((h) => h.source === 'memory/2026-11-13.md'))

    const noteHits = await memory.experiences.search('构建脚本')
    assert.ok(noteHits.some((h) => h.source === 'facts:global' && h.confidence === 'low'))

    // Agent tool updates facts and appends daily experience.
    await host.tools.get('remember').execute({
      scope: 'task-42',
      action: 'add',
      text: '严格遵守隔离路径',
      source: 'conversation:example',
    })
    assert.deepEqual(memory.facts.list('task-42'), ['严格遵守隔离路径'])

    await host.tools.get('note_today').execute({ text: '完成了架构第二步测试' })
    const flow = await memory.experiences.readRecentFlow(3)
    assert.match(flow, /完成了架构第二步测试/)

    // Sessionless dream merges daily journal into USER.md / MEMORY.md / DREAMS.md.
    const dreamRes = await memory.dream('2026-11-13', async (prompt, system) => {
      assert.match(system, /合并「昨天」的记忆/)
      assert.match(prompt, /pnpm 构建/)
      return JSON.stringify({
        user: [{ op: 'lower', id: memory.facts.records('user')[0].id }],
        memory: [{ op: 'add', text: '构建工具统一切换为 pnpm', source: 'agent' }],
        note: '更新茶饮偏好并记录 pnpm 决策',
      })
    })
    assert.equal(dreamRes.skipped, false)
    assert.equal(dreamRes.userCounts.update, 1)
    assert.equal(dreamRes.memoryCounts.add, 1)

    const users = await memory.preferences.readUser()
    const longs = await memory.preferences.readLongTerm()
    assert.ok(users.some((u) => u.text.includes('喜欢喝绿茶') && u.confidence === 'medium'))
    assert.ok(longs.some((m) => m.text.includes('构建工具统一切换为 pnpm')))
    const dreamsMd = await readFile(join(workspace, 'DREAMS.md'), 'utf8')
    assert.match(dreamsMd, /## 2026-11-13/)

    // Budget eviction keeps newest entries.
    const capped = evict(
      [
        formatEntry('oldest', '2026-01-01', 'agent'),
        formatEntry('newer', '2026-05-01', 'agent'),
        formatEntry('newest', '2026-10-01', 'user'),
      ],
      2,
    )
    assert.equal(capped.length, 2)
    assert.equal(capped.some((line) => line.includes('oldest')), false)

    // Pack baseline & merge preserves user edits and writes .new for factory changes.
    const packageRoot = join(home, 'pkg')
    await mkdir(join(packageRoot, 'personas', 'characters', 'whale-girl'), { recursive: true })
    await mkdir(join(packageRoot, 'personas', 'voices', 'childlike'), { recursive: true })
    await mkdir(join(packageRoot, 'personas', 'motions', 'whale-girl'), { recursive: true })
    await mkdir(join(packageRoot, 'personas', 'seeds', 'whale-girl'), { recursive: true })
    await writeFile(join(packageRoot, 'personas', 'characters', 'whale-girl', 'CHARACTER.md'), '出厂 v1')
    await writeFile(join(packageRoot, 'personas', 'voices', 'childlike', 'VOICE.md'), '语音 v1')

    const base = await syncPack({ packageRoot, workspace })
    assert.equal(base.mode, 'baseline')
    await writeFile(join(packageRoot, 'personas', 'characters', 'whale-girl', 'CHARACTER.md'), '出厂 v2')
    const mergedPack = await syncPack({ packageRoot, workspace })
    assert.equal(mergedPack.mode, 'merge')
    assert.ok(mergedPack.kept.includes('IDENTITY.md'))
    assert.equal(await readFile(join(workspace, 'IDENTITY.md'), 'utf8'), '我是自定义鲸鱼娘。')
    assert.equal(await readFile(join(workspace, 'IDENTITY.md.new'), 'utf8'), '出厂 v2')
  } finally {
    host.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

test('persona-whale handles quiet hours, mute state, and presence motion slots', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'whale-persona-test-'))
  try {
    const night = new Date(2026, 10, 14, 23, 45, 0)
    const morning = new Date(2026, 10, 14, 7, 30, 0)
    const daytime = new Date(2026, 10, 14, 14, 0, 0)
    assert.equal(isQuiet(night, '23:30', '08:00'), true)
    assert.equal(isQuiet(morning, '23:30', '08:00'), true)
    assert.equal(isQuiet(daytime, '23:30', '08:00'), false)

    await writeFile(join(dir, 'STATE.md'), 'mood: calm\nmute: 2026-11-14\n')
    assert.equal(await mutedToday(dir, '2026-11-14'), true)
    assert.equal(await mutedToday(dir, '2026-11-15'), false)

    const host = createMockCordisHost()
    const persona = applyPersonaWhale(host.ctx, { dataDir: dir })
    assert.equal(persona.name, HER_NAME)
    assert.equal(derivePresenceState({ running: true }).motionSlot, 'thinking')
    assert.equal(
      derivePresenceState({ tasks: [{ status: TASK_STATUS.WAITING_INPUT }] }).motionSlot,
      'attention',
    )
    assert.equal(
      derivePresenceState({ tasks: [{ status: TASK_STATUS.RUNNING }] }).motionSlot,
      'working',
    )
    assert.equal(derivePresenceState({ quiet: true }).motionSlot, 'sleeping')
    assert.equal(derivePresenceState({ quiet: false }).motionSlot, 'idle')
    host.dispose()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('persistent-agent hides internal sessions, runs Sessionless checks, syncs facts, and bridges blocked workers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'whale-pa-test-'))
  const workspace = join(dir, 'workspace')
  await mkdir(join(workspace, 'memory'), { recursive: true })

  const host = createMockCordisHost()
  try {
    const memory = applyMemory(host.ctx, { dataDir: dir })
    applyMemoryWorkspace(host.ctx, { workspace })
    const workers = applyWorkerHost(host.ctx, { dataDir: dir })
    const persona = applyPersonaWhale(host.ctx, { dataDir: dir, quietFrom: '23:00', quietTo: '08:00' })

    const sentToDrivers = []
    let blockedEmit = null
    workers.registerDriver({
      kind: 'mock',
      capabilities: { steer: true, followup: true, askUser: true, streamingEvents: true, artifacts: true },
      async spawn(spec) {
        return { driverKind: 'mock', workerId: `mock-${spec.taskId}`, sessionId: `sess-${spec.taskId}` }
      },
      async send(handle, input, opts) {
        sentToDrivers.push({ handle, input, opts })
        return { accepted: true, seq: sentToDrivers.length }
      },
      async read() {
        return { running: false, events: [], nextSeq: 1 }
      },
      async abort() {},
      subscribe(handle, onEvent) {
        blockedEmit = onEvent
        return () => {}
      },
    })

    const turnCalls = []
    const sessionlessCalls = []
    const emittedOutbound = []
    const sections = []

    const pa = createPersistentAgent({
      dataDir: dir,
      workers,
      memory,
      persona,
      async runTurn(payload) {
        turnCalls.push(payload)
        return { text: `收到：${payload.text}` }
      },
      async askModel(payload) {
        sessionlessCalls.push(payload)
        if (payload.prompt.includes('NOTHING')) return '<silence/>'
        return '后台检查完成，有一条重要提醒。'
      },
    })
    host.ctx.provide('persistentAgent', pa)
    pa.onOutbound((env) => emittedOutbound.push(env))

    // Mount initial section and verify compaction/end remounts with updated facts.
    const fakeScoped = {
      systemPrompt: {
        section(spec) {
          sections.push(spec)
          return () => {}
        },
      },
    }
    pa.mountBootstrap(fakeScoped, 'whale-room')
    assert.equal(sections.length, 1)

    await memory.facts.set('global', ['生产环境使用 Node 24'], { kind: 'user_said', ref: 'user-message-one' })
    assert.ok(sections.length >= 2)
    assert.match(sections.at(-1).text, /生产环境使用 Node 24/)

    await pa.handleCompactionEnd('whale-room')
    assert.ok(sections.length >= 3)

    // External caller sends message WITHOUT sessionId -> reply carries sourceChannelId.
    const reply = await pa.submitInput({
      channelId: 'im:telegram',
      text: '今天状态怎么样？',
    })
    assert.equal(turnCalls.length, 1)
    assert.equal(turnCalls[0].sessionId, 'whale-room')
    assert.equal(reply.sourceChannelId, 'im:telegram')
    assert.match(reply.blocks[0].text, /收到：今天状态怎么样/)

    // Sessionless background check runs via askModel without touching turnCalls or [wg] markers.
    const quietBlocked = await pa.runSessionlessCheck({
      kind: 'heartbeat',
      prompt: 'Quiet window test',
      now: new Date(2026, 10, 14, 23, 30, 0),
    })
    assert.equal(quietBlocked.skipped, true)

    const silentCheck = await pa.runSessionlessCheck({
      kind: 'heartbeat',
      prompt: 'Check inbox: NOTHING',
      now: new Date(2026, 10, 14, 15, 0, 0),
    })
    assert.equal(silentCheck.silent, true)
    assert.equal(turnCalls.length, 1)

    await pa.inbox.append('github', 'PR #101 ready to merge')
    await pa.inbox.append('github', 'PR #101 ready to merge') // deduplicated
    assert.equal((await pa.inbox.readNew(0, 10)).length, 1)

    const wakeRes = await pa.wake({ via: 'clock', now: new Date(2026, 10, 14, 15, 5, 0) })
    assert.equal(wakeRes.sessionless, true)
    assert.equal(wakeRes.silent, false)
    assert.equal(turnCalls.length, 1)
    assert.ok(emittedOutbound.some((e) => e.blocks[0]?.text?.includes('重要提醒')))

    // Worker dispatch + blocked attention + replyTo forwarding + fact sync.
    const dispatched = await workers.dispatch({
      driver: 'mock',
      goal: '发布检查',
      text: '检查配置并准备发布',
    })
    await memory.facts.merge(dispatched.work, ['目标环境仅限 staging'], { kind: 'user_said', ref: 'user-message-two' })
    await workers.flushMemory()
    assert.ok(sentToDrivers.some((s) => s.opts.requestId.startsWith('whale-memory-') && s.input.includes('目标环境仅限 staging')))

    blockedEmit({
      type: 'worker/blocked',
      taskId: dispatched.work,
      seq: 3,
      reason: 'approval',
      prompt: '确认继续部署 staging 吗？',
      options: ['继续', '取消'],
    })
    await settle()

    const questionEnv = emittedOutbound.find((e) => e.form === 'question' && e.taskId === dispatched.work)
    assert.ok(questionEnv)
    assert.equal(questionEnv.urgency, 'now')

    // User replies to the blocked task question via submitInput -> routed via followup steer.
    const ack = await pa.submitInput({
      channelId: 'desktop:pet',
      text: '继续',
      replyTo: { envelopeId: questionEnv.id, taskId: dispatched.work, actionId: 'opt-1' },
    })
    assert.equal(ack.sourceChannelId, 'desktop:pet')
    assert.ok(sentToDrivers.some((s) => s.input === '继续' && s.opts.mode === 'followup'))

    pa.dispose()
    // Ensure applyPersistentAgent works with injected Cordis services too.
    const cordisPa = applyPersistentAgent(host.ctx, { dataDir: dir, roomSession: 'cordis-room' })
    assert.ok(cordisPa)
  } finally {
    host.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})
