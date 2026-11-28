import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RemoteTarget, connectTarget, pairUrl, saveTargets, loadTargets, sanitizeTarget, unpairTarget } from '../../host/lib/remote.mjs'

const target = { label: 'mock', origin: 'http://mock.invalid', cookie: 'dsh-auth=fake' }
const rpc = value => ({ status: 200, json: async () => ({ result: { ok: true, value } }) })
const rejectRpc = code => ({ status: 200, json: async () => ({ result: { ok: false, error: { code, message: 'cursor 99 secret' } } }) })
const event = (seq, type, data = {}) => ({ type: 'event', event: { seq, type, data, time: seq * 1000 } })
const assistant = (seq, text) => event(seq, 'assistant/message', { message: { content: [{ type: 'text', text }] } })
function remote() {
  const r = new RemoteTarget(target)
  r.status = { connected: true, auth: 'ok' }; r.lastProbe = Date.now()
  r.shapes = { list: 'request', page: 'request', prompt: 'request' }
  return r
}
function mock(t, fn) {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : null
    const method = String(url).split('/api/')[1]
    const call = { url, options, method, body, request: body?.payload?.args?.request }
    calls.push(call)
    return fn(call)
  })
  return calls
}
function historyMock(t, records, { pageSize = 3, running = false } = {}) {
  return mock(t, ({ method, request }) => {
    if (method === 'session/list') return rpc({ items: [{ sessionId: 's', running,
      projections: { kind: 'sequenced', asOfSeq: records.length - 1, values: { title: 'work' } } }] })
    assert.equal(method, 'session/page')
    // Like the real host: a cut past the durable cursor is a bad request.
    if (request.throughSeq > records.length - 1) return rejectRpc('gateway/bad-request')
    const all = records.filter(r => r.event.seq <= request.throughSeq && (request.beforeSeq === undefined || r.event.seq < request.beforeSeq))
    return rpc({ records: all.slice(-pageSize), hasMore: all.length > pageSize })
  })
}

test('send and legacy say return acceptance, never poll history; preserve request and mode', async t => {
  const calls = mock(t, ({ method, request, options }) => {
    assert.ok(options.signal instanceof AbortSignal)
    if (method === 'session/list') return rpc({ items: [{ sessionId: 's' }] })
    assert.equal(method, 'session/prompt')
    assert.equal(request.requestId, 'stable'); assert.equal(request.mode, 'steer')
    return rpc({ accepted: true })
  })
  const r = remote()
  assert.deepEqual(await r.send('s', 'hello', { mode: 'steer', requestId: 'stable' }),
    { accepted: true, sent: true, sessionId: 's', requestId: 'stable', mode: 'steer' })
  const said = await r.say('s', 'hello', { mode: 'steer', requestId: 'stable', waitMs: 45_000 })
  assert.equal(said.waited, false); assert.equal(said.reply, '')
  assert.equal(calls.filter(c => c.method === 'session/page').length, 0)
})

test('create uses actual ordinary-session RPC, returns host-selected identity', async t => {
  mock(t, ({ method, request }) => {
    assert.equal(method, 'session/create')
    assert.deepEqual(request, { cwd: '/mock/work', sessionId: 'requested', agentPreset: 'standard' })
    return rpc({ sessionId: 'reused', agentPreset: 'standard' })
  })
  assert.equal((await remote().create({ cwd: '/mock/work', sessionId: 'requested', agentPreset: 'standard' })).sessionId, 'reused')
  await assert.rejects(remote().create({ cwd: '/x', workspaceId: 'w' }), /不能同时/)
})

