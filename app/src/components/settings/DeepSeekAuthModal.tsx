import * as React from 'react'
import { createPortal } from 'react-dom'
import { CheckCircle2, ExternalLink, KeyRound, List, LogIn, LogOut, RefreshCw, Settings2, X } from 'lucide-react'
import whaleLogoMarkUrl from '@/assets/whale-logo-mark.png'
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
import { SegmentedControl } from '@/components/ui/segmented-control'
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
  const backdropPressRef = React.useRef(false)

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

  const dialog = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t.authDialog}
      // Backdrop dismissal requires intent on BOTH ends of the gesture: the press
      // must start on the backdrop and end there. A drag that begins inside the
      // dialog (text selection, slider) and escapes the frame is not a close request.
      onMouseDown={(e) => {
        backdropPressRef.current = e.target === e.currentTarget
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && backdropPressRef.current) onClose()
        backdropPressRef.current = false
      }}
      className="fixed inset-0 z-50 bg-black/35 backdrop-blur-xs flex items-center justify-center p-5 animate-backdrop-in"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[460px] max-h-[80vh] overflow-y-auto scroll-none liquid-glass-sheet animate-sheet-in"
      >
        <div className="px-5 pt-5 pb-4 flex items-start gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <img src={whaleLogoMarkUrl} alt={t.authLogoAlt} className="h-10 w-10 rounded-[10px] object-contain shrink-0" />
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                {snapshot?.ready ? t.authTitleReady : t.authTitleSetup}
              </h2>
              <p className="text-[12px] text-[var(--text-secondary)] mt-0.5">
                {t.authIntro}
              </p>
            </div>
          </div>
        </div>

        <div className="px-5 pb-5 space-y-4">
          <SegmentedControl
            aria-label={t.authMethod}
            value={tab}
            options={[
              { value: 'account', label: t.authAccount },
              { value: 'apikey', label: t.authApiKey },
            ]}
            onValueChange={(v) => {
              setTab(v as AuthTab)
              setError(null)
            }}
          />

          {(error || snapshot?.errors?.length) && (
            <div role="alert" className="px-3 py-2 rounded-[8px] bg-[var(--status-danger-soft)] text-[12px] text-[var(--status-danger)] break-words">
              {error || snapshot?.errors?.join('\n')}
            </div>
          )}

          {tab === 'account' ? (
            <div className="space-y-3.5">
              {signedIn ? (
                <>
                  <div className="p-3.5 rounded-[10px] bg-[var(--bg-surface-solid)] border border-[var(--border-subtle)] flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2 min-w-0">
                      <CheckCircle2 className="h-4 w-4 text-[var(--status-success)] shrink-0" />
                      <span className="text-[13px] font-medium text-[var(--text-primary)]">{t.authSignedIn}</span>
                    </div>
                    <Button size="sm" variant="destructive" disabled={busy} onClick={() => void handleSignOut()}>
                      <LogOut className="h-3.5 w-3.5" />
                      {t.authSignOut}
                    </Button>
                  </div>

                  {accountModels.length > 0 && (
                    <div className="space-y-1.5">
                      <span className="text-[12px] text-[var(--text-secondary)] block">{t.authModels}</span>
                      <div className="grid grid-cols-2 gap-2">
                        {accountModels.map((opt) => {
                          const active = accountModel === opt.id
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => void handleSelectAccountModel(opt.id)}
                              className={cn(
                                'px-3 py-2 rounded-[9px] border text-left transition-colors duration-150 cursor-pointer',
                                active
                                  ? 'bg-[var(--accent-soft)] border-[var(--accent-primary)] text-[var(--accent-primary)] font-medium'
                                  : 'bg-[var(--bg-surface-solid)] border-[var(--border-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]',
                              )}
                            >
                              <span className="block text-[12.5px] truncate">{opt.label || opt.id}</span>
                              {opt.label && opt.label !== opt.id && (
                                <span className="block text-[10.5px] font-mono opacity-70 truncate mt-0.5">{opt.id}</span>
                              )}
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  )}
                </>
              ) : waitingBrowser ? (
                <div className="p-3.5 rounded-[10px] bg-[var(--bg-surface-solid)] border border-[var(--border-subtle)] space-y-2.5">
                  <p className="text-[13px] text-[var(--text-primary)]">{t.authWaiting}</p>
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
                </div>
              ) : (
                <div className="space-y-2.5">
                  <Button
                    variant="primary"
                    className="w-full"
                    disabled={busy || snapshot?.account.available === false}
                    onClick={() => void handleStartSignIn()}
                  >
                    <LogIn className="h-4 w-4" />
                    {snapshot?.account.available === false ? t.authUnavailable : t.authSignInBrowser}
                  </Button>
                  <p className="text-[11.5px] text-[var(--text-muted)] text-center">
                    {t.authAfterSignIn}
                  </p>
                </div>
              )}
            </div>
          ) : (
            <form onSubmit={(e) => void handleSaveApiKey(e)} className="space-y-3.5">
              <div className="space-y-1.5">
                <span className="text-[12px] text-[var(--text-secondary)] block">{t.authProtocol}</span>
                <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label={t.authProtocol}>
                  {PROTOCOLS.map((item) => {
                    const active = protocol === item.value
                    return (
                      <button
                        key={item.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => handleProtocolChange(item.value)}
                        className={cn(
                          'px-2.5 py-1.5 rounded-[8px] border text-[12px] text-center transition-colors cursor-pointer truncate',
                          active
                            ? 'bg-[var(--accent-soft)] border-[var(--accent-primary)] text-[var(--accent-primary)] font-medium'
                            : 'bg-[var(--bg-surface-solid)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                        )}
                      >
                        {item.label}
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-[12px] text-[var(--text-secondary)] block">
                  {t.authBaseUrl}
                </label>
                <Input
                  type="url"
                  value={baseUrlInput}
                  onChange={(e) => setBaseUrlInput(e.target.value)}
                  placeholder={currentProtoMeta.placeholder}
                  autoComplete="off"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-[12px] text-[var(--text-secondary)] block">API Key</label>
                <div className="relative">
                  <Input
                    type="password"
                    value={apiKeyInput}
                    onChange={(e) => setApiKeyInput(e.target.value)}
                    placeholder="sk-..."
                    autoComplete="off"
                    className={hasApiKey ? 'pr-8' : undefined}
                  />
                  {hasApiKey && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleClearApiKey()}
                      title={t.authClear}
                      aria-label={t.authClear}
                      className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex items-center justify-center h-5 w-5 rounded text-[var(--text-muted)] hover:text-[var(--danger-primary,var(--text-primary))] cursor-pointer disabled:opacity-40"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-[12px] text-[var(--text-secondary)]">{t.authDefaultModel}</label>
                  <button
                    type="button"
                    disabled={fetchingModels || !canFetchApiModels}
                    onClick={() => void handleFetchRemoteModels()}
                    className="inline-flex items-center gap-1 text-[11.5px] text-[var(--accent-primary)] hover:underline cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:no-underline"
                  >
                    <RefreshCw className={cn('h-3 w-3', fetchingModels && 'animate-spin')} />
                    {fetchingModels ? t.authFetching : t.authFetch}
                  </button>
                </div>
                {/* Owner-selected row grammar (2026-12-05): the input is the authority;
                    two trailing buttons disclose the fetched list and the capacity
                    configuration in place — the row is the unit, not a stack of panels. */}
                <div className="flex items-stretch gap-1.5">
                  <div className="flex-1 min-w-0">
                    <Input
                      type="text"
                      value={apiModel}
                      onChange={(e) => setApiModel(e.target.value)}
                      placeholder="model-id"
                      autoComplete="off"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={apiFetchedModels.length === 0}
                    onClick={() => {
                      setApiListOpen((v) => !v)
                      setApiAdvancedOpen(false)
                    }}
                    aria-expanded={apiListOpen}
                    title={t.authModelList}
                    className={cn(
                      'shrink-0 inline-flex items-center justify-center w-9 rounded-[9px] border cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed',
                      apiListOpen
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)] text-[var(--accent-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface-solid)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    <List className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setApiAdvancedOpen((v) => !v)
                      setApiListOpen(false)
                    }}
                    aria-expanded={apiAdvancedOpen}
                    title={t.authModelAdvanced}
                    className={cn(
                      'shrink-0 inline-flex items-center justify-center w-9 rounded-[9px] border cursor-pointer',
                      apiAdvancedOpen
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)] text-[var(--accent-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface-solid)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    <Settings2 className="h-3.5 w-3.5" />
                  </button>
                </div>
                {apiListOpen && apiFetchedModels.length > 0 && (
                  <div className="rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-surface-solid)] divide-y divide-[var(--border-hairline)] max-h-36 overflow-y-auto scroll-none">
                    {apiFetchedModels.slice(0, 24).map((opt) => {
                      const active = apiModel === opt.id
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            setApiModel(opt.id)
                            setApiListOpen(false)
                          }}
                          className={cn(
                            'w-full flex items-center gap-2 px-3 py-1.5 text-left text-[12px] font-mono transition-colors cursor-pointer',
                            active
                              ? 'text-[var(--accent-primary)] font-medium bg-[var(--accent-soft)]'
                              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                          )}
                        >
                          <span className={cn('h-1.5 w-1.5 rounded-full shrink-0', active ? 'bg-[var(--accent-primary)]' : 'bg-transparent')} />
                          {opt.id}
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>

              {/* Capacity disclosure, disclosed by the row's settings button:
                  the truth about window, output cap and modalities belongs to the
                  endpoint owner, not to a fabricated default. */}
              {apiAdvancedOpen && (
                <div className="rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-surface-solid)] px-3 py-2.5 space-y-2.5">
                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex flex-col gap-1">
                      <span className="text-[10.5px] text-[var(--text-muted)]">{t.authContextWindow}</span>
                      <Input
                        type="text"
                        inputMode="numeric"
                        value={apiContextWindow}
                        onChange={(e) => setApiContextWindow(e.target.value)}
                        placeholder="128k"
                        autoComplete="off"
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-[10.5px] text-[var(--text-muted)]">{t.authMaxTokens}</span>
                      <Input
                        type="text"
                        inputMode="numeric"
                        value={apiMaxTokens}
                        onChange={(e) => setApiMaxTokens(e.target.value)}
                        placeholder="32k"
                        autoComplete="off"
                      />
                    </label>
                  </div>
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={apiModalImage}
                      onChange={(e) => setApiModalImage(e.target.checked)}
                      className="h-3.5 w-3.5 accent-[var(--accent-primary)]"
                    />
                    <span className="text-[11.5px] text-[var(--text-secondary)]">{t.authModalImage}</span>
                  </label>
                </div>
              )}

              <Button type="submit" variant="primary" className="w-full" disabled={busy || !canSaveApiKey}>
                <KeyRound className="h-4 w-4" />
                {busy ? t.authSaving : t.authSaveEnable}
              </Button>
            </form>
          )}
        </div>
      </div>
    </div>
  )
  return typeof document !== 'undefined' ? createPortal(dialog, document.body) : dialog
}
