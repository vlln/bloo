import * as React from 'react'
import { Plug, TerminalWindow, Trash as Trash2, WebhooksLogo as Webhook } from '@phosphor-icons/react'
import {
  approveManagedChannel,
  approveMcp,
  approveWorkerDriver,
  fetchManagedChannels,
  fetchMcps,
  fetchWorkerDrivers,
  probeMcp,
  probeWorkerDriver,
  removeManagedChannel,
  removeMcp,
  removeWorkerDriver,
  saveManagedChannel,
  saveMcp,
  saveWorkerDriver,
  testManagedChannel,
  toggleManagedChannel,
  toggleMcp,
  toggleWorkerDriver,
  type ManagedChannelRecord,
  type McpServerRecord,
  type WorkerDriverRecord,
} from '@/shared/api/extensions'
import { StatusDot } from '@/components/ui/status-dot'
import { IconTile } from '@/components/ui/icon-tile'
import { Button, IconAction } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Switch } from '@/components/ui/switch'
import { UI_ROW_PLACEHOLDER } from '@/components/ui/typography'
import { SettingsGroup, SettingsRow } from './SettingsLayout'
import { settingsLocale, settingsMessages } from './settings-text'

function statusBadge(status: string, t: typeof settingsMessages.zh): { tone: 'success' | 'warning' | 'danger' | 'neutral'; label: string } {
  if (status === 'ready') return { tone: 'success', label: t.extReady }
  if (status === 'connected' || status === 'registered') return { tone: 'success', label: t.extConnected }
  if (status === 'approved') return { tone: 'success', label: t.extApproved }
  if (status === 'tampered') return { tone: 'warning', label: t.extTampered }
  if (status === 'waiting-credentials') return { tone: 'warning', label: t.extWaitingCreds }
  if (status === 'pending') return { tone: 'warning', label: t.extPending }
  if (status === 'unavailable') return { tone: 'neutral', label: t.extUnavailable }
  if (status === 'error' || status === 'failed') return { tone: 'danger', label: t.extError }
  return { tone: 'neutral', label: t.extDisabled }
}

