import * as React from 'react'
import {
  Cpu, Globe, Info, LoaderCircle, Monitor, Server,
} from 'lucide-react'
import { Badge, type BadgeProps } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { StatusBanner } from '@/components/ui/status-banner'
import { Switch } from '@/components/ui/switch'
import { THEME_PALETTES, type ThemePalette } from '@/lib/theme'
import { FeishuSetupPanel } from '@/components/work/FeishuSetupPanel'
import { MemoryEntries } from '@/components/work/MemoryEntries'
import {
  pairDshHost, setConfirmationPreference, workKey,
  type ConfirmationCategory, type TaskSummary, type WorkModeState, type WorkSettings,
} from '@/lib/gateway'
import { cn } from '@/lib/utils'
import { UsageStats } from './UsageStats'
import { extensionDetails } from './extension-text'
import { UsageRows, useUsages } from './UsageList'
import { usageLocale, usageMessages } from './usage-list-text'
import { MemoryFiles } from './MemoryFiles'
import { filesLocale, filesMessages } from './memory-files-text'
import { SettingsDisclosureRow, SettingsGroup, SettingsRow } from './SettingsLayout'
import { settingsLocale, settingsMessages, type SettingsLocale, type SettingsMessages } from './settings-text'

export type SettingsPage = 'channels' | 'capabilities' | 'internal'

const views = ['channels', 'capabilities', 'internal'] as const

const subtle = 'text-[var(--text-secondary)]'
const tile = 'h-7 w-7 shrink-0 rounded-[9px] flex items-center justify-center bg-[var(--accent-soft)] text-[var(--accent-primary)] border border-[var(--border-hairline)]'
const subHeader = 'bg-[var(--bg-track)]/45 px-3.5 py-1.5 text-[11px] font-medium tracking-wide text-[var(--text-secondary)]'

interface SettingsPanelProps {
  page: SettingsPage
  navigate: (page: SettingsPage) => void
  state: WorkModeState | null
  tasks: TaskSummary[]
  hostSettings: WorkSettings | null
  hostStatus: string | null
  usageStatus: string | null
  highlightedItemId?: string | null
  memoryRefresh: number
  locate: (taskId: string, cardId?: string) => void
  onSetWorkKey: (key: string) => void
  dark?: boolean
  onToggleDark?: () => void
  palette?: ThemePalette
  onSelectPalette?: (palette: ThemePalette) => void
}

