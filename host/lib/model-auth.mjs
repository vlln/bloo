// Unified multi-provider / multi-model auth service + HTTP handler (`/whale/model-auth`).
// Reuses DSH native `dsh-llm-pi-ai` providers map, `ctx.credentials`, `deepseekAccount`,
// and `agentDefaultModel` — zero parallel config files, backward compatible with `whale-custom`.
import { readAgentModels, setAgentModel } from './agent-models.mjs'

const DEFAULT_CONTEXT_WINDOW = 256000
const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/

export function normalizeProviderId(rawId, displayName = '') {
  const raw = String(rawId || '').trim().toLowerCase()
  if (raw && PROVIDER_ID_RE.test(raw) && raw !== 'deepseek-account' && raw !== 'deepseek-official') {
    return raw
  }
  const slug = String(displayName || rawId || 'custom')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
  const candidate = slug ? `custom-${slug}` : `custom-${Date.now().toString(36).slice(-4)}`
  return PROVIDER_ID_RE.test(candidate) ? candidate : `custom-${Date.now().toString(36).slice(-4)}`
}

export function credentialEnvForProvider(providerId) {
  if (providerId === 'whale-custom') return 'WHALE_CUSTOM_API_KEY'
  const slug = String(providerId || 'custom').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '')
  return `WHALE_PROVIDER_${slug}_API_KEY`
}

function normalizeDeclaredModel(raw) {
  const id = String(raw?.id || '').trim()
  if (!id) return null
  const declaredWindow = Number.isFinite(Number(raw?.contextWindow)) && Number(raw.contextWindow) > 0
    ? Math.round(Number(raw.contextWindow))
    : 0
  const effectiveWindow = declaredWindow > 0 ? declaredWindow : DEFAULT_CONTEXT_WINDOW
  const defaultMaxTokens = Math.min(effectiveWindow, Math.min(16384, Math.max(4096, Math.floor(effectiveWindow / 8))))
  const declaredMaxTokens = Number.isFinite(Number(raw?.maxTokens)) && Number(raw.maxTokens) > 0
    ? Math.round(Number(raw.maxTokens))
    : 0
  const rawInput = Array.isArray(raw?.input) ? raw.input : (Array.isArray(raw?.inputModalities) ? raw.inputModalities : null)
  const input = rawInput && rawInput.every((m) => typeof m === 'string') && rawInput.length > 0 ? rawInput : ['text']
  return {
    id,
    name: String(raw?.name || id).trim() || id,
    contextWindow: effectiveWindow,
    maxTokens: declaredMaxTokens > 0 ? Math.min(declaredMaxTokens, effectiveWindow) : defaultMaxTokens,
    input,
  }
}