export function McpSettingsGroup({ connected }: { connected: boolean }) {
  const t = settingsMessages[settingsLocale()]
  const [servers, setServers] = React.useState<McpServerRecord[]>([])
  const [adding, setAdding] = React.useState(false)
  const [transport, setTransport] = React.useState<'stdio' | 'streamable-http'>('stdio')
  const [name, setName] = React.useState('')
  const [cmdOrUrl, setCmdOrUrl] = React.useState('')
  const [notice, setNotice] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)

  const reload = React.useCallback(async () => {
    if (!connected) return
    try {
      setServers(await fetchMcps())
    } catch {
      // Keep current list on transient failure.
    }
  }, [connected])

  React.useEffect(() => {
    void reload()
  }, [reload])

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault()
    const cleanName = name.trim()
    const rawVal = cmdOrUrl.trim()
    if (!cleanName || !rawVal) return
    setBusy(true)
    setNotice(null)
    try {
      const entry = transport === 'stdio'
        ? (() => {
            const parts = rawVal.split(/\s+/).filter(Boolean)
            return { transport: 'stdio' as const, command: parts[0], args: parts.slice(1) }
          })()
        : { transport: 'streamable-http' as const, url: rawVal }
      await saveMcp(cleanName, entry)
      setName('')
      setCmdOrUrl('')
      setAdding(false)
      await reload()
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingsGroup title={t.mcpGroup}>
      {servers.length === 0 && !adding && (
        <SettingsRow
          icon={<IconTile tone="purple"><Plug /></IconTile>}
          title={<span className={UI_ROW_PLACEHOLDER}>{t.mcpEmpty}</span>}
          control={
            <Button size="sm" variant="secondary" disabled={!connected} onClick={() => setAdding(true)}>
              {t.mcpAdd}
            </Button>
          }
        />
      )}

      {servers.map((srv) => {
        const badge = statusBadge(srv.status, t)
        const statusText = srv.lastError ? `${badge.label}：${srv.lastError}` : badge.label
        return (
          <SettingsRow
            key={srv.name}
            icon={<IconTile tone="purple"><Plug /></IconTile>}
            title={srv.name}
            subtitle={<StatusDot tone={badge.tone}>{statusText}</StatusDot>}
            control={
              <div className="flex items-center gap-2">
                {!srv.approved && srv.entry && (
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => void approveMcp(srv.name, true).then(reload).catch((e) => setNotice(String(e?.message ?? e)))}
                  >
                    {t.extApprove}
                  </Button>
                )}
                {srv.approved && (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setNotice(null)
                        void probeMcp(srv.name)
                          .then(() => setNotice(`${srv.name}: ${t.mcpProbeOk}`))
                          .catch((e) => setNotice(`${srv.name}: ${e instanceof Error ? e.message : String(e)}`))
                      }}
                    >
                      {t.mcpProbe}
                    </Button>
                    <Switch
                      checked={srv.enabled}
                      aria-label={srv.name}
                      onCheckedChange={(checked) => void toggleMcp(srv.name, checked).then(reload)}
                    />
                  </>
                )}
                <IconAction
                  size="md"
                  tone="danger"
                  label={t.remove}
                  onClick={() => void removeMcp(srv.name).then(reload)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </IconAction>
              </div>
            }
          />
        )
      })}

      {servers.length > 0 && !adding && (
        <SettingsRow
          title={t.mcpAdd}
          control={
            <Button size="sm" variant="secondary" disabled={!connected} onClick={() => setAdding(true)}>
              {t.mcpAdd}
            </Button>
          }
        />
      )}

      {adding && (
        <form onSubmit={(e) => void handleAdd(e)} className="divide-y divide-[var(--border-hairline)]">
          <SettingsRow
            title={t.mcpNamePlaceholder}
            control={
              <Input
                variant="inline"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t.mcpNamePlaceholder}
                className="w-52"
              />
            }
          />
          <SettingsRow
            title={t.mcpTransportLabel}
            control={
              <SegmentedControl
                aria-label={t.mcpGroup}
                value={transport}
                onValueChange={(v) => setTransport(v as 'stdio' | 'streamable-http')}
                options={[
                  { value: 'stdio', label: t.mcpTransportStdio },
                  { value: 'streamable-http', label: t.mcpTransportHttp },
                ]}
              />
            }
          />
          <SettingsRow
            title={transport === 'stdio' ? t.mcpCommandPlaceholder : t.mcpUrlPlaceholder}
            control={
              <Input
                variant="inline"
                value={cmdOrUrl}
                onChange={(e) => setCmdOrUrl(e.target.value)}
                placeholder={transport === 'stdio' ? t.mcpCommandPlaceholder : t.mcpUrlPlaceholder}
                className="w-64"
              />
            }
          />
          <div className="flex items-center justify-end gap-2 px-3.5 py-2.5">
            <Button size="sm" variant="ghost" type="button" onClick={() => setAdding(false)}>{t.cancel}</Button>
            <Button size="sm" variant="primary" type="submit" disabled={busy || !name.trim() || !cmdOrUrl.trim()}>{t.save}</Button>
          </div>
        </form>
      )}

      {notice && (
        <div className="px-4 py-2 text-[12px] text-[var(--text-secondary)] border-t border-[var(--border-hairline)]">
          {notice}
        </div>
      )}
    </SettingsGroup>
  )
}

