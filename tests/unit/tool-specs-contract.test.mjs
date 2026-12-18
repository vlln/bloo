import test from 'node:test'
import assert from 'node:assert/strict'
import { BUILTIN_DESCRIPTORS, createManifestRegistry } from 'whale-girl-bot/plugins/manifest'
import { RUNTIME_DESCRIPTORS } from 'whale-girl-bot/plugins/manifest/runtime-descriptors'
import { manifestToolSpec } from 'whale-girl-bot/plugins/manifest/agent'
import { manifestDescriptor as matterDescriptor } from 'whale-girl-bot/plugins/matter'
import { matterToolSpecs } from 'whale-girl-bot/plugins/matter/agent'
import { channelToolSpecs } from 'whale-girl-bot/gateway/channel-tools'
import { manifestDescriptor as workerDescriptor } from 'whale-girl-bot/plugins/worker/agent'
import { convergedWorkerToolSpecs } from 'whale-girl-bot/plugins/worker/v2-tools'
import { workerProposeToolSpec } from 'whale-girl-bot/plugins/worker/worker-registry'
import { noReplyToolSpec } from 'whale-girl-bot/plugins/head/silence'
import { historyReadToolSpec } from 'whale-girl-bot/plugins/history-read'
import { manifestDescriptor as mcpDescriptor, mcpToolSpecs } from 'whale-girl-bot/plugins/mcp-registry'
import { manifestDescriptor as learningDescriptor, learningToolSpecs } from 'whale-girl-bot/plugins/learning'
import { manifestDescriptor as feedDescriptor } from 'whale-girl-bot/plugins/feed'
import { manifestDescriptor as dreamDescriptor } from 'whale-girl-bot/plugins/dream'

test('every registered dsh 0.3 tool spec uses lossless JSON parameters and returns ContentBlock[] from output.render', () => {
  const fakeGateway = {
    listChannels: () => [],
    sendToChannel: async () => ({ delivered: true }),
    performChannelAction: async () => ({ ok: true }),
    sendCard: async () => ({ ok: true }),
    updateCard: async () => ({ ok: true }),
  }
  const fakeRuntime = {
    spawn: async () => ({ id: 'wrk_1' }),
    send: async () => ({ ok: true }),
    list: () => [],
    stop: async () => ({ ok: true }),
  }
  const fakeMatters = {
    create: async () => ({ id: 'mat_1' }),
    update: async () => ({ id: 'mat_1' }),
    list: () => [],
    get: () => null,
  }
  const fakeLearning = {
    propose: async () => ({ ok: true }),
  }
  const fakeMcp = {
    saveServer: () => ({ ok: true }),
    approveServer: () => ({ approved: true }),
  }

  const allSpecs = [
    manifestToolSpec(createManifestRegistry()),
    ...matterToolSpecs(fakeMatters),
    ...channelToolSpecs(fakeGateway),
    ...convergedWorkerToolSpecs(fakeRuntime, { types: ['worker-general'] }),
    workerProposeToolSpec({ saveWorker: () => ({ id: 'worker-x' }), list: () => [] }),
    noReplyToolSpec(),
    historyReadToolSpec({}),
    ...mcpToolSpecs(fakeMcp),
    ...learningToolSpecs(fakeLearning),
  ]

  assert.ok(allSpecs.length >= 14, `expected at least 14 tool specs, got ${allSpecs.length}`)

  for (const spec of allSpecs) {
    assert.equal(typeof spec.name, 'string', 'tool spec must have string name')
    assert.ok(spec.name.length > 0, 'tool spec name must be non-empty')
    assert.equal(typeof spec.description, 'string', `${spec.name}: description must be string`)
    assert.equal(typeof spec.execute, 'function', `${spec.name}: execute must be function`)

    // dsh 0.3 requires `parameters` (plain JSON Schema object), never `inputSchema`.
    assert.equal('inputSchema' in spec, false, `${spec.name}: must not use deprecated inputSchema`)
    assert.ok(spec.parameters && typeof spec.parameters === 'object', `${spec.name}: must declare parameters`)
    assert.equal(spec.parameters.type, 'object', `${spec.name}: parameters.type must be 'object'`)
    assert.deepEqual(
      JSON.parse(JSON.stringify(spec.parameters)),
      spec.parameters,
      `${spec.name}: parameters must be lossless JSON`,
    )

    // dsh 0.3 requires `output: { schema, render(args, value) => ContentBlock[] }`.
    assert.ok(spec.output && typeof spec.output === 'object', `${spec.name}: must declare output`)
    assert.ok(spec.output.schema && typeof spec.output.schema === 'object', `${spec.name}: output.schema must be object`)
    assert.equal(typeof spec.output.render, 'function', `${spec.name}: output.render must be function`)

    const blocks = spec.output.render({ sample: true }, { ok: true, id: 'sample_1' })
    assert.ok(Array.isArray(blocks) && blocks.length >= 1, `${spec.name}: output.render(args, value) must return non-empty ContentBlock[]`)
    for (const block of blocks) {
      assert.equal(block?.type, 'text', `${spec.name}: ContentBlock.type must be 'text'`)
      assert.equal(typeof block?.text, 'string', `${spec.name}: ContentBlock.text must be string`)
    }
    assert.match(blocks[0].text, /sample_1/, `${spec.name}: output.render must serialize value (2nd arg), not args (1st arg)`)
  }

  // Cross-check: every HEAD tool must be declared in at least one System Manifest descriptor,
  // and no manifest descriptor may declare a phantom tool name.
  const headToolNames = new Set(allSpecs.map((s) => s.name))
  const systemOnlyTools = new Set(['dream_publish'])
  const descriptors = [
    ...BUILTIN_DESCRIPTORS,
    ...Object.values(RUNTIME_DESCRIPTORS),
    matterDescriptor,
    workerDescriptor,
    mcpDescriptor,
    learningDescriptor,
    feedDescriptor,
    dreamDescriptor,
  ]
  const declaredTools = new Set()
  for (const d of descriptors) {
    for (const t of d.tools ?? []) {
      declaredTools.add(t)
      assert.ok(
        headToolNames.has(t) || systemOnlyTools.has(t),
        `Manifest descriptor "${d.id}" declares unknown tool "${t}"`,
      )
    }
  }
  for (const toolName of headToolNames) {
    assert.ok(declaredTools.has(toolName), `HEAD tool "${toolName}" is missing from System Manifest descriptors`)
  }
})
