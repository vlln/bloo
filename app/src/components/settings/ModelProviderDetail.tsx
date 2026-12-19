import * as React from 'react'
import { ArrowUpRight, Check, Key as KeyRound, Plus, ArrowsClockwise as RefreshCw, SlidersHorizontal as Settings2, Trash as Trash2 } from '@phosphor-icons/react'
import { useEscapeLayer } from '@/lib/escape-stack'
import {
  fetchModelAuth,
  focusMainWindow,
  openExternalTarget,
  updateModelAuth,
  type ModelApiProtocol,
  type ModelAuthSnapshot,
  type ModelProviderRecord,
} from '@/lib/gateway'
import { BackButton, Button, IconAction } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { PageShell } from '@/components/ui/page-shell'
import { PanelRow, SectionPanel } from '@/components/ui/section-panel'
import { Select } from '@/components/ui/select'
import { StatusDot } from '@/components/ui/status-dot'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { declaredFormValues } from './DeepSeekAuthModal'
import { settingsLocale, settingsMessages } from './settings-text'

interface ModelProviderDetailProps {
  snapshot: ModelAuthSnapshot | null
  providerId: string | null // null => creating a new custom provider
  onUpdated: (next: ModelAuthSnapshot) => void
  onClose: () => void
  onToast?: (label: string) => void
}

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

