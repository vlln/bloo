import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMemoryCqrsService, handleMemoryHttp } from 'whale-girl-bot/plugins/memory'
import { createMatterService } from 'whale-girl-bot/plugins/matter'
import { handlePersonaHttp } from 'whale-girl-bot/plugins/persona-whale'
import { handleWorkHttp } from 'whale-girl-bot/lib/work-http'
import { createRoutinesService } from 'whale-girl-bot/plugins/routines'

function makeHarness(deps, handlers = [handleWorkHttp]) {
  return async (method, pathAndQuery, body) => {
    const url = new URL(`http://127.0.0.1${pathAndQuery}`)
    let status = 0
    let raw = ''
    const res = {
      writeHead(code) { status = code },
      end(chunk) { raw += String(chunk ?? '') },
    }
    const req = { method }
    let handled = false
    for (const handler of handlers) {
      handled = await handler(req, res, url, {
        ...deps,
        readBody: async () => body,
      })
      if (handled) break
    }
    assert.equal(handled, true, `expected ${method} ${pathAndQuery} to be handled`)
    return { status, json: JSON.parse(raw) }
  }
}

test('M2 /whale/memory/cqrs/file reads and atomically writes MEMORY.md, notes, and topics while blocking path traversal', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-m2-mem-'))
  try {
    const memoryCqrs = createMemoryCqrsService({ rootDir: join(dir, 'memory') })
    const call = makeHarness({ memoryCqrs }, [handleMemoryHttp])

    // Read initial MEMORY.md
    const initial = await call('GET', '/whale/memory/cqrs/file?path=MEMORY.md')
    assert.equal(initial.status, 200)
    assert.equal(initial.json.ok, true)
    assert.equal(initial.json.path, 'MEMORY.md')

    // Write MEMORY.md and read back
    const savedHot = await call('POST', '/whale/memory/cqrs/file', {
      path: 'MEMORY.md',
      content: '# MEMORY\n\n- [rule] keep it concise\n',
    })
    assert.equal(savedHot.status, 200)
    assert.match(savedHot.json.content, /keep it concise/)

    // Write & read a note and a topic
    const savedNote = await call('POST', '/whale/memory/cqrs/file', {
      path: 'notes/2026-11-29.md',
      content: '# 2026-11-29\n\n- finished left-to-right tree UI\n',
    })
    assert.equal(savedNote.status, 200)
    const readNote = await call('GET', '/whale/memory/cqrs/file?path=notes%2F2026-11-29.md')
    assert.equal(readNote.status, 200)
    assert.match(readNote.json.content, /left-to-right tree UI/)

    const savedTopic = await call('POST', '/whale/memory/cqrs/file', {
      path: 'topics/frontend.md',
      content: '# Frontend\n',
    })
    assert.equal(savedTopic.status, 200)

    // A save based on a stale hash is refused with the latest content instead of overwriting her update.
    const loaded = await call('GET', '/whale/memory/cqrs/file?path=notes%2F2026-11-29.md')
    await call('POST', '/whale/memory/cqrs/file', { path: 'notes/2026-11-29.md', content: '# 2026-11-29\n\n- consolidated by her\n' })
    const stale = await call('POST', '/whale/memory/cqrs/file', {
      path: 'notes/2026-11-29.md', content: '# mine\n', baseHash: loaded.json.hash,
    })
    assert.equal(stale.status, 409)
    assert.equal(stale.json.conflict, true)
    assert.match(stale.json.content, /consolidated by her/)
    const fresh = await call('POST', '/whale/memory/cqrs/file', {
      path: 'notes/2026-11-29.md', content: '# mine\n', baseHash: stale.json.hash,
    })
    assert.equal(fresh.status, 200)
    const hotNow = await call('GET', '/whale/memory/cqrs/file?path=MEMORY.md')
    const staleHot = await call('POST', '/whale/memory/cqrs/file', { path: 'MEMORY.md', content: '# x\n', baseHash: 'not-the-hash' })
    assert.equal(staleHot.status, 409)
    assert.equal((await call('POST', '/whale/memory/cqrs/file', { path: 'MEMORY.md', content: hotNow.json.content, baseHash: hotNow.json.hash })).status, 200)

    // The snapshot lists every daily note (the Library shows older ones behind a fold).
    for (let d = 1; d <= 20; d += 1) {
      await call('POST', '/whale/memory/cqrs/file', { path: `notes/2026-10-${String(d).padStart(2, '0')}.md`, content: '# n\n' })
    }
    assert.equal((await call('GET', '/whale/memory/cqrs')).json.notes.length, 21)

    // Snapshot lists them
    const snap = await call('GET', '/whale/memory/cqrs')
    assert.equal(snap.status, 200)
    assert.ok(snap.json.notes.some((n) => n.name === '2026-11-29.md'))
    assert.ok(snap.json.topics.some((t) => t.name === 'frontend.md'))

    // Path traversal & invalid paths must be rejected with 400
    for (const bad of ['../secret.md', 'notes/../../etc/passwd', 'notes/foo.txt', '/etc/passwd', '']) {
      const rGet = await call('GET', `/whale/memory/cqrs/file?path=${encodeURIComponent(bad)}`)
      assert.equal(rGet.status, 400, `GET should reject ${bad}`)
      const rPost = await call('POST', '/whale/memory/cqrs/file', { path: bad, content: 'x' })
      assert.equal(rPost.status, 400, `POST should reject ${bad}`)
    }

    // Missing file returns 404
    const missing = await call('GET', '/whale/memory/cqrs/file?path=notes%2Fmissing.md')
    assert.equal(missing.status, 404)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('concurrent cold reads wait for worker session recovery and retry a failed list', async () => {
  const { createLocalDshWorkerRuntime } = await import('whale-girl-bot/plugins/worker/local-runtime')
  let attempts = 0
  const sessionController = {
    async list() {
      attempts++
      if (attempts === 1) throw new Error('worker store unavailable')
      return [{ sessionId: 'whale-worker-20261206-010203-ab12cd', updatedAt: 1 }]
    },
    async events() {
      await new Promise(resolve => setImmediate(resolve))
      return { records: [
        { event: { seq: 1, time: 1000, type: 'user/message', data: { content: [{ type: 'text', text: 'Summarize' }] } } },
        { event: { seq: 2, time: 1100, type: 'turn/start', data: {} } },
      ] }
    },
  }
  const localWorkers = createLocalDshWorkerRuntime({ ctx: { sessionController } })
  const call = makeHarness({ localWorkers })
  const failed = await call('GET', '/whale/agents')
  assert.ok(failed.status >= 500)
  assert.match(failed.json.error, /worker store unavailable/)
  const [agents, workers] = await Promise.all([call('GET', '/whale/agents'), call('GET', '/whale/workers')])
  assert.ok(agents.json.agents.some(a => a.id === 'worker:wrk_ab12cd'))
  assert.equal(workers.json.workers[0].worker_id, 'wrk_ab12cd')
  assert.equal(attempts, 2)
})

test('M2 /whale/agents, /whale/schedules, and /whale/artifacts read from matters & routines', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-m2-matters-http-'))
  try {
    const store = new Map()
    const schedule = {
      async create(req) {
        const id = `sch-${store.size + 1}`
        const rec = { id, title: req.title, status: 'active', active: true, rrule: req.timing?.rrule }
        store.set(id, rec)
        return rec
      },
      async catalog() {
        return { items: [...store.values()] }
      },
      async edit(req) {
        const rec = store.get(req.id)
        if (!rec) throw new Error('not found')
        if (req.action === 'delete') {
          store.delete(req.id)
          return { deleted: true, id: req.id }
        }
        const nextActive = typeof req.patch?.active === 'boolean' ? req.patch.active : req.active
        if (typeof nextActive === 'boolean') {
          rec.active = nextActive
          rec.status = nextActive ? 'active' : 'paused'
        }
        return rec
      },
    }
    const matters = createMatterService({ storePath: join(dir, 'matters.json'), schedule })
    const reportPath = join(dir, 'brief.md')
    writeFileSync(reportPath, '# Daily Brief\nAll clear.\n', 'utf8')
    const { item: createdMatter } = await matters.create({
      kind: 'matter',
      title: 'Daily Brief',
      when: '2026-12-12T17:00',
      schedule: { rrule: 'FREQ=DAILY;BYHOUR=17;BYMINUTE=0' },
    })
    await matters.update({
      id: createdMatter.id,
      deliver: { summary: 'Today brief', refs: [reportPath] },
    })

    // 「后台」: routines group under the Agent they name; HEAD's own wakeups include scheduled matters.
    const routines = createRoutinesService()
    routines.register({ key: 'heartbeat', agent: { id: 'head' }, title: '心跳', description: '安静半小时后给她一次自主响应的机会', run: async () => 'ok' })
    routines.register({ key: 'memory:capture', agent: { id: 'memory', title: '记忆整理' }, run: async () => 'ok' })
    routines.register({ key: 'memory:semantic', agent: { id: 'memory', title: '记忆整理' }, run: async () => { throw new Error('model refused') } })
    routines.register({ key: 'dream', run: async () => 'ok' })
    routines.setEnabled('memory:capture', false)
    await routines.trigger('memory:semantic')
    const agentsCall = makeHarness({ matters, routines, headState: () => ({ running: true, lastActiveAt: '2026-12-06T00:00:00.000Z' }) })
    const agents = await agentsCall('GET', '/whale/agents')
    assert.equal(agents.status, 200)
    assert.deepEqual(agents.json.agents.map((a) => [a.id, a.kind]), [['head', 'head'], ['memory', 'system'], ['dream', 'system']],
      'HEAD first, heartbeat folds into HEAD, an Agent without a declared owner stands alone under its key')
    assert.equal(agents.json.agents[0].status, 'running')
    const memoryAgent = agents.json.agents[1]
    assert.deepEqual([memoryAgent.title, memoryAgent.status, memoryAgent.enabled], ['记忆整理', 'failed', true])

    const head = await agentsCall('GET', '/whale/agents/detail?id=head')
    assert.equal(head.status, 200)
    assert.deepEqual(head.json.wakeups.map((w) => w.id), ['messages', 'routine:heartbeat', 'schedules', 'worker-reports'])
    const beat = head.json.wakeups[1]
    assert.deepEqual([beat.title, beat.enabled, beat.toggle], ['心跳', true, 'routine'])
    assert.equal(head.json.wakeups[2].count, 1, 'the active schedule of the active matter wakes HEAD')

    const memory = await agentsCall('GET', '/whale/agents/detail?id=memory')
    assert.deepEqual(memory.json.wakeups.map((w) => [w.key, w.enabled]), [['memory:capture', false], ['memory:semantic', true]])
    assert.equal(memory.json.wakeups[1].error, 'model refused', 'the failure reason reaches the panel verbatim')
    assert.deepEqual(memory.json.runs.map((r) => [r.key, r.status]), [['memory:semantic', 'failed']])

    assert.equal((await agentsCall('GET', '/whale/agents/detail?id=nobody')).status, 404)
    assert.equal((await agentsCall('GET', '/whale/agents/detail?id=worker:wrk_none')).status, 404)
    assert.equal((await agentsCall('GET', '/whale/agents/detail')).status, 400)

    // Global schedules & artifacts aggregation backed by matters
    const schedRes = await agentsCall('GET', '/whale/schedules')
    assert.equal(schedRes.status, 200)
    assert.equal(schedRes.json.schedules.length, 1)

    const artRes = await agentsCall('GET', '/whale/artifacts?limit=10')
    assert.equal(artRes.status, 200)
    assert.equal(artRes.json.artifacts.length, 1)
    assert.equal(artRes.json.artifacts[0].name, 'brief.md')

    const readArt = await agentsCall('GET', `/whale/artifacts/read?path=${encodeURIComponent(reportPath)}`)
    assert.equal(readArt.status, 200)
    assert.match(readArt.json.content, /All clear/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('M2 /whale/persona reads/writes IDENTITY.md and SOUL.md safely, and /whale/system-summary lists routines, workers & skills', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-m2-persona-'))
  try {
    const routines = createRoutinesService({ statePath: join(dir, 'routines.json') })
    routines.register({ key: 'memory:capture', run: async () => 'ok' })
    await routines.trigger('memory:capture', {}, 'head/rotated')
    const localWorkers = {
      list: () => [{ worker_id: 'wrk_1', label: 'Search Worker', status: 'running', task: 'Fetch AI news' }],
    }
    const call = makeHarness({ personaDir: dir, routines, localWorkers }, [handlePersonaHttp, handleWorkHttp])

    const wId = await call('POST', '/whale/persona', {
      file: 'IDENTITY.md',
      content: '# 鲸鱼娘\n\n常驻在桌面的个人助手。\n',
    })
    assert.equal(wId.status, 200)
    const wSafety = await call('POST', '/whale/persona', {
      file: 'SAFETY.md',
      content: '# 尝试覆写安全层\n',
    })
    assert.equal(wSafety.status, 400)
    const wRuntime = await call('POST', '/whale/persona', {
      file: 'RUNTIME.md',
      content: '# 尝试覆写运行层\n',
    })
    assert.equal(wRuntime.status, 400)
    const wValues = await call('POST', '/whale/persona', {
      file: 'VALUES.md',
      content: '# 价值\n\n事实优先，说真话。\n',
    })
    assert.equal(wValues.status, 200)
    const wSoul = await call('POST', '/whale/persona', {
      file: 'SOUL.md',
      content: '# 性格\n\n干脆利落。\n',
    })
    assert.equal(wSoul.status, 200)

    const readRes = await call('GET', '/whale/persona')
    assert.equal(readRes.status, 200)
    assert.equal(readRes.json.summary, '常驻在桌面的个人助手。')
    assert.equal(readRes.json.world, undefined)
    assert.match(readRes.json.values, /事实优先/)
    assert.match(readRes.json.soul, /干脆利落/)

    const badPersona = await call('POST', '/whale/persona', { file: '../evil.md', content: 'x' })
    assert.equal(badPersona.status, 400)

    const sysRes = await call('GET', '/whale/system-summary')
    assert.equal(sysRes.status, 200)
    assert.equal(sysRes.json.routines.length, 1)
    assert.equal(sysRes.json.routines[0].name, 'memory:capture')
    assert.equal(sysRes.json.routines[0].lastStatus, 'done')
    assert.equal(sysRes.json.routines[0].enabled, true)
    assert.match(sysRes.json.routines[0].lastRunAt, /^\d{4}-\d{2}-\d{2}T/)

    const off = await call('POST', '/whale/routines/toggle', { key: 'memory:capture', enabled: false })
    assert.equal(off.status, 200)
    assert.deepEqual([off.json.key, off.json.enabled], ['memory:capture', false])
    await routines.trigger('memory:capture')
    const afterOff = await call('GET', '/whale/system-summary')
    assert.equal(afterOff.json.routines[0].enabled, false)
    assert.equal(afterOff.json.routines[0].lastStatus, 'done', 'skipped triggers do not count as runs')
    assert.equal((await call('POST', '/whale/routines/toggle', { key: 'nope', enabled: true })).status, 404)
    assert.equal((await call('POST', '/whale/routines/toggle', { key: 'memory:capture' })).status, 400)
    assert.equal(sysRes.json.workers.length, 1)
    assert.equal(sysRes.json.workers[0].id, 'wrk_1')
    assert.equal(sysRes.json.workers[0].status, 'running')
    assert.ok(Array.isArray(sysRes.json.skills))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('handleWorkHttp /whale/model-auth syncs active HEAD session via onSelectionChange on model switch', async () => {
  const saved = []
  const synced = []
  let storedKey = ''
  const modelAuth = {
    deepseekAccount: {
      getState: async () => ({ status: 'credential-stored', attempt: null }),
    },
    credentials: {
      describe: async (ref) => ({
        configured: ref === 'DEEPSEEK_API_KEY' && Boolean(storedKey),
        masked: storedKey ? 'sk-***' : '',
        source: storedKey ? 'store' : '',
      }),
      set: async (_ref, val) => { storedKey = val },
      unset: async () => { storedKey = '' },
    },
    agentDefaultModel: {
      currentSelection: () => saved.at(-1) || { provider: 'deepseek-official', model: 'deepseek-chat' },
      saveSelection: async (sel) => { saved.push(sel) },
    },
    llm: {
      listModels: async (prov) => prov === 'deepseek-account'
        ? [{ id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash' }]
        : [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }],
    },
    onSelectionChange: async (sel) => { synced.push(sel) },
    configEditor: {
      configuration: () => [{ entry: { id: 'llm-pi-ai', options: { name: '@deepseek-ai/dsh-llm-pi-ai' } }, override: {}, inherited: {} }],
      edit: async (_entry, mutate) => { mutate({}) },
    },
  }

  const call = (method, pathname, body) => new Promise((resolve) => {
    const req = { method, headers: {} }
    let status = 0
    let payload = ''
    const res = {
      writeHead(code) { status = code },
      end(chunk) { payload = String(chunk || ''); resolve({ status, json: JSON.parse(payload) }) },
    }
    void handleWorkHttp(req, res, new URL(`http://127.0.0.1${pathname}`), {
      readBody: async () => body,
      modelAuth,
    })
  })

  const selRes = await call('POST', '/whale/model-auth', {
    action: 'select_model',
    provider: 'deepseek-account',
    model: 'deepseek-flash',
  })
  assert.equal(selRes.status, 200)
  assert.deepEqual(saved.at(-1), { provider: 'deepseek-account', model: 'deepseek-flash' })
  assert.deepEqual(synced.at(-1), { provider: 'deepseek-account', model: 'deepseek-flash' })

  const keyRes = await call('POST', '/whale/model-auth', {
    action: 'set_api_key',
    protocol: 'anthropic-messages',
    apiKey: 'sk-test-1234',
    model: 'deepseek-chat',
  })
  assert.equal(keyRes.status, 200)
  // Unified provider (owner ruling 2026-12-05): every api-key protocol saves onto
  // whale-custom; deepseek-official belongs to the account OAuth path alone.
  assert.deepEqual(saved.at(-1), { provider: 'whale-custom', model: 'deepseek-chat' })
  assert.deepEqual(synced.at(-1), { provider: 'whale-custom', model: 'deepseek-chat' })
})

test('handleWorkHttp /whale/model-auth reports a failed credential read instead of calling it unset', async () => {
  const modelAuth = {
    credentials: {
      describe: async (ref) => {
        if (ref === 'WHALE_CUSTOM_API_KEY') throw new Error('keychain locked')
        return { configured: false }
      },
    },
    configEditor: { configuration: () => [] },
  }
  const res = await new Promise((resolve) => {
    let status = 0
    void handleWorkHttp({ method: 'GET', headers: {} }, {
      writeHead(code) { status = code },
      end(chunk) { resolve({ status, json: JSON.parse(String(chunk || '')) }) },
    }, new URL('http://127.0.0.1/whale/model-auth'), { readBody: async () => ({}), modelAuth })
  })
  assert.equal(res.status, 200)
  assert.equal(res.json.ready, false)
  assert.deepEqual(res.json.errors, ['WHALE_CUSTOM_API_KEY: keychain locked'])
})

test('handleWorkHttp /whale/model-auth returns the capabilities declared per custom model', async () => {
  const modelAuth = {
    credentials: { describe: async () => ({ configured: true, masked: 'sk-***' }) },
    configEditor: {
      configuration: () => [{
        entry: { id: 'llm-pi-ai', options: { name: '@deepseek-ai/dsh-llm-pi-ai' } },
        override: { providers: { 'whale-custom': { api: 'openai-completions', baseURL: 'http://x', models: [
          { id: 'vision', contextWindow: 128000, maxTokens: 32000, input: ['text', 'image'] },
          { id: 'plain', contextWindow: 64000, input: ['text'] },
        ] } } },
        inherited: {},
      }],
    },
  }
  const res = await new Promise((resolve) => {
    let status = 0
    void handleWorkHttp({ method: 'GET', headers: {} }, {
      writeHead(code) { status = code },
      end(chunk) { resolve({ status, json: JSON.parse(String(chunk || '')) }) },
    }, new URL('http://127.0.0.1/whale/model-auth'), { readBody: async () => ({}), modelAuth })
  })
  assert.deepEqual(res.json.apiKey.models, [
    { id: 'vision', contextWindow: 128000, maxTokens: 32000, input: ['text', 'image'] },
    { id: 'plain', contextWindow: 64000, input: ['text'] },
  ], 'the settings form can show what was saved instead of resetting it')
})

test('M2 /whale/workers lists active workers and /whale/workers/cancel stops a running worker', async () => {
  const workers = [
    {
      worker_id: 'wrk_demo1',
      status: 'running',
      running: true,
      driver: 'local',
      owner: { kind: 'goal', ref: 'goal-1' },
      created_at: '2026-12-03T00:00:00Z',
      completed_at: null,
      prompt_preview: '调研最新推理芯片价格',
      result_preview: null,
    },
  ]
  const localWorkers = {
    list: () => workers,
    stop: async ({ id }) => {
      const target = workers.find((w) => w.worker_id === id)
      if (!target) throw new Error(`Worker not found: ${id}`)
      target.status = 'interrupted'
      target.running = false
      target.completed_at = '2026-12-03T00:01:00Z'
      return { worker_id: target.worker_id, status: target.status }
    },
  }
  const call = makeHarness({ localWorkers })

  const listRes = await call('GET', '/whale/workers')
  assert.equal(listRes.status, 200)
  assert.equal(listRes.json.workers.length, 1)
  assert.equal(listRes.json.workers[0].worker_id, 'wrk_demo1')
  assert.equal(listRes.json.workers[0].running, true)
  assert.equal(listRes.json.workers[0].prompt_preview, '调研最新推理芯片价格')

  const cancelRes = await call('POST', '/whale/workers/cancel', { worker_id: 'wrk_demo1' })
  assert.equal(cancelRes.status, 200)
  assert.equal(cancelRes.json.status, 'interrupted')

  const afterRes = await call('GET', '/whale/workers')
  assert.equal(afterRes.json.workers[0].running, false)
  assert.equal(afterRes.json.workers[0].status, 'interrupted')

  const missingRes = await call('POST', '/whale/workers/cancel', { worker_id: 'wrk_nope' })
  assert.equal(missingRes.status, 404)
})

test('/whale/head/context reports HEAD token usage and context pressure, and surfaces read failures', async () => {
  const snapshot = {
    sessionId: 'whale-head-1', lastActiveAt: '2026-12-03T08:00:00Z', rotatedAt: '2026-12-03T00:00:00Z', windows: 3,
    tokenUsage: { uncachedInputTokens: 1200, outputTokens: 300, cacheReadTokens: 9000, cacheWriteTokens: 0 },
    contextPressure: { pressureTokens: 10200, projectedTokens: 10500, contextWindow: 128000 },
    contextBreakdown: { systemTokens: 2000, toolsTokens: 3000, messageTokens: 5000 },
  }
  const ok = await makeHarness({ readHeadContext: async () => snapshot })('GET', '/whale/head/context')
  assert.equal(ok.status, 200)
  assert.deepEqual(ok.json, { ok: true, ...snapshot })
  const broken = await makeHarness({ readHeadContext: async () => { throw new Error('projections timed out') } })('GET', '/whale/head/context')
  assert.equal(broken.status, 502)
  assert.match(broken.json.error, /projections timed out/)
  assert.equal((await makeHarness({})('GET', '/whale/head/context')).status, 503)
})

test('/whale/skills/read serves a loaded skill read-only by name, never an arbitrary path', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-skill-read-'))
  try {
    const skillFile = join(dir, 'SKILL.md')
    writeFileSync(skillFile, '---\nname: im\ndescription: Send IM messages\n---\n# IM\n\nRead one reference file.\n')
    const call = makeHarness({ listLiveSkills: async () => [{ id: 'im', name: 'im', description: 'Send IM messages', path: skillFile }, { id: 'v', name: 'virtual', description: '' }] })
    const ok = await call('GET', '/whale/skills/read?name=im')
    assert.equal(ok.status, 200)
    assert.deepEqual([ok.json.name, ok.json.description, ok.json.path], ['im', 'Send IM messages', skillFile])
    assert.equal(ok.json.content, '# IM\n\nRead one reference file.\n', 'frontmatter is stripped; name and description come separately')
    const unknown = await call('GET', `/whale/skills/read?name=${encodeURIComponent('../../etc/passwd')}`)
    assert.equal(unknown.status, 404)
    assert.match(unknown.json.error, /Loaded: im, virtual/)
    assert.equal((await call('GET', '/whale/skills/read?name=virtual')).status, 404)
    assert.equal((await call('GET', '/whale/skills/read')).status, 400)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