test('readTurns walks every backward page, returns only terminal final text without truncation', async t => {
  const long = 'final result '.repeat(2000)
  const records = [event(0, 'turn/start', { turn: 1 }), assistant(1, 'starting'), event(2, 'tool/result'),
    assistant(3, long), event(4, 'turn/end', { turn: 1, reason: { kind: 'completed' } }),
    event(5, 'turn/start', { turn: 2 }), assistant(6, 'partial, not final')]
  const calls = historyMock(t, records, { pageSize: 2, running: true })
  const value = await remote().readTurns('s')
  assert.equal(value.turns.length, 1); assert.equal(value.turns[0].text, long)
  assert.equal(value.turns[0].assistantSeq, 3); assert.equal(value.turns[0].endSeq, 4)
  assert.equal(value.turns[0].turn, 1); assert.equal(value.turns[0].final, true)
  assert.equal(value.running, true); assert.equal(value.throughSeq, 6)
  const pages = calls.filter(c => c.method === 'session/page' && c.request.maxMessages !== 1)
  assert.equal(pages.length, 4)
  assert.ok(pages.every(c => c.request.throughSeq === 6))
})

test('a stale list watermark after a crash is corrected by probing the durable cursor', async t => {
  const records = [event(0, 'turn/start', { turn: 1 }), assistant(1, 'interim'), event(2, 'tool/call'), event(3, 'tool/result'), event(4, 'step/start')]
  mock(t, ({ method, request }) => {
    // The cached projection claims only seq 1 exists.
    if (method === 'session/list') return rpc({ items: [{ sessionId: 's', running: false, projections: { kind: 'cached', asOfSeq: 1 } }] })
    if (request.throughSeq > records.length - 1) return rejectRpc('gateway/bad-request')
    const all = records.filter(r => r.event.seq <= request.throughSeq && (request.beforeSeq === undefined || r.event.seq < request.beforeSeq))
    return rpc({ records: all.slice(-(request.maxMessages ?? 100)), hasMore: all.length > (request.maxMessages ?? 100) })
  })
  const r = remote()
  const value = await r.readTurns('s')
  assert.equal(value.throughSeq, 4)
  assert.deepEqual(value.open, { turn: 1, startSeq: 0, lastSeq: 4, text: 'interim' })
  assert.equal(value.cutSource, 'probed-cursor')
})

test('cursor probing does not mistake other RPC failures for the end of the log', async t => {
  mock(t, ({ method }) => method === 'session/list'
    ? rpc({ items: [{ sessionId: 's', projections: { asOfSeq: 0 } }] }) : rejectRpc('gateway/internal'))
  await assert.rejects(remote().readTurns('s'), err => err.code === 'gateway/internal' && !err.message.includes('secret'))
})

test('returns all ended turns by default; afterSeq and turn pagination never cap silently', async t => {
  const records = []
  for (let turn = 1; turn <= 25; turn++) {
    records.push(event(records.length, 'turn/start', { turn }))
    records.push(assistant(records.length, `result ${turn}`))
    records.push(event(records.length, 'turn/end', { turn, reason: { kind: 'completed' } }))
  }
  historyMock(t, records)
  const r = remote()
  assert.equal((await r.readTurns('s')).turns.length, 25)
  const page = await r.readTurns('s', { afterSeq: 2, offset: 1, limit: 2 })
  assert.deepEqual(page.turns.map(t => t.turn), [3, 4]); assert.equal(page.nextOffset, 3)
  assert.equal(page.hasMore, true)
  assert.equal((await r.readTurns('s', { afterSeq: 74 })).turns.length, 0)
})

test('failed, cancelled, empty and legacy error turns are never successful finals', async t => {
  historyMock(t, [event(0, 'turn/start', { turn: 1 }), assistant(1, 'partial'),
    event(2, 'turn/end', { turn: 1, reason: { kind: 'error', error: { message: 'secret should not leave' } } }),
    event(3, 'turn/start', { turn: 2 }), event(4, 'turn/end', { turn: 2, reason: { kind: 'aborted' } }),
    event(5, 'turn/start', { turn: 3 }), event(6, 'turn/error', { turn: 3 })])
  const { turns } = await remote().readTurns('s')
  assert.deepEqual(turns.map(t => t.outcome), ['error', 'aborted', 'error'])
  assert.ok(turns.every(t => !t.final)); assert.equal(turns[1].text, '')
  assert.ok(!JSON.stringify(turns).includes('secret'))
})