export function SettingsPanel({
  page, navigate, state, tasks, hostSettings, hostStatus, usageStatus, highlightedItemId, memoryRefresh, locate, onSetWorkKey,
  dark = false, onToggleDark, palette = 'arctic', onSelectPalette,
}: SettingsPanelProps) {
  const locale = settingsLocale()
  const words = settingsMessages[locale]
  const usageWords = usageMessages[usageLocale()]
  // The routine list is only useful on the Capabilities view and only while the host answers.
  const routines = useUsages(page === 'capabilities' && !hostStatus)

  const availableSettings = hostStatus ? null : hostSettings
  const workerLimits = availableSettings?.workerLimits
  const extensions = [...new Map(
    [...(state?.extensions ?? []), ...(availableSettings?.extensions ?? [])].map((entry) => [entry.id, entry]),
  ).values()]
  const connections = extensions.filter(({ kind }) => kind !== 'trigger')
  // A trigger that belongs to a usage is shown once, in the usage list; only the rest stay in the read-only list.
  const owned = new Set((routines.usages ?? []).map((usage) => usage.trigger?.id))
  const otherTriggers = extensions.filter(({ kind, id }) => kind === 'trigger' && !owned.has(id))

  const triggered = (routines.usages ?? []).filter((usage) => usage.trigger)
  const onDemand = (routines.usages ?? []).filter((usage) => !usage.trigger)
  const surfaces = (state?.runtime.surfaces ?? []).filter(({ id }) => !['im:feishu', 'desktop:panel', 'web'].includes(id))

  return (
    <div className="space-y-5">
      <div className="inline-flex p-1 rounded-[9px] bg-[var(--bg-track)]" role="tablist" aria-label={words.switcher}>
        {views.map((view) => (
          <button key={view} type="button" role="tab" aria-selected={page === view} onClick={() => navigate(view)}
            className={cn('px-3 h-6 rounded-[6px] text-xs cursor-pointer', page === view ? 'control-white-surface' : subtle)}>
            {words.view[view]}
          </button>
        ))}
      </div>

      {hostStatus && page !== 'channels' && (
        <StatusBanner message={hostStatus} />
      )}

      {page === 'channels' && (
        <>
          <SettingsGroup title={words.section.imChannels}>
            <FeishuSetupPanel onSetWorkKey={onSetWorkKey} />
          </SettingsGroup>

          <SettingsGroup title={words.section.surfaces}>
            {surfaces.length > 0 ? surfaces.map((surface) => {
              const Icon = surface.kind === 'im' ? Globe : surface.kind === 'web' ? Globe : Monitor
              return (
                <SettingsRow
                  key={surface.id}
                  icon={<span className={tile}><Icon aria-hidden="true" className="h-3.5 w-3.5" /></span>}
                  title={surface.name || surface.id}
                  control={
                    <Badge tone={surface.current ? 'accent' : surface.status === 'online' ? 'success' : 'neutral'}>
                      {surface.current ? words.surface.current
                        : surface.status === 'online' ? words.surface.online
                        : surface.status === 'idle' ? words.surface.idle : words.surface.offline}
                    </Badge>
                  }
                />
              )
            }) : <SettingsNote>{words.surface.empty}</SettingsNote>}
          </SettingsGroup>
        </>
      )}

      {page === 'capabilities' && (
        <>
          <SettingsGroup title={words.section.workersAndHosts}>
            {!!(availableSettings?.drivers.length || availableSettings?.pairedHosts.length) && (
              <div className="flex items-start gap-2.5 px-3.5 py-2.5 text-xs">
                <span className={tile}><Server aria-hidden="true" className="h-3.5 w-3.5" /></span>
                <dl className="min-w-0 flex-1 space-y-1">
                  {!!availableSettings.drivers.length && (
                    <div className="flex gap-2">
                      <dt className={cn('shrink-0', subtle)}>{words.connections.drivers}</dt>
                      <dd className="min-w-0 break-words font-medium">{availableSettings.drivers.join('、')}</dd>
                    </div>
                  )}
                  {!!availableSettings.pairedHosts.length && (
                    <div className="flex gap-2">
                      <dt className={cn('shrink-0', subtle)}>{words.pairing.hosts}</dt>
                      <dd className="min-w-0 break-words font-medium">{availableSettings.pairedHosts.join('、')}</dd>
                    </div>
                  )}
                </dl>
              </div>
            )}
            {(state?.runtime.workers ?? []).map((worker) => (
              <SettingsRow
                key={worker.id}
                highlighted={highlightedItemId === worker.id}
                icon={<span className={tile}><Cpu className="h-3.5 w-3.5" /></span>}
                title={worker.name || worker.id}
                subtitle={<span className="block truncate">{worker.isDefault && `${words.worker.default} · `}{worker.currentTask || worker.kind}</span>}
                control={
                  <Badge tone={!worker.enabled ? 'neutral' : worker.status === 'busy' ? 'accent' : worker.status === 'idle' ? 'success' : 'neutral'}>
                    {!worker.enabled ? words.worker.disabled
                      : worker.status === 'busy' ? words.worker.busy
                      : worker.status === 'idle' ? words.worker.idle : words.worker.offline}
                  </Badge>
                }
              />
            ))}
            <DshPairing hostStatus={hostStatus} words={words.pairing} />
          </SettingsGroup>

          <SettingsGroup title={words.section.automations}>
            {hostStatus ? null
              : routines.status ? <SettingsNote>{routines.status}</SettingsNote>
              : !routines.usages ? <SettingsNote>{usageWords.loading}</SettingsNote>
              : triggered.length > 0 ? (
                <UsageRows usages={triggered} busy={routines.busy} failure={routines.failure} onChange={routines.change} />
              ) : otherTriggers.length === 0 ? <SettingsNote>{usageWords.empty}</SettingsNote> : null}
            {(hostStatus || routines.status || routines.usages) && otherTriggers.length > 0 && (
              <div>
                <h3 className={subHeader}>{usageWords.otherTriggers}</h3>
                <ExtensionList entries={otherTriggers} locale={locale} />
              </div>
            )}
            {hostStatus && otherTriggers.length === 0 && (
              <SettingsNote>{usageWords.empty}</SettingsNote>
            )}
          </SettingsGroup>

          <SettingsGroup title={words.section.skillsAndExtensions}>
            {onDemand.length > 0 && (
              <UsageRows usages={onDemand} busy={routines.busy} failure={routines.failure} onChange={routines.change} />
            )}
            <ExtensionList entries={connections} highlightedItemId={highlightedItemId} locale={locale} />
            {onDemand.length === 0 && connections.length === 0 && (
              <SettingsNote>{words.connections.empty}</SettingsNote>
            )}
          </SettingsGroup>

          <SettingsGroup title={words.section.confirmations}>
            {availableSettings?.confirmations
              ? <ConfirmationPreferences settings={availableSettings.confirmations} words={words.confirmation} />
              : <SettingsNote>{words.confirmation.none}</SettingsNote>}
          </SettingsGroup>
        </>
      )}

      {page === 'internal' && (
        <>
          <SettingsGroup title={words.section.memory}>
            <div className="p-3.5">
              <MemorySettings dreams={state?.dreams} refresh={memoryRefresh} locate={locate} words={words.memory} />
            </div>
          </SettingsGroup>

          <SettingsGroup title={words.section.appearance}>
            <SettingsRow
              title={words.appearance.darkMode}
              control={
                <Switch
                  checked={dark}
                  disabled={!onToggleDark}
                  aria-label={words.appearance.darkMode}
                  onCheckedChange={() => onToggleDark?.()}
                />
              }
            />
            <SettingsRow
              title={words.appearance.palette}
              control={
                <div className="flex flex-wrap items-center justify-end gap-1.5" role="radiogroup" aria-label={words.appearance.palette}>
                  {THEME_PALETTES.map((item) => {
                    const selected = palette === item.id
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        disabled={!onSelectPalette}
                        onClick={() => onSelectPalette?.(item.id)}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50',
                          selected
                            ? 'bg-[var(--accent-soft)] text-[var(--accent-primary)] ring-1 ring-[var(--accent-primary)]'
                            : 'bg-[var(--bg-pill)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                        )}
                      >
                        <span
                          aria-hidden="true"
                          className="h-2.5 w-2.5 rounded-full border border-black/10"
                          style={{ backgroundColor: item.swatch }}
                        />
                        {item.label[locale]}
                      </button>
                    )
                  })}
                </div>
              }
            />
          </SettingsGroup>

          <SettingsGroup title={words.section.limits}>
            {!workerLimits ? <SettingsNote>{words.limits.none}</SettingsNote> : (
              <>
                <SettingsRow
                  title={words.limits.maxConcurrent}
                  control={<span className="text-[13px] font-semibold tabular-nums text-[var(--text-primary)]">{words.limits.tasks(workerLimits.maxConcurrent)}</span>}
                />
                <SettingsRow
                  title={words.limits.dispatchTimeout}
                  control={<span className="text-[13px] font-semibold tabular-nums text-[var(--text-primary)]">{words.limits.ms(workerLimits.dispatchTimeoutMs)}</span>}
                />
              </>
            )}
          </SettingsGroup>

          <SettingsGroup title={words.section.statistics}>
            <div className="p-3.5">
              {usageStatus && usageStatus !== hostStatus ? <SettingsNote>{usageStatus}</SettingsNote> : <UsageStats tasks={tasks} />}
            </div>
          </SettingsGroup>

          <SettingsGroup title={words.section.secrets}>
            <AccessKey onSetWorkKey={onSetWorkKey} words={words.accessKey} />
          </SettingsGroup>
        </>
      )}
    </div>
  )
}

