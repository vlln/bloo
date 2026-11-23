import test from 'node:test'
import assert from 'node:assert/strict'
import { inspectDelivery, createDeliveryReviewer } from '../host/plugins/worker/quality.mjs'

const inspect = review => inspectDelivery({ task: { title: 'Compute', reviewRequest: { text: 'Compute 7 + 8' }, deliveryGate: { text: '15' } }, workerText: '15', review })

test('review retries transient and parse failures exactly once without reporting a repair finding', async () => {
  for (const error of [new SyntaxError('private response'), Object.assign(new Error('private token'), { status: 503 }), new TypeError('fetch failed')]) {
    let calls = 0
    const result = await inspect(async () => { if (++calls === 1) throw error; return { findings: [], ui: 'none' } })
    assert.equal(calls, 2)
    assert.deepEqual(result.findings, [])
    assert.equal(result.reviewDiagnostics[0].retryable, true)
    assert.equal(result.reviewDiagnostics[1].status, 'ok')
    assert.doesNotMatch(JSON.stringify(result), /private/)
  }
})

test('exhausted review retries fail closed; validation, permanent failures and actual findings are not retried', async () => {
  for (const [value, count, stage] of [[new SyntaxError('sensitive'), 2, 'parse'],
    [Object.assign(new Error('sensitive'), { status: 401 }), 1, 'model_call'],
    [null, 1, 'validation'], [{ findings: [], ui: 'none|change|app' }, 1, 'validation'],
    [{ findings: ['wrong result'] }, 1, undefined]]) {
    let calls = 0
    const result = await inspect(async () => { calls++; if (value instanceof Error) throw value; return value })
    assert.equal(calls, count)
    assert.ok(result.findings.length)
    assert.equal(result.reviewDiagnostics[0].stage, stage)
    assert.doesNotMatch(JSON.stringify(result), /sensitive/)
  }
})

test('model call failures are classified by the real reviewer adapter without retaining raw error text', async () => {
  const review = createDeliveryReviewer({ agentDefaultModel: { currentSelection: () => ({}) },
    llm: { prepareCall: async () => { throw Object.assign(new Error('credential hidden'), { status: 429 }) } } })
  const result = await inspect(review)
  assert.equal(result.reviewDiagnostics.length, 2)
  assert.equal(result.reviewDiagnostics[0].stage, 'model_call')
  assert.equal(result.reviewDiagnostics[0].httpStatus, 429)
  assert.doesNotMatch(JSON.stringify(result), /credential hidden/)
})

test('empty model output is a parse failure and receives only one retry', async () => {
  let calls = 0
  const review = createDeliveryReviewer({ agentDefaultModel: { currentSelection: () => ({}) },
    llm: { prepareCall: async () => { calls++; return { config: {}, stream: async function* () {} } } } })
  const result = await inspect(review)
  assert.equal(calls, 2)
  assert.equal(result.reviewDiagnostics[0].stage, 'parse')
  assert.equal(result.reviewDiagnostics[1].stage, 'parse')
})
