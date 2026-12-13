import * as React from 'react'
import { Plug, Plus, Trash2, Webhook } from 'lucide-react'
import {
  approveManagedChannel,
  approveMcp,
  fetchManagedChannels,
  fetchMcps,
  probeMcp,
  removeManagedChannel,
  removeMcp,
  saveManagedChannel,
  saveMcp,
  toggleManagedChannel,
  toggleMcp,
  type ManagedChannelRecord,
  type McpServerRecord,
} from '@/shared/api/extensions'
import { StatusDot } from '@/components/ui/status-dot'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Switch } from '@/components/ui/switch'
import { SettingsGroup, SettingsRow } from './SettingsLayout'
import { settingsLocale, settingsMessages } from './settings-text'

const tile = 'h-7 w-7 shrink-0 rounded-[9px] flex items-center justify-center bg-[var(--accent-soft)] text-[var(--accent-primary)] border border-[var(--border-hairline)]'

function statusBadge(status: string, t: typeof settingsMessages.zh): { tone: 'success' | 'warning' | 'danger' | 'neutral'; label: string } {
  if (status === 'connected' || status === 'registered') return { tone: 'success', label: t.extConnected }
  if (status === 'approved') return { tone: 'success', label: t.extApproved }
  if (status === 'tampered') return { tone: 'warning', label: t.extTampered }
  if (status === 'waiting-credentials') return { tone: 'warning', label: t.extWaitingCreds }
  if (status === 'pending') return { tone: 'warning', label: t.extPending }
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
          icon={<span className={tile}><Plug aria-hidden="true" className="h-3.5 w-3.5" /></span>}
          title={t.mcpEmpty}
          control={
            <Button size="sm" variant="secondary" disabled={!connected} onClick={() => setAdding(true)}>
              <Plus className="h-3.5 w-3.5 mr-1" />
              {t.mcpAdd}
            </Button>
          }
        />
      )}

      {servers.map((srv) => {
        const badge = statusBadge(srv.status, t)
        const subtitle = srv.lastError || (srv.entry?.transport === 'stdio'
          ? [srv.entry.command, ...(srv.entry.args ?? [])].join(' ')
          : srv.entry?.url || srv.source)
        return (
          <SettingsRow
            key={srv.name}
            icon={<span className={tile}><Plug aria-hidden="true" className="h-3.5 w-3.5" /></span>}
            title={srv.name}
            subtitle={subtitle}
            control={
              <div className="flex items-center gap-2">
                <StatusDot tone={badge.tone}>{badge.label}</StatusDot>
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
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t.remove}
                  onClick={() => void removeMcp(srv.name).then(reload)}
                >
                  <Trash2 className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                </Button>
              </div>
            }
          />
        )
      })}

      {servers.length > 0 && !adding && (
        <SettingsRow
          title=""
          control={
            <Button size="sm" variant="secondary" disabled={!connected} onClick={() => setAdding(true)}>
              <Plus className="h-3.5 w-3.5 mr-1" />
              {t.mcpAdd}
            </Button>
          }
        />
      )}

      {adding && (
        <form onSubmit={(e) => void handleAdd(e)} className="px-4 py-3 space-y-2.5 border-t border-[var(--border-hairline)]">
          <div className="flex items-center justify-between gap-2">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t.mcpNamePlaceholder} className="max-w-[200px]" />
            <SegmentedControl
              aria-label={t.mcpGroup}
              value={transport}
              onValueChange={(v) => setTransport(v as 'stdio' | 'streamable-http')}
              options={[
                { value: 'stdio', label: t.mcpTransportStdio },
                { value: 'streamable-http', label: t.mcpTransportHttp },
              ]}
            />
          </div>
          <Input
            value={cmdOrUrl}
            onChange={(e) => setCmdOrUrl(e.target.value)}
            placeholder={transport === 'stdio' ? t.mcpCommandPlaceholder : t.mcpUrlPlaceholder}
          />
          <div className="flex items-center justify-end gap-2">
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
  const [id, setId] = React.useState('')
  const [name, setName] = React.useState('')
  const [url, setUrl] = React.useState('')
  const [token, setToken] = React.useState('')
  const [notice, setNotice] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)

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
        config: { url: cleanUrl, method: 'POST' },
        ...(hasToken ? { secretRefs: { bearerToken: secretKey }, secrets: { [secretKey]: token.trim() } } : {}),
      })
      setId('')
      setName('')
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
        const subtitle = ch.lastError || (typeof ch.config?.url === 'string' ? ch.config.url : ch.adapter)
        return (
          <SettingsRow
            key={ch.id}
            icon={<span className={tile}><Webhook aria-hidden="true" className="h-3.5 w-3.5" /></span>}
            title={ch.name}
            subtitle={subtitle}
            control={
              <div className="flex items-center gap-2">
                <StatusDot tone={badge.tone}>{badge.label}</StatusDot>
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
                  <Switch
                    checked={ch.enabled}
                    aria-label={ch.name}
                    onCheckedChange={(checked) => void toggleManagedChannel(ch.id, checked).then(reload)}
                  />
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t.remove}
                  onClick={() => void removeManagedChannel(ch.id).then(reload)}
                >
                  <Trash2 className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                </Button>
              </div>
            }
          />
        )
      })}

      {!adding ? (
        <SettingsRow
          title={channels.length === 0 ? t.channelEmpty : ''}
          control={
            <Button size="sm" variant="secondary" disabled={!connected} onClick={() => setAdding(true)}>
              <Plus className="h-3.5 w-3.5 mr-1" />
              {t.channelAddWebhook}
            </Button>
          }
        />
      ) : (
        <form onSubmit={(e) => void handleAdd(e)} className="px-4 py-3 space-y-2.5 border-t border-[var(--border-hairline)]">
          <div className="grid grid-cols-2 gap-2">
            <Input value={id} onChange={(e) => setId(e.target.value)} placeholder={t.channelIdPlaceholder} />
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t.channelNamePlaceholder} />
          </div>
          <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={t.channelUrlPlaceholder} />
          <Input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder={t.channelTokenPlaceholder} />
          <div className="flex items-center justify-end gap-2">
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