export function createModelAuthService(modelAuth = {}) {
  const dsAccount = modelAuth?.deepseekAccount
  const creds = modelAuth?.credentials
  const defaultModel = modelAuth?.agentDefaultModel
  const llm = modelAuth?.llm
  const configEditor = modelAuth?.configEditor
  const clientMeta = { version: '0.1.0', locale: 'zh-CN', timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60 }

  const findConfigEntry = (matchFn) => {
    if (!configEditor?.configuration) return null
    try {
      return configEditor.configuration().find(matchFn) || null
    } catch {
      return null
    }
  }

  const findPiAiEntry = () => findConfigEntry((c) => {
    const id = String(c?.entry?.id || '')
    const pkg = String(c?.entry?.options?.name || c?.entry?.name || '')
    return id === 'llm-pi-ai' || pkg.includes('dsh-llm-pi-ai')
  })

  const readPiAiProvidersMap = () => {
    const piAiEntry = findPiAiEntry()
    const inherited = (piAiEntry?.inherited?.providers && typeof piAiEntry.inherited.providers === 'object')
      ? piAiEntry.inherited.providers
      : {}
    const override = (piAiEntry?.override?.providers && typeof piAiEntry.override.providers === 'object')
      ? piAiEntry.override.providers
      : {}
    return { piAiEntry, providersMap: { ...inherited, ...override } }
  }

  const fetchRemoteModels = async ({ baseUrl, apiKey, protocol }) => {
    const root = String(baseUrl || '').trim()
      || (protocol === 'anthropic-messages' ? 'https://api.deepseek.com/anthropic' : 'https://api.deepseek.com/v1')
    const cleanRoot = root.replace(/\/+$/, '')
    const candidates = cleanRoot.endsWith('/v1')
      ? [`${cleanRoot}/models`]
      : [`${cleanRoot}/models`, `${new URL(cleanRoot).origin}/models`, `${new URL(cleanRoot).origin}/v1/models`]
    const headers = { accept: 'application/json' }
    if (apiKey) {
      if (protocol === 'anthropic-messages') headers['x-api-key'] = apiKey
      headers.authorization = `Bearer ${apiKey}`
    }
    let lastErr = '拉取远端模型失败'
    for (const endpoint of [...new Set(candidates)]) {
      try {
        const resp = await fetch(endpoint, { headers, signal: AbortSignal.timeout(8000) })
        if (!resp.ok) {
          lastErr = `HTTP ${resp.status}`
          continue
        }
        const json = await resp.json()
        const rawList = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : Array.isArray(json) ? json : []
        const models = rawList
          .map((m) => {
            const id = typeof m === 'string' ? m : String(m?.id || m?.name || '').trim()
            if (!id) return null
            return { id, label: (typeof m === 'object' && m?.display_name) ? String(m.display_name) : id }
          })
          .filter(Boolean)
        if (models.length > 0) return { ok: true, models }
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err)
      }
    }
    return { ok: false, error: lastErr, models: [] }
  }

  const readSnapshot = async () => {
    const errors = []
    const failed = (what) => (err) => errors.push(`${what}: ${err instanceof Error ? err.message : String(err)}`)

    let account = { available: Boolean(dsAccount), status: 'signed-out', attempt: null }
    if (dsAccount?.getState) {
      try {
        const st = await dsAccount.getState()
        account = {
          available: true,
          status: st?.status || 'signed-out',
          attempt: st?.attempt ? {
            id: st.attempt.id,
            phase: st.attempt.phase,
            authorizeUrl: st.attempt.authorizeUrl,
            errorCode: st.attempt.errorCode,
          } : null,
        }
      } catch (err) {
        failed('DeepSeek account')(err)
      }
    }

    const { providersMap } = readPiAiProvidersMap()
    const customProv = providersMap['whale-custom'] ?? null

    const describeCred = async (envName) => {
      if (!creds?.describe || !envName) return { configured: false, preview: '', source: '' }
      try {
        const info = await creds.describe(envName)
        return {
          configured: Boolean(info?.configured),
          preview: info?.masked || info?.preview || '',
          source: info?.source || '',
        }
      } catch (err) {
        failed(envName)(err)
        return { configured: false, preview: '', source: '' }
      }
    }

    const officialKey = await describeCred('DEEPSEEK_API_KEY')
    const customKey = await describeCred('WHALE_CUSTOM_API_KEY')

    let selection = { provider: account.status === 'credential-stored' ? 'deepseek-account' : 'deepseek-official', model: '' }
    if (defaultModel?.currentSelection) {
      try {
        const cur = defaultModel.currentSelection()
        if (cur?.provider || cur?.model) {
          selection = { provider: cur.provider || selection.provider, model: cur.model || '' }
        }
      } catch (err) {
        failed('model selection')(err)
      }
    }

    // Build unified `providers[]` list: built-in DeepSeek Account + all custom pi-ai providers.
    const providers = []
    let accountModels = []
    if (account.status === 'credential-stored' && llm?.listModels) {
      try {
        const listed = await llm.listModels('deepseek-account')
        if (Array.isArray(listed)) {
          accountModels = listed.map((m) => ({
            id: String(m.id),
            name: String(m.name || m.id),
            input: ['text'],
          }))
        }
      } catch (err) {
        failed('model list')(err)
      }
    }
    if (account.available) {
      providers.push({
        id: 'deepseek-account',
        kind: 'account',
        displayName: 'DeepSeek 账号',
        configured: account.status === 'credential-stored',
        models: accountModels,
      })
    }

    let anyCustomConfigured = false
    for (const [provId, prov] of Object.entries(providersMap)) {
      if (!prov || typeof prov !== 'object') continue
      const apiKeyEnv = String(prov.apiKeyEnv || credentialEnvForProvider(provId))
      const credInfo = apiKeyEnv === 'WHALE_CUSTOM_API_KEY' ? customKey : await describeCred(apiKeyEnv)
      const declaredModels = (Array.isArray(prov.models) ? prov.models : [])
        .filter((m) => m && typeof m.id === 'string')
        .map((m) => ({
          id: m.id,
          name: String(m.name || m.id),
          ...(Number.isFinite(m.contextWindow) ? { contextWindow: m.contextWindow } : {}),
          ...(Number.isFinite(m.maxTokens) ? { maxTokens: m.maxTokens } : {}),
          input: Array.isArray(m.input) ? m.input.map(String) : ['text'],
        }))
      if (credInfo.configured && declaredModels.length > 0) anyCustomConfigured = true
      providers.push({
        id: provId,
        kind: 'custom',
        displayName: String(prov.displayName || provId),
        protocol: String(prov.api || 'openai-completions'),
        baseUrl: String(prov.baseURL || ''),
        apiKeyEnv,
        configured: credInfo.configured,
        preview: credInfo.preview,
        source: credInfo.source,
        models: declaredModels,
      })
    }

    // Legacy `apiKey` view for backward compatibility with existing tests & consumers.
    const apiKey = {
      configured: customKey.configured,
      preview: customKey.preview,
      source: customKey.source,
      baseUrl: String(customProv?.baseURL || ''),
      protocol: String(customProv?.api || 'openai-completions'),
      models: (Array.isArray(customProv?.models) ? customProv.models : [])
        .filter((m) => m && typeof m.id === 'string')
        .map((m) => ({
          id: m.id,
          ...(Number.isFinite(m.contextWindow) ? { contextWindow: m.contextWindow } : {}),
          ...(Number.isFinite(m.maxTokens) ? { maxTokens: m.maxTokens } : {}),
          input: Array.isArray(m.input) ? m.input.map(String) : ['text'],
        })),
    }

    // Aggregate all selectable models across ALL configured providers (plus deepseek-official if configured).
    const models = []
    const seen = new Set()
    const pushModel = (provider, providerName, id, label) => {
      const key = `${provider}::${id}`
      if (!id || seen.has(key)) return
      seen.add(key)
      models.push({ id, label: label || id, provider, providerName })
    }
    for (const p of providers) {
      if (!p.configured) continue
      for (const m of p.models) {
        pushModel(p.id, p.displayName, m.id, m.name || m.id)
      }
      if (p.kind === 'custom' && p.models.length === 0 && llm?.listModels) {
        try {
          const listed = await llm.listModels(p.id)
          for (const m of (Array.isArray(listed) ? listed : [])) {
            pushModel(p.id, p.displayName, String(m.id), String(m.name || m.id))
          }
        } catch (err) {
          failed('model list')(err)
        }
      }
    }
    if (officialKey.configured && selection.provider === 'deepseek-official' && llm?.listModels) {
      try {
        const listed = await llm.listModels('deepseek-official')
        for (const m of (Array.isArray(listed) ? listed : [])) {
          pushModel('deepseek-official', 'DeepSeek API', String(m.id), String(m.name || m.id))
        }
      } catch (err) {
        failed('model list')(err)
      }
    }

    const ready = account.status === 'credential-stored' || officialKey.configured || customKey.configured || anyCustomConfigured
    const agentModels = readAgentModels(modelAuth?.runtimeDir)
    return { ok: true, ready, account, apiKey, providers, selection, models, agentModels, ...(errors.length ? { errors } : {}) }
  }

  const selectModel = async ({ provider, model }) => {
    const cleanModel = String(model || '').trim()
    const cleanProvider = String(provider || '').trim() || 'deepseek-official'
    if (!cleanModel) throw new Error('请选择模型')
    if (defaultModel?.saveSelection) {
      await defaultModel.saveSelection({ provider: cleanProvider, model: cleanModel })
    }
    if (typeof modelAuth?.onSelectionChange === 'function') {
      await modelAuth.onSelectionChange({ provider: cleanProvider, model: cleanModel })
    }
    return { provider: cleanProvider, model: cleanModel }
  }

  const saveProvider = async (input = {}) => {
    const displayName = String(input.displayName || input.name || '').trim()
    const providerId = normalizeProviderId(input.providerId || input.id, displayName)
    const protocol = String(input.protocol || 'openai-completions').trim()
    const baseUrl = String(input.baseUrl || '').trim()
    const key = String(input.apiKey || '').trim()

    if (!baseUrl) throw new Error('请填写 API Base URL')
    try {
      const parsed = new URL(baseUrl)
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('invalid')
    } catch {
      throw new Error('API Base URL 须为合法的 http:// 或 https:// 地址')
    }

    const rawModels = Array.isArray(input.models) ? input.models : []
    const normalizedModels = rawModels.map(normalizeDeclaredModel).filter(Boolean)
    if (normalizedModels.length === 0) throw new Error('请至少添加或勾选一个模型')

    const { piAiEntry, providersMap } = readPiAiProvidersMap()
    if (!piAiEntry?.entry || !configEditor?.edit) {
      throw new Error('当前环境未挂载自定义协议适配器（dsh-llm-pi-ai）')
    }

    const existingProv = providersMap[providerId]
    const apiKeyEnv = String(existingProv?.apiKeyEnv || credentialEnvForProvider(providerId))
    if (key) {
      if (!creds?.set) throw new Error('凭据服务不可用')
      await creds.set(apiKeyEnv, key)
    }

    await configEditor.edit(piAiEntry.entry, (cur) => {
      const prevProviders = (cur && typeof cur.providers === 'object' && cur.providers) ? cur.providers : {}
      return {
        ...(cur || {}),
        providers: {
          ...prevProviders,
          [providerId]: {
            displayName: displayName || existingProv?.displayName || providerId,
            api: protocol,
            baseURL: baseUrl,
            apiKeyEnv,
            models: normalizedModels,
          },
        },
      }
    })

    const wantSelect = String(input.selectModel || '').trim()
    if (wantSelect) {
      await selectModel({ provider: providerId, model: wantSelect })
    }
    return readSnapshot()
  }

  const deleteProvider = async (rawProviderId) => {
    const providerId = String(rawProviderId || '').trim()
    if (!providerId || providerId === 'deepseek-account' || providerId === 'deepseek-official') {
      throw new Error('内置服务商不可删除')
    }
    const { piAiEntry, providersMap } = readPiAiProvidersMap()
    if (!piAiEntry?.entry || !configEditor?.edit) {
      throw new Error('当前环境未挂载自定义协议适配器（dsh-llm-pi-ai）')
    }
    const existing = providersMap[providerId]
    const apiKeyEnv = String(existing?.apiKeyEnv || credentialEnvForProvider(providerId))
    await configEditor.edit(piAiEntry.entry, (cur) => {
      const prevProviders = (cur && typeof cur.providers === 'object' && cur.providers) ? { ...cur.providers } : {}
      delete prevProviders[providerId]
      return { ...(cur || {}), providers: prevProviders }
    })
    if (creds?.unset && apiKeyEnv) {
      await creds.unset(apiKeyEnv).catch(() => {})
    }
    const snap = await readSnapshot()
    if (snap.selection?.provider === providerId && snap.models.length > 0) {
      await selectModel({ provider: snap.models[0].provider, model: snap.models[0].id }).catch(() => {})
      return readSnapshot()
    }
    return snap
  }

  return {
    clientMeta,
    findPiAiEntry,
    readPiAiProvidersMap,
    fetchRemoteModels,
    readSnapshot,
    selectModel,
    saveProvider,
    deleteProvider,
  }
}

