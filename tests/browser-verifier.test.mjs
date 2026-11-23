import test from 'node:test'
import assert from 'node:assert/strict'
import { browserFailure, createBrowserTester, runBrowserTest, validateBrowserAction, verifyUI } from '../host/plugins/worker/verify-ui.mjs'
import { inspectDelivery } from '../host/plugins/worker/quality.mjs'

const passed = { findings: [], steps: 1, completed: true }
const tagged = (stage, reason, retryable) => Object.assign(new Error('private raw data'), { browserFailure: { stage, reason, retryable } })

test('browser diagnostics classify model, parse, startup and permanent failures without raw error text', () => {
  for (const [error, stage, expectedStage, retryable] of [
    [new SyntaxError('private response'), 'model_call', 'parse', true],
    [Object.assign(new Error('private'), { status: 503 }), 'model_call', 'model_call', true],
    [Object.assign(new Error('private'), { status: 429 }), 'model_call', 'model_call', true],
    [new TypeError('private'), 'model_call', 'model_call', true],
    [Object.assign(new Error('private'), { code: 'ECONNRESET' }), 'model_call', 'model_call', true],
    [Object.assign(new Error('private'), { killed: true }), 'container_launch', 'container_launch', true],
    [Object.assign(new Error('private'), { status: 401 }), 'model_call', 'model_call', false],
    [Object.assign(new Error('private'), { code: 'ENOENT' }), 'container_launch', 'container_launch', false],
    [Object.assign(new Error('private'), { stderr: 'Cannot connect to the Docker daemon: private' }), 'container_launch', 'container_launch', true],
    [tagged('app_ready', 'app_start_timeout', true), undefined, 'app_ready', true],
    [tagged('browser_launch', 'chromium_missing', false), undefined, 'browser_launch', false],
    [tagged('app_ready', 'app_exited', false), undefined, 'app_ready', false],
    [tagged('validation', 'invalid_action', true), undefined, 'validation', false],
  ]) {
    const diagnostic = browserFailure(error, stage)
    assert.equal(diagnostic.stage, expectedStage)
    assert.equal(diagnostic.retryable, retryable)
    assert.doesNotMatch(JSON.stringify(diagnostic), /private/)
  }
  const injected = browserFailure({ browserFailure: { stage: 'parse', reason: 'invalid_json', retryable: true,
    message: 'private', token: 'private', responseChars: 1e10, truncated: true } })
  assert.equal(injected.responseChars, 32_000)
  assert.equal(injected.truncated, true)
  assert.doesNotMatch(JSON.stringify(injected), /private/)
  assert.equal(browserFailure({ browserFailure: { stage: 'private', reason: 'private', retryable: true } }).retryable, false)
})

test('only a transiently failing browser tester is retried, exactly once', async () => {
  for (const error of [new SyntaxError('private'), Object.assign(new Error('private'), { status: 503 }),
    tagged('browser_launch', 'timeout', true), tagged('app_ready', 'app_start_timeout', true)]) {
    const calls = [0, 0, 0, 0, 0]
    const receipts = await Promise.all(calls.map((_, index) => runBrowserTest(index, async (diagnostic) => {
      diagnostic.stage = 'model_call'
      if (++calls[index] === 1 && index === 2) throw error
      return passed
    })))
    assert.deepEqual(calls, [1, 1, 2, 1, 1])
    assert.ok(receipts.every(({ completed }) => completed))
    assert.equal(receipts[2].diagnostics.length, 2)
    assert.equal(receipts[2].diagnostics[0].status, 'failed')
    assert.equal(receipts[2].diagnostics[1].status, 'ok')
    assert.equal(receipts[2].diagnostics[1].attempt, 2)
    assert.doesNotMatch(JSON.stringify(receipts), /private/)
  }
})