export function ManagedChannelsGroup({ connected }: { connected: boolean }) {
  const t = settingsMessages[settingsLocale()]
  const [channels, setChannels] = React.useState<ManagedChannelRecord[]>([])
  const [adding, setAdding] = React.useState(false)
  const [preset, setPreset] = React.useState<'bark' | 'ntfy' | 'generic'>('bark')
  const [id, setId] = React.useState('bark')
  const [name, setName] = React.useState('Bark')
  const [url, setUrl] = React.useState('')
  const [token, setToken] = React.useState('')
  const [notice, setNotice] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)

  const selectPreset = (next: 'bark' | 'ntfy' | 'generic') => {
    setPreset(next)
    if (next === 'bark') {
      setId('bark')
      setName('Bark')
    } else if (next === 'ntfy') {
      setId('ntfy')
      setName('ntfy')
    } else {
      setId('')
      setName('')
    }
  }

  const reload = React.useCallback(async () => {
    if (!connected) return
    try {
      setChannels(await fetchManagedChannels())
    } catch {
      // Keep current list on transient failure.
    }
  }, [connected])

  React.useEffect(() => {
    void reload()
  }, [reload])

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault()
    const cleanId = id.trim()
    const cleanUrl = url.trim()
    if (!cleanId || !cleanUrl) return
    setBusy(true)
    setNotice(null)
    try {
      const secretKey = `WHALE_CH_${cleanId.toUpperCase().replace(/[^A-Z0-9_]/g, '_')}_TOKEN`
      const hasToken = Boolean(token.trim())
      await saveManagedChannel({
        id: cleanId,
        adapter: 'webhook',
        name: name.trim() || cleanId,
        config: { url: cleanUrl, method: 'POST', preset },
        ...(hasToken ? { secretRefs: { bearerToken: secretKey }, secrets: { [secretKey]: token.trim() } } : {}),
      })
      selectPreset('bark')
      setUrl('')
      setToken('')
      setAdding(false)
      await reload()
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {channels.map((ch) => {
        const badge = statusBadge(ch.status, t)
        const statusText = ch.lastError ? `${badge.label}：${ch.lastError}` : badge.label
        return (
          <SettingsRow
            key={ch.id}
            icon={<IconTile tone="purple"><Webhook /></IconTile>}
            title={ch.name}
            subtitle={<StatusDot tone={badge.tone}>{statusText}</StatusDot>}
            control={
              <div className="flex items-center gap-2">
                {!ch.approved && ch.config && (
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => void approveManagedChannel(ch.id, true).then(reload).catch((e) => setNotice(String(e?.message ?? e)))}
                  >
                    {t.extApprove}
                  </Button>
                )}
                {ch.approved && (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={!ch.enabled}
                      onClick={() => {
                        setNotice(null)
                        void testManagedChannel(ch.id)
                          .then(() => setNotice(`${ch.name}: ${t.channelTestSent}`))
                          .catch((e) => setNotice(`${ch.name}: ${e instanceof Error ? e.message : String(e)}`))
                      }}
                    >
                      {t.mcpProbe}
                    </Button>
                    <Switch
                      checked={ch.enabled}
                      aria-label={ch.name}
                      onCheckedChange={(checked) => void toggleManagedChannel(ch.id, checked).then(reload)}
                    />
                  </>
                )}
                <IconAction
                  size="md"
                  tone="danger"
                  label={t.remove}
                  onClick={() => void removeManagedChannel(ch.id).then(reload)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </IconAction>
              </div>
            }
          />
        )
      })}

      {!adding ? (
        <SettingsRow
          title={channels.length === 0 ? <span className={UI_ROW_PLACEHOLDER}>{t.channelEmpty}</span> : t.channelAddWebhook}
          control={
            <Button size="sm" variant="secondary" disabled={!connected} onClick={() => setAdding(true)}>
              {t.channelAddWebhook}
            </Button>
          }
        />
      ) : (
        <form onSubmit={(e) => void handleAdd(e)} className="divide-y divide-[var(--border-hairline)]">
          <SettingsRow
            title={t.channelPresetLabel}
            control={
              <SegmentedControl
                aria-label={t.channelPresetLabel}
                value={preset}
                onValueChange={(v) => selectPreset(v as 'bark' | 'ntfy' | 'generic')}
                options={[
                  { value: 'bark', label: t.channelPresetBark },
                  { value: 'ntfy', label: t.channelPresetNtfy },
                  { value: 'generic', label: t.channelPresetGeneric },
                ]}
              />
            }
          />
          <SettingsRow
            title={t.channelIdPlaceholder}
            control={<Input variant="inline" value={id} onChange={(e) => setId(e.target.value)} placeholder={t.channelIdPlaceholder} className="w-56" />}
          />
          <SettingsRow
            title={t.channelNamePlaceholder}
            control={<Input variant="inline" value={name} onChange={(e) => setName(e.target.value)} placeholder={t.channelNamePlaceholder} className="w-56" />}
          />
          <SettingsRow
            title={preset === 'bark' ? t.channelBarkUrlPlaceholder : preset === 'ntfy' ? t.channelNtfyUrlPlaceholder : t.channelUrlPlaceholder}
            control={
              <Input
                variant="inline"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder={preset === 'bark' ? t.channelBarkUrlPlaceholder : preset === 'ntfy' ? t.channelNtfyUrlPlaceholder : t.channelUrlPlaceholder}
                className="w-64"
              />
            }
          />
          {preset !== 'bark' && (
            <SettingsRow
              title={t.channelTokenPlaceholder}
              control={<Input variant="inline" type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder={t.channelTokenPlaceholder} className="w-56" />}
            />
          )}
          <div className="flex items-center justify-end gap-2 px-3.5 py-2.5">
            <Button size="sm" variant="ghost" type="button" onClick={() => setAdding(false)}>{t.cancel}</Button>
            <Button size="sm" variant="primary" type="submit" disabled={busy || !id.trim() || !url.trim()}>{t.save}</Button>
          </div>
        </form>
      )}

      {notice && (
        <div className="px-4 py-2 text-[12px] text-[var(--text-secondary)] border-t border-[var(--border-hairline)]">
          {notice}
        </div>
      )}
    </>
  )
}

