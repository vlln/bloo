import * as React from 'react'
import QRCode from 'qrcode'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { PanelRow, SectionPanel } from '@/components/ui/section-panel'
import { StatusDot } from '@/components/ui/status-dot'
import { fetchFeishuSetup, HOST_INVALID_KEY_ERROR, openExternalTarget, updateFeishuSetup, workKey, type FeishuSetupStatus } from '@/lib/gateway'
import { feishuLocale, feishuMessages } from './feishu-text'

const scanKey: Record<Exclude<FeishuSetupStatus['scan']['phase'], 'idle'>, keyof typeof feishuMessages.zh> = {
  starting: 'scanStarting', waiting: 'scanWaiting', saving: 'scanSaving', authorized: 'scanAuthorized',
  expired: 'scanExpired', cancelled: 'scanCancelled', denied: 'scanDenied', failed: 'scanFailed',
}

export function FeishuSetupPanel({ onSetWorkKey }: { onSetWorkKey: (key: string) => void }) {
  const t = feishuMessages[feishuLocale()]
  const [state, setState] = React.useState<FeishuSetupStatus>()
  const [loadError, setLoadError] = React.useState('')
  const [error, setError] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [existing, setExisting] = React.useState(false)
  const [keyDraft, setKeyDraft] = React.useState('')
  const [key, setKey] = React.useState(workKey)
  const [code, setCode] = React.useState('')
  const [copied, setCopied] = React.useState(false)
  const [qrDataUrl, setQrDataUrl] = React.useState('')
  const [linkCopied, setLinkCopied] = React.useState(false)

  const scanUrl = state?.scan.url ?? ''
  const scanPhase = state?.scan.phase

  React.useEffect(() => {
    if (!scanUrl) {
      setQrDataUrl('')
      setLinkCopied(false)
      return
    }
    let cancelled = false
    void QRCode.toDataURL(scanUrl, { width: 384, margin: 1 })
      .then((url) => { if (!cancelled) setQrDataUrl(url) })
      .catch(() => { if (!cancelled) setQrDataUrl('') })
    return () => { cancelled = true }
  }, [scanUrl])

  React.useEffect(() => {
    if (!key) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      let delay = 2_000
      try {
        const next = await fetchFeishuSetup(controller.signal)
        if (controller.signal.aborted) return
        setState(next)
        setLoadError('')
        if (next.messageReceived) setCode('')
        if (next.scan.phase === 'starting') delay = 500
      } catch (err) {
        if (!controller.signal.aborted) setLoadError((err as Error).message)
      }
      if (!controller.signal.aborted) timer = setTimeout(refresh, delay)
    }
    void refresh()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [key, scanPhase === 'starting'])

  async function act(fn: () => Promise<void>) {
    setBusy(true)
    setError('')
    try { await fn() } catch (err) { setError((err as Error).message) } finally { setBusy(false) }
  }

  const live = state?.connection === 'connected'
  const scanActive = state && ['starting', 'waiting', 'saving'].includes(state.scan.phase)
  const showAuthSection = Boolean(
    state && (
      !state.configured
      || scanActive
      || (state.scan.phase !== 'idle' && !(live && state.scan.phase === 'authorized'))
    ),
  )
  const startScan = (mode: 'create' | 'existing', appId?: string) =>
    void act(async () => setState(await updateFeishuSetup<FeishuSetupStatus>({ op: 'scan', mode, appId })))

  if (!key || loadError === HOST_INVALID_KEY_ERROR) {
    return (
      <SectionPanel title={t.workKey}>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            if (!keyDraft.trim()) return
            onSetWorkKey(keyDraft)
            setKey(workKey())
            setKeyDraft('')
            setLoadError('')
          }}
        >
          <PanelRow
            title={t.workKey}
            control={
              <div className="flex items-center gap-2">
                <Input
                  variant="inline"
                  type="password"
                  aria-label={t.workKey}
                  placeholder={t.workKey}
                  autoComplete="off"
                  value={keyDraft}
                  onChange={(event) => setKeyDraft(event.target.value)}
                  className="w-44"
                  required
                />
                <Button size="sm" variant="primary" type="submit">{t.unlock}</Button>
              </div>
            }
          />
        </form>
      </SectionPanel>
    )
  }

  if (!state) {
    return <p role="status" className="text-[12.5px] text-[var(--text-secondary)]">{loadError || t.loading}</p>
  }

  return (
    <div className="space-y-6" aria-label={t.section}>
      {(error || loadError) && (
        <div role="alert" className="px-3.5 py-2.5 rounded-[10px] bg-[var(--status-danger-soft)] text-[12px] text-[var(--status-danger)]">
          {error || loadError}
        </div>
      )}

      {state.configured && (
        <SectionPanel title={t.section}>
          <PanelRow
            title={t.statusLabel}
            subtitle={
              <StatusDot
                tone={live ? 'success' : state.connection === 'failed' ? 'danger' : 'warning'}
                pulse={!live && state.connection !== 'failed'}
              >
                {live
                  ? (state.messageReceived ? t.chatReady : state.identityAuthorized ? t.authReady : t.needPair)
                  : (state.connection === 'failed' ? t.connectFailed : t.connecting)}
              </StatusDot>
            }
            control={
              <div className="flex items-center gap-2">
                {live && state.botUrl && (
                  <Button size="sm" variant="secondary" onClick={() => void openExternalTarget(state.botUrl!)}>
                    {t.openBot}
                  </Button>
                )}
                {!live && (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy || state.connecting || scanActive}
                    onClick={() => void act(async () => setState(await updateFeishuSetup<FeishuSetupStatus>({ op: 'reconnect' })))}
                  >
                    {t.reconnect}
                  </Button>
                )}
              </div>
            }
          />

          {live && !state.messageReceived && !state.identityAuthorized && (
            <PanelRow
              title={code && state.pairExpiresAt ? `/bind ${code}` : t.needPair}
              control={
                <div className="flex items-center gap-2">
                  {code && state.pairExpiresAt && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void act(async () => {
                        await navigator.clipboard.writeText(`/bind ${code}`)
                        setCopied(true)
                      })}
                    >
                      {copied ? t.copied : t.copy}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => void act(async () => {
                      const result = await updateFeishuSetup<{ code: string; expiresAt: number }>({ op: 'pair' })
                      setState((current) => current && { ...current, pairExpiresAt: result.expiresAt })
                      setCode(result.code)
                      setCopied(false)
                    })}
                  >
                    {code || state.pairExpiresAt ? t.regenerate : t.generatePair}
                  </Button>
                </div>
              }
            />
          )}

          {!scanActive && (
            <PanelRow
              title={t.authLabel}
              control={
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => startScan('existing')}>
                  {t.reauth}
                </Button>
              }
            />
          )}
        </SectionPanel>
      )}

      {showAuthSection && (
        <SectionPanel title={t.createAuth}>
          {state.scan.phase !== 'idle' && (
            <PanelRow
              title={t[scanKey[state.scan.phase as keyof typeof scanKey]] as string}
              subtitle={state.scan.error
                ? <StatusDot tone="danger">{state.scan.error}</StatusDot>
                : state.scan.expiresAt
                  ? t.scanHint(new Date(state.scan.expiresAt).toLocaleTimeString())
                  : undefined}
              control={
                scanActive && state.scan.phase !== 'saving' ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void act(async () => setState(await updateFeishuSetup<FeishuSetupStatus>({ op: 'cancel_scan' })))}
                  >
                    {t.cancelAuth}
                  </Button>
                ) : undefined
              }
            />
          )}

          {state.scan.url && (
            <div className="px-5 py-5 flex flex-col items-center gap-3.5">
              {qrDataUrl && (
                <img
                  src={qrDataUrl}
                  alt={t.qrAlt}
                  className="h-48 w-48 rounded-[12px] border border-[var(--border-hairline)] bg-white p-2.5 shrink-0"
                />
              )}
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void openExternalTarget(state.scan.url!)}
                >
                  {t.openAuth}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void act(async () => {
                    await navigator.clipboard.writeText(state.scan.url!)
                    setLinkCopied(true)
                  })}
                >
                  {linkCopied ? t.copied : t.copyLink}
                </Button>
              </div>
            </div>
          )}

          {!scanActive && !state.configured && (
            <>
              <PanelRow
                title={t.authLabel}
                control={
                  <div className="flex items-center gap-2">
                    <Button size="sm" variant="secondary" disabled={busy} onClick={() => setExisting(!existing)}>
                      {t.existingApp}
                    </Button>
                    <Button size="sm" variant="primary" disabled={busy} onClick={() => startScan('create')}>
                      {t.createAuth}
                    </Button>
                  </div>
                }
              />
              {existing && (
                <form
                  onSubmit={(event) => {
                    event.preventDefault()
                    startScan('existing', String(new FormData(event.currentTarget).get('existingAppId')))
                  }}
                >
                  <PanelRow
                    title="App ID"
                    control={
                      <div className="flex items-center gap-2">
                        <Input
                          variant="inline"
                          name="existingAppId"
                          aria-label={t.existingAppId}
                          placeholder="cli_..."
                          autoComplete="off"
                          className="w-44"
                          required
                        />
                        <Button size="sm" variant="primary" type="submit" disabled={busy}>
                          {t.generateLink}
                        </Button>
                      </div>
                    }
                  />
                </form>
              )}
            </>
          )}
        </SectionPanel>
      )}

      {!scanActive && (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            const form = event.currentTarget
            const values = new FormData(form)
            void act(async () => {
              setState(await updateFeishuSetup<FeishuSetupStatus>({
                op: 'connect', appId: String(values.get('appId')), appSecret: String(values.get('appSecret')),
              }))
              setCode('')
            })
            form.reset()
          }}
          className="space-y-3"
        >
          <SectionPanel title={state.configured ? t.advancedConfig : t.manualConnect}>
            <PanelRow
              title="App ID"
              control={
                <Input variant="inline" name="appId" placeholder="cli_..." spellCheck={false} autoComplete="off" className="w-56" required />
              }
            />
            <PanelRow
              title="App Secret"
              control={
                <Input variant="inline" name="appSecret" type="password" placeholder="••••••••" autoComplete="off" className="w-56" required />
              }
            />
          </SectionPanel>
          <div className="flex items-center justify-end">
            <Button size="sm" variant="secondary" type="submit" disabled={busy}>
              {t.connect}
            </Button>
          </div>
        </form>
      )}
    </div>
  )
}
