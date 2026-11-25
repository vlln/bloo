import * as React from 'react'
import {
  Cpu, Globe, Info, LoaderCircle, Monitor, Server,
} from 'lucide-react'
import { Badge, type BadgeProps } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { StatusBanner } from '@/components/ui/status-banner'
import { Switch } from '@/components/ui/switch'
import { THEME_PALETTES, type ThemePalette } from '@/lib/theme'
import { useOptimisticMap } from '@/lib/use-optimistic'
import { FeishuSetupPanel } from '@/components/work/FeishuSetupPanel'
import { MemoryEntries } from '@/components/work/MemoryEntries'
import {
  pairDshHost, setConfirmationPreference, togglePetWindow, workKey,
  type ConfirmationCategory, type TaskSummary, type WorkModeState, type WorkSettings,
} from '@/lib/gateway'
import { cn } from '@/lib/utils'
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
  page, navigate, state, hostSettings, hostStatus, highlightedItemId, memoryRefresh, locate, onSetWorkKey,
  dark = false, onToggleDark, palette = 'arctic', onSelectPalette,
}: SettingsPanelProps) {
  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
  const [gazeEnabled, setGazeEnabled] = React.useState(() => {
    try { return typeof window !== 'undefined' ? window.localStorage.getItem('whale.pet.gaze') !== 'off' : true } catch { return true }
  })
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
    <div className="space-y-4">
      <SegmentedControl
        role="tablist"
        aria-label={words.switcher}
        value={page}
        options={views.map((view) => ({ value: view, label: words.view[view] }))}
        onValueChange={navigate}
      />

      {hostStatus && page !== 'channels' && (
        <StatusBanner message={hostStatus} />
      )}

      {page === 'channels' && (
        <>
          <SettingsGroup title={words.section.imChannels}>
            <SettingsDisclosureRow
              icon={<span className={tile}><Globe aria-hidden="true" className="h-3.5 w-3.5" /></span>}
              title="飞书"
              subtitle="收发消息、确认卡片与长连接"
              defaultOpen={false}
            >
              <FeishuSetupPanel onSetWorkKey={onSetWorkKey} />
            </SettingsDisclosureRow>
          </SettingsGroup>

          <SettingsGroup title={words.section.surfaces}>
            {surfaces.length > 0 ? surfaces.map((surface) => {
              const Icon = surface.kind === 'im' ? Globe : surface.kind === 'web' ? Globe : Monitor
              const badge = (
                <Badge tone={surface.current ? 'accent' : surface.status === 'online' ? 'success' : 'neutral'}>
                  {surface.current ? words.surface.current
                    : surface.status === 'online' ? words.surface.online
                    : surface.status === 'idle' ? words.surface.idle : words.surface.offline}
                </Badge>
              )
              if (surface.id === 'desktop:pet') {
                return (
                  <SettingsDisclosureRow
                    key={surface.id}
                    icon={<span className={tile}><Icon aria-hidden="true" className="h-3.5 w-3.5" /></span>}
                    title={surface.name || (locale === 'zh' ? '桌宠身体' : 'Desktop pet')}
                    trailing={badge}
                  >
                    <div className="-mx-4 -my-3 divide-y divide-[var(--border-hairline)]">
                      {isTauri && (
                        <SettingsRow
                          title={locale === 'zh' ? '桌宠窗口' : 'Pet window'}
                          subtitle={locale === 'zh' ? '切换桌面形象显示或隐藏' : 'Show or hide the desktop pet'}
                          control={
                            <Button size="sm" variant="secondary" onClick={() => void togglePetWindow()}>
                              {locale === 'zh' ? '切换显示' : 'Toggle'}
                            </Button>
                          }
                        />
                      )}
                      <SettingsRow
                        title={locale === 'zh' ? '眼神跟随' : 'Eye tracking'}
                        subtitle={locale === 'zh' ? '桌宠注视并轻柔跟随鼠标方向' : 'Follow cursor movement gently'}
                        control={
                          <Switch
                            checked={gazeEnabled}
                            aria-label={locale === 'zh' ? '眼神跟随' : 'Eye tracking'}
                            onCheckedChange={(checked) => {
                              setGazeEnabled(checked)
                              try { window.localStorage.setItem('whale.pet.gaze', checked ? 'on' : 'off') } catch {}
                            }}
                          />
                        }
                      />
                    </div>
                  </SettingsDisclosureRow>
                )
              }
              return (
                <SettingsRow
                  key={surface.id}
                  icon={<span className={tile}><Icon aria-hidden="true" className="h-3.5 w-3.5" /></span>}
                  title={surface.name || surface.id}
                  control={badge}
                />
              )
            }) : isTauri ? (
              <SettingsDisclosureRow
                icon={<span className={tile}><Monitor aria-hidden="true" className="h-3.5 w-3.5" /></span>}
                title={locale === 'zh' ? '桌宠身体' : 'Desktop pet'}
                trailing={<Badge tone="neutral">{words.surface.offline}</Badge>}
              >
                <div className="-mx-4 -my-3 divide-y divide-[var(--border-hairline)]">
                  <SettingsRow
                    title={locale === 'zh' ? '桌宠窗口' : 'Pet window'}
                    subtitle={locale === 'zh' ? '切换桌面形象显示或隐藏' : 'Show or hide the desktop pet'}
                    control={
                      <Button size="sm" variant="secondary" onClick={() => void togglePetWindow()}>
                        {locale === 'zh' ? '切换显示' : 'Toggle'}
                      </Button>
                    }
                  />
                  <SettingsRow
                    title={locale === 'zh' ? '眼神跟随' : 'Eye tracking'}
                    subtitle={locale === 'zh' ? '桌宠注视并轻柔跟随鼠标方向' : 'Follow cursor movement gently'}
                    control={
                      <Switch
                        checked={gazeEnabled}
                        aria-label={locale === 'zh' ? '眼神跟随' : 'Eye tracking'}
                        onCheckedChange={(checked) => {
                          setGazeEnabled(checked)
                          try { window.localStorage.setItem('whale.pet.gaze', checked ? 'on' : 'off') } catch {}
                        }}
                      />
                    }
                  />
                </div>
              </SettingsDisclosureRow>
            ) : <SettingsNote>{words.surface.empty}</SettingsNote>}
          </SettingsGroup>
        </>
      )}

      {page === 'capabilities' && (
        <>
          <SettingsGroup title={words.section.workersAndHosts}>
            {!!availableSettings?.drivers.length && (
              <SettingsRow
                icon={<span className={tile}><Server aria-hidden="true" className="h-3.5 w-3.5" /></span>}
                title={words.connections.drivers}
                control={<span className="text-[12px] font-medium text-[var(--text-secondary)]">{availableSettings.drivers.join(' · ')}</span>}
              />
            )}
            {!!availableSettings?.pairedHosts.length && (
              <SettingsRow
                title={words.pairing.hosts}
                control={<span className="text-[12px] font-medium tabular-nums text-[var(--text-secondary)]">{availableSettings.pairedHosts.join(', ')}</span>}
              />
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
            <MemorySettings dreams={state?.dreams} refresh={memoryRefresh} locate={locate} words={words.memory} />
          </SettingsGroup>

          <SettingsGroup title={words.section.appearance}>
            <SettingsRow
              title={words.appearance.darkMode}
              control={
                <SegmentedControl
                  aria-label={words.appearance.darkMode}
                  value={dark ? 'dark' : 'light'}
                  disabled={!onToggleDark}
                  options={[
                    { value: 'light', label: locale === 'zh' ? '浅色' : 'Light' },
                    { value: 'dark', label: locale === 'zh' ? '深色' : 'Dark' },
                  ]}
                  onValueChange={(next) => {
                    if ((next === 'dark') !== dark) onToggleDark?.()
                  }}
                />
              }
            />
            <SettingsRow
              title={words.appearance.palette}
              control={
                <div className="flex items-center gap-2" role="radiogroup" aria-label={words.appearance.palette}>
                  {THEME_PALETTES.map((item) => {
                    const selected = palette === item.id
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        aria-label={item.label[locale]}
                        title={item.label[locale]}
                        disabled={!onSelectPalette}
                        onClick={() => onSelectPalette?.(item.id)}
                        className={cn(
                          'h-6 w-6 rounded-full p-0.5 transition-transform cursor-pointer disabled:opacity-50',
                          selected
                            ? 'ring-2 ring-[var(--accent-primary)] scale-105'
                            : 'opacity-80 hover:opacity-100 hover:scale-105',
                        )}
                      >
                        <span
                          aria-hidden="true"
                          className="block h-full w-full rounded-full border border-black/15"
                          style={{ backgroundColor: item.swatch }}
                        />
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

          {!isTauri && (
            <SettingsGroup title={words.section.secrets}>
              <AccessKey onSetWorkKey={onSetWorkKey} words={words.accessKey} />
            </SettingsGroup>
          )}
        </>
      )}
    </div>
  )
}

type ConfirmationWords = SettingsMessages['confirmation']

function ConfirmationPreferences({ settings, words }: { settings: Record<ConfirmationCategory, boolean>; words: ConfirmationWords }) {
  const { values, error, commit } = useOptimisticMap(settings)
  return (
    <>
      {(Object.keys(words.labels) as ConfirmationCategory[]).map((category) => (
        <SettingsRow
          key={category}
          title={words.labels[category]}
          subtitle={`${words.hints[category]} · ${values[category] ? words.skip : words.always}`}
          control={
            <Switch
              checked={values[category]}
              aria-label={words.switchLabel(words.labels[category])}
              onCheckedChange={(checked) => {
                void commit(category, checked, async (next) => {
                  const res = await setConfirmationPreference(category, next)
                  return res.confirmations
                })
              }}
            />
          }
        />
      ))}
      {error && <p role="alert" className="px-4 py-2 text-xs text-[var(--status-danger)]">{error}</p>}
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
  // A file edit changes the facts list, so that list is read again when he expands it.
  const [edits, setEdits] = React.useState(0)
  const fileWords = filesMessages[filesLocale()]
  return (
    <>
      <SettingsDisclosureRow title={words.facts} defaultOpen>
        <MemoryEntries refresh={refresh + edits} locate={locate} />
      </SettingsDisclosureRow>
      <SettingsDisclosureRow title={fileWords.tab}>
        <MemoryFiles refresh={refresh} onSaved={() => setEdits((value) => value + 1)} />
      </SettingsDisclosureRow>
      <SettingsDisclosureRow
        title={words.dreams}
        trailing={dreams?.length ? <Badge tone="neutral">{dreams.length}</Badge> : undefined}
      >
        {dreams?.length ? (
          <ul className="divide-y divide-[var(--border-hairline)]">
            {dreams.map((line, index) => <li key={index} className="py-2 text-xs">{line}</li>)}
          </ul>
        ) : (
          <SettingsNote>{words.noDreams}</SettingsNote>
        )}
      </SettingsDisclosureRow>
    </>
  )
}