type ConfirmationWords = SettingsMessages['confirmation']

function ConfirmationPreferences({ settings, words }: { settings: Record<ConfirmationCategory, boolean>; words: ConfirmationWords }) {
  const [values, setValues] = React.useState(settings)
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState('')
  return (
    <>
      {(Object.keys(words.labels) as ConfirmationCategory[]).map((category) => (
        <label key={category} className="flex items-center gap-3 px-3.5 py-2.5 cursor-pointer">
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-medium text-[var(--text-primary)]">{words.labels[category]}</span>
            <span className={cn('block text-[11px] leading-snug', subtle)}>{words.hints[category]} · {values[category] ? words.skip : words.always}</span>
          </span>
          <input type="checkbox" role="switch" aria-label={words.switchLabel(words.labels[category])} className="peer sr-only"
            checked={values[category]} disabled={saving} onChange={(event) => {
              setSaving(true)
              setError('')
              void setConfirmationPreference(category, event.target.checked)
                .then(({ confirmations }) => setValues(confirmations))
                .catch((error) => setError(error.message))
                .finally(() => setSaving(false))
            }} />
          <span aria-hidden="true" className={cn(
            'relative h-5 w-9 shrink-0 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-track)] transition-colors duration-150',
            'after:absolute after:left-0.5 after:top-1/2 after:h-4 after:w-4 after:-translate-y-1/2 after:rounded-full after:bg-white after:shadow-[var(--shadow-control)] after:transition-transform after:duration-150',
            'peer-checked:bg-[var(--accent-primary)] peer-checked:after:translate-x-[15px] peer-disabled:opacity-50',
            'peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--accent-soft)]',
          )} />
        </label>
      ))}
      {error && <p role="alert" className="px-3.5 py-2 text-xs text-[var(--status-danger)]">{error}</p>}
    </>
  )
}

