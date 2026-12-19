import * as React from 'react'
import { Check, Key as KeyRound, Plus, ArrowsClockwise as RefreshCw } from '@phosphor-icons/react'
import {
  fetchModelAuth,
  focusMainWindow,
  openExternalTarget,
  updateModelAuth,
  type ModelApiProtocol,
  type ModelAuthSnapshot,
  type ModelProviderRecord,
} from '@/lib/gateway'
import { Button, IconAction } from '@/components/ui/button'
import { IconTile } from '@/components/ui/icon-tile'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { StatusDot } from '@/components/ui/status-dot'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { declaredFormValues } from './DeepSeekAuthModal'
import { SettingsDisclosureRow, SettingsGroup, SettingsRow } from './SettingsLayout'
import { settingsLocale, settingsMessages } from './settings-text'

const PROTOCOLS: Array<{ value: ModelApiProtocol; label: string; placeholder: string }> = [
  { value: 'openai-completions', label: 'OpenAI Chat', placeholder: 'https://api.deepseek.com/v1' },
  { value: 'openai-responses', label: 'OpenAI Responses', placeholder: 'https://api.openai.com/v1' },
  { value: 'anthropic-messages', label: 'Anthropic', placeholder: 'https://api.deepseek.com/anthropic' },
]

interface DraftModel {
  id: string
  contextWindow: string
  maxTokens: string
  image: boolean
}

function parseCapacity(raw: string): number | undefined {
  const s = raw.trim().toLowerCase().replace(/[\s,_]/g, '')
  if (!s) return undefined
  const m = s.match(/^(\d+(?:\.\d+)?)([km])?$/)
  if (!m) return undefined
  const mult = m[2] === 'm' ? 1_000_000 : m[2] === 'k' ? 1_000 : 1
  const val = Math.round(Number(m[1]) * mult)
  return Number.isFinite(val) && val > 0 ? val : undefined
}

interface EditorProps {
  snapshot: ModelAuthSnapshot | null
  existing: ModelProviderRecord | null
  onUpdated: (next: ModelAuthSnapshot) => void
  onDone: () => void
  onToast?: (label: string) => void
}

