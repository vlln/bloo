import * as React from 'react'
import QRCode from 'qrcode'
import { ArrowUpRight, Check, Copy, DeviceMobile } from '@phosphor-icons/react'
import {
  fetchPairedDevices,
  issueDevicePairTicket,
  openExternalTarget,
  resolveGatewayBaseUrl,
  revokePairedDevice,
  type DevicePairTicket,
  type PairedDeviceRecord,
} from '@/lib/gateway'
import { Button } from '@/components/ui/button'
import { IconTile } from '@/components/ui/icon-tile'
import { StatusDot } from '@/components/ui/status-dot'
import { SettingsGroup, SettingsRow } from './SettingsLayout'
import { settingsLocale, settingsMessages } from './settings-text'

const PUBLIC_WEB_APP_URL = 'https://happy.paper2any.com/bloo/app/'
const PUBLIC_APK_URL = 'https://happy.paper2any.com/bloo/bloo-android.apk'

export function MobileDevicesGroup({
  connected,
  onToast,
}: {
  connected: boolean
  onToast?: (label: string) => void
}) {
  const t = settingsMessages[settingsLocale()]
  const [devices, setDevices] = React.useState<PairedDeviceRecord[]>([])
  const [brainFingerprint, setBrainFingerprint] = React.useState('')
  const [lanUrls, setLanUrls] = React.useState<string[]>([])
  const [relayConnected, setRelayConnected] = React.useState(false)
  const [ticket, setTicket] = React.useState<DevicePairTicket | null>(null)
  const [qrDataUrl, setQrDataUrl] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [copiedKind, setCopiedKind] = React.useState<'link' | 'token' | 'fp' | null>(null)
  const [remainingSec, setRemainingSec] = React.useState<number | null>(null)

  const formatPlatform = (platform: string) => {
    const p = String(platform || '').toLowerCase()
    if (p === 'android') return 'Android'
    if (p === 'ios') return 'iOS'
    if (p === 'web') return 'Web'
    return platform
  }

  React.useEffect(() => {
    if (!ticket?.expiresAt) {
      setRemainingSec(null)
      return
    }
    const expiresMs = Date.parse(ticket.expiresAt)
    if (Number.isNaN(expiresMs)) {
      setRemainingSec(null)
      return
    }
    const tick = () => setRemainingSec(Math.max(0, Math.floor((expiresMs - Date.now()) / 1000)))
    tick()
    const timer = window.setInterval(tick, 1_000)
    return () => window.clearInterval(timer)
  }, [ticket?.expiresAt])

  const countdownLabel = remainingSec === null
    ? ''
    : remainingSec <= 0
      ? t.mobilePairExpired
      : t.mobilePairExpiresIn(`${Math.floor(remainingSec / 60)}:${String(remainingSec % 60).padStart(2, '0')}`)

  const refresh = React.useCallback(async () => {
    if (!connected) return
    try {
      const res = await fetchPairedDevices()
      setDevices(res.devices ?? [])
      if (typeof res.brainFingerprint === 'string') setBrainFingerprint(res.brainFingerprint)
      if (Array.isArray(res.lanUrls)) setLanUrls(res.lanUrls)
      setRelayConnected(Boolean(res.relayConnected))
    } catch {
      // Ignore if host/key is not yet ready.
    }
  }, [connected])

  React.useEffect(() => {
    void refresh()
  }, [refresh])

  const handleIssueTicket = async () => {
    setBusy(true)
    try {
      const next = await issueDevicePairTicket()
      setTicket(next)
      if (typeof next.brainFingerprint === 'string') setBrainFingerprint(next.brainFingerprint)
      if (Array.isArray(next.lanUrls)) setLanUrls(next.lanUrls)
      setRelayConnected(Boolean(next.relayConnected))
      setCopiedKind(null)
    } catch {
      onToast?.(t.mobilePairFailed)
    } finally {
      setBusy(false)
    }
  }

  const handleRevoke = async (deviceId: string) => {
    try {
      const res = await revokePairedDevice(deviceId)
      setDevices(res.devices ?? [])
      onToast?.(t.mobileRevoked)
    } catch {
      onToast?.(t.mobilePairFailed)
    }
  }

  const activeOrigin = React.useMemo(() => {
    const lan = ticket?.lanUrls?.[0] || lanUrls[0]
    if (lan) return lan.replace(/\/+$/, '')
    if (typeof window === 'undefined') return ''
    return (resolveGatewayBaseUrl() || window.location.origin).replace(/\/+$/, '')
  }, [lanUrls, ticket])

  const pairLink = React.useMemo(() => {
    if (!ticket) return ''
    if (ticket.pairToken) {
      return `${PUBLIC_WEB_APP_URL}?surface=mobile#pair=${encodeURIComponent(ticket.pairToken)}`
    }
    if (!activeOrigin) return ''
    return `${activeOrigin}/?surface=mobile&pair=${encodeURIComponent(ticket.pairCode)}`
  }, [activeOrigin, ticket])

  React.useEffect(() => {
    if (!pairLink) {
      setQrDataUrl('')
      return
    }
    let cancelled = false
    void QRCode.toDataURL(pairLink, {
      margin: 2,
      width: 280,
      errorCorrectionLevel: 'M',
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url)
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('')
      })
    return () => {
      cancelled = true
    }
  }, [pairLink])

  const handleCopy = async (kind: 'link' | 'token' | 'fp', value: string) => {
    if (!value) return
    try {
      await navigator.clipboard.writeText(value)
      setCopiedKind(kind)
      onToast?.(t.mobileCopied)
      window.setTimeout(() => setCopiedKind(null), 1800)
    } catch {
      // Clipboard may be unavailable outside secure context.
    }
  }

  return (
    <SettingsGroup title={t.mobileGroup}>
      {devices.length === 0 ? (
        <SettingsRow
          icon={<IconTile tone="blue"><DeviceMobile /></IconTile>}
          title={t.mobileEmpty}
          subtitle={
            <StatusDot tone={relayConnected ? 'success' : 'neutral'}>
              {relayConnected ? t.mobileRelayOnline : t.mobileRelayIdle}
            </StatusDot>
          }
          control={
            <Button
              size="sm"
              variant="secondary"
              disabled={!connected || busy}
              onClick={() => void handleIssueTicket()}
            >
              {t.mobilePair}
            </Button>
          }
        />
      ) : (
        <>
          {devices.map((device) => (
            <SettingsRow
              key={device.deviceId}
              icon={<IconTile tone="blue"><DeviceMobile /></IconTile>}
              title={device.name}
              subtitle={device.fingerprint ? (
                <span className="font-mono text-[11px]">{device.fingerprint}</span>
              ) : formatPlatform(device.platform)}
              control={
                <Button
                  size="sm"
                  variant="destructive"
                  onClick={() => void handleRevoke(device.deviceId)}
                >
                  {t.mobileRevoke}
                </Button>
              }
            />
          ))}
          <SettingsRow
            title={t.mobilePair}
            subtitle={
              <StatusDot tone={relayConnected ? 'success' : 'neutral'}>
                {relayConnected ? t.mobileRelayOnline : t.mobileRelayIdle}
              </StatusDot>
            }
            control={
              <Button
                size="sm"
                variant="secondary"
                disabled={!connected || busy}
                onClick={() => void handleIssueTicket()}
              >
                {t.mobilePair}
              </Button>
            }
          />
        </>
      )}

      {brainFingerprint && (
        <SettingsRow
          title={t.mobileBrainFingerprint}
          subtitle={t.mobileFingerprintHint}
          onClick={() => void handleCopy('fp', brainFingerprint)}
          control={
            <span className="font-mono text-[12px] text-[var(--text-secondary)] select-all inline-flex items-center gap-1.5">
              {copiedKind === 'fp' ? <Check className="h-3.5 w-3.5 text-[var(--status-success)]" /> : null}
              {brainFingerprint}
            </span>
          }
        />
      )}

      {ticket && (
        <div className="px-4 py-4 flex flex-col sm:flex-row items-center gap-4 border-t border-[var(--border-hairline)]">
          {qrDataUrl && (
            <img
              src={qrDataUrl}
              alt={t.mobileQrAlt}
              className="h-[184px] w-[184px] shrink-0 rounded-[12px] bg-white p-2 border border-[var(--border-hairline)]"
            />
          )}
          <div className="min-w-0 flex-1 w-full space-y-2 text-center sm:text-left">
            <div>
              <div className="text-[11px] text-[var(--text-secondary)]">{t.mobilePairCodeLabel}</div>
              <div className="font-mono text-[18px] font-semibold tracking-wider text-[var(--text-primary)] select-all">
                {ticket.pairCode}
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                {countdownLabel ? `${t.mobileScanHint} (${countdownLabel})` : t.mobileScanHint}
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void handleCopy('link', pairLink)}
              >
                {copiedKind === 'link' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {t.mobileCopyLink}
              </Button>
              {ticket.pairToken && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void handleCopy('token', ticket.pairToken!)}
                >
                  {copiedKind === 'token' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {t.mobileCopyToken}
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => void handleIssueTicket()}
              >
                {t.mobilePairRefresh}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setTicket(null)}
              >
                {t.mobilePairClose}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void openExternalTarget(PUBLIC_APK_URL)}
              >
                <span>{t.mobileDownloadApk}</span>
                <ArrowUpRight className="h-3 w-3 text-[var(--text-muted)]" aria-hidden="true" />
              </Button>
            </div>
          </div>
        </div>
      )}
    </SettingsGroup>
  )
}