function SettingsNote({ children }: { children: React.ReactNode }) {
  return (
    <p className={cn('flex items-start gap-2 px-3.5 py-2.5 text-xs leading-relaxed', subtle)}>
      <Info aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" /><span className="min-w-0">{children}</span>
    </p>
  )
}

const STATUS_TONE: Record<string, BadgeProps['tone']> = { proposed: 'warning', approved: 'accent', active: 'success' }

/** Read-only by design: grants are approved, rejected and revoked through host confirmations, never from this list. */
function ExtensionList({ entries, highlightedItemId, locale }: {
  entries: WorkModeState['extensions']
  highlightedItemId?: string | null
  locale: SettingsLocale
}) {
  if (!entries.length) return null
  const kind = settingsMessages[locale].connections.kind
  return (
    <ul className="divide-y divide-[var(--border-hairline)]">
      {entries.map((entry) => {
        const [[, status], ...details] = extensionDetails(entry, locale)
        const trigger = entry.kind === 'trigger'
        const summary = [entry.schedule || entry.rule, entry.eventType, entry.description, entry.lastRun].filter(Boolean).join(' · ')
        const kindLabel = trigger
          ? entry.schedule ? kind.schedule : entry.eventType ? kind.event : kind.trigger
          : entry.kind === 'skill' ? kind.skill : entry.kind === 'mcp' || entry.transport === 'mcp' ? kind.mcp : entry.kind
        const title = (
          <>
            <span>{entry.name || entry.id}</span>
            <span className={cn('ml-2 text-[11px] font-normal', subtle)}>{kindLabel}</span>
            {entry.enabled === false && <span className={cn('ml-2 text-[11px] font-normal', subtle)}>{settingsMessages[locale].connections.disabled}</span>}
          </>
        )
        if (trigger) {
          return (
            <li key={entry.id}>
              <SettingsRow
                highlighted={highlightedItemId === entry.id}
                title={title}
                subtitle={summary || undefined}
              />
            </li>
          )
        }
        return (
          <li key={entry.id}>
            <SettingsDisclosureRow
              className={highlightedItemId === entry.id ? 'bg-[var(--accent-soft)]/35' : undefined}
              title={title}
              subtitle={summary || undefined}
              trailing={<Badge tone={STATUS_TONE[entry.status ?? ''] ?? 'neutral'}>{status}</Badge>}
            >
              <dl className="grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-3 text-[11px]">
                {details.map(([label, value]) => (
                  <div key={label} className="min-w-0">
                    <dt className="text-[var(--text-muted)]">{label}</dt>
                    <dd className="min-w-0 break-words text-[var(--text-primary)]">{value}</dd>
                  </div>
                ))}
              </dl>
            </SettingsDisclosureRow>
          </li>
        )
      })}
    </ul>
  )
}

type PairingWords = SettingsMessages['pairing']