/** Inline custom-provider form: connection fields, multi-model list, per-model advanced capacities. */
function ProviderEditor({ snapshot, existing, onUpdated, onDone, onToast }: EditorProps) {
  const t = settingsMessages[settingsLocale()]
  const [displayName, setDisplayName] = React.useState(existing?.displayName || '')
  const [protocol, setProtocol] = React.useState<ModelApiProtocol>(existing?.protocol || 'openai-completions')
  const [baseUrl, setBaseUrl] = React.useState(existing?.baseUrl || '')
  const [apiKeyInput, setApiKeyInput] = React.useState(existing?.configured ? (existing.preview || '') : '')
  const [models, setModels] = React.useState<DraftModel[]>(() =>
    (existing?.models ?? []).map((m) => {
      const f = declaredFormValues(m)
      return { id: m.id, contextWindow: f.contextWindow, maxTokens: f.maxTokens, image: f.image }
    }),
  )
  const [newModelId, setNewModelId] = React.useState('')
  const [expandedModel, setExpandedModel] = React.useState<string | null>(null)
  const [remoteModels, setRemoteModels] = React.useState<Array<{ id: string; label?: string }>>([])
  const [fetching, setFetching] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  const sendKey = () => {
    const trimmed = apiKeyInput.trim()
    return existing?.configured && trimmed === (existing.preview || '') ? '' : trimmed
  }
  const fail = (err: unknown) => setError(err instanceof Error ? err.message : String(err))
  const blankModel = (id: string): DraftModel => ({ id, contextWindow: '', maxTokens: '', image: false })

  const fetchRemote = async () => {
    const cleanUrl = baseUrl.trim()
    if (!cleanUrl) return
    setFetching(true)
    setError(null)
    try {
      const key = sendKey()
      const res = await updateModelAuth({
        action: 'fetch_models',
        protocol,
        baseUrl: cleanUrl,
        ...(key ? { apiKey: key } : {}),
        ...(existing?.id ? { providerId: existing.id } : {}),
      }) as unknown as { models?: Array<{ id: string; label?: string }>; error?: string }
      if (Array.isArray(res?.models) && res.models.length > 0) setRemoteModels(res.models)
      else setError(res?.error || t.authFetchFailed)
    } catch (err) {
      fail(err)
    } finally {
      setFetching(false)
    }
  }

  const toggleRemote = (id: string) =>
    setModels((prev) => (prev.some((m) => m.id === id) ? prev.filter((m) => m.id !== id) : [...prev, blankModel(id)]))

  const addManual = () => {
    const clean = newModelId.trim()
    if (!clean) return
    setModels((prev) => (prev.some((m) => m.id === clean) ? prev : [...prev, blankModel(clean)]))
    setNewModelId('')
  }

  const patchModel = (id: string, patch: Partial<DraftModel>) =>
    setModels((prev) => prev.map((m) => (m.id === id ? { ...m, ...patch } : m)))

  const save = async () => {
    const cleanUrl = baseUrl.trim()
    if (!cleanUrl || models.length === 0) return
    setBusy(true)
    setError(null)
    try {
      const key = sendKey()
      const next = await updateModelAuth({
        action: 'save_provider',
        ...(existing?.id ? { providerId: existing.id } : {}),
        displayName: displayName.trim() || existing?.displayName || t.providerNamePlaceholder,
        protocol,
        baseUrl: cleanUrl,
        ...(key ? { apiKey: key } : {}),
        models: models.map((m) => {
          const cw = parseCapacity(m.contextWindow)
          const mt = parseCapacity(m.maxTokens)
          return {
            id: m.id,
            ...(cw ? { contextWindow: cw } : {}),
            ...(mt ? { maxTokens: mt } : {}),
            input: m.image ? ['text', 'image'] : ['text'],
          }
        }),
        ...(!snapshot?.selection?.model ? { selectModel: models[0].id } : {}),
      })
      onUpdated(next)
      onToast?.(t.authSaved)
      onDone()
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    if (!existing?.id) return
    setBusy(true)
    setError(null)
    try {
      const next = await updateModelAuth({ action: 'delete_provider', providerId: existing.id })
      onUpdated(next)
      onToast?.(t.providerRemoved)
    } catch (err) {
      fail(err)
      setBusy(false)
    }
  }

  const candidates = [
    ...models.map((m) => ({ id: m.id, label: m.id })),
    ...remoteModels.filter((r) => !models.some((m) => m.id === r.id)).map((r) => ({ id: r.id, label: r.label || r.id })),
  ]
  const advModel = models.find((m) => m.id === expandedModel) ?? models[0]
  const proto = PROTOCOLS.find((p) => p.value === protocol) || PROTOCOLS[0]

  return (
    <div className="divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)] bg-[var(--bg-hover)]/30">
      <SettingsRow
        title={t.providerNameLabel}
        control={<Input variant="inline" value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder={t.providerNamePlaceholder} className="w-56" />}
      />
      <SettingsRow
        title={t.authProtocol}
        control={
          <Select
            variant="inline"
            aria-label={t.authProtocol}
            value={protocol}
            onValueChange={(v) => setProtocol(v as ModelApiProtocol)}
            options={PROTOCOLS.map((p) => ({ value: p.value, label: p.label }))}
          />
        }
      />
      <SettingsRow
        title={t.authBaseUrl}
        control={<Input variant="inline" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder={proto.placeholder} className="w-64" />}
      />
      <SettingsRow
        title={t.apiKey}
        control={<Input variant="inline" type="password" value={apiKeyInput} onChange={(e) => setApiKeyInput(e.target.value)} placeholder={t.authKeepKeyPlaceholder} className="w-64" />}
      />
      <div className="px-3.5 py-2.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] font-medium text-[var(--text-primary)]">{t.providerModelsLabel}</span>
          <div className="flex items-center gap-1.5">
            <Input
              variant="inline"
              value={newModelId}
              onChange={(e) => setNewModelId(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  addManual()
                }
              }}
              placeholder={t.providerModelIdPlaceholder}
              className="w-36"
            />
            <IconAction size="md" label={t.providerAddModel} onClick={addManual} disabled={!newModelId.trim()}>
              <Plus className="h-3.5 w-3.5" />
            </IconAction>
            <IconAction size="md" label={t.authFetch} onClick={() => void fetchRemote()} disabled={fetching || !baseUrl.trim()}>
              <RefreshCw className={cn('h-3.5 w-3.5', fetching && 'animate-spin')} />
            </IconAction>
          </div>
        </div>
        {candidates.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {candidates.map((c) => {
              const checked = models.some((m) => m.id === c.id)
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => toggleRemote(c.id)}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[12px] transition-colors duration-150 cursor-pointer press-pill',
                    checked
                      ? 'bg-[var(--accent-soft)] text-[var(--accent-primary)] font-medium'
                      : 'bg-[var(--bg-pill)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                  )}
                >
                  {checked && <Check className="h-3 w-3" weight="bold" />}
                  <span className="max-w-[200px] truncate">{c.label}</span>
                </button>
              )
            })}
          </div>
        )}
      </div>
      {models.length > 0 && (
        <SettingsDisclosureRow title={t.authAdvanced}>
          <div className="divide-y divide-[var(--border-hairline)]">
            <SettingsRow
              title={t.providerModelsLabel}
              control={
                <Select
                  variant="inline"
                  aria-label={t.providerModelsLabel}
                  value={advModel?.id ?? ''}
                  onValueChange={setExpandedModel}
                  options={models.map((m) => ({ value: m.id, label: m.id }))}
                />
              }
            />
            {advModel && (
              <>
                <SettingsRow
                  title={t.authContextWindow}
                  control={<Input variant="inline" value={advModel.contextWindow} onChange={(e) => patchModel(advModel.id, { contextWindow: e.target.value })} placeholder="256k" className="w-28" />}
                />
                <SettingsRow
                  title={t.authMaxTokens}
                  control={<Input variant="inline" value={advModel.maxTokens} onChange={(e) => patchModel(advModel.id, { maxTokens: e.target.value })} placeholder="16k" className="w-28" />}
                />
                <SettingsRow
                  title={t.authInputImage}
                  control={<Switch checked={advModel.image} aria-label={t.authInputImage} onCheckedChange={(checked) => patchModel(advModel.id, { image: checked })} />}
                />
              </>
            )}
          </div>
        </SettingsDisclosureRow>
      )}
      {error && <div className="px-4 py-2 text-[12px] text-[var(--status-danger)]">{error}</div>}
      <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
        {existing ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void remove()}>
            <span className="text-[var(--status-danger)]">{t.providerDelete}</span>
          </Button>
        ) : <span />}
        <div className="flex items-center gap-2">
          {!existing && <Button size="sm" variant="ghost" onClick={onDone}>{t.cancel}</Button>}
          <Button size="sm" variant="primary" disabled={busy || !baseUrl.trim() || models.length === 0} onClick={() => void save()}>
            {t.save}
          </Button>
        </div>
      </div>
    </div>
  )
}

