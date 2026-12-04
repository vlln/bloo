import * as React from 'react'
import QRCode from 'qrcode'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { CollapsibleSectionRow } from '@/components/ui/section-panel'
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
  const [editing, setEditing] = React.useState(false)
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
    void QRCode.toDataURL(scanUrl, { width: 168, margin: 1 })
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
  const startScan = (mode: 'create' | 'existing', appId?: string) =>
    void act(async () => setState(await updateFeishuSetup<FeishuSetupStatus>({ op: 'scan', mode, appId })))
  return (
    <section className="space-y-3 text-[12px] leading-relaxed" aria-label={t.section}>
      {(!key || loadError === HOST_INVALID_KEY_ERROR) ? (
        <form className="flex items-center gap-2" onSubmit={(event) => {
          event.preventDefault()
          if (!keyDraft.trim()) return
          onSetWorkKey(keyDraft)
          setKey(workKey())
          setKeyDraft('')
          setLoadError('')
        }}>
          <Input type="password" aria-label={t.workKey} placeholder={t.workKey}
            autoComplete="off" value={keyDraft} onChange={(event) => setKeyDraft(event.target.value)} required />
          <Button size="sm" type="submit">{t.unlock}</Button>
        </form>
      ) : !state ? (
        <p role="status">{loadError || t.loading}</p>
      ) : (
        <div className="space-y-3">
          <div className="space-y-2">
            {state.scan.phase !== 'idle' && <p role="status" className="text-[var(--text-secondary)]">{t[scanKey[state.scan.phase as keyof typeof scanKey]] as string}</p>}
            {state.scan.error && <p role="alert" className="text-[var(--status-danger)]">{state.scan.error}</p>}
            {state.scan.url && (
              <div className="mt-2 space-y-2">
                {qrDataUrl && (
                  <img
                    src={qrDataUrl}
                    alt={t.qrAlt}
                    className="h-36 w-36 rounded-lg border border-[var(--border-hairline)] bg-white p-1.5"
                  />
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    tooltip={t.openAuthTip}
                    onClick={() => void openExternalTarget(state.scan.url!)}
                  >
                    {t.openAuth}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    tooltip={t.copyLinkTip}
                    onClick={() => void act(async () => {
                      await navigator.clipboard.writeText(state.scan.url!)
                      setLinkCopied(true)
                    })}
                  >
                    {linkCopied ? t.copied : t.copyLink}
                  </Button>
                </div>
                {state.scan.expiresAt && (
                  <p className="text-[var(--text-secondary)]">
                    {t.scanHint(new Date(state.scan.expiresAt).toLocaleTimeString())}
                  </p>
                )}
              </div>
            )}
            {scanActive && state.scan.phase !== 'saving' && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act(async () =>
                setState(await updateFeishuSetup<FeishuSetupStatus>({ op: 'cancel_scan' })))}>{t.cancelAuth}</Button>
            )}
            {!scanActive && !state.configured && (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="primary" disabled={busy} tooltip={t.createAuthTip} onClick={() => startScan('create')}>{t.createAuth}</Button>
                  <Button size="sm" variant="secondary" disabled={busy} tooltip={t.existingAppTip} onClick={() => setExisting(!existing)}>{t.existingApp}</Button>
                </div>
                {existing && <form className="flex items-center gap-2" onSubmit={(event) => {
                  event.preventDefault()
                  startScan('existing', String(new FormData(event.currentTarget).get('existingAppId')))
                }}>
                  <Input name="existingAppId" aria-label={t.existingAppId} placeholder="App ID" autoComplete="off" required />
                  <Button size="sm" type="submit" disabled={busy} tooltip={t.generateLinkTip}>{t.generateLink}</Button>
                </form>}
              </div>
            )}
            {!scanActive && state.configured && !state.messageReceived && !state.identityAuthorized && (
              <Button size="sm" variant="secondary" disabled={busy} tooltip={t.reauthTip} onClick={() => startScan('existing')}>{t.reauth}</Button>
            )}
            {!scanActive && (
              <div className="mt-3 -mx-4 border-t border-[var(--border-hairline)]/60">
                <CollapsibleSectionRow title={state.configured ? t.manualConfig : t.manualConnect}>
                  {state.configured && !editing && <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>{t.updateCredentials}</Button>}
                  {(!state.configured || editing) && (
                    <form className="space-y-2.5" onSubmit={(event) => {
                      event.preventDefault()
                      const form = event.currentTarget
                      const values = new FormData(form)
                      void act(async () => {
                        setState(await updateFeishuSetup<FeishuSetupStatus>({
                          op: 'connect', appId: String(values.get('appId')), appSecret: String(values.get('appSecret')),
                        }))
                        setEditing(false)
                        setCode('')
                      })
                      form.reset()
                    }}>
                      <p className="text-[var(--text-secondary)]">{t.manualBefore}<a href="https://open.feishu.cn/app" target="_blank" rel="noreferrer" className="underline">{t.manualLink}</a>{t.manualAfter}</p>
                      <label className="block space-y-1"><span className="text-[11px] text-[var(--text-secondary)]">App ID</span><Input name="appId" spellCheck={false} autoComplete="off" required /></label>
                      <label className="block space-y-1"><span className="text-[11px] text-[var(--text-secondary)]">App Secret</span><Input name="appSecret" type="password" autoComplete="off" required /></label>
                      <div className="flex items-center gap-2">
                        <Button size="sm" type="submit" disabled={busy} tooltip={t.connectTip}>{t.connect}</Button>
                        {editing && <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(false)}>{t.cancel}</Button>}
                      </div>
                    </form>
                  )}
                </CollapsibleSectionRow>
              </div>
            )}
          </div>
          {state.configured && (
            <div className="space-y-2 border-t border-[var(--border-hairline)]/60 pt-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">{t.connection(live ? t.online : state.connection === 'failed' ? t.connectFailed : t.connecting)}</span>
                {!live && (
                  <Button size="sm" variant="secondary" disabled={busy || state.connecting || scanActive}
                    onClick={() => void act(async () => setState(await updateFeishuSetup<FeishuSetupStatus>({ op: 'reconnect' })))}>{t.reconnect}</Button>
                )}
              </div>
              {live && (
                <div className="flex flex-wrap items-center gap-2 text-[var(--text-secondary)]">
                  <a href={state.botUrl} target="_blank" rel="noreferrer" className="underline text-[var(--text-primary)]">{t.openBot}</a>
                  <span>{state.messageReceived ? t.chatReady : state.identityAuthorized ? t.authReady : t.needPair}</span>
                </div>
              )}
              {live && !state.messageReceived && !state.identityAuthorized && (
                <div className="space-y-1.5">
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => void act(async () => {
                    const result = await updateFeishuSetup<{ code: string; expiresAt: number }>({ op: 'pair' })
                    setState((current) => current && { ...current, pairExpiresAt: result.expiresAt })
                    setCode(result.code)
                    setCopied(false)
                  })}>{code || state.pairExpiresAt ? t.regenerate : t.generatePair}</Button>
                  {code && state.pairExpiresAt && (
                    <div className="flex items-center gap-2">
                      <code className="break-all select-all">/bind {code}</code>
                      <Button size="sm" variant="ghost" onClick={() => void act(async () => {
                        await navigator.clipboard.writeText(`/bind ${code}`)
                        setCopied(true)
                      })}>{copied ? t.copied : t.copy}</Button>
                    </div>
                  )}
                </div>
              )}
              {!state.messageReceived && (
                <div className="-mx-4 border-t border-[var(--border-hairline)]/60">
                  <CollapsibleSectionRow title={t.troubleshoot}>
                    <p className="leading-relaxed text-[var(--text-secondary)]">
                      {t.troubleBefore}<a href={state.consoleUrl} target="_blank" rel="noreferrer" className="underline">{t.troubleLink}</a>{t.troubleMid}
                      <code> im:message:send_as_bot</code>、<code>im:message.p2p_msg:readonly</code>{t.troubleAfter}
                    </p>
                  </CollapsibleSectionRow>
                </div>
              )}
            </div>
          )}
        </div>
      )}
      {(error || (state && loadError)) && <p role="alert" className="text-[var(--status-danger)]">{error || loadError}</p>}
    </section>
  )
}