export function ModelProviderDetail({
  snapshot,
  providerId,
  onUpdated,
  onClose,
  onToast,
}: ModelProviderDetailProps) {
  const t = settingsMessages[settingsLocale()]
  useEscapeLayer(true, onClose)

  const existing: ModelProviderRecord | null = React.useMemo(
    () => (providerId ? (snapshot?.providers ?? []).find((p) => p.id === providerId) ?? null : null),
    [snapshot?.providers, providerId],
  )
  const isAccount = providerId === 'deepseek-account' || existing?.kind === 'account'
  const isNew = !providerId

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
  const openedAttemptIdRef = React.useRef<string | null>(null)

  const signedIn = snapshot?.account.status === 'credential-stored'
  const attempt = snapshot?.account.attempt
  const waitingBrowser = Boolean(
    isAccount && attempt && ['initializing', 'waiting-browser', 'exchanging', 'committing'].includes(attempt.phase),
  )

  React.useEffect(() => {
    if (!isAccount || !attempt?.authorizeUrl || !attempt.id) return
    if (openedAttemptIdRef.current === attempt.id) return
    openedAttemptIdRef.current = attempt.id
    void openExternalTarget(attempt.authorizeUrl)
  }, [isAccount, attempt?.authorizeUrl, attempt?.id])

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

  const handleSignIn = async () => {
    setBusy(true)
    setError(null)
    try {
      const next = await updateModelAuth({ action: 'sign_in' })
      onUpdated(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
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
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleFetchRemote = async () => {
    const cleanUrl = baseUrl.trim()
    if (!cleanUrl) return
    setFetching(true)
    setError(null)
    try {
      const trimmedKey = apiKeyInput.trim()
      const sendKey = existing?.configured && trimmedKey === (existing.preview || '') ? '' : trimmedKey
      const res = await updateModelAuth({
        action: 'fetch_models',
        protocol,
        baseUrl: cleanUrl,
        ...(sendKey ? { apiKey: sendKey } : {}),
        ...(existing?.id ? { providerId: existing.id } : {}),
      }) as unknown as { ok?: boolean; models?: Array<{ id: string; label?: string }>; error?: string }
      if (Array.isArray(res?.models) && res.models.length > 0) {
        setRemoteModels(res.models)
      } else {
        setError(res?.error || t.authFetchFailed)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setFetching(false)
    }
  }

  const toggleRemoteModel = (id: string) => {
    setModels((prev) => {
      if (prev.some((m) => m.id === id)) return prev.filter((m) => m.id !== id)
      return [...prev, { id, contextWindow: '', maxTokens: '', image: false }]
    })
  }

  const handleAddManualModel = () => {
    const clean = newModelId.trim()
    if (!clean) return
    setModels((prev) => (prev.some((m) => m.id === clean) ? prev : [...prev, { id: clean, contextWindow: '', maxTokens: '', image: false }]))
    setNewModelId('')
  }

  const updateDraftModel = (id: string, patch: Partial<DraftModel>) => {
    setModels((prev) => prev.map((m) => (m.id === id ? { ...m, ...patch } : m)))
  }

  const handleSaveProvider = async () => {
    const cleanName = displayName.trim()
    const cleanUrl = baseUrl.trim()
    if (!cleanUrl || models.length === 0) return
    setBusy(true)
    setError(null)
    try {
      const trimmedKey = apiKeyInput.trim()
      const sendKey = existing?.configured && trimmedKey === (existing.preview || '') ? '' : trimmedKey
      const next = await updateModelAuth({
        action: 'save_provider',
        ...(existing?.id ? { providerId: existing.id } : {}),
        displayName: cleanName || existing?.displayName || t.providerNamePlaceholder,
        protocol,
        baseUrl: cleanUrl,
        ...(sendKey ? { apiKey: sendKey } : {}),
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
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleDeleteProvider = async () => {
    if (!existing?.id || existing.kind === 'account') return
    setBusy(true)
    setError(null)
    try {
      const next = await updateModelAuth({ action: 'delete_provider', providerId: existing.id })
      onUpdated(next)
      onToast?.(t.providerRemoved)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const activeProto = PROTOCOLS.find((p) => p.value === protocol) || PROTOCOLS[0]
  const pageTitle = isAccount
    ? t.deepseekAccount
    : (isNew ? t.providerAddTitle : (existing?.displayName || providerId || t.providerAddTitle))

  return (
    <PageShell
      title={pageTitle}
      icon={<KeyRound className="h-[22px] w-[22px]" weight="duotone" />}
      leading={<BackButton onClick={onClose} label={t.back} />}
    >
      <div className="space-y-4">
        {isAccount ? (
          <>
            <SectionPanel title={t.deepseekAccount}>
              <PanelRow
                title={t.deepseekAccount}
                subtitle={
                  <StatusDot tone={signedIn ? 'success' : waitingBrowser ? 'accent' : 'neutral'} pulse={waitingBrowser}>
                    {signedIn ? t.authSignedIn : waitingBrowser ? t.authWaiting : t.authNotSignedIn}
                  </StatusDot>
                }
                control={
                  signedIn ? (
                    <Button size="sm" variant="secondary" disabled={busy} onClick={() => void handleSignOut()}>
                      {t.authSignOut}
                    </Button>
                  ) : (
                    <Button size="sm" variant="primary" disabled={busy || waitingBrowser} onClick={() => void handleSignIn()}>
                      <span>{t.authSignInBrowser}</span>
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    </Button>
                  )
                }
              />
            </SectionPanel>

            {signedIn && (existing?.models?.length ?? 0) > 0 && (
              <SectionPanel title={t.providerModelsGroup}>
                {(existing?.models ?? []).map((m) => {
                  const selected = snapshot?.selection.provider === 'deepseek-account' && snapshot.selection.model === m.id
                  return (
                    <PanelRow
                      key={m.id}
                      title={m.name || m.id}
                      subtitle={m.id !== m.name ? m.id : undefined}
                      control={
                        selected ? (
                          <Check className="h-4 w-4 text-[var(--accent-primary)]" weight="bold" />
                        ) : (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy}
                            onClick={() => {
                              setBusy(true)
                              void updateModelAuth({ action: 'select_model', provider: 'deepseek-account', model: m.id })
                                .then((next) => { onUpdated(next); onToast?.(t.authSaved) })
                                .catch((e) => setError(e instanceof Error ? e.message : String(e)))
                                .finally(() => setBusy(false))
                            }}
                          >
                            {t.providerUseModel}
                          </Button>
                        )
                      }
                    />
                  )
                })}
              </SectionPanel>
            )}
          </>
        ) : (
          <>
            <SectionPanel title={t.providerConnGroup}>
              <PanelRow
                title={t.providerNameLabel}
                control={
                  <Input
                    variant="inline"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder={t.providerNamePlaceholder}
                    className="w-56"
                  />
                }
              />
              <PanelRow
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
              <PanelRow
                title={t.authBaseUrl}
                control={
                  <Input
                    variant="inline"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder={activeProto.placeholder}
                    className="w-64"
                  />
                }
              />
              <PanelRow
                title={t.apiKey}
                control={
                  <Input
                    variant="inline"
                    type="password"
                    value={apiKeyInput}
                    onChange={(e) => setApiKeyInput(e.target.value)}
                    placeholder={t.authKeepKeyPlaceholder}
                    className="w-64"
                  />
                }
              />
            </SectionPanel>

            <SectionPanel title={t.providerModelsGroup}>
              <PanelRow
                title={t.providerAddModel}
                control={
                  <div className="flex items-center gap-1.5">
                    <Input
                      variant="inline"
                      value={newModelId}
                      onChange={(e) => setNewModelId(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          handleAddManualModel()
                        }
                      }}
                      placeholder={t.providerModelIdPlaceholder}
                      className="w-44"
                    />
                    <IconAction size="md" label={t.providerAddModel} onClick={handleAddManualModel} disabled={!newModelId.trim()}>
                      <Plus className="h-3.5 w-3.5" />
                    </IconAction>
                    <Button size="sm" variant="secondary" disabled={fetching || !baseUrl.trim()} onClick={() => void handleFetchRemote()}>
                      <RefreshCw className={cn('h-3.5 w-3.5', fetching && 'animate-spin')} />
                      <span>{t.authFetch}</span>
                    </Button>
                  </div>
                }
              />

              {remoteModels.length > 0 && (
                <div className="max-h-44 overflow-y-auto scroll-none border-t border-[var(--border-hairline)] px-3.5 py-2 flex flex-wrap gap-1.5">
                  {remoteModels.map((rm) => {
                    const checked = models.some((m) => m.id === rm.id)
                    return (
                      <button
                        key={rm.id}
                        type="button"
                        onClick={() => toggleRemoteModel(rm.id)}
                        className={cn(
                          'inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[12px] transition-colors duration-150 cursor-pointer press-pill',
                          checked
                            ? 'bg-[var(--accent-soft)] text-[var(--accent-primary)] font-medium'
                            : 'bg-[var(--bg-pill)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                        )}
                      >
                        {checked && <Check className="h-3 w-3" weight="bold" />}
                        <span className="max-w-[200px] truncate">{rm.label || rm.id}</span>
                      </button>
                    )
                  })}
                </div>
              )}

              {models.map((m) => {
                const open = expandedModel === m.id
                return (
                  <React.Fragment key={m.id}>
                    <PanelRow
                      title={m.id}
                      control={
                        <div className="flex items-center gap-1.5">
                          <IconAction
                            size="md"
                            label={t.authAdvanced}
                            onClick={() => setExpandedModel(open ? null : m.id)}
                          >
                            <Settings2 className={cn('h-3.5 w-3.5', open && 'text-[var(--accent-primary)]')} />
                          </IconAction>
                          <IconAction
                            size="md"
                            tone="danger"
                            label={t.remove}
                            onClick={() => setModels((prev) => prev.filter((x) => x.id !== m.id))}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </IconAction>
                        </div>
                      }
                    />
                    {open && (
                      <div className="border-t border-[var(--border-hairline)] bg-[var(--bg-hover)]/40 divide-y divide-[var(--border-hairline)]">
                        <PanelRow
                          title={t.authContextWindow}
                          control={
                            <Input
                              variant="inline"
                              value={m.contextWindow}
                              onChange={(e) => updateDraftModel(m.id, { contextWindow: e.target.value })}
                              placeholder="256k"
                              className="w-28"
                            />
                          }
                        />
                        <PanelRow
                          title={t.authMaxTokens}
                          control={
                            <Input
                              variant="inline"
                              value={m.maxTokens}
                              onChange={(e) => updateDraftModel(m.id, { maxTokens: e.target.value })}
                              placeholder="16k"
                              className="w-28"
                            />
                          }
                        />
                        <PanelRow
                          title={t.authInputImage}
                          control={
                            <Switch
                              checked={m.image}
                              aria-label={t.authInputImage}
                              onCheckedChange={(checked) => updateDraftModel(m.id, { image: checked })}
                            />
                          }
                        />
                      </div>
                    )}
                  </React.Fragment>
                )
              })}
            </SectionPanel>

            <div className="flex items-center justify-between pt-1">
              {!isNew ? (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void handleDeleteProvider()}>
                  <Trash2 className="h-3.5 w-3.5 text-[var(--status-danger)]" />
                  <span className="text-[var(--status-danger)]">{t.providerDelete}</span>
                </Button>
              ) : <span />}
              <div className="flex items-center gap-2">
                <Button size="sm" variant="ghost" onClick={onClose}>{t.cancel}</Button>
                <Button size="sm" variant="primary" disabled={busy || !baseUrl.trim() || models.length === 0} onClick={() => void handleSaveProvider()}>
                  {t.save}
                </Button>
              </div>
            </div>
          </>
        )}

        {error && (
          <div className="rounded-xl bg-[var(--status-danger)]/10 px-3.5 py-2.5 text-[12px] text-[var(--status-danger)]">
            {error}
          </div>
        )}
      </div>
    </PageShell>
  )
}