export function WorkerDriversGroup({ connected }: { connected: boolean }) {
  const t = settingsMessages[settingsLocale()]
  const [workers, setWorkers] = React.useState<WorkerDriverRecord[]>([])
  const [adding, setAdding] = React.useState(false)
  const [id, setId] = React.useState('')
  const [name, setName] = React.useState('')
  const [cmdLine, setCmdLine] = React.useState('')
  const [notice, setNotice] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)

  const reload = React.useCallback(async () => {
    if (!connected) return
    try {
      setWorkers(await fetchWorkerDrivers())
    } catch {
      // Keep current list on transient failure.
    }
  }, [connected])

  React.useEffect(() => {
    void reload()
  }, [reload])

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault()
    const cleanId = id.trim()
    const parts = cmdLine.trim().split(/\s+/).filter(Boolean)
    if (!cleanId || parts.length === 0) return
    setBusy(true)
    setNotice(null)
    try {
      await saveWorkerDriver({
        id: cleanId,
        name: name.trim() || cleanId,
        command: parts[0],
        args: parts.slice(1),
      })
      setId('')
      setName('')
      setCmdLine('')
      setAdding(false)
      await reload()
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingsGroup title={t.workerGroup}>
      {workers.map((w) => {
        const badge = statusBadge(w.tampered ? 'tampered' : w.status, t)
        const statusText = w.error ? `${badge.label}：${w.error}` : badge.label
        return (
          <SettingsRow
            key={w.id}
            icon={<IconTile tone="blue"><TerminalWindow /></IconTile>}
            title={w.name || w.id}
            subtitle={<StatusDot tone={badge.tone}>{statusText}</StatusDot>}
            control={
              <div className="flex items-center gap-2">
                {!w.builtin && !w.approved && !w.error && (
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => void approveWorkerDriver(w.id, true).then(reload).catch((e) => setNotice(String(e?.message ?? e)))}
                  >
                    {t.extApprove}
                  </Button>
                )}
                {w.approved && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!w.binPath}
                    onClick={() => {
                      setNotice(null)
                      void probeWorkerDriver(w.id)
                        .then((res) => {
                          if (res.ok) {
                            const info = res.result?.agentInfo
                            const label = info?.name ? `${info.name}${info.version ? ` ${info.version}` : ''}` : t.mcpProbeOk
                            setNotice(`${w.name || w.id}: ${label}`)
                          } else {
                            setNotice(`${w.name || w.id}: ${res.result?.error || t.extError}`)
                          }
                        })
                        .catch((e) => setNotice(`${w.name || w.id}: ${e instanceof Error ? e.message : String(e)}`))
                    }}
                  >
                    {t.mcpProbe}
                  </Button>
                )}
                {!w.builtin && w.approved && (
                  <Switch
                    checked={w.enabled}
                    aria-label={w.name || w.id}
                    onCheckedChange={(checked) => void toggleWorkerDriver(w.id, checked).then(reload)}
                  />
                )}
                {!w.builtin && (
                  <IconAction
                    size="md"
                    tone="danger"
                    label={t.remove}
                    onClick={() => void removeWorkerDriver(w.id).then(reload)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </IconAction>
                )}
              </div>
            }
          />
        )
      })}

      {!adding && (
        <SettingsRow
          title={t.workerAdd}
          control={
            <Button size="sm" variant="secondary" disabled={!connected} onClick={() => setAdding(true)}>
              {t.workerAdd}
            </Button>
          }
        />
      )}

      {adding && (
        <form onSubmit={(e) => void handleAdd(e)} className="divide-y divide-[var(--border-hairline)]">
          <SettingsRow
            title={t.workerIdPlaceholder}
            control={
              <Input
                variant="inline"
                value={id}
                onChange={(e) => setId(e.target.value)}
                placeholder={t.workerIdPlaceholder}
                className="w-52"
              />
            }
          />
          <SettingsRow
            title={t.workerNamePlaceholder}
            control={
              <Input
                variant="inline"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t.workerNamePlaceholder}
                className="w-52"
              />
            }
          />
          <SettingsRow
            title={t.workerCmdPlaceholder}
            control={
              <Input
                variant="inline"
                value={cmdLine}
                onChange={(e) => setCmdLine(e.target.value)}
                placeholder={t.workerCmdPlaceholder}
                className="w-64"
              />
            }
          />
          <div className="flex items-center justify-end gap-2 px-3.5 py-2.5">
            <Button size="sm" variant="ghost" type="button" onClick={() => setAdding(false)}>{t.cancel}</Button>
            <Button size="sm" variant="primary" type="submit" disabled={busy || !id.trim() || !cmdLine.trim()}>{t.save}</Button>
          </div>
        </form>
      )}

      {notice && (
        <div className="px-4 py-2 text-[12px] text-[var(--text-secondary)] border-t border-[var(--border-hairline)]">
          {notice}
        </div>
      )}
    </SettingsGroup>
  )
}