test('incomplete prefix or non-progressing pagination throws rather than acknowledging results', async t => {
  const cases = [
    { records: [event(2, 'turn/end', { turn: 1, reason: { kind: 'completed' } })], hasMore: false },
    { records: [], hasMore: true },
  ]
  mock(t, ({ method }) => method === 'session/list'
    ? rpc({ items: [{ sessionId: 's', projections: { asOfSeq: 2 } }] }) : rpc(cases.shift()))
  await assert.rejects(remote().readTurns('s'), { kind: 'incomplete-history' })
  await assert.rejects(remote().readTurns('s'), { kind: 'incomplete-history' })
})

test('a turn left unclosed by a crash surfaces as interrupted and never as a final result', async t => {
  historyMock(t, [event(0, 'turn/start', { turn: 1 }), assistant(1, 'unfinished'),
    event(2, 'turn/start', { turn: 2 }), event(3, 'turn/end', { turn: 2, reason: { kind: 'completed' } })])
  const { turns, open } = await remote().readTurns('s')
  assert.deepEqual(turns.map(t => [t.outcome, t.final, t.endSeq]), [['interrupted-unclosed', false, 1], ['completed', true, 3]])
  assert.equal(open, null)
})

test('a trailing unclosed turn is reported as open, not as a result', async t => {
  historyMock(t, [event(0, 'turn/start', { turn: 1 }), assistant(1, 'interim'), event(2, 'tool/call')])
  const { turns, open } = await remote().readTurns('s')
  assert.equal(turns.length, 0)
  assert.deepEqual(open, { turn: 1, startSeq: 0, lastSeq: 2, text: 'interim' })
})

test('legacy read includes earlier messages across all pages', async t => {
  historyMock(t, [event(0, 'turn/start', { turn: 1 }), event(1, 'user/message', { content: [{ type: 'text', text: 'question' }] }),
    assistant(2, 'answer'), event(3, 'turn/end', { turn: 1, reason: { kind: 'completed' } })], { pageSize: 1 })
  assert.deepEqual((await remote().read('s')).messages.map(m => m.text), ['question', 'answer'])
})

test('derived sessions use durable parent address and cannot receive prompts', async t => {
  mock(t, ({ method, request }) => {
    if (method === 'session/list') return rpc({ items: [{ sessionId: 's', parentSessionId: 'p', origin: 'subagent', projections: { asOfSeq: -1 } }] })
    assert.equal(request.address.kind, 'subagent'); assert.equal(request.address.parentSessionId, 'p')
    if (request.throughSeq >= 0) return rejectRpc('gateway/bad-request') // empty log
    return rpc({ records: [], hasMore: false })
  })
  assert.equal((await remote().readTurns('s')).turns.length, 0)
  await assert.rejects(remote().send('s', 'hi'), /派生/)
})

test('RPC and network failures never expose remote messages, cookies or bearer URLs', async t => {
  mock(t, () => ({ status: 200, json: async () => ({ result: { ok: false, error: { code: 'session/not-found', message: 'dsh-auth=fake token=secret' } } }) }))
  await assert.rejects(remote().post('session/create', {}), e => e.code === 'session/not-found' && !/fake|secret/.test(String(e)))
  t.mock.restoreAll()
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('http://bad/?token=secret cookie=fake') })
  await assert.rejects(remote().post('session/create', {}), e => e.kind === 'unreachable' && !/secret|fake/.test(String(e)) && !e.cause)
})