export async function handleModelAuthHttp(req, res, { modelAuth, readBody, reply }) {
  const svc = createModelAuthService(modelAuth)
  const dsAccount = modelAuth?.deepseekAccount
  const creds = modelAuth?.credentials
  const defaultModel = modelAuth?.agentDefaultModel
  const configEditor = modelAuth?.configEditor

  if (req.method === 'GET') {
    return reply(200, await svc.readSnapshot())
  }
  const input = await readBody(req, 64 * 1024)
  const action = String(input?.action || '').trim()

  if (action === 'sign_in') {
    if (!dsAccount?.startSignIn) return reply(503, { ok: false, error: '当前环境未启用 DeepSeek 账号登录' })
    const origin = typeof modelAuth?.callbackOrigin === 'function' ? modelAuth.callbackOrigin() : 'http://127.0.0.1:54379'
    await dsAccount.startSignIn(svc.clientMeta, origin, 'desktop')
    let snap = await svc.readSnapshot()
    for (let i = 0; i < 20 && snap.account.attempt?.phase === 'initializing' && !snap.account.attempt?.authorizeUrl; i += 1) {
      await new Promise((r) => setTimeout(r, 150))
      snap = await svc.readSnapshot()
    }
    return reply(200, snap)
  }
  if (action === 'cancel_sign_in') {
    if (dsAccount?.cancelSignIn && input?.attemptId) {
      await dsAccount.cancelSignIn(input.attemptId).catch(() => {})
    }
    return reply(200, await svc.readSnapshot())
  }
  if (action === 'sign_out') {
    if (dsAccount?.signOut) await dsAccount.signOut(svc.clientMeta)
    return reply(200, await svc.readSnapshot())
  }
  if (action === 'fetch_models') {
    const protocol = String(input?.protocol || 'anthropic-messages').trim()
    const baseUrl = String(input?.baseUrl || '').trim()
    let key = String(input?.apiKey || '').trim()
    if (!key && creds?.resolve) {
      const { providersMap } = svc.readPiAiProvidersMap()
      const provId = String(input?.providerId || '').trim()
      const envName = provId && providersMap[provId]?.apiKeyEnv
        ? String(providersMap[provId].apiKeyEnv)
        : (provId ? credentialEnvForProvider(provId) : (protocol === 'anthropic-messages' ? 'DEEPSEEK_API_KEY' : 'WHALE_CUSTOM_API_KEY'))
      const resolved = await creds.resolve(envName).catch(() => null)
      key = resolved?.value || ''
    }
    const fetched = await svc.fetchRemoteModels({ baseUrl, apiKey: key, protocol })
    return reply(fetched.ok ? 200 : 400, fetched)
  }
  if (action === 'save_provider') {
    try {
      const snap = await svc.saveProvider(input)
      return reply(200, snap)
    } catch (err) {
      return reply(400, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
  }
  if (action === 'delete_provider') {
    try {
      const snap = await svc.deleteProvider(input?.providerId || input?.id)
      return reply(200, snap)
    } catch (err) {
      return reply(400, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
  }
  if (action === 'set_api_key') {
    const key = String(input?.apiKey || '').trim()
    const protocol = String(input?.protocol || 'anthropic-messages').trim()
    const baseUrl = typeof input?.baseUrl === 'string' ? input.baseUrl.trim() : ''
    const model = String(input?.model || '').trim()
    if (baseUrl) {
      try {
        const parsed = new URL(baseUrl)
        if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('invalid')
      } catch {
        return reply(400, { ok: false, error: 'API Base URL 须为合法的 http:// 或 https:// 地址' })
      }
    }
    const effectiveBaseUrl = baseUrl || (protocol === 'anthropic-messages' ? 'https://api.deepseek.com/anthropic' : 'https://api.deepseek.com/v1')
    if (!model) return reply(400, { ok: false, error: '请先拉取或填写模型 ID' })
    if (key) {
      if (!creds?.set) return reply(503, { ok: false, error: '凭据服务不可用' })
      await creds.set('WHALE_CUSTOM_API_KEY', key)
    }
    const piEntry = svc.findPiAiEntry()
    if (!piEntry?.entry || !configEditor?.edit) {
      return reply(503, { ok: false, error: '当前环境未挂载自定义协议适配器（dsh-llm-pi-ai）' })
    }
    await configEditor.edit(piEntry.entry, (cur) => {
      const prevProviders = (cur && typeof cur.providers === 'object' && cur.providers) ? cur.providers : {}
      const customs = new Map()
      const existing = piEntry?.override?.providers?.['whale-custom']?.models
      for (const m of (Array.isArray(existing) ? existing : [])) {
        if (m && typeof m.id === 'string') customs.set(m.id, m)
      }
      const nextModel = normalizeDeclaredModel({
        id: model,
        contextWindow: input?.contextWindow,
        maxTokens: input?.maxTokens,
        inputModalities: input?.inputModalities,
      })
      if (nextModel) customs.set(model, nextModel)
      return {
        ...(cur || {}),
        providers: {
          ...prevProviders,
          'whale-custom': {
            displayName: '自定义 API',
            api: protocol,
            baseURL: effectiveBaseUrl,
            apiKeyEnv: 'WHALE_CUSTOM_API_KEY',
            models: [...customs.values()],
          },
        },
      }
    })
    if (defaultModel?.saveSelection) {
      await defaultModel.saveSelection({ provider: 'whale-custom', model }).catch(() => {})
    }
    if (typeof modelAuth?.onSelectionChange === 'function') {
      const syncErr = await modelAuth.onSelectionChange({ provider: 'whale-custom', model }).then(() => null, (err) => err)
      if (syncErr) return reply(502, { ok: false, error: `模型已保存但未能应用到当前会话：${syncErr instanceof Error ? syncErr.message : String(syncErr)}` })
    }
    return reply(200, await svc.readSnapshot())
  }
  if (action === 'clear_api_key') {
    if (creds?.unset) {
      await creds.unset('DEEPSEEK_API_KEY').catch(() => {})
      await creds.unset('WHALE_CUSTOM_API_KEY').catch(() => {})
    }
    return reply(200, await svc.readSnapshot())
  }
  if (action === 'select_model') {
    const model = String(input?.model || '').trim()
    const provider = String(input?.provider || '').trim() || 'deepseek-official'
    if (!model) return reply(400, { ok: false, error: '请选择模型' })
    if (defaultModel?.saveSelection) {
      await defaultModel.saveSelection({ provider, model })
    }
    if (typeof modelAuth?.onSelectionChange === 'function') {
      const syncErr = await modelAuth.onSelectionChange({ provider, model }).then(() => null, (err) => err)
      if (syncErr) return reply(502, { ok: false, error: `模型已保存但未能应用到当前会话：${syncErr instanceof Error ? syncErr.message : String(syncErr)}` })
    }
    return reply(200, await svc.readSnapshot())
  }
  if (action === 'select_agent_model') {
    try {
      setAgentModel(
        input?.agentId,
        { provider: input?.provider, model: input?.model },
        modelAuth?.runtimeDir,
      )
      return reply(200, await svc.readSnapshot())
    } catch (err) {
      return reply(400, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
  }
  return reply(400, { ok: false, error: `Unknown model-auth action: ${action}` })
}