test('exhausted browser retries fail closed, while genuine findings and validation failures never retry', async () => {
  for (const [value, expectedCalls] of [
    [new SyntaxError('private'), 2],
    [Object.assign(new Error('private'), { status: 401 }), 1],
    [tagged('validation', 'invalid_findings', true), 1],
    [{ ...passed, findings: ['The Reveal button displays the wrong greeting.'] }, 1],
    [{ findings: ['No real interaction'], steps: 0, completed: false }, 1],
  ]) {
    let calls = 0
    const result = await runBrowserTest(0, async (diagnostic) => {
      calls++
      diagnostic.stage = 'model_call'
      if (value instanceof Error) throw value
      return value
    })
    assert.equal(calls, expectedCalls)
    assert.ok(result.findings.length)
    assert.equal(result.diagnostics.length, expectedCalls)
    assert.doesNotMatch(JSON.stringify(result), /private/)
    if (!(value instanceof Error) && value.completed) {
      assert.deepEqual(result.findings, value.findings)
      assert.equal(result.diagnostics[0].stage, 'finding')
    }
  }
})

test('browser model adapter separates streaming errors from malformed or empty JSON and records truncation safely', async () => {
  const ctx = (prepareCall) => ({ agentDefaultModel: { currentSelection: () => ({}) }, llm: { prepareCall } })
  const model = createBrowserTester(ctx(async () => { throw Object.assign(new Error('private key'), { status: 503 }) }))
  await assert.rejects(model({}, AbortSignal.timeout(1000)), (error) => {
    assert.deepEqual(error.browserFailure, { stage: 'model_call', reason: 'model_error', retryable: true, httpStatus: 503 })
    assert.doesNotMatch(JSON.stringify(error), /private/)
    return true
  })
  for (const text of ['', 'private malformed JSON']) {
    const tester = createBrowserTester(ctx(async (options) => {
      assert.equal(options.maxTokens, 2048)
      return { config: {}, stream: async function* () {
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'finish', reason: { kind: 'max-tokens' } }
      } }
    }))
    await assert.rejects(tester({}, AbortSignal.timeout(1000)), (error) => {
      assert.equal(error.browserFailure.stage, 'parse')
      assert.equal(error.browserFailure.responseChars, text.length)
      assert.equal(error.browserFailure.truncated, true)
      assert.doesNotMatch(JSON.stringify(error), /private/)
      return true
    })
  }
})

test('browser action validation accepts real controls and findings and rejects malformed verdicts', () => {
  const page = { controls: [{ index: 0 }] }
  for (const response of [{ action: 'click', index: 0 }, { action: 'fill', index: 0, text: 'synthetic' },
    { action: 'observe' }, { action: 'finish', findings: [] }, { action: 'finish', findings: ['Broken control'] }]) {
    assert.equal(validateBrowserAction(response, page), response)
  }
  for (const response of [null, {}, { action: 'finish', findings: null }, { action: 'finish', findings: [''] },
    { action: 'finish', findings: [1] }, { action: 'click', index: 50 }, { action: 'fill', index: 0, text: 'x'.repeat(101) }]) {
    assert.throws(() => validateBrowserAction(response, page), (error) => {
      assert.equal(error.browserFailure.stage, 'validation')
      assert.equal(error.browserFailure.retryable, false)
      return true
    })
  }
})

test('missing browser configuration fails closed without starting containers or invoking a tester', async () => {
  let calls = 0
  const result = await verifyUI({ kind: 'app', patch: Buffer.from('patch'), entry: 'server.mjs', tester: () => { calls++ } })
  assert.equal(result.required, 5)
  assert.equal(result.completed, 0)
  assert.ok(result.findings.length)
  assert.equal(calls, 0)
  assert.equal(result.diagnostics.length, 5)
  assert.ok(result.diagnostics.every(({ stage, retryable }) => stage === 'validation' && !retryable))
})

test('delivery quality keeps browser diagnostics bounded while preserving the latest failure', async () => {
  const result = await inspectDelivery({ task: { title: 'App', reviewRequest: { text: 'Build an app' },
    deliveryGate: { text: 'App', uiTesting: { diagnostics: Array.from({ length: 60 }, () => ({ stage: 'complete' })) } } },
    workerText: 'App', review: async () => ({ findings: [], ui: 'app' }) })
  assert.equal(result.uiTesting.diagnostics.length, 32)
  assert.equal(result.uiTesting.diagnostics.at(-1).stage, 'validation')
  assert.ok(result.findings.length)
})
