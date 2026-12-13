import * as React from 'react'
import { ChevronLeft, ExternalLink, KeyRound, List, LogIn, LogOut, RefreshCw, Settings2, X } from 'lucide-react'
import {
  fetchModelAuth,
  focusMainWindow,
  openExternalTarget,
  updateModelAuth,
  type ModelApiProtocol,
  type ModelAuthSnapshot,
} from '@/lib/gateway'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { PageShell } from '@/components/ui/page-shell'
import { PanelRow, SectionPanel } from '@/components/ui/section-panel'
import { Select } from '@/components/ui/select'
import { StatusDot } from '@/components/ui/status-dot'
import { Switch } from '@/components/ui/switch'
import { TopSegmentedTabs } from '@/components/ui/view-top-bar'
import { cn } from '@/lib/utils'
import { settingsLocale, settingsMessages } from './settings-text'

interface DeepSeekAuthModalProps {
  snapshot: ModelAuthSnapshot | null
  onUpdated: (next: ModelAuthSnapshot) => void
  onClose: () => void
  onToast?: (label: string) => void
}

type AuthTab = 'account' | 'apikey'

const PROTOCOLS: Array<{ value: ModelApiProtocol; label: string; placeholder: string }> = [
  { value: 'anthropic-messages', label: 'Anthropic', placeholder: 'https://api.deepseek.com/anthropic' },
  { value: 'openai-completions', label: 'OpenAI Chat', placeholder: 'https://api.deepseek.com/v1' },
  { value: 'openai-responses', label: 'OpenAI Responses', placeholder: 'https://api.deepseek.com/v1' },
]

/** The form fields for a model's saved capabilities (empty when never declared). */
export function declaredFormValues(declared?: { contextWindow?: number; maxTokens?: number; input: string[] }) {
  const formatCapacity = (n?: number) => (!n ? '' : n % 1e6 === 0 ? `${n / 1e6}M` : n % 1e3 === 0 ? `${n / 1e3}k` : String(n))
  return {
    contextWindow: formatCapacity(declared?.contextWindow),
    maxTokens: formatCapacity(declared?.maxTokens),
    image: Boolean(declared?.input.includes('image')),
  }
}

