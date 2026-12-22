import * as React from 'react'
import { Button } from '@/components/ui/button'
import { SettingsGroup, SettingsRow } from './SettingsLayout'
import { settingsLocale, settingsMessages } from './settings-text'

type UpdatePhase = 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'installing' | 'error'

interface PendingUpdate {
  version: string
  downloadAndInstall: (cb?: (event: { event: string; data?: { contentLength?: number; chunkLength?: number } }) => void) => Promise<void>
}

interface AboutUpdateGroupProps {
  isTauri: boolean
}

let silentCheckedOnce = false

export function AboutUpdateGroup({ isTauri }: AboutUpdateGroupProps) {
  const t = settingsMessages[settingsLocale()]
  const [version, setVersion] = React.useState('')
  const [phase, setPhase] = React.useState<UpdatePhase>('idle')
  const [pending, setPending] = React.useState<PendingUpdate | null>(null)
  const [progress, setProgress] = React.useState(0)
  const [errorText, setErrorText] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (!isTauri) return
    let cancelled = false
    void import('@tauri-apps/api/app')
      .then((m) => m.getVersion())
      .then((v) => { if (!cancelled) setVersion(v) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [isTauri])

  const runCheck = React.useCallback(async (silent = false) => {
    if (!isTauri) return
    if (!silent) {
      setPhase('checking')
      setErrorText(null)
    }
    try {
      const { check } = await import('@tauri-apps/plugin-updater')
      const update = await check()
      if (update) {
        setPending(update as unknown as PendingUpdate)
        setPhase('available')
      } else {
        setPending(null)
        if (!silent) setPhase('up-to-date')
      }
    } catch {
      if (!silent) {
        setPhase('error')
        setErrorText(t.aboutCheckFailed)
      }
    }
  }, [isTauri, t.aboutCheckFailed])

  React.useEffect(() => {
    if (!isTauri || silentCheckedOnce) return
    silentCheckedOnce = true
    void runCheck(true)
  }, [isTauri, runCheck])

  const handleInstall = async () => {
    if (!pending) return
    setPhase('downloading')
    setProgress(0)
    setErrorText(null)
    let total = 0
    let received = 0
    try {
      await pending.downloadAndInstall((ev) => {
        if (ev.event === 'Started') {
          total = ev.data?.contentLength ?? 0
          received = 0
        } else if (ev.event === 'Progress') {
          received += ev.data?.chunkLength ?? 0
          if (total > 0) setProgress(Math.min(100, Math.round((received / total) * 100)))
        } else if (ev.event === 'Finished') {
          setPhase('installing')
        }
      })
      setPhase('installing')
      const { relaunch } = await import('@tauri-apps/plugin-process')
      await relaunch()
    } catch {
      setPhase('error')
      setErrorText(t.aboutCheckFailed)
    }
  }

  if (!isTauri) return null

  const subtitle = phase === 'available' && pending
    ? t.aboutAvailable(pending.version)
    : phase === 'up-to-date'
      ? t.aboutUpToDate
      : phase === 'downloading'
        ? t.aboutDownloading(progress)
        : phase === 'installing'
          ? t.aboutInstalling
          : phase === 'error' && errorText
            ? errorText
            : version
              ? `v${version}`
              : undefined

  return (
    <SettingsGroup title={t.aboutGroup}>
      <SettingsRow
        title={t.aboutVersion}
        subtitle={subtitle}
        control={
          phase === 'available' && pending ? (
            <Button size="sm" variant="primary" onClick={() => void handleInstall()}>
              {t.aboutInstall}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="secondary"
              disabled={phase === 'checking' || phase === 'downloading' || phase === 'installing'}
              onClick={() => void runCheck(false)}
            >
              {phase === 'checking' ? t.aboutChecking : t.aboutCheck}
            </Button>
          )
        }
      />
    </SettingsGroup>
  )
}
