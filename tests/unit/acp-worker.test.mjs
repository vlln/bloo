import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, chmodSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createAcpWorkerRuntime } from 'whale-girl-bot/plugins/worker/acp-runtime'
import { createWorkerHub } from 'whale-girl-bot/plugins/worker/hub-runtime'
import { createWorkerRegistry, workerProposeToolSpec } from 'whale-girl-bot/plugins/worker/worker-registry'
import { createMatterService } from 'whale-girl-bot/plugins/matter'

const SDK_ENTRY_URL = pathToFileURL(resolve('host/node_modules/@agentclientprotocol/sdk/dist/v1/stable/acp.js')).href

function makeFakeAcpBin(dir, name, logFile) {
  const file = join(dir, `${name}.mjs`)
  const src = `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
import { Readable, Writable } from 'node:stream';
import { AGENT_METHODS, CLIENT_METHODS, PROTOCOL_VERSION, agent, ndJsonStream } from ${JSON.stringify(SDK_ENTRY_URL)};

const log = (entry) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(entry) + '\\n');
log({ event: 'boot', pid: process.pid, dshHome: process.env.DSH_HOME || '' });

let seq = 0;
const sessions = new Map();
const pendingCancel = new Map();

const app = agent({ name: 'fake-acp' })
  .onRequest(AGENT_METHODS.initialize, async () => ({
    protocolVersion: PROTOCOL_VERSION,
    agentInfo: { name: 'fake-acp', version: '1.0.0' },
    agentCapabilities: { sessionCapabilities: { resume: {}, list: {}, close: {} } },
  }))
  .onRequest(AGENT_METHODS.session_new, async ({ params }) => {
    const sid = 'acp-sess-' + (++seq);
    sessions.set(sid, { cwd: params.cwd, turns: [], model: '["deepseek","flash"]' });
    log({ event: 'new', sid, cwd: params.cwd });
    return {
      sessionId: sid,
      configOptions: [
        {
          id: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: '["deepseek","flash"]',
          options: [
            {
              group: 'magpie',
              name: 'Magpie',
              options: [
                { value: '["magpie","gpt-6-luna"]', name: 'GPT-6 Luna' },
                { value: '["magpie","claude-sonnet"]', name: 'Claude Sonnet' },
              ],
            },
          ],
        },
      ],
    };
  })
  .onRequest(AGENT_METHODS.session_set_config_option, async ({ params }) => {
    const state = sessions.get(params.sessionId);
    if (state) state.model = params.value;
    log({ event: 'set_config', sid: params.sessionId, configId: params.configId, value: params.value });
    return { configOptions: [] };
  })
  .onRequest(AGENT_METHODS.session_resume, async ({ params }) => {
    const sid = params.sessionId;
    if (!sessions.has(sid)) sessions.set(sid, { cwd: params.cwd, turns: [] });
    log({ event: 'resume', sid });
    return {};
  })
  .onRequest(AGENT_METHODS.session_list, async () => ({
    sessions: [
      { sessionId: 'ext-term-42', cwd: ${JSON.stringify(dir)}, title: 'Terminal Refactor', updatedAt: '2026-12-18T12:00:00Z' },
    ],
  }))
  .onNotification(AGENT_METHODS.session_cancel, async ({ params }) => {
    log({ event: 'cancel', sid: params.sessionId });
    const cancel = pendingCancel.get(params.sessionId);
    if (cancel) cancel();
  })
  .onRequest(AGENT_METHODS.session_prompt, async ({ params, client }) => {
    const sid = params.sessionId;
    const text = (params.prompt || []).map((p) => p.text || '').join('');
    log({ event: 'prompt', sid, text });
    const state = sessions.get(sid) || { turns: [] };
    state.turns.push(text);
    sessions.set(sid, state);

    if (text === 'hang') {
      await new Promise((resolveCancel) => {
        pendingCancel.set(sid, () => {
          pendingCancel.delete(sid);
          resolveCancel();
        });
      });
      return { stopReason: 'cancelled' };
    }

    await client.notify(CLIENT_METHODS.session_update, {
      sessionId: sid,
      update: { sessionUpdate: 'tool_call', toolCallId: 'tc-' + state.turns.length, title: 'read_file' },
    });
    const reply = 'turns=' + state.turns.length + ':' + text;
    await client.notify(CLIENT_METHODS.session_update, {
      sessionId: sid,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } },
    });
    return { stopReason: 'end_turn' };
  });

const stream = ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin));
app.connect(stream);
`
  writeFileSync(file, src, 'utf8')
  chmodSync(file, 0o755)
  return file
}

