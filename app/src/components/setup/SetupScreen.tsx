import * as React from 'react'
import { ArrowUpRight as ExternalLink, Check, Copy, DownloadSimple as Download, SpinnerGap as LoaderCircle, QrCode, ArrowsClockwise as RefreshCw, Terminal } from '@phosphor-icons/react'
import whaleAvatarUrl from '@/assets/whale-avatar.png'
import { Avatar } from '@/components/ui/avatar'
import { Button, IconAction } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  bootStatus,
  extractPairTokenFromInput,
  installDsh,
  isTauriRuntime,
  openExternalTarget,
  pairWithEncodedToken,
  redeemDevicePairCode,
  retryBoot,
  saveWorkKey,
  resolveGatewayBaseUrl,
  type BootStage,
  type BootStatus,
} from '@/lib/gateway'
import { getRawHttpTransport } from '@/shared/api/transport'
import { subscribeRelayStatus } from '@/shared/api/relay-transport'
import { QrScannerModal } from './QrScannerModal'
import { setupLocale, setupMessages } from './setup-text'

const STAGE_PROGRESS: Record<BootStage, { pct: number; label: 'stageDsh' | 'stagePlugin' | 'stageHost' | 'stageGateway' }> = {
  dsh: { pct: 22, label: 'stageDsh' },
  plugin: { pct: 46, label: 'stagePlugin' },
  host: { pct: 74, label: 'stageHost' },
  gateway: { pct: 92, label: 'stageGateway' },
}

