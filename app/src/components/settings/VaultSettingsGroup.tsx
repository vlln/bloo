import * as React from 'react'
import { BookOpen, FolderPen } from 'lucide-react'
import { fetchVault, pickFolder, updateVault, type VaultMount } from '@/lib/gateway'
import { humanizeError } from '@/lib/humanize-error'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SettingsGroup, SettingsRow } from './SettingsLayout'
import { settingsLocale, settingsMessages } from './settings-text'

const tile = 'h-7 w-7 shrink-0 rounded-[9px] flex items-center justify-center bg-[var(--accent-soft)] text-[var(--accent-primary)] border border-[var(--border-hairline)]'

/**
 * 「能力与安全 → 外部笔记库」: the owner mounts one local folder, optionally naming a subfolder
 * she may write in. The host checks the folder before saving; errors stay inline in the group.
 */
export function VaultSettingsGroup({ connected, isTauri }: { connected: boolean; isTauri: boolean }) {
  const t = settingsMessages[settingsLocale()]
  const [vault, setVault] = React.useState<VaultMount | null>(null)
  const [loaded, setLoaded] = React.useState(false)
  const [error, setError] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [pathDraft, setPathDraft] = React.useState('')
  const [writableDraft, setWritableDraft] = React.useState('')

  React.useEffect(() => {
    if (!connected) return
    const controller = new AbortController()
    void fetchVault(controller.signal)
      .then((v) => {
        if (controller.signal.aborted) return
        setVault(v)
        setWritableDraft(v?.writable ?? '')
        setLoaded(true)
      })
      .catch((err) => { if (!controller.signal.aborted) { setError(humanizeError(err)); setLoaded(true) } })
    return () => controller.abort()
  }, [connected])

  const save = async (input: Parameters<typeof updateVault>[0]) => {
    setBusy(true)
    setError('')
    try {
      const next = await updateVault(input)
      setVault(next)
      setWritableDraft(next?.writable ?? '')
      setPathDraft('')
    } catch (err) {
      setError(humanizeError(err))
    } finally {
      setBusy(false)
    }
  }

  const choose = async () => {
    setBusy(true)
    setError('')
    try {
      const path = await pickFolder()
      if (path) await save({ path, writable: writableDraft.trim() })
    } catch (err) {
      setError(humanizeError(err))
    } finally {
      setBusy(false)
    }
  }

  if (!loaded && connected) return null
  return (
    <SettingsGroup title={t.vaultGroup}>
      {error && <p role="alert" className="py-2 text-[12px] text-[var(--status-danger)]">{error}</p>}
      {vault ? (
        <>
          <SettingsRow
            icon={<span className={tile}><BookOpen aria-hidden="true" className="h-3.5 w-3.5" /></span>}
            title={vault.name}
            subtitle={vault.error ? <span className="text-[var(--status-danger)]">{vault.error}</span> : vault.root || vault.path}
            control={
              <span className="inline-flex items-center gap-2">
                {isTauri && <Button size="sm" variant="secondary" disabled={busy || !connected} onClick={() => void choose()}>{t.vaultChange}</Button>}
                <Button size="sm" variant="destructive" disabled={busy || !connected} onClick={() => void save({ remove: true })}>{t.vaultRemove}</Button>
              </span>
            }
          />
          <SettingsRow
            icon={<span className={tile}><FolderPen aria-hidden="true" className="h-3.5 w-3.5" /></span>}
            title={t.vaultWritable}
            control={
              <form
                className="flex items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault()
                  void save({ path: vault.path, writable: writableDraft.trim() })
                }}
              >
                <Input
                  variant="inline"
                  aria-label={t.vaultWritable}
                  placeholder={t.vaultWritablePlaceholder}
                  value={writableDraft}
                  onChange={(e) => setWritableDraft(e.target.value)}
                  disabled={busy || !connected}
                  className="w-44"
                />
                <Button type="submit" size="sm" variant="secondary" disabled={busy || !connected || writableDraft.trim() === (vault.writable ?? '')}>
                  {t.save}
                </Button>
              </form>
            }
          />
        </>
      ) : isTauri ? (
        <SettingsRow
          icon={<span className={tile}><BookOpen aria-hidden="true" className="h-3.5 w-3.5" /></span>}
          title={t.vaultNone}
          subtitle={t.vaultNoneHint}
          control={<Button size="sm" variant="secondary" disabled={busy || !connected} onClick={() => void choose()}>{t.vaultChoose}</Button>}
        />
      ) : (
        <SettingsRow
          icon={<span className={tile}><BookOpen aria-hidden="true" className="h-3.5 w-3.5" /></span>}
          title={t.vaultNone}
          control={
            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                if (pathDraft.trim()) void save({ path: pathDraft.trim() })
              }}
            >
              <Input aria-label={t.vaultPath} placeholder={t.vaultPathPlaceholder} value={pathDraft} onChange={(e) => setPathDraft(e.target.value)} disabled={busy || !connected} className="w-52 h-7 text-[12px]" />
              <Button type="submit" size="sm" variant="primary" disabled={busy || !connected || !pathDraft.trim()}>{t.vaultMount}</Button>
            </form>
          }
        />
      )}
    </SettingsGroup>
  )
}