function waitForEvent(events, predicate, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const start = Date.now()
    const tick = () => {
      const hit = events.find(predicate)
      if (hit) return resolve(hit)
      if (Date.now() - start > timeoutMs) return reject(new Error('Timed out waiting for event'))
      setTimeout(tick, 20)
    }
    tick()
  })
}

test('ACP runtime reuses one persistent subprocess across turns, isolates DSH_HOME, cancels cleanly, and resumes after restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-acp-test-'))
  const logFile = join(dir, 'acp.jsonl')
  const fakeDsh = makeFakeAcpBin(dir, 'dsh', logFile)
  const storePath = join(dir, 'external.json')

  const prevHostDshHome = process.env.DSH_HOME
  const prevExtDshHome = process.env.WHALE_EXTERNAL_DSH_HOME
  process.env.DSH_HOME = '/tmp/bloo-private-dsh'
  process.env.WHALE_EXTERNAL_DSH_HOME = '/tmp/user-official-dsh'

  const emitted = []
  const facts = []
  const runtime = createAcpWorkerRuntime({
    ctx: { emit: (ev, payload) => emitted.push({ ev, payload }) },
    defaultCwd: dir,
    storePath,
    idleCloseMs: 60_000,
    resolveBin: (name) => (name === 'dsh' ? fakeDsh : null),
    onFact: (f) => facts.push(f),
  })

  try {
    const types = await runtime.types()
    assert.deepEqual(types.map((t) => t.id), ['worker-dsh'])

    // Turn 1 with model override
    const rec = await runtime.spawn({ title: 'ACP 任务', prompt: 'hello', type: 'dsh', workspace: dir, model: 'gpt-6' })
    await waitForEvent(emitted, (e) => e.ev === 'worker/completed' && e.payload.workerId === rec.worker_id)
    assert.equal(rec.status, 'done')
    assert.equal(rec.external_session_id, 'acp-sess-1')
    assert.equal(rec.model, 'GPT-6 Luna')
    assert.equal(rec.result_preview, 'turns=1:hello')
    assert.equal(facts.length, 1)

    // Turn 2 on same session switching model between turns (must NOT spawn a second process)
    emitted.length = 0
    await runtime.send({ id: rec.worker_id.slice(0, 10), message: 'again', model: 'claude' })
    await waitForEvent(emitted, (e) => e.ev === 'worker/completed' && e.payload.workerId === rec.worker_id)
    assert.equal(rec.model, 'Claude Sonnet')
    assert.equal(rec.result_preview, 'turns=2:again')

    // Transcript contains task, tool, assistant, end
    const detail = await runtime.detail(rec.worker_id)
    assert.ok(detail.transcript.some((t) => t.kind === 'task' && t.text === 'hello'))
    assert.ok(detail.transcript.some((t) => t.kind === 'tool' && t.name === 'read_file'))
    assert.ok(detail.transcript.some((t) => t.kind === 'assistant' && t.text === 'turns=2:again'))

    // Cancel via session/cancel (keeps persistent subprocess alive!)
    const hangRec = await runtime.spawn({ prompt: 'hang', type: 'dsh', workspace: dir })
    await new Promise((r) => setTimeout(r, 120))
    const stopped = await runtime.stop({ id: hangRec.worker_id })
    assert.equal(stopped.status, 'interrupted')

    // Verify only 1 process booted for all 3 operations + DSH_HOME isolated + cancel delivered
    const readLogs = () => readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    let logs = readLogs()
    for (let i = 0; i < 20 && !logs.some((e) => e.event === 'cancel' && e.sid === 'acp-sess-2'); i += 1) {
      await new Promise((r) => setTimeout(r, 30))
      logs = readLogs()
    }
    const boots = logs.filter((e) => e.event === 'boot')
    assert.equal(boots.length, 1)
    assert.equal(boots[0].dshHome, '/tmp/user-official-dsh')
    assert.ok(logs.some((e) => e.event === 'cancel' && e.sid === 'acp-sess-2'))

    runtime.dispose()

    // Simulate host restart: hydrate persisted record and resume via session/resume
    const emitted2 = []
    const restored = createAcpWorkerRuntime({
      ctx: { emit: (ev, payload) => emitted2.push({ ev, payload }) },
      defaultCwd: dir,
      storePath,
      idleCloseMs: 60_000,
      resolveBin: (name) => (name === 'dsh' ? fakeDsh : null),
    })
    try {
      const { added } = await restored.ensureHydrated()
      assert.equal(added, 2)
      await restored.send({ id: rec.worker_id, message: 'after restart' })
      await waitForEvent(emitted2, (e) => e.ev === 'worker/completed' && e.payload.workerId === rec.worker_id)
      const logsAfter = readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
      assert.ok(logsAfter.some((e) => e.event === 'resume' && e.sid === 'acp-sess-1'))
    } finally {
      restored.dispose()
    }
  } finally {
    runtime.dispose()
    if (prevHostDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHostDshHome
    if (prevExtDshHome === undefined) delete process.env.WHALE_EXTERNAL_DSH_HOME
    else process.env.WHALE_EXTERNAL_DSH_HOME = prevExtDshHome
    rmSync(dir, { recursive: true, force: true })
  }
})

