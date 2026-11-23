import * as React from 'react'
import {
  Cpu, Globe, Info, Link2, LoaderCircle, Monitor, Server,
} from 'lucide-react'
import { Badge, type BadgeProps } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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
import { settingsLocale, settingsMessages, type SettingsLocale, type SettingsMessages } from './settings-text'

export type SettingsPage = 'channels' | 'capabilities' | 'internal'

const views = ['channels', 'capabilities', 'internal'] as const

const row = 'list-row-surface rounded-[14px] p-3'
const subtle = 'text-[var(--text-secondary)]'
const tile = 'h-7 w-7 shrink-0 rounded-[9px] flex items-center justify-center bg-[var(--accent-soft)] text-[var(--accent-primary)] border border-[var(--border-hairline)]'
const sectionTitle = 'px-1.5 text-[11px] font-medium tracking-wide text-[var(--text-secondary)]'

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
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="space-y-2.5">
      <h2 className={sectionTitle}>{title}</h2>
      {children}
    </section>
  )
}

export function SettingsPanel({
  page, navigate, state, tasks, hostSettings, hostStatus, usageStatus, highlightedItemId, memoryRefresh, locate, onSetWorkKey,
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

  return (
    <div className="space-y-4">
      <div className="inline-flex p-1 rounded-[9px] bg-[var(--bg-track)]" role="tablist" aria-label={words.switcher}>
        {views.map((view) => (
          <button key={view} type="button" role="tab" aria-selected={page === view} onClick={() => navigate(view)}
            className={cn('px-3 h-6 rounded-[6px] text-xs cursor-pointer', page === view ? 'control-white-surface' : subtle)}>
            {words.view[view]}
          </button>
        ))}
      </div>

      {page === 'channels' && (
        <>
          <Section title={words.section.channels}>
            <FeishuSetupPanel onSetWorkKey={onSetWorkKey} />
            {/* `desktop:panel` is a dead channel from an earlier build and is always
                offline; `web` is this very client, redundant as a surface row. */}
            {(state?.runtime.surfaces ?? [])
              .filter(({ id }) => !['im:feishu', 'desktop:panel', 'web'].includes(id))
              .map((surface) => {
                const Icon = surface.kind === 'im' ? Globe : surface.kind === 'web' ? Globe : Monitor
                return (
                  <div key={surface.id} className={cn(row, 'flex items-center gap-2.5 text-xs')}>
                    <span className={tile}><Icon aria-hidden="true" className="h-3.5 w-3.5" /></span>
                    <span className="flex-1 text-[13px] font-medium">{surface.name || surface.id}</span>
                    <Badge tone={surface.current ? 'accent' : surface.status === 'online' ? 'success' : 'neutral'}>
                      {surface.current ? words.surface.current
                        : surface.status === 'online' ? words.surface.online
                        : surface.status === 'idle' ? words.surface.idle : words.surface.offline}
                    </Badge>
                  </div>
                )
              })}
          </Section>
          <Section title={words.section.secrets}>
            <AccessKey onSetWorkKey={onSetWorkKey} words={words.accessKey} />
          </Section>
        </>
      )}

      {page === 'capabilities' && (
        <>
          <Section title={words.section.connections}>
            <p className={cn('flex items-start gap-1.5 px-1 text-xs leading-relaxed', subtle)}>
              <Link2 aria-hidden="true" className="mt-0.5 h-3 w-3 shrink-0" />
              <span>{words.connections.readOnly}</span>
            </p>
            {hostStatus && <SettingsNote>{hostStatus}</SettingsNote>}
            {!!(availableSettings?.drivers.length || availableSettings?.pairedHosts.length) && (
              <dl className={cn(row, 'flex items-start gap-2.5 text-xs')}>
                <span className={tile}><Server aria-hidden="true" className="h-3.5 w-3.5" /></span>
                <div className="min-w-0 flex-1 space-y-1">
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
                </div>
              </dl>
            )}
            {!!state?.runtime.workers?.length && <h3 className={sectionTitle}>{words.connections.workers}</h3>}
            {(state?.runtime.workers ?? []).map((worker) => (
              <div key={worker.id} className={cn(row, 'flex items-center gap-2.5', highlightedItemId === worker.id && 'ring-1 ring-[var(--accent-primary)]')}>
                <span className={tile}><Cpu className="h-3.5 w-3.5" /></span>
                <div className="min-w-0 flex-1 break-words text-xs">
                  <strong className="text-[13px] font-medium">{worker.name || worker.id}</strong>
                  <p className={cn('truncate', subtle)}>{worker.isDefault && `${words.worker.default} · `}{worker.currentTask || worker.kind}</p>
                </div>
                <Badge tone={!worker.enabled ? 'neutral' : worker.status === 'busy' ? 'accent' : worker.status === 'idle' ? 'success' : 'neutral'} className="shrink-0">
                  {!worker.enabled ? words.worker.disabled
                    : worker.status === 'busy' ? words.worker.busy
                    : worker.status === 'idle' ? words.worker.idle : words.worker.offline}
                </Badge>
              </div>
            ))}
            {!!connections.length && <h3 className={sectionTitle}>{words.connections.grants}</h3>}
            <ExtensionList entries={connections} highlightedItemId={highlightedItemId} locale={locale} />
            {availableSettings && !(state?.runtime.workers?.length || connections.length ||
              availableSettings.drivers.length || availableSettings.pairedHosts.length) && <SettingsNote>{words.connections.empty}</SettingsNote>}
          </Section>
          <Section title={words.section.pairing}>
            <DshPairing pairedHosts={availableSettings?.pairedHosts ?? []} hostStatus={hostStatus} words={words.pairing} />
          </Section>
          <Section title={words.section.usage}>
            <p className={cn('px-1 text-xs leading-relaxed', subtle)}>{usageWords.intro}</p>
            {hostStatus ? <SettingsNote>{hostStatus}</SettingsNote>
              : routines.status ? <SettingsNote>{routines.status}</SettingsNote>
              : !routines.usages ? <SettingsNote>{usageWords.loading}</SettingsNote>
              : (
                <>
                  {triggered.length > 0 && (
                    <>
                      <h3 className={sectionTitle}>{words.usage.triggered}</h3>
                      <UsageRows usages={triggered} busy={routines.busy} failure={routines.failure} onChange={routines.change} />
                    </>
                  )}
                  {onDemand.length > 0 && (
                    <>
                      <h3 className={sectionTitle}>{words.usage.onDemand}</h3>
                      <UsageRows usages={onDemand} busy={routines.busy} failure={routines.failure} onChange={routines.change} />
                    </>
                  )}
                  {!routines.usages.length && <SettingsNote>{usageWords.empty}</SettingsNote>}
                </>
              )}
            {(hostStatus || routines.status || routines.usages) && otherTriggers.length > 0 && (
              <>
                <h3 className={sectionTitle}>{usageWords.otherTriggers}</h3>
                <p className={cn('px-1 text-xs leading-relaxed', subtle)}>{usageWords.otherTriggersNote}</p>
                <ExtensionList entries={otherTriggers} locale={locale} />
              </>
            )}
          </Section>
          <Section title={words.section.confirmations}>
            {availableSettings?.confirmations
              ? <ConfirmationPreferences settings={availableSettings.confirmations} words={words.confirmation} />
              : <SettingsNote>{hostStatus || words.confirmation.none}</SettingsNote>}
          </Section>
        </>
      )}

      {page === 'internal' && (
        <>
          <Section title={words.section.memory}>
            <MemorySettings dreams={state?.dreams} refresh={memoryRefresh} locate={locate} words={words.memory} />
          </Section>
          <Section title={words.section.limits}>
            {!workerLimits ? <SettingsNote>{hostStatus || words.limits.none}</SettingsNote> : (
              <dl className="grid grid-cols-2 gap-2 text-xs">
                <div className={row}><dt className={subtle}>{words.limits.maxConcurrent}</dt><dd className="mt-1 text-[18px] font-semibold tabular-nums">{words.limits.tasks(workerLimits.maxConcurrent)}</dd></div>
                <div className={row}><dt className={subtle}>{words.limits.dispatchTimeout}</dt><dd className="mt-1 text-[18px] font-semibold tabular-nums">{words.limits.ms(workerLimits.dispatchTimeoutMs)}</dd></div>
              </dl>
            )}
            <p className={cn('px-1 text-xs leading-relaxed', subtle)}>{words.limits.note}</p>
          </Section>
          <Section title={words.section.statistics}>
            {usageStatus ? <SettingsNote>{usageStatus}</SettingsNote> : <UsageStats tasks={tasks} />}
          </Section>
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
    <div className="space-y-2 text-xs">
      <p className={cn('px-1 leading-relaxed', subtle)}>{words.hint}</p>
      <div className="list-row-surface rounded-[14px] overflow-hidden divide-y divide-[var(--border-hairline)]">
        {(Object.keys(words.labels) as ConfirmationCategory[]).map((category) => (
          <label key={category} className="flex items-center gap-3 px-3 py-2.5 cursor-pointer">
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
      </div>
      {error && <p role="alert" className="px-1 text-[var(--status-danger)]">{error}</p>}
    </div>
  )
}

function SettingsNote({ children }: { children: React.ReactNode }) {
  return (
    <p className={cn(row, 'flex items-start gap-2 text-xs leading-relaxed', subtle)}>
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
    <ul className="space-y-1.5">
      {entries.map((entry) => {
        const [[, status], ...details] = extensionDetails(entry, locale)
        const trigger = entry.kind === 'trigger'
        const summary = [entry.schedule || entry.rule, entry.eventType, entry.description, entry.lastRun].filter(Boolean).join(' · ')
        const kindLabel = trigger
          ? entry.schedule ? kind.schedule : entry.eventType ? kind.event : kind.trigger
          : entry.kind === 'skill' ? kind.skill : entry.kind === 'mcp' || entry.transport === 'mcp' ? kind.mcp : entry.kind
        return (
          <li key={entry.id} className={cn(row, 'text-xs break-words', highlightedItemId === entry.id && 'ring-1 ring-[var(--accent-primary)]')}>
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <strong className="text-[13px] font-medium text-[var(--text-primary)]">{entry.name || entry.id}</strong>
                <span className={cn('ml-2 text-[11px]', subtle)}>{kindLabel}</span>
                {entry.enabled === false && <span className={cn('ml-2', subtle)}>{settingsMessages[locale].connections.disabled}</span>}
              </div>
              {!trigger && <Badge tone={STATUS_TONE[entry.status ?? ''] ?? 'neutral'} className="shrink-0">{status}</Badge>}
            </div>
            {summary && <p className={cn('mt-0.5 leading-relaxed', subtle)}>{summary}</p>}
            {!trigger && (
              <dl className="mt-2 pt-2 border-t border-[var(--border-hairline)] grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-3 text-[11px]">
                {details.map(([label, value]) => (
                  <div key={label} className="min-w-0">
                    <dt className="text-[var(--text-muted)]">{label}</dt><dd className="min-w-0 break-words text-[var(--text-primary)]">{value}</dd>
                  </div>
                ))}
              </dl>
            )}
          </li>
        )
      })}
    </ul>
  )
}

type PairingWords = SettingsMessages['pairing']

/** Contract B: POST /gateway/work/connections {action:'pair',url}; paired hosts come back in work settings. */
function DshPairing({ pairedHosts, hostStatus, words }: {
  pairedHosts: string[]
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
    <div className={cn(row, 'space-y-2.5 text-xs')}>
      <p className={cn('flex items-start gap-1.5 leading-relaxed', subtle)}>
        <Link2 aria-hidden="true" className="mt-0.5 h-3 w-3 shrink-0" />
        <span>{words.detail}</span>
      </p>
      <form className="flex items-center gap-2" onSubmit={submit}>
        <input type="url" value={url} disabled={busy || !!hostStatus} placeholder={words.placeholder} aria-label={words.placeholder}
          className="min-w-0 flex-1 h-8 rounded-[9px] border border-[var(--border-hairline)] bg-[var(--bg-pill)] px-2.5 text-[12px] outline-none focus:border-[var(--accent-primary)]"
          onChange={(event) => setUrl(event.target.value)} />
        <Button type="submit" variant="primary" disabled={busy || !url.trim() || !!hostStatus}>
          {busy ? words.submitting : words.submit}
          {busy && <LoaderCircle className="h-3 w-3 animate-spin" />}
        </Button>
      </form>
      {status === 'ok' && <p role="status" className="text-[var(--status-success)]">{words.ok}</p>}
      {error && <p role="alert" className="text-[var(--status-danger)]">{words.failed(error)}</p>}
      <div className="pt-1">
        <p className={subtle}>{words.hosts}</p>
        {pairedHosts.length
          ? <ul className="mt-1 space-y-1">{pairedHosts.map((host) => (
              <li key={host} className="font-mono text-[11px] break-all text-[var(--text-primary)]">{host}</li>
            ))}</ul>
          : <p className={cn('mt-1', subtle)}>{words.none}</p>}
      </div>
    </div>
  )
}

type AccessKeyWords = SettingsMessages['accessKey']

function AccessKey({ onSetWorkKey, words }: Pick<SettingsPanelProps, 'onSetWorkKey'> & { words: AccessKeyWords }) {
  const [configured, setConfigured] = React.useState(() => Boolean(workKey()))
  const [draft, setDraft] = React.useState('')
  return (
    <div className={cn(row, 'space-y-2.5 text-xs')}>
      <p className="text-[13px] font-medium">{words.title}</p>
      <p role="status" className={subtle}>{configured ? words.saved : words.unsaved}</p>
      <form className="flex items-center gap-2" onSubmit={(event) => {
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
      {configured && <Button size="sm" variant="ghost" onClick={() => {
        onSetWorkKey('')
        setDraft('')
        setConfigured(false)
      }}>{words.remove}</Button>}
      <p className={subtle}>{words.feishuNote}</p>
    </div>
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
          ? <ul className="space-y-2">{dreams.map((line, index) => <li key={index} className={cn(row, 'text-xs')}>{line}</li>)}</ul>
          : <SettingsNote>{words.noDreams}</SettingsNote>}
    </div>
  )
}