test('turns aggregate adapter usage once per step and distinguish partial and missing accounting', async t => {
  const usage = { inputTokens: 9, outputTokens: 3, totalTokens: 16, cacheReadTokens: 4, private: 'not-accounting' }
  historyMock(t, [
    event(0, 'turn/start', { turn: 1 }),
    event(1, 'step/start', { turn: 1, step: 1 }),
    event(2, 'assistant/message', { turn: 1, step: 1, usage }),
    event(3, 'step/end', { turn: 1, step: 1, usage }),
    event(4, 'step/start', { turn: 1, step: 2 }),
    event(5, 'step/end', { turn: 1, step: 2, usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 } }),
    event(6, 'step/start', { turn: 1, step: 3 }),
    event(7, 'turn/end', { turn: 1, reason: { kind: 'completed' } }),
    event(8, 'turn/start', { turn: 2 }),
    event(9, 'step/start', { turn: 2, step: 1 }),
    event(10, 'turn/end', { turn: 2, reason: { kind: 'error' } }),
  ])
  const { turns } = await remote().readTurns('s', { afterSeq: -1 })
  assert.deepEqual(turns[0].usage, { steps: 3, meteredSteps: 2, tokens: { inputTokens: 10, outputTokens: 5, totalTokens: 19 } })
  assert.equal(turns[0].durationMs, 7000)
  assert.deepEqual(turns[1].usage, { steps: 1, meteredSteps: 0, tokens: {} })
  assert.equal(turns[1].final, false)
})

test('requests have default bounded timeout and caller abort propagation', async t => {
  const keepAlive = setTimeout(() => {}, 1000)
  t.after(() => clearTimeout(keepAlive))
  t.mock.method(globalThis, 'fetch', (_url, { signal }) => new Promise((_resolve, reject) => {
    if (signal.aborted) reject(signal.reason)
    else signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  }))
  const r = new RemoteTarget({ ...target, timeoutMs: 10 })
  await assert.rejects(r.post('session/list', {}), { name: 'TimeoutError' })
  const c = new AbortController(); c.abort()
  await assert.rejects(remote().post('session/list', {}, c.signal), { name: 'AbortError' })
})

test('cache refreshes credentials after re-pair/update and UI sanitizes metadata', async t => {
  const calls = mock(t, ({ method }) => {
    if (method === 'session/list') return rpc({ items: [] })
    return rpc({})
  })
  const first = await connectTarget({ ...target, origin: 'http://cache.invalid', cookie: 'dsh-auth=old' })
  const next = await connectTarget({ ...target, origin: 'http://cache.invalid', cookie: 'dsh-auth=new' })
  assert.notEqual(first, next)
  assert.equal(calls.filter(c => c.method === 'session/list').at(-1).options.headers.cookie, 'dsh-auth=new')
  assert.deepEqual(Object.keys(sanitizeTarget(target)), ['label', 'origin', 'pairedAt', 'expiresAt'])
})

test('pair, load and unpair stay compatible using temporary state only', async t => {
  const home = await mkdtemp(join(tmpdir(), 'wg-remote-test-'))
  mock(t, ({ body, method, options }) => {
    assert.ok(options.signal)
    if (!body) return { status: 302, headers: { getSetCookie: () => ['dsh-auth=mock-cookie; Max-Age=100'] } }
    return rpc(method === 'session/list' ? { items: [] } : {})
  })
  const paired = await pairUrl('http://pair.invalid/?token=mock-token', { home })
  assert.equal(paired.target.origin, 'http://pair.invalid')
  assert.equal((await loadTargets(home)).length, 1)
  assert.equal((await stat(join(home, 'whale-girl', 'targets.json'))).mode & 0o777, 0o600)
  assert.deepEqual(await unpairTarget('http://pair.invalid', home), [])
  assert.equal((await loadTargets(home)).length, 0)
})

test('storage failure is reported, not silently acknowledged', async () => {
  const home = await mkdtemp(join(tmpdir(), 'wg-remote-storage-'))
  await writeFile(join(home, 'whale-girl'), 'not a directory')
  await assert.rejects(saveTargets([target], home), { kind: 'storage' })
})