/** Contract B: POST /gateway/work/connections {action:'pair',url}; paired hosts come back in work settings. */
function DshPairing({ hostStatus, words }: {
  hostStatus: string | null
  words: PairingWords
}) {
  const [url, setUrl] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [status, setStatus] = React.useState<'ok' | null>(null)
  const [error, setError] = React.useState('')
  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    if (!url.trim() || busy) return
    setBusy(true)
    setStatus(null)
    setError('')
    void pairDshHost(url.trim())
      .then(() => { setStatus('ok'); setUrl('') })
      .catch((failure) => setError(failure instanceof Error ? failure.message : String(failure)))
      .finally(() => setBusy(false))
  }
  return (
    <>
      <form className="px-3.5 py-2.5 flex items-center gap-2 text-xs" onSubmit={submit}>
        <input type="url" value={url} disabled={busy || !!hostStatus} placeholder={words.placeholder} aria-label={words.placeholder}
          className="min-w-0 flex-1 h-8 rounded-[9px] border border-[var(--border-hairline)] bg-[var(--bg-pill)] px-2.5 text-[12px] outline-none focus:border-[var(--accent-primary)]"
          onChange={(event) => setUrl(event.target.value)} />
        <Button type="submit" variant="primary" disabled={busy || !url.trim() || !!hostStatus}>
          {busy ? words.submitting : words.submit}
          {busy && <LoaderCircle className="h-3 w-3 animate-spin" />}
        </Button>
      </form>
      {(status === 'ok' || error) && (
        <div className="px-3.5 py-2 text-xs">
          {status === 'ok' && <p role="status" className="text-[var(--status-success)]">{words.ok}</p>}
          {error && <p role="alert" className="text-[var(--status-danger)]">{words.failed(error)}</p>}
        </div>
      )}
    </>
  )
}

type AccessKeyWords = SettingsMessages['accessKey']

function AccessKey({ onSetWorkKey, words }: Pick<SettingsPanelProps, 'onSetWorkKey'> & { words: AccessKeyWords }) {
  const [configured, setConfigured] = React.useState(() => Boolean(workKey()))
  const [draft, setDraft] = React.useState('')
  return (
    <>
      <SettingsRow
        title={words.title}
        subtitle={<span role="status">{configured ? words.saved : words.unsaved}</span>}
        control={configured && (
          <Button size="sm" variant="ghost" onClick={() => {
            onSetWorkKey('')
            setDraft('')
            setConfigured(false)
          }}>{words.remove}</Button>
        )}
      />
      <form className="px-3.5 py-2.5 flex items-center gap-2 text-xs" onSubmit={(event) => {
        event.preventDefault()
        if (!draft.trim()) return
        onSetWorkKey(draft)
        setConfigured(true)
        setDraft('')
      }}>
        <input type="password" aria-label={words.title} autoComplete="off" required value={draft}
          className="min-w-0 flex-1 h-8 rounded-[9px] border border-[var(--border-hairline)] bg-[var(--bg-pill)] px-2.5 text-[12px] outline-none focus:border-[var(--accent-primary)]"
          onChange={(event) => setDraft(event.target.value)} />
        <Button type="submit" variant="primary">{configured ? words.replace : words.save}</Button>
      </form>
    </>
  )
}

type MemoryWords = SettingsMessages['memory']

function MemorySettings({ dreams, refresh, locate, words }: {
  dreams?: string[]; refresh: number; locate: SettingsPanelProps['locate']; words: MemoryWords
}) {
  const [view, setView] = React.useState<'facts' | 'files' | 'dreams'>('facts')
  // A file edit changes the facts list, so that list is read again when he goes back to it.
  const [edits, setEdits] = React.useState(0)
  const fileWords = filesMessages[filesLocale()]
  return (
    <div className="space-y-3">
      <div className="inline-flex p-1 rounded-[9px] bg-[var(--bg-track)]">
        {([[words.facts, 'facts'], [fileWords.tab, 'files'], [words.dreams, 'dreams']] as const).map(([label, selected]) => (
          <button key={selected} type="button" aria-pressed={view === selected} onClick={() => setView(selected)}
            className={cn('px-3 h-6 rounded-[6px] text-xs cursor-pointer', view === selected ? 'control-white-surface' : subtle)}>
            {label}
          </button>
        ))}
      </div>
      {view === 'facts' ? <MemoryEntries refresh={refresh + edits} locate={locate} />
        : view === 'files' ? <MemoryFiles refresh={refresh} onSaved={() => setEdits((value) => value + 1)} />
        : dreams?.length
          ? <ul className="divide-y divide-[var(--border-hairline)]">{dreams.map((line, index) => <li key={index} className="py-2 text-xs">{line}</li>)}</ul>
          : <SettingsNote>{words.noDreams}</SettingsNote>}
    </div>
  )
}
