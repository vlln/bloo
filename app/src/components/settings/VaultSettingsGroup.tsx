import * as React from 'react'
import { BookOpen, FolderSimplePlus as FolderPen } from '@phosphor-icons/react'
import { fetchVault, pickFolder, updateVault, type VaultMount } from '@/lib/gateway'
import { humanizeError } from '@/lib/humanize-error'
import { Button } from '@/components/ui/button'
import { IconTile } from '@/components/ui/icon-tile'
import { Input } from '@/components/ui/input'
import { UI_ROW_PLACEHOLDER } from '@/components/ui/typography'
import { SettingsGroup, SettingsRow } from './SettingsLayout'
import { settingsLocale, settingsMessages } from './settings-text'

/**
 * 「能力 → 笔记库」: the owner mounts one local folder, optionally naming a writable subfolder.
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

  return (
    <SettingsGroup title={t.vaultGroup}>
      {error && <p role="alert" className="px-3.5 py-2 text-[12px] text-[var(--status-danger)]">{error}</p>}
      {!loaded && connected ? (
        <SettingsRow icon={<IconTile tone="blue"><BookOpen /></IconTile>} title={<span className={UI_ROW_PLACEHOLDER}>{t.vaultNone}</span>} />
      ) : vault ? (
        <>
          <SettingsRow
            icon={<IconTile tone="blue"><BookOpen /></IconTile>}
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
            icon={<IconTile tone="orange"><FolderPen /></IconTile>}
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
                {writableDraft.trim() !== (vault.writable ?? '') && (
                  <Button type="submit" size="sm" variant="primary" disabled={busy || !connected}>
                    {t.save}
                  </Button>
                )}
              </form>
            }
          />
        </>
      ) : isTauri ? (
        <SettingsRow
          icon={<IconTile tone="blue"><BookOpen /></IconTile>}
          title={<span className={UI_ROW_PLACEHOLDER}>{t.vaultNone}</span>}
          control={<Button size="sm" variant="secondary" disabled={busy || !connected} onClick={() => void choose()}>{t.vaultChoose}</Button>}
        />
      ) : (
        <SettingsRow
          icon={<IconTile tone="blue"><BookOpen /></IconTile>}
          title={<span className={UI_ROW_PLACEHOLDER}>{t.vaultNone}</span>}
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
