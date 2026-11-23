import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TASK_STATUS } from '../host/protocol/task.mjs'
import { apply as applyWorkerHost } from '../host/plugins/worker/index.mjs'
import { apply as applyMemory } from '../host/plugins/memory/index.mjs'
import { apply as applyMemoryWorkspace } from '../host/plugins/memory-workspace/index.mjs'
import { apply as applySwarm } from '../host/plugins/swarm/index.mjs'
import { apply as applySwarmAgent } from '../host/plugins/swarm/agent.mjs'
import { apply as applyRsi } from '../host/plugins/rsi/index.mjs'
import { apply as applyRsiAgent } from '../host/plugins/rsi/agent.mjs'
import { createGateway } from '../host/gateway/index.mjs'
import { createHttpHyperAgentClient, createHttpWorkerRouter } from '../host/gateway/bridges.mjs'

function createMockCordisHost() {
  const services = {}
  const cleanups = []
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
        cleanups.pop()()
      }
    },
  }
}

test('SwarmEngine orchestrates multi-Worker pipelines, parallel fan-out, and RsiEngine learns from feedback', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'whale-swarm-rsi-'))
  const workspace = join(dir, 'workspace')
  await mkdir(join(workspace, 'memory'), { recursive: true })

  const host = createMockCordisHost()
  try {
    const workers = applyWorkerHost(host.ctx, { dataDir: dir })
    const memory = applyMemory(host.ctx, { dataDir: dir })
    applyMemoryWorkspace(host.ctx, { workspace })
    const swarm = applySwarm(host.ctx, { dataDir: dir })
    applySwarmAgent(host.ctx)
    const rsi = applyRsi(host.ctx, { dataDir: dir })
    applyRsiAgent(host.ctx)

    assert.ok(host.tools.has('swarm_pipeline'))
    assert.ok(host.tools.has('swarm_fanout'))
    assert.ok(host.tools.has('swarm_status'))
    assert.ok(host.tools.has('rsi_record_feedback'))
    assert.ok(host.tools.has('rsi_list_candidates'))
    assert.ok(host.tools.has('rsi_apply_improvement'))

    // Register two heterogeneous mock drivers: codex & claude.
    const seenPrompts = []
    for (const kind of ['codex', 'claude']) {
      workers.registerDriver({
        kind,
        capabilities: { steer: true, followup: true, askUser: false, streamingEvents: true, artifacts: true },
        async spawn(spec) {
          seenPrompts.push({ kind, prompt: spec.prompt, facts: spec.facts })
          const handle = { driverKind: kind, workerId: `${kind}-${spec.taskId}`, sessionId: `s-${spec.taskId}` }
          return handle
        },
        async send() {
          return { accepted: true }
        },
        async read() {
          return { running: false, events: [], nextSeq: 1 }
        },
        async abort() {},
        subscribe(handle, onEvent) {
          setTimeout(() => {
            onEvent({
              type: 'worker/turn_completed',
              taskId: handle.workerId,
              seq: 2,
              final: true,
              text: `${handle.driverKind} completed stage`,
              handoffSummary: `${handle.driverKind} summary`,
              artifacts: [`/tmp/${handle.driverKind}.patch`],
            })
          }, 15)
          return () => {}
        },
      })
    }

    // 1. Sequential pipeline: codex implements -> claude reviews.
    const pipeRes = await host.tools.get('swarm_pipeline').execute({
      goal: '重构认证模块',
      facts: ['保持向后兼容'],
      stages: [
        { name: 'implement', driver: 'codex', prompt: '实现新模块', exportFact: true },
        { name: 'review', driver: 'claude', prompt: '审查实现与测试覆盖' },
      ],
    })
    assert.equal(pipeRes.ok, true)
    assert.equal(pipeRes.stages.length, 2)
    assert.deepEqual(pipeRes.artifacts, ['/tmp/codex.patch', '/tmp/claude.patch'])
    assert.match(seenPrompts[1].prompt, /codex completed stage/)
    assert.ok(seenPrompts[1].facts.some((f) => f.includes('implement: codex summary')))

    // 2. Parallel fan-out across codex and claude.
    const fanRes = await host.tools.get('swarm_fanout').execute({
      goal: '并行检查',
      branches: [
        { name: 'lint', driver: 'codex', prompt: '跑 lint' },
        { name: 'audit', driver: 'claude', prompt: '安全审计' },
      ],
    })
    assert.equal(fanRes.ok, true)
    assert.equal(fanRes.branches.length, 2)

    const statusRes = await host.tools.get('swarm_status').execute({})
    assert.equal(statusRes.swarms.length, 2)

    // 3. RSI records rejection feedback, proposes candidate, verifies, and promotes to memory + facts.
    const recorded = await host.tools.get('rsi_record_feedback').execute({
      taskId: pipeRes.stages[0].workId,
      driver: 'codex',
      goal: '重构认证模块',
      outcome: TASK_STATUS.REJECTED,
      feedback: '必须附带边界条件单测后再提交验收',
    })
    assert.equal(recorded.ok, true)
    assert.equal(recorded.candidate.status, 'proposed')

    const applied = await host.tools.get('rsi_apply_improvement').execute({
      candidateId: recorded.candidate.id,
      passed: true,
      notes: 'Verified by unit test checklist',
      promoteToFacts: true,
    })
    assert.equal(applied.ok, true)
    assert.equal(applied.applied, true)
    assert.equal(applied.candidate.status, 'applied')

    const longs = await memory.preferences.readLongTerm()
    assert.ok(longs.some((m) => m.text.includes('必须附带边界条件单测后再提交验收')))
    assert.ok(memory.facts.list('global').includes('必须附带边界条件单测后再提交验收'))
  } finally {
    host.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('Gateway connects to remote HyperAgent & Worker HTTP processes via gateway/bridges', async () => {
  const backendCalls = { hyperagent: 0, workerSend: 0, workerRead: 0 }
  const backendServer = createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
      if (req.method === 'POST' && url.pathname === '/hyperagent/inbound') {
        backendCalls.hyperagent += 1
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ reply: { form: 'line', urgency: 'now', text: `远程HyperAgent回复:${body.channelId}` } }))
        return
      }
      if (req.method === 'POST' && url.pathname === '/workers/claude-1/send') {
        backendCalls.workerSend += 1
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ accepted: true, seq: 88, text: body.text }))
        return
      }
      if (req.method === 'GET' && url.pathname === '/workers/claude-1/read') {
        backendCalls.workerRead += 1
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ running: false, nextSeq: 89, events: [] }))
        return
      }
      res.writeHead(404).end()
    })
  })

  await new Promise((resolve) => backendServer.listen(0, '127.0.0.1', resolve))
  const backendUrl = `http://127.0.0.1:${backendServer.address().port}`

  const gw = createGateway({
    hyperAgent: createHttpHyperAgentClient({ baseUrl: backendUrl }),
    workerRouter: createHttpWorkerRouter({ baseUrl: backendUrl }),
  })
  const gwServer = await gw.startServer({ port: 0 })

  try {
    const resA = await fetch(`${gwServer.url}/gateway/inbound`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channelId: 'im:feishu', text: '查一下进度' }),
    })
    assert.equal(resA.status, 200)
    const bodyA = await resA.json()
    assert.equal(bodyA.routed, 'hyperagent')
    assert.equal(bodyA.reply.text, '远程HyperAgent回复:im:feishu')
    assert.equal(backendCalls.hyperagent, 1)

    const resB = await fetch(`${gwServer.url}/gateway/workers/claude-1/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 's-9', text: '继续重构' }),
    })
    assert.equal(resB.status, 200)
    assert.equal(backendCalls.workerSend, 1)
    assert.equal(backendCalls.hyperagent, 1) // Bypass did not wake remote HyperAgent!

    const resRead = await fetch(`${gwServer.url}/gateway/workers/claude-1/read?sessionId=s-9&afterSeq=80`)
    assert.equal(resRead.status, 200)
    assert.equal(backendCalls.workerRead, 1)
  } finally {
    await gwServer.close()
    await new Promise((resolve) => backendServer.close(resolve))
  }
})
