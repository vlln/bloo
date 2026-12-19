import test from 'node:test'
import assert from 'node:assert/strict'
import { createModelAuthService } from 'whale-girl-bot/lib/model-auth'
import { executeSlashCommand, parseSlashCommand } from 'whale-girl-bot/protocol/slash-commands'

test('multi-provider model-auth supports adding, listing, switching, and deleting multiple custom providers', async () => {
  const storedCreds = new Map()
  const piAiConfig = { providers: {} }
  const piEntry = { id: 'llm-pi-ai', options: { name: '@deepseek-ai/dsh-llm-pi-ai' } }
  let currentSelection = { provider: '', model: '' }
  const synced = []

  const svc = createModelAuthService({
    deepseekAccount: { getState: async () => ({ status: 'signed-out', attempt: null }) },
    credentials: {
      set: async (name, val) => { storedCreds.set(name, val) },
      unset: async (name) => { storedCreds.delete(name) },
      describe: async (name) => ({
        configured: storedCreds.has(name),
        masked: storedCreds.has(name) ? 'sk-***' : '',
        source: storedCreds.has(name) ? 'vault' : '',
      }),
      resolve: async (name) => (storedCreds.has(name) ? { value: storedCreds.get(name) } : null),
    },
    agentDefaultModel: {
      currentSelection: () => currentSelection,
      saveSelection: async (sel) => { currentSelection = sel },
    },
    configEditor: {
      configuration: () => [{ entry: piEntry, inherited: {}, override: piAiConfig }],
      edit: async (_entry, updater) => {
        const next = updater(piAiConfig)
        piAiConfig.providers = next.providers
      },
    },
    onSelectionChange: async (sel) => { synced.push(sel) },
  })

  // 1. Add first provider (Magpie) with 2 models
  const snap1 = await svc.saveProvider({
    displayName: 'Magpie',
    protocol: 'openai-completions',
    baseUrl: 'http://127.0.0.1:3425/v1',
    apiKey: 'secret-magpie',
    models: [
      { id: 'gpt-6-luna', contextWindow: 272000, maxTokens: 16384, input: ['text', 'image'] },
      { id: 'claude-sonnet' },
    ],
    selectModel: 'gpt-6-luna',
  })
  assert.equal(snap1.ready, true)
  assert.equal(snap1.selection.model, 'gpt-6-luna')
  assert.equal(snap1.models.length, 2)
  assert.equal(synced.length, 1)

  // 2. Add second provider (OpenRouter) without overwriting Magpie
  const snap2 = await svc.saveProvider({
    displayName: 'OpenRouter',
    protocol: 'openai-completions',
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKey: 'secret-or',
    models: [{ id: 'anthropic/claude-opus' }],
  })
  assert.equal(snap2.providers.filter((p) => p.kind === 'custom').length, 2)
  assert.equal(snap2.models.length, 3)

  // 3. Deterministic /model slash command lists and switches models without LLM
  assert.deepEqual(parseSlashCommand('/model'), { command: 'model', arg: '' })
  const listRes = await executeSlashCommand({
    text: '/model',
    fetchModelAuth: () => svc.readSnapshot(),
    selectModel: (sel) => svc.selectModel(sel),
  })
  assert.equal(listRes.handled, true)
  assert.match(listRes.replyText, /gpt-6-luna/)
  assert.match(listRes.replyText, /anthropic\/claude-opus/)

  const switchByIndex = await executeSlashCommand({
    text: '/model 3',
    fetchModelAuth: () => svc.readSnapshot(),
    selectModel: (sel) => svc.selectModel(sel),
  })
  assert.equal(switchByIndex.handled, true)
  assert.equal(currentSelection.model, 'anthropic/claude-opus')
  assert.match(switchByIndex.replyText, /已切换模型/)

  const switchBySubstr = await executeSlashCommand({
    text: '/model sonnet',
    fetchModelAuth: () => svc.readSnapshot(),
    selectModel: (sel) => svc.selectModel(sel),
  })
  assert.equal(switchBySubstr.handled, true)
  assert.equal(currentSelection.model, 'claude-sonnet')

  // 4. Delete active provider falls back to remaining provider
  const magpieId = snap2.providers.find((p) => p.displayName === 'Magpie').id
  const snap3 = await svc.deleteProvider(magpieId)
  assert.equal(snap3.providers.filter((p) => p.kind === 'custom').length, 1)
  assert.equal(snap3.selection.model, 'anthropic/claude-opus')
})