export function SetupScreen({ onReady }: { onReady?: () => void }) {
  const t = setupMessages[setupLocale()]
  const isTauri = isTauriRuntime()
  const [gatewayDraft, setGatewayDraft] = React.useState(() => resolveGatewayBaseUrl())
  const [relayDraft, setRelayDraft] = React.useState('')
  const [lanCodeDraft, setLanCodeDraft] = React.useState('')
  const [manualLanMode, setManualLanMode] = React.useState(false)
  const [scannerOpen, setScannerOpen] = React.useState(false)
  const [pairing, setPairing] = React.useState(false)
  const [revokedNotice, setRevokedNotice] = React.useState(false)
  const [pairError, setPairError] = React.useState<string | null>(() => {
    if (typeof window === 'undefined') return null
    const win = window as unknown as { __blooPairError?: string }
    const e = win.__blooPairError || null
    delete win.__blooPairError
    return e
  })

  React.useEffect(() => {
    if (isTauri) return
    return subscribeRelayStatus((snap) => {
      if (snap.revoked) setRevokedNotice(true)
    })
  }, [isTauri])
  const [status, setStatus] = React.useState<BootStatus | null>(null)
  const [probeFailed, setProbeFailed] = React.useState(false)
  const [retrying, setRetrying] = React.useState(false)
  const [installingDsh, setInstallingDsh] = React.useState(false)
  const [installError, setInstallError] = React.useState<string | null>(null)
  const [copiedCmd, setCopiedCmd] = React.useState(false)
  const missedPolls = React.useRef(0)
  const mounted = React.useRef(true)
  const onReadyRef = React.useRef(onReady)
  onReadyRef.current = onReady

  const applyStatus = React.useCallback((next: BootStatus | null) => {
    if (!mounted.current) return
    if (!next) {
      missedPolls.current += 1
      if (missedPolls.current >= 3) setProbeFailed(true)
      return
    }
    missedPolls.current = 0
    setProbeFailed(false)
    setStatus(next)
    const gatewayUrl = next.gatewayUrl?.replace(/\/+$/, '')
    if (next.workKey && gatewayUrl && resolveGatewayBaseUrl() === gatewayUrl) {
      saveWorkKey(next.workKey)
    }
  }, [])

  React.useEffect(() => {
    if (!isTauri) return
    mounted.current = true
    let cancelled = false
    const poll = async () => {
      try {
        const next = await bootStatus()
        if (!cancelled) applyStatus(next)
      } catch {
        if (!cancelled) applyStatus(null)
      }
    }
    void poll()
    const timer = window.setInterval(poll, 1_000)
    return () => {
      cancelled = true
      mounted.current = false
      window.clearInterval(timer)
    }
  }, [applyStatus, isTauri])

  const readyState = status?.state === 'ready'
  React.useEffect(() => {
    if (!readyState) return
    const first = window.setTimeout(() => onReadyRef.current?.(), 250)
    // Keep nudging while ready persists in case parent waits for stream connect.
    const retry = window.setInterval(() => onReadyRef.current?.(), 3_000)
    return () => {
      window.clearTimeout(first)
      window.clearInterval(retry)
    }
  }, [readyState])

  const handleRetry = async () => {
    setRetrying(true)
    try {
      const next = await retryBoot()
      applyStatus(next)
      if (!next) {
        try {
          applyStatus(await bootStatus())
        } catch {
          applyStatus(null)
        }
      }
    } catch {
      applyStatus(null)
    } finally {
      if (mounted.current) setRetrying(false)
    }
  }

  const handleInstallDsh = async () => {
    setInstallingDsh(true)
    setInstallError(null)
    try {
      await installDsh()
      if (mounted.current) {
        await handleRetry()
      }
    } catch (err) {
      if (mounted.current) {
        setInstallError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      if (mounted.current) setInstallingDsh(false)
    }
  }

  const activeDraft = manualLanMode ? lanCodeDraft : relayDraft

  const submitPairValue = async (rawValue: string) => {
    const raw = rawValue.trim()
    if (!raw || pairing) return
    setPairing(true)
    setPairError(null)
    setRevokedNotice(false)
    try {
      const encoded = extractPairTokenFromInput(raw)
      if (encoded) {
        await pairWithEncodedToken(encoded, {
          httpRequest: (url, init) => getRawHttpTransport().request(url, init),
        })
      } else {
        let lanGateway = gatewayDraft.trim() || undefined
        let lanCode = raw
        let isPairUrl = false
        try {
          const parsedUrl = new URL(raw)
          const pairParam = parsedUrl.searchParams.get('pair')?.trim()
          if (pairParam && (parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:')) {
            isPairUrl = true
            lanCode = pairParam
            const gwParam = parsedUrl.searchParams.get('gateway')?.trim()
            if (gwParam) lanGateway = gwParam
            else lanGateway = parsedUrl.origin
          }
        } catch {
          // Not a full URL; validate as raw pairing code below.
        }
        const looksLikeCode = /^[2-9A-HJ-NP-Z]{4}-?[2-9A-HJ-NP-Z]{4}$/i.test(raw)
        if (!manualLanMode && !isPairUrl && !looksLikeCode) {
          throw new Error(t.pairInvalidInput)
        }
        await redeemDevicePairCode({
          gatewayUrl: lanGateway,
          pairCode: lanCode,
          name: typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent) ? 'Android Phone' : 'Mobile Web',
          platform: typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent) ? 'android' : 'web',
        })
      }
      onReadyRef.current?.()
    } catch (err) {
      setPairError(err instanceof Error && err.message ? err.message : t.pairFailed)
    } finally {
      setPairing(false)
    }
  }

  const handlePairSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    await submitPairValue(activeDraft)
  }

  if (!isTauri) {
    return (
      <div className="relative h-dvh w-screen flex flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)] pt-[var(--safe-top)] pb-[var(--safe-bottom)]">
        <div className="flex-1 overflow-y-auto scroll-none flex items-center justify-center px-6 py-12">
          <form onSubmit={(e) => void handlePairSubmit(e)} className="w-full max-w-[340px] space-y-4">
            <div className="flex flex-col items-center gap-2 pb-1 text-center">
              <Avatar src={whaleAvatarUrl} size="lg" />
              <h1 className="text-[18px] font-semibold text-[var(--text-primary)]">{t.remoteTitle}</h1>
              <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">{t.pairGuide}</p>
            </div>
            {revokedNotice && (
              <div role="status" className="rounded-[12px] bg-[var(--status-warning-soft)] px-3 py-2 text-[12px] leading-relaxed text-[var(--status-warning)]">
                {t.pairRevokedBanner}
              </div>
            )}
            {manualLanMode && (
              <div className="space-y-1.5">
                <label className="block text-[12px] text-[var(--text-secondary)]">{t.gatewayUrlLabel}</label>
                <Input
                  value={gatewayDraft}
                  onChange={(e) => setGatewayDraft(e.target.value)}
                  placeholder={t.gatewayUrlPlaceholder}
                  autoCapitalize="none"
                  autoCorrect="off"
                />
              </div>
            )}
            <div className="space-y-1.5">
              <label className="block text-[12px] text-[var(--text-secondary)]">
                {manualLanMode ? t.pairCodeLabel : t.pairInputLabel}
              </label>
              <Input
                value={activeDraft}
                onChange={(e) => {
                  if (manualLanMode) setLanCodeDraft(e.target.value.toUpperCase())
                  else setRelayDraft(e.target.value)
                }}
                placeholder={manualLanMode ? t.pairCodePlaceholder : t.pairInputPlaceholder}
                autoCapitalize={manualLanMode ? 'characters' : 'none'}
                autoCorrect="off"
                className="font-mono"
              />
            </div>
            {pairError && (
              <div className="rounded-[12px] bg-[var(--status-danger-soft)] px-3 py-2 text-[12px] text-[var(--status-danger)]">
                {pairError}
              </div>
            )}
            <Button
              type="submit"
              variant="primary"
              size="md"
              disabled={!activeDraft.trim() || pairing}
              className="w-full"
            >
              {t.pairConnect}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="md"
              disabled={pairing}
              className="w-full"
              onClick={() => {
                setPairError(null)
                setScannerOpen(true)
              }}
            >
              <QrCode className="h-4 w-4" aria-hidden="true" />
              {t.scanButton}
            </Button>
            <div className="flex justify-center">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setManualLanMode((v) => !v)
                  setPairError(null)
                }}
              >
                {manualLanMode ? t.pairRelayToggle : t.pairLanToggle}
              </Button>
            </div>
          </form>
        </div>
        {scannerOpen && (
          <QrScannerModal
            onClose={() => setScannerOpen(false)}
            onDetected={(val) => {
              setScannerOpen(false)
              if (manualLanMode) setLanCodeDraft(val)
              else setRelayDraft(val)
              void submitPairValue(val)
            }}
          />
        )}
      </div>
    )
  }

  const errorText = status?.error?.trim() || ''
  const isError = status?.state === 'error'
  const dshMissing = isError && (
    status.stage === 'dsh'
    || /未找到|找不到|not\s*found|no such|dsh/i.test(errorText)
  )
  const stageMeta = status?.stage && status.stage in STAGE_PROGRESS
    ? STAGE_PROGRESS[status.stage as BootStage]
    : null
  const progressPct = readyState ? 100 : (stageMeta?.pct ?? 14)
  const statusLine = readyState
    ? t.ready
    : probeFailed && !isError
      ? t.statusUnknown
      : stageMeta
        ? t[stageMeta.label]
        : t.starting

  return (
    <div data-tauri-drag-region="deep" className="relative h-screen w-screen flex flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <div className="flex-1 overflow-y-auto scroll-none">
        <div className="min-h-full flex flex-col items-center justify-center px-6 py-12">
          <div className="flex flex-col items-center animate-fade-up">
            <Avatar src={whaleAvatarUrl} size="lg" />

            {!isError && (
              <div className="mt-6 flex flex-col items-center gap-2.5">
                <div className="h-[3px] w-28 overflow-hidden rounded-full bg-[var(--bg-pill)]">
                  <div
                    className="h-full rounded-full bg-[var(--accent-primary)] transition-[width] duration-500 ease-out"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
                <p className="text-[12px] text-[var(--text-muted)] select-none">{statusLine}</p>
              </div>
            )}
          </div>

          {(isError || probeFailed) && (
            <div className="mt-6 w-full max-w-[360px] space-y-3 animate-fade-up">
              {(isError || installError) && (
                <div className="rounded-[12px] bg-[var(--status-danger-soft)] px-4 py-3 text-[12px] leading-relaxed text-[var(--status-danger)]">
                  {installError || errorText || t.failed}
                </div>
              )}

              {dshMissing && (
                <div className="rounded-[12px] bg-[var(--bg-surface)] px-4 py-3">
                  <div className="flex items-center gap-2 text-[13px] font-medium text-[var(--text-primary)]">
                    <Terminal className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                    <span>{t.needDsh}</span>
                  </div>
                  <p className="mt-1.5 text-[12px] text-[var(--text-secondary)]">
                    {t.installHint}
                  </p>
                  <div className="mt-2.5 flex items-center justify-between gap-2 rounded-[8px] bg-[var(--bg-pill)] px-3 py-2">
                    <code className="font-mono text-[12px] text-[var(--text-primary)] select-all truncate">
                      npm install -g @deepseek-ai/dsh@latest
                    </code>
                    <IconAction
                      size="md"
                      label={t.copyCommand}
                      onClick={() => {
                        void navigator.clipboard?.writeText('npm install -g @deepseek-ai/dsh@latest').then(() => {
                          setCopiedCmd(true)
                          window.setTimeout(() => setCopiedCmd(false), 1500)
                        }).catch(() => {})
                      }}
                    >
                      {copiedCmd ? <Check className="h-3.5 w-3.5 text-[var(--status-success)]" /> : <Copy className="h-3.5 w-3.5" />}
                    </IconAction>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-center gap-3 pt-1">
                {dshMissing && (
                  <Button
                    variant="primary"
                    size="md"
                    disabled={installingDsh || retrying}
                    onClick={() => void handleInstallDsh()}
                  >
                    {installingDsh
                      ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                      : <Download className="h-3.5 w-3.5" />}
                    {installingDsh ? t.installingDsh : t.installOneClick}
                  </Button>
                )}
                <Button
                  variant={dshMissing ? 'secondary' : 'primary'}
                  size="md"
                  disabled={retrying || installingDsh}
                  onClick={() => void handleRetry()}
                >
                  {retrying
                    ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                    : <RefreshCw className="h-3.5 w-3.5" />}
                  {dshMissing ? t.retryInstalled : t.retry}
                </Button>
                {(status?.hostUrl || status?.hostOrigin) && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void openExternalTarget(status.hostUrl || status.hostOrigin!)}
                  >
                    {t.openConsole}
                    <ExternalLink className="h-3 w-3" />
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