export function DeepSeekAuthModal({
  snapshot,
  onUpdated,
  onClose,
  onToast,
}: DeepSeekAuthModalProps) {
  const t = settingsMessages[settingsLocale()]
  const signedIn = snapshot?.account.status === 'credential-stored'
  const hasApiKey = Boolean(snapshot?.apiKey.configured)
  const initialTab: AuthTab = hasApiKey && !signedIn
    ? 'apikey'
    : snapshot?.account.available === false
      ? 'apikey'
      : 'account'

  const [tab, setTab] = React.useState<AuthTab>(initialTab)

  // Isolated state for DeepSeek Account tab
  const accountModels = React.useMemo(
    () => (snapshot?.models ?? []).filter((m) => m.provider === 'deepseek-account'),
    [snapshot?.models],
  )
  const [accountModel, setAccountModel] = React.useState(
    snapshot?.selection.provider === 'deepseek-account' ? snapshot.selection.model : (accountModels[0]?.id || ''),
  )

  // Isolated state for API Key tab (never polluted by DeepSeek Account models)
  const isApiSelection = Boolean(snapshot?.selection.provider && snapshot.selection.provider !== 'deepseek-account')
  const [protocol, setProtocol] = React.useState<ModelApiProtocol>(snapshot?.apiKey.protocol || 'anthropic-messages')
  // Pre-filled with the masked preview of the stored key (owner ruling 2026-12-05:
  // standard practice — the configured state belongs IN the field, not in a separate
  // status line). An input still holding the preview, or empty, saves no key at all.
  const [apiKeyInput, setApiKeyInput] = React.useState(snapshot?.apiKey.configured ? (snapshot?.apiKey.preview || '') : '')
  const [baseUrlInput, setBaseUrlInput] = React.useState(snapshot?.apiKey.baseUrl || '')
  const [apiModel, setApiModel] = React.useState(isApiSelection ? (snapshot?.selection.model || '') : '')
  // Capacity fields follow the official settings-models pattern (owner-selected
  // 2026-12-05): the model row carries a chevron into an advanced area where the
  // endpoint's owner — the only party who knows the truth — can declare the real
  // contextWindow and maxTokens. Empty means "unknown", and the backend clamps a
  // conservative pair rather than inventing a confident number.
  const [apiAdvancedOpen, setApiAdvancedOpen] = React.useState(false)
  const [apiListOpen, setApiListOpen] = React.useState(false)
  const [apiContextWindow, setApiContextWindow] = React.useState('')
  const [apiMaxTokens, setApiMaxTokens] = React.useState('')
  const [apiModalImage, setApiModalImage] = React.useState(false)
  const [apiFetchedModels, setApiFetchedModels] = React.useState<Array<{ id: string; label?: string }>>(
    isApiSelection ? (snapshot?.models ?? []).filter((m) => m.provider !== 'deepseek-account') : [],
  )
  const [fetchingModels, setFetchingModels] = React.useState(false)

  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const openedAttemptIdRef = React.useRef<string | null>(null)

  React.useEffect(() => {
    if (snapshot?.selection.provider === 'deepseek-account' && snapshot.selection.model) {
      setAccountModel(snapshot.selection.model)
    }
  }, [snapshot?.selection.provider, snapshot?.selection.model])

  React.useEffect(() => {
    if (snapshot?.apiKey.baseUrl !== undefined) setBaseUrlInput(snapshot.apiKey.baseUrl || '')
    if (snapshot?.apiKey.protocol) setProtocol(snapshot.apiKey.protocol)
    if (snapshot?.apiKey.configured) setApiKeyInput((cur) => cur || (snapshot?.apiKey.preview || ''))
  }, [snapshot?.apiKey.baseUrl, snapshot?.apiKey.protocol])

  const attempt = snapshot?.account.attempt
  const waitingBrowser = Boolean(
    attempt && ['initializing', 'waiting-browser', 'exchanging', 'committing'].includes(attempt.phase),
  )

  // Automatically open browser once per login attempt as soon as authorizeUrl becomes available.
  React.useEffect(() => {
    if (!attempt?.id || !attempt.authorizeUrl) return
    if (openedAttemptIdRef.current === attempt.id) return
    openedAttemptIdRef.current = attempt.id
    void openExternalTarget(attempt.authorizeUrl)
  }, [attempt?.id, attempt?.authorizeUrl])

  // Poll while waiting for browser OAuth completion; bring app window back to front on success.
  React.useEffect(() => {
    if (!waitingBrowser) return
    let cancelled = false
    const timer = window.setInterval(() => {
      void fetchModelAuth().then(async (next) => {
        if (cancelled) return
        if (next.account.status === 'credential-stored') {
          let finalSnap = next
          const firstRemote = next.models?.find((m) => m.provider === 'deepseek-account')?.id
          const targetModel = (next.selection.provider === 'deepseek-account' && next.selection.model)
            ? next.selection.model
            : firstRemote
          if (targetModel) {
            try {
              finalSnap = await updateModelAuth({ action: 'select_model', provider: 'deepseek-account', model: targetModel })
            } catch {
              // Keep current selection if remote switch fails.
            }
          }
          onUpdated(finalSnap)
          await focusMainWindow()
          onToast?.(t.authSignedIn)
          onClose()
          return
        }
        onUpdated(next)
      }).catch(() => {
        // Keep polling transiently.
      })
    }, 1500)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [waitingBrowser, onUpdated, onClose, onToast])

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const handleStartSignIn = async () => {
    setBusy(true)
    setError(null)
    try {
      const next = await updateModelAuth({ action: 'sign_in' })
      onUpdated(next)
      if (next.account.attempt?.id && next.account.attempt?.authorizeUrl) {
        openedAttemptIdRef.current = next.account.attempt.id
        void openExternalTarget(next.account.attempt.authorizeUrl)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t.authSignInFailed)
    } finally {
      setBusy(false)
    }
  }

  const handleCancelSignIn = async () => {
    if (!attempt?.id) return
    setBusy(true)
    try {
      const next = await updateModelAuth({ action: 'cancel_sign_in', attemptId: attempt.id })
      onUpdated(next)
    } finally {
      setBusy(false)
    }
  }

  const handleSignOut = async () => {
    setBusy(true)
    setError(null)
    try {
      const next = await updateModelAuth({ action: 'sign_out' })
      onUpdated(next)
      onToast?.(t.authSignedOut)
    } catch (err) {
      setError(err instanceof Error ? err.message : t.authSignOutFailed)
    } finally {
      setBusy(false)
    }
  }

  const handleProtocolChange = (nextProto: ModelApiProtocol) => {
    if (nextProto === protocol) return
    setProtocol(nextProto)
    setError(null)
    // Clear models fetched under a different protocol so stale models never carry over.
    setApiFetchedModels([])
    if (nextProto !== snapshot?.apiKey.protocol) {
      setApiModel('')
    }
  }

  // Keys are optional (owner ruling 2026-12-05): local or trusted relays often
  // need no credential at all. Fetch is always allowed; save needs a model.
  const canFetchApiModels = true
  const canSaveApiKey = Boolean(apiModel.trim())

  const handleFetchRemoteModels = async () => {
    if (!canFetchApiModels) return
    setFetchingModels(true)
    setError(null)
    try {
      const res = await updateModelAuth({
        action: 'fetch_models',
        protocol,
        baseUrl: baseUrlInput.trim(),
        apiKey: apiKeyInput.trim(),
      })
      const list = Array.isArray(res.models) ? res.models : []
      setApiFetchedModels(list)
      // Manual input is authoritative: only adopt the first remote model when the
      // field is still empty. Clobbering a typed id silently discards the owner's intent.
      if (list.length > 0 && !apiModel.trim()) {
        setApiModel(list[0].id)
      }
      if (list.length === 0) setError(t.authNoModels)
    } catch (err) {
      setError(err instanceof Error ? err.message : t.authFetchFailed)
    } finally {
      setFetchingModels(false)
    }
  }

  // The declared capabilities of the chosen model fill the form, so opening and saving
  // again keeps them; a model never declared starts from the defaults.
  const declared = snapshot?.apiKey.models?.find((m) => m.id === apiModel)
  React.useEffect(() => {
    const form = declaredFormValues(declared)
    setApiContextWindow(form.contextWindow)
    setApiMaxTokens(form.maxTokens)
    setApiModalImage(form.image)
  }, [declared?.id, declared?.contextWindow, declared?.maxTokens, declared?.input.join(',')])
  const parseCapacity = (text: string): number | undefined => {
    const trimmed = text.trim()
    if (!trimmed) return undefined
    const m = /^(\d+(?:\.\d+)?)\s*([kKmM]?)$/.exec(trimmed)
    if (!m) return Number.NaN
    const scale = m[2].toLowerCase() === 'k' ? 1e3 : m[2].toLowerCase() === 'm' ? 1e6 : 1
    return Math.round(Number(m[1]) * scale)
  }
  const handleSaveApiKey = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canSaveApiKey) return
    const keyRaw = apiKeyInput.trim()
    const key = keyRaw && keyRaw !== (snapshot?.apiKey.preview || '') ? keyRaw : ''
    const baseUrl = baseUrlInput.trim()
    const model = apiModel.trim()
    setBusy(true)
    setError(null)
    try {
      const contextWindow = parseCapacity(apiContextWindow)
      const maxTokens = parseCapacity(apiMaxTokens)
      if (Number.isNaN(contextWindow) || Number.isNaN(maxTokens)) {
        setError(t.authCapacityInvalid)
        setBusy(false)
        return
      }
      const next = await updateModelAuth({
        action: 'set_api_key',
        protocol,
        ...(key ? { apiKey: key } : {}),
        baseUrl,
        model,
        ...(contextWindow ? { contextWindow } : {}),
        ...(maxTokens ? { maxTokens } : {}),
        inputModalities: apiModalImage ? ['text', 'image'] : ['text'],
      })
      onUpdated(next)
      setApiKeyInput('')
      onToast?.(t.authSaved)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : t.authSaveFailed)
    } finally {
      setBusy(false)
    }
  }

  const handleClearApiKey = async () => {
    setBusy(true)
    setError(null)
    try {
      const next = await updateModelAuth({ action: 'clear_api_key' })
      onUpdated(next)
      setApiKeyInput('')
      setApiFetchedModels([])
      setApiModel('')
      onToast?.(t.authKeyCleared)
    } catch (err) {
      setError(err instanceof Error ? err.message : t.authClearFailed)
    } finally {
      setBusy(false)
    }
  }

  const handleSelectAccountModel = async (model: string) => {
    setAccountModel(model)
    try {
      const next = await updateModelAuth({ action: 'select_model', provider: 'deepseek-account', model })
      onUpdated(next)
      onToast?.(t.authSwitched(model))
    } catch (err) {
      setError(err instanceof Error ? err.message : t.authSwitchFailed)
    }
  }

  const currentProtoMeta = PROTOCOLS.find((p) => p.value === protocol) ?? PROTOCOLS[0]

  return (
    <PageShell
      title={t.modelAccess}
      icon={<KeyRound className="h-[22px] w-[22px]" strokeWidth={2.1} />}
      iconColor="var(--accent-primary)"
      leading={
        <Button
          variant="chrome"
          onClick={onClose}
          aria-label={t.back}
          tooltip={t.back}
        >
          <ChevronLeft className="h-4 w-4" />
        </Button>
      }
      center={
        <TopSegmentedTabs
          ariaLabel={t.authMethod}
          value={tab}
          options={[
            { value: 'account', label: t.authAccount },
            { value: 'apikey', label: t.authApiKey },
          ]}
          onChange={(v) => {
            setTab(v as AuthTab)
            setError(null)
          }}
        />
      }
      contentClassName="space-y-6"
    >
      {(error || snapshot?.errors?.length) && (
        <div role="alert" className="px-3.5 py-2.5 rounded-[10px] bg-[var(--status-danger-soft)] text-[12px] text-[var(--status-danger)] break-words">
          {error || snapshot?.errors?.join('\n')}
        </div>
      )}

      {tab === 'account' ? (
        <div className="space-y-6">
          <SectionPanel title={t.authAccount}>
            {signedIn ? (
              <PanelRow
                title={t.deepseekAccount}
                subtitle={<StatusDot tone="success">{t.authSignedIn}</StatusDot>}
                control={
                  <Button size="sm" variant="destructive" disabled={busy} onClick={() => void handleSignOut()}>
                    <LogOut className="h-3.5 w-3.5" />
                    {t.authSignOut}
                  </Button>
                }
              />
            ) : waitingBrowser ? (
              <PanelRow
                title={t.deepseekAccount}
                subtitle={<StatusDot tone="warning" pulse>{t.authWaiting}</StatusDot>}
                control={
                  <div className="flex items-center gap-2">
                    {attempt?.authorizeUrl && (
                      <Button size="sm" variant="secondary" onClick={() => void openExternalTarget(attempt.authorizeUrl!)}>
                        <ExternalLink className="h-3.5 w-3.5" />
                        {t.authReopen}
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => void handleCancelSignIn()}>
                      {t.cancel}
                    </Button>
                  </div>
                }
              />
            ) : (
              <PanelRow
                title={t.deepseekAccount}
                subtitle={<StatusDot tone="neutral">{snapshot?.account.available === false ? t.authUnavailable : t.offline}</StatusDot>}
                control={
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={busy || snapshot?.account.available === false}
                    onClick={() => void handleStartSignIn()}
                  >
                    <LogIn className="h-3.5 w-3.5" />
                    {t.authSignInBrowser}
                  </Button>
                }
              />
            )}
          </SectionPanel>

          {signedIn && accountModels.length > 0 && (
            <SectionPanel title={t.authModels}>
              <PanelRow
                title={t.authDefaultModel}
                control={
                  <Select
                    variant="inline"
                    aria-label={t.authDefaultModel}
                    value={accountModel}
                    onValueChange={(v) => void handleSelectAccountModel(v)}
                    options={accountModels.map((opt) => ({ value: opt.id, label: opt.label || opt.id }))}
                  />
                }
              />
            </SectionPanel>
          )}
        </div>
      ) : (
        <form onSubmit={(e) => void handleSaveApiKey(e)} className="space-y-6">
          <SectionPanel title={t.authApiKey}>
            <PanelRow
              title={t.authProtocol}
              control={
                <Select
                  variant="inline"
                  aria-label={t.authProtocol}
                  value={protocol}
                  onValueChange={(v) => handleProtocolChange(v as ModelApiProtocol)}
                  options={PROTOCOLS.map((p) => ({ value: p.value, label: p.label }))}
                />
              }
            />
            <PanelRow
              title={t.authBaseUrl}
              control={
                <Input
                  variant="inline"
                  type="url"
                  value={baseUrlInput}
                  onChange={(e) => setBaseUrlInput(e.target.value)}
                  placeholder={currentProtoMeta.placeholder}
                  autoComplete="off"
                  className="w-[260px]"
                />
              }
            />
            <PanelRow
              title="API Key"
              control={
                <div className="relative w-[260px]">
                  <Input
                    variant="inline"
                    type="password"
                    value={apiKeyInput}
                    onChange={(e) => setApiKeyInput(e.target.value)}
                    placeholder="sk-..."
                    autoComplete="off"
                    className={hasApiKey ? 'pr-6' : undefined}
                  />
                  {hasApiKey && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleClearApiKey()}
                      title={t.authClear}
                      aria-label={t.authClear}
                      className="absolute right-0 top-1/2 -translate-y-1/2 inline-flex items-center justify-center h-5 w-5 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer disabled:opacity-40"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              }
            />
            <PanelRow
              title={t.authDefaultModel}
              control={
                <div className="flex items-center gap-1.5 w-[280px]">
                  <Input
                    variant="inline"
                    type="text"
                    value={apiModel}
                    onChange={(e) => setApiModel(e.target.value)}
                    placeholder="model-id"
                    autoComplete="off"
                    className="flex-1 min-w-0"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={fetchingModels || !canFetchApiModels}
                    onClick={() => void handleFetchRemoteModels()}
                    title={fetchingModels ? t.authFetching : t.authFetch}
                    aria-label={t.authFetch}
                    className="px-2 shrink-0"
                  >
                    <RefreshCw className={cn('h-3.5 w-3.5', fetchingModels && 'animate-spin')} />
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={apiListOpen ? 'primary' : 'secondary'}
                    disabled={apiFetchedModels.length === 0}
                    onClick={() => {
                      setApiListOpen((v) => !v)
                      setApiAdvancedOpen(false)
                    }}
                    title={t.authModelList}
                    aria-label={t.authModelList}
                    className="px-2 shrink-0"
                  >
                    <List className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={apiAdvancedOpen ? 'primary' : 'secondary'}
                    onClick={() => {
                      setApiAdvancedOpen((v) => !v)
                      setApiListOpen(false)
                    }}
                    title={t.authModelAdvanced}
                    aria-label={t.authModelAdvanced}
                    className="px-2 shrink-0"
                  >
                    <Settings2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              }
            />
          </SectionPanel>

          {apiListOpen && apiFetchedModels.length > 0 && (
            <SectionPanel title={t.authModelList}>
              <div className="max-h-48 overflow-y-auto scroll-none divide-y divide-[var(--border-hairline)]">
                {apiFetchedModels.slice(0, 30).map((opt) => {
                  const active = apiModel === opt.id
                  return (
                    <PanelRow
                      key={opt.id}
                      compact
                      highlighted={active}
                      title={<span className="font-mono text-[12px]">{opt.id}</span>}
                      onClick={() => {
                        setApiModel(opt.id)
                        setApiListOpen(false)
                      }}
                    />
                  )
                })}
              </div>
            </SectionPanel>
          )}

          {apiAdvancedOpen && (
            <SectionPanel title={t.authModelAdvanced}>
              <PanelRow
                title={t.authContextWindow}
                control={
                  <Input
                    variant="inline"
                    type="text"
                    inputMode="numeric"
                    value={apiContextWindow}
                    onChange={(e) => setApiContextWindow(e.target.value)}
                    placeholder="128k"
                    autoComplete="off"
                    className="w-[140px]"
                  />
                }
              />
              <PanelRow
                title={t.authMaxTokens}
                control={
                  <Input
                    variant="inline"
                    type="text"
                    inputMode="numeric"
                    value={apiMaxTokens}
                    onChange={(e) => setApiMaxTokens(e.target.value)}
                    placeholder="32k"
                    autoComplete="off"
                    className="w-[140px]"
                  />
                }
              />
              <PanelRow
                title={t.authModalImage}
                control={
                  <Switch
                    checked={apiModalImage}
                    onCheckedChange={setApiModalImage}
                    aria-label={t.authModalImage}
                  />
                }
              />
            </SectionPanel>
          )}

          <div className="flex items-center justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={onClose}>
              {t.cancel}
            </Button>
            <Button type="submit" size="sm" variant="primary" disabled={busy || !canSaveApiKey}>
              {busy ? t.authSaving : t.authSaveEnable}
            </Button>
          </div>
        </form>
      )}
    </PageShell>
  )
}