interface GroupProps {
  connected: boolean
  snapshot: ModelAuthSnapshot | null
  onUpdated: (next: ModelAuthSnapshot) => void
  onToast?: (label: string) => void
  /** Rows rendered above the providers (e.g. the active-model picker). */
  leading?: React.ReactNode
  /** Rows rendered after the add row. */
  trailing?: React.ReactNode
}

export function ModelProvidersGroup({ connected, snapshot, onUpdated, onToast, leading, trailing }: GroupProps) {
  const t = settingsMessages[settingsLocale()]
  const [adding, setAdding] = React.useState(false)
  const [accountBusy, setAccountBusy] = React.useState(false)
  const [accountError, setAccountError] = React.useState<string | null>(null)
  const openedAttemptRef = React.useRef<string | null>(null)

  const signedIn = snapshot?.account.status === 'credential-stored'
  const attempt = snapshot?.account.attempt
  const waitingBrowser = Boolean(
    attempt && ['initializing', 'waiting-browser', 'exchanging', 'committing'].includes(attempt.phase),
  )

  React.useEffect(() => {
    if (!attempt?.authorizeUrl || !attempt.id) return
    if (openedAttemptRef.current === attempt.id) return
    openedAttemptRef.current = attempt.id
    void openExternalTarget(attempt.authorizeUrl)
  }, [attempt?.authorizeUrl, attempt?.id])

  React.useEffect(() => {
    if (!waitingBrowser) return
    const timer = window.setInterval(() => {
      void fetchModelAuth()
        .then((next) => {
          onUpdated(next)
          if (next.account.status === 'credential-stored') {
            void focusMainWindow()
            onToast?.(t.authSignedIn)
          }
        })
        .catch(() => {})
    }, 1500)
    return () => window.clearInterval(timer)
  }, [waitingBrowser, onUpdated, onToast, t.authSignedIn])

  const accountAction = async (action: 'sign_in' | 'sign_out') => {
    setAccountBusy(true)
    setAccountError(null)
    try {
      onUpdated(await updateModelAuth({ action }))
      if (action === 'sign_out') onToast?.(t.authSignedOut)
    } catch (err) {
      setAccountError(err instanceof Error ? err.message : String(err))
    } finally {
      setAccountBusy(false)
    }
  }

  return (
    <SettingsGroup title={t.modelAccess}>
      {leading}

      {(snapshot?.providers ?? []).map((prov) => {
        if (prov.kind === 'account') {
          return (
            <SettingsRow
              key={prov.id}
              icon={<IconTile tone="blue"><KeyRound /></IconTile>}
              title={t.deepseekAccount}
              subtitle={
                <StatusDot tone={signedIn ? 'success' : waitingBrowser ? 'accent' : 'neutral'} pulse={waitingBrowser}>
                  {signedIn ? t.authSignedIn : waitingBrowser ? t.authWaiting : t.authNotSignedIn}
                </StatusDot>
              }
              control={
                signedIn ? (
                  <Button size="sm" variant="secondary" disabled={accountBusy} onClick={() => void accountAction('sign_out')}>
                    {t.authSignOut}
                  </Button>
                ) : (
                  <Button size="sm" variant="primary" disabled={!connected || accountBusy || waitingBrowser} onClick={() => void accountAction('sign_in')}>
                    {t.authSignInBrowser}
                  </Button>
                )
              }
            />
          )
        }
        return (
          <SettingsDisclosureRow
            key={prov.id}
            icon={<IconTile tone="orange"><KeyRound /></IconTile>}
            title={prov.displayName}
            subtitle={
              <StatusDot tone={prov.configured ? 'success' : 'neutral'}>
                {prov.configured ? t.providerModelsCount(prov.models.length) : t.providerNotConfigured}
              </StatusDot>
            }
          >
            <ProviderEditor snapshot={snapshot} existing={prov} onUpdated={onUpdated} onDone={() => {}} onToast={onToast} />
          </SettingsDisclosureRow>
        )
      })}

      {accountError && <div className="px-4 py-2 text-[12px] text-[var(--status-danger)]">{accountError}</div>}

      {adding ? (
        <ProviderEditor snapshot={snapshot} existing={null} onUpdated={onUpdated} onDone={() => setAdding(false)} onToast={onToast} />
      ) : (
        <SettingsRow
          title={t.providerAdd}
          control={
            <Button size="sm" variant="secondary" disabled={!connected} onClick={() => setAdding(true)}>
              {t.mcpAdd}
            </Button>
          }
        />
      )}

      {trailing}
    </SettingsGroup>
  )
}