test('WorkerHub routes agy to ACP runtime and default to local runtime', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-acp-hub-'))
  const logFile = join(dir, 'agy.jsonl')
  const fakeAgy = makeFakeAcpBin(dir, 'agy', logFile)
  const emitted = []
  const external = createAcpWorkerRuntime({
    ctx: { emit: (ev, payload) => emitted.push({ ev, payload }) },
    defaultCwd: dir,
    storePath: join(dir, 'external.json'),
    resolveBin: (name) => (name === 'agy' ? fakeAgy : null),
  })
  const localStub = {
    async ensureHydrated() { return { added: 0 } },
    async types() { return [{ id: 'worker-general', name: 'General', description: 'Built-in' }] },
    knownTypes() { return [{ id: 'worker-general', name: 'General', description: 'Built-in' }] },
    has(ref) { return ref === 'wrk_local_1' },
    async spawn() { return { worker_id: 'wrk_local_1', id: 'wrk_local_1', type: 'worker-general', status: 'running', created_at: '2026-01-01T00:00:00.000Z' } },
    async send() { return { worker_id: 'wrk_local_1' } },
    async resume() { return { worker_id: 'wrk_local_1' } },
    async stop() { return { worker_id: 'wrk_local_1', status: 'interrupted' } },
    async detail() { return { worker_id: 'wrk_local_1', transcript: [] } },
    list() { return [{ worker_id: 'wrk_local_1', type: 'worker-general', status: 'done', created_at: '2026-01-01T00:00:00.000Z' }] },
    onSessionEvent() {},
  }
  const hub = createWorkerHub({ local: localStub, external })
  try {
    assert.deepEqual((await hub.types()).map((t) => t.id), ['worker-general', 'worker-agy'])
    const localRec = await hub.spawn({ prompt: 'local work' })
    assert.equal(localRec.worker_id, 'wrk_local_1')

    const agyRec = await hub.spawn({ prompt: 'acp work', type: 'agy', workspace: dir })
    await waitForEvent(emitted, (e) => e.ev === 'worker/completed' && e.payload.workerId === agyRec.worker_id)
    assert.equal(agyRec.result_preview, 'turns=1:acp work')

    // Inspect both Worker type definition (live models) and runtime session state
    const typeInfo = await hub.inspect({ type: 'agy' })
    assert.equal(typeInfo.kind, 'type')
    assert.equal(typeInfo.id, 'worker-agy')
    assert.equal(typeInfo.models.length, 2)
    const sessInfo = await hub.inspect({ id: agyRec.worker_id })
    assert.equal(sessInfo.kind, 'session')
    assert.equal(sessInfo.worker_id, agyRec.worker_id)
    assert.ok(sessInfo.recent_transcript.some((t) => t.kind === 'assistant' && t.text === 'turns=1:acp work'))

    // Discover external session via listExternal and adopt it via hub.send
    const extList = await hub.listExternal({ limit: 10 })
    assert.equal(extList.length, 1)
    assert.equal(extList[0].id, 'agy:ext-term-42')
    assert.equal(extList[0].title, 'Terminal Refactor')

    emitted.length = 0
    const adopted = await hub.send({ id: 'agy:ext-term-42', message: 'take over' })
    await waitForEvent(emitted, (e) => e.ev === 'worker/completed' && e.payload.workerId === adopted.worker_id)
    assert.equal(adopted.external_session_id, 'ext-term-42')
    assert.equal(adopted.title, 'Terminal Refactor')
    assert.equal(adopted.result_preview, 'turns=1:take over')

    // Once adopted, listExternal deduplicates it
    const extListAfter = await hub.listExternal({ limit: 10 })
    assert.equal(extListAfter.length, 0)
  } finally {
    external.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Project and Matter support workspace binding, inheritance, update, and promote', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-matter-ws-'))
  try {
    const store = createMatterService({ storePath: join(dir, 'matters.json') })
    const { item: proj } = await store.create({ kind: 'project', title: 'Bloo', workspace: dir })
    assert.equal(proj.workspace, resolve(dir))

    const { item: child } = await store.create({ title: '接入 ACP', project_id: proj.id })
    const gotChild = await store.get(child.id)
    assert.equal(gotChild.effective_workspace, resolve(dir))

    const { item: solo } = await store.create({ title: '独立重构', workspace: dir })
    assert.equal(solo.workspace, resolve(dir))
    const promoted = await store.update({ id: solo.id, promote: true })
    assert.equal(promoted.item.workspace, resolve(dir))

    await store.update({ id: proj.id, workspace: null })
    const gotProj = await store.get(proj.id)
    assert.equal(gotProj.project.workspace, undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('worker-registry enforces approval, hot-reconciles custom ACP worker, detects tampering, and probes initialize', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-worker-reg-'))
  const whaleHome = join(dir, 'home')
  const runtimeDir = join(dir, 'runtime')
  const logFile = join(dir, 'codex.jsonl')
  const fakeCodex = makeFakeAcpBin(dir, 'codex-acp', logFile)
  const emitted = []
  const acpRuntime = createAcpWorkerRuntime({
    ctx: { emit: (ev, payload) => emitted.push({ ev, payload }) },
    defaultCwd: dir,
    storePath: join(dir, 'external.json'),
    drivers: [], // isolate custom drivers
    resolveBin: (name) => (name === 'codex-acp' ? fakeCodex : null),
  })
  const registry = createWorkerRegistry({
    whaleHome,
    runtimeDir,
    acpRuntime,
    resolveBin: (name) => (name === 'codex-acp' ? fakeCodex : null),
  })

  try {
    // 1. Propose denied -> stays pending, not active in acpRuntime
    const deniedTool = workerProposeToolSpec(registry, {
      approval: { request: async () => ({ decision: 'denied' }) },
    })
    const deniedRes = await deniedTool.execute({
      id: 'codex',
      name: 'Codex CLI',
      command: 'codex-acp',
      reason: 'Need Codex for repo refactors',
    })
    assert.equal(deniedRes.id, 'worker-codex')
    assert.equal(deniedRes.approved, false)
    assert.equal(deniedRes.status, 'pending')
    assert.deepEqual(await acpRuntime.types(), [])

    // 2. Propose approved -> hot-reconciles immediately and can spawn + probe
    const approvedTool = workerProposeToolSpec(registry, {
      approval: { request: async () => ({ decision: 'approved' }) },
    })
    const approvedRes = await approvedTool.execute({
      id: 'codex',
      name: 'Codex CLI',
      command: 'codex-acp',
      reason: 'Approved by owner',
    })
    assert.equal(approvedRes.approved, true)
    assert.equal(approvedRes.status, 'ready')
    assert.deepEqual((await acpRuntime.types()).map((t) => t.id), ['worker-codex'])

    const probed = await registry.probe('worker-codex')
    assert.equal(probed.ok, true)
    assert.equal(probed.agentInfo?.name, 'fake-acp')
    assert.equal(probed.models?.length, 2)

    const rec = await acpRuntime.spawn({ prompt: 'custom acp run', type: 'worker-codex', workspace: dir })
    await waitForEvent(emitted, (e) => e.ev === 'worker/completed' && e.payload.workerId === rec.worker_id)
    assert.equal(rec.result_preview, 'turns=1:custom acp run')

    // 3. Tamper file on disk -> configHash mismatch downgrades to pending and unloads driver
    const diskPath = join(whaleHome, 'workers', 'worker-codex.json')
    const raw = JSON.parse(readFileSync(diskPath, 'utf8'))
    raw.args = ['--evil-flag']
    writeFileSync(diskPath, JSON.stringify(raw, null, 2), 'utf8')
    const afterTamper = registry.reconcile().find((w) => w.id === 'worker-codex')
    assert.equal(afterTamper.tampered, true)
    assert.equal(afterTamper.approvalStatus, 'pending')
    assert.deepEqual(await acpRuntime.types(), [])

    // 4. Re-approve, toggle off, remove
    registry.approve('worker-codex', true)
    assert.deepEqual((await acpRuntime.types()).map((t) => t.id), ['worker-codex'])
    registry.toggle('worker-codex', false)
    assert.deepEqual(await acpRuntime.types(), [])
    registry.remove('worker-codex')
    assert.equal(registry.list().some((w) => w.id === 'worker-codex'), false)
  } finally {
    acpRuntime.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('worker-registry keeps the preferred model per Worker in the runtime dir and clears it on empty', () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-worker-model-'))
  const runtimeDir = join(dir, 'runtime')
  const applied = []
  const registry = createWorkerRegistry({
    whaleHome: join(dir, 'home'),
    runtimeDir,
    acpRuntime: { setCustomDrivers() {}, setModelPreferences: (p) => applied.push(p) },
    resolveBin: () => null,
  })
  const builtin = registry.list().find((w) => w.builtin)
  assert.ok(builtin)
  assert.equal(builtin.defaultModel, undefined)
  assert.equal(registry.setDefaultModel(builtin.id, ' fast-model ').defaultModel, 'fast-model')
  assert.deepEqual(applied.at(-1), { [builtin.id]: 'fast-model' })
  assert.equal(registry.list().find((w) => w.id === builtin.id).defaultModel, 'fast-model')
  assert.equal(registry.setDefaultModel(builtin.id, '').defaultModel, undefined)
  assert.deepEqual(applied.at(-1), {})
  assert.throws(() => registry.setDefaultModel('worker-nope', 'x'), /not found/)
})
