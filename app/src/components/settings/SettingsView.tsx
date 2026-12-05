import * as React from 'react'
import { Activity, CalendarClock, Cpu, ExternalLink, Globe, KeyRound, Monitor, Palette, Shield, Sparkles } from 'lucide-react'
import {
  openExternalTarget,
  togglePetWindow,
  actOnSchedule,
  toggleRoutine,
  type ActivityItem,
  workKey,
  type GatewayStatusSnapshot,
  type ModelAuthSnapshot,
} from '@/lib/gateway'
import { THEME_PALETTES, type ThemePalette } from '@/lib/theme'
import { FeishuSetupPanel } from '@/components/work/FeishuSetupPanel'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { StatusBanner } from '@/components/ui/status-banner'
import { Switch } from '@/components/ui/switch'
import { SettingsDisclosureRow, SettingsGroup, SettingsRow } from './SettingsLayout'
import { cn } from '@/lib/utils'
import { useOptimisticMap } from '@/lib/use-optimistic'
import { settingsLocale, settingsMessages } from './settings-text'

/** zh: "12月5日 02:54"; en: "Dec 5, 2:54 AM" — no seconds, locale-appropriate order. */
function formatShortTime(iso: string, locale: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  if (locale === 'zh') {
    return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

/**
 * Render an RRULE-ish string as human cadence. Handles the common daily/weekly shapes;
 * anything unrecognized collapses to empty (better silence than machine noise in the UI).
 */
function humanizeRrule(raw: string | undefined, locale: string): string {
  if (!raw) return ''
  const zh = locale === 'zh'
  const time = raw.match(/T(\d{2})(\d{2})\d{2}/)
  const hhmm = time ? `${time[1]}:${time[2]}` : ''
  if (/FREQ=DAILY/.test(raw)) return zh ? `每天 ${hhmm}`.trim() : `Daily ${hhmm}`.trim()
  if (/FREQ=WEEKLY/.test(raw)) {
    const days = raw.match(/BYDAY=([A-Z,]+)/)?.[1]?.split(',') ?? []
    const zhDays: Record<string, string> = { MO: '一', TU: '二', WE: '三', TH: '四', FR: '五', SA: '六', SU: '日' }
    const enDays: Record<string, string> = { MO: 'Mon', TU: 'Tue', WE: 'Wed', TH: 'Thu', FR: 'Fri', SA: 'Sat', SU: 'Sun' }
    const table = zh ? zhDays : enDays
    const rendered = days.map((d) => table[d] || d).join(zh ? '、' : ' ')
    if (rendered) return zh ? `每周${rendered} ${hhmm}`.trim() : `Weekly ${rendered} ${hhmm}`.trim()
    return zh ? `每周 ${hhmm}`.trim() : `Weekly ${hhmm}`.trim()
  }
  if (/FREQ=HOURLY/.test(raw)) return zh ? '每小时' : 'Hourly'
  if (/FREQ=MINUTELY/.test(raw)) return zh ? '每分钟' : 'Every minute'
  if (/FREQ=MONTHLY/.test(raw)) return zh ? `每月 ${hhmm}`.trim() : `Monthly ${hhmm}`.trim()
  return ''
}


export type SettingsCategory = 'appearance' | 'channels' | 'capabilities'
export type ColorMode = 'light' | 'dark' | 'system'

interface SettingsViewProps {
  category: SettingsCategory
  onSelectCategory: (cat: SettingsCategory) => void
  connected: boolean
  gatewayStatus: GatewayStatusSnapshot | null
  modelAuth?: ModelAuthSnapshot | null
  onOpenModelAuth?: () => void
  colorMode: ColorMode
  onChangeColorMode: (mode: ColorMode) => void
  palette: ThemePalette
  onSelectPalette: (palette: ThemePalette) => void
  onSetWorkKey: (key: string) => void
  dnd?: boolean
  onToggleDnd?: () => void
  /** Unified background-activity list from the host. */
  activities?: ActivityItem[]
  /** Open a loaded skill read-only. */
  onOpenSkill?: (name: string) => void
}

const CATEGORIES: Array<{ id: SettingsCategory; label: 'catAppearance' | 'catChannels' | 'catCapabilities'; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'appearance', label: 'catAppearance', icon: Palette },
  { id: 'channels', label: 'catChannels', icon: Globe },
  { id: 'capabilities', label: 'catCapabilities', icon: Shield },
]

const tile = 'h-7 w-7 shrink-0 rounded-[9px] flex items-center justify-center bg-[var(--accent-soft)] text-[var(--accent-primary)] border border-[var(--border-hairline)]'

export function SettingsView({
  category,
  onSelectCategory,
  connected,
  gatewayStatus,
  modelAuth,
  onOpenModelAuth,
  colorMode,
  onChangeColorMode,
  palette,
  onSelectPalette,
  onSetWorkKey,
  dnd = false,
  onToggleDnd,
  activities: activityList,
  onOpenSkill,
}: SettingsViewProps) {
  const locale = settingsLocale()
  const t = settingsMessages[locale]
  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
  const [gazeEnabled, setGazeEnabled] = React.useState(() => {
    try { return typeof window !== 'undefined' ? window.localStorage.getItem('whale.pet.gaze') !== 'off' : true } catch { return true }
  })
  const [keyConfigured, setKeyConfigured] = React.useState(() => Boolean(workKey()))
  const [keyDraft, setKeyDraft] = React.useState('')

  const petChannel = (gatewayStatus?.channels ?? []).find((c) => c.id === 'pet' || c.rawId === 'desktop:pet')
  const petOnline = petChannel?.status === 'online'
  const feishuChannel = (gatewayStatus?.channels ?? []).find((c) => c.id === 'feishu' || c.rawId === 'im:feishu')
  const feishuOnline = feishuChannel?.status === 'online'
  const workers = gatewayStatus?.workers ?? []
  const systemActivities = (activityList ?? []).filter((a) => a.kind === 'routine' || (a.kind === 'worker' && a.status === 'running'))
  const scheduleActivities = (activityList ?? []).filter((a) => a.kind === 'schedule')
  const activityEnabled = React.useMemo(
    () => Object.fromEntries((activityList ?? []).map((a) => [a.id, a.enabled])) as Record<string, boolean>,
    [activityList],
  )
  const activityToggles = useOptimisticMap<string, boolean>(activityEnabled)
  const renderActivity = (act: ActivityItem) => {
    const enabled = activityToggles.values[act.id] ?? act.enabled
    const owner = act.owner.kind === 'goal' ? t.ownerGoal(act.owner.title || act.owner.id) : act.kind === 'worker' ? t.ownerWorker : ''
    const when = act.nextRunAt
      ? t.nextRun(formatShortTime(act.nextRunAt, locale))
      : act.lastRunAt ? t.lastRun(formatShortTime(act.lastRunAt, locale)) : t.pending
    const Icon = act.kind === 'schedule' ? CalendarClock : act.kind === 'worker' ? Cpu : Activity
    return (
      <SettingsRow
        key={act.id}
        icon={<span className={tile}><Icon aria-hidden="true" className="h-3.5 w-3.5" /></span>}
        title={act.title}
        // Subtitles carry dynamic state only (cadence is state for a schedule; mechanism
        // explanations are noise per ui-design-system §133 — "现在怎样", never "这是什么").
        subtitle={[act.kind === 'schedule' ? humanizeRrule(act.description, locale) : '', owner, when].filter(Boolean).join(' · ')}
        control={
          <span className="inline-flex items-center gap-2">
            {act.status === 'running' ? (
              <Badge tone="accent">{t.running}</Badge>
            ) : act.status === 'failed' ? (
              <Badge tone="danger">{t.failed}</Badge>
            ) : null}
            {(act.toggle === 'routine' || act.toggle === 'schedule') && (
              <Switch
                checked={enabled}
                aria-label={t.toggleLabel(act.title)}
                disabled={!connected}
                onCheckedChange={(next) => void activityToggles.commit(act.id, next, async (value) => {
                  if (act.toggle === 'routine') await toggleRoutine(act.key, value)
                  else await actOnSchedule({ id: act.key, action: 'toggle', active: value })
                })}
              />
            )}
          </span>
        }
      />
    )
  }
  const skills = gatewayStatus?.skills ?? []
  const hostUrl = gatewayStatus?.hostUrl

  return (
    <div className="flex-1 min-w-0 h-full flex gap-2.5">
      {/* 左 Z1 抬升面板 204px：三大系统设置分类 */}
      <aside className="elevated-panel-side shrink-0 h-full flex flex-col overflow-hidden">
        <header
          data-tauri-drag-region="deep"
          className="h-12 shrink-0 px-4 flex items-center select-none"
        >
          <h1 className="text-[15px] font-semibold text-[var(--text-primary)]">{t.title}</h1>
        </header>
        <div className="flex-1 px-2.5 pb-4 space-y-1">
          {CATEGORIES.map(({ id, label, icon: Icon }) => {
            const selected = category === id
            return (
              <button
                key={id}
                type="button"
                aria-current={selected ? 'page' : undefined}
                onClick={() => onSelectCategory(id)}
                className={cn(
                  'w-full flex items-center gap-2.5 rounded-[10px] border border-transparent px-3 py-2 text-[13px] transition-colors duration-150 cursor-pointer focus:outline-none',
                  selected
                    ? 'glass-surface text-[var(--text-primary)] font-medium shadow-[var(--shadow-control)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                )}
              >
                <Icon className={cn('h-4 w-4 shrink-0', selected && 'text-[var(--accent-primary)]')} />
                <span>{t[label]}</span>
              </button>
            )
          })}
        </div>
      </aside>

      {/* 右 Z1 抬升面板：macOS Grouped Inset List */}
      <div className="elevated-panel flex-1 min-w-0 h-full overflow-y-auto scroll-none px-6 py-6">
        <div className="mx-auto max-w-[620px] space-y-5">
            {!connected && category !== 'appearance' && (
              <StatusBanner message={t.offlineBanner} />
            )}

            {category === 'appearance' && (
              <>
                <SettingsGroup title={t.appearance}>
                  <SettingsRow
                    title={t.colorMode}
                    control={
                      <SegmentedControl
                        aria-label={t.colorMode}
                        value={colorMode}
                        options={[
                          { value: 'light', label: t.light },
                          { value: 'dark', label: t.dark },
                          { value: 'system', label: t.system },
                        ]}
                        onValueChange={(next) => onChangeColorMode(next as ColorMode)}
                      />
                    }
                  />
                  <SettingsRow
                    title={t.palette}
                    control={
                      <div className="flex items-center gap-2" role="radiogroup" aria-label={t.palette}>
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
                              onClick={() => onSelectPalette(item.id)}
                              className={cn(
                                'h-6 w-6 rounded-full p-0.5 transition-transform cursor-pointer',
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

                {!isTauri && (
                  <SettingsGroup title={t.accessKey}>
                    <SettingsRow
                      title={t.gatewayKey}
                      subtitle={keyConfigured ? t.keySaved : t.keyMissing}
                      control={keyConfigured && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            onSetWorkKey('')
                            setKeyConfigured(false)
                            setKeyDraft('')
                          }}
                        >
                          {t.remove}
                        </Button>
                      )}
                    />
                    <form
                      className="px-4 py-3 flex items-center gap-2"
                      onSubmit={(e) => {
                        e.preventDefault()
                        if (!keyDraft.trim()) return
                        onSetWorkKey(keyDraft.trim())
                        setKeyConfigured(true)
                        setKeyDraft('')
                      }}
                    >
                      <input
                        type="password"
                        autoComplete="off"
                        required
                        aria-label={t.gatewayKey}
                        placeholder={t.keyPlaceholder}
                        value={keyDraft}
                        onChange={(e) => setKeyDraft(e.target.value)}
                        className="min-w-0 flex-1 h-8 rounded-[9px] border border-[var(--border-hairline)] bg-[var(--bg-pill)] px-3 text-[12px] outline-none focus:border-[var(--accent-primary)]"
                      />
                      <Button type="submit" size="sm" variant="primary">
                        {keyConfigured ? t.replace : t.save}
                      </Button>
                    </form>
                  </SettingsGroup>
                )}
              </>
            )}

            {category === 'channels' && (
              <>
                <SettingsGroup title={t.desktopChannels}>
                  <SettingsDisclosureRow
                    icon={<span className={tile}><Monitor aria-hidden="true" className="h-3.5 w-3.5" /></span>}
                    title={t.pet}
                    trailing={<Badge tone={petOnline ? 'success' : 'neutral'}>{petOnline ? t.online : t.offline}</Badge>}
                  >
                    <div className="-mx-4 -my-3 divide-y divide-[var(--border-hairline)]">
                      {isTauri && (
                        <SettingsRow
                          title={t.petWindow}
                          control={
                            <Button size="sm" variant="secondary" onClick={() => void togglePetWindow()}>
                              {t.toggleShow}
                            </Button>
                          }
                        />
                      )}
                      {onToggleDnd && (
                        <SettingsRow
                          title={t.dnd}
                          subtitle={t.dndSubtitle}
                          control={
                            <Switch checked={dnd} aria-label={t.dnd} onCheckedChange={onToggleDnd} />
                          }
                        />
                      )}
                      <SettingsRow
                        title={t.gaze}
                        control={
                          <Switch
                            checked={gazeEnabled}
                            aria-label={t.gaze}
                            onCheckedChange={(checked) => {
                              setGazeEnabled(checked)
                              try { window.localStorage.setItem('whale.pet.gaze', checked ? 'on' : 'off') } catch {}
                            }}
                          />
                        }
                      />
                    </div>
                  </SettingsDisclosureRow>
                </SettingsGroup>

                <SettingsGroup title={t.externalChannels}>
                  <SettingsDisclosureRow
                    icon={<span className={tile}><Globe aria-hidden="true" className="h-3.5 w-3.5" /></span>}
                    title={t.feishu}
                    subtitle={t.feishuSubtitle}
                    trailing={<Badge tone={feishuOnline ? 'success' : 'neutral'}>{feishuOnline ? t.online : t.offline}</Badge>}
                    defaultOpen={false}
                  >
                    <FeishuSetupPanel onSetWorkKey={onSetWorkKey} />
                  </SettingsDisclosureRow>
                </SettingsGroup>
              </>
            )}

            {category === 'capabilities' && (
              <>
                <SettingsGroup title={t.localWorkers}>
                  {workers.length > 0 ? (
                    workers.map((worker) => (
                      <SettingsRow
                        key={worker.id}
                        icon={<span className={tile}><Cpu aria-hidden="true" className="h-3.5 w-3.5" /></span>}
                        title={worker.name || worker.id}
                        subtitle={worker.currentTask || worker.driver || worker.kind || 'local'}
                        control={
                          (worker.status === 'busy' || worker.status === 'running') ? (
                            <Badge tone="accent">{t.running}</Badge>
                          ) : undefined
                        }
                      />
                    ))
                  ) : (
                    <SettingsRow
                      icon={<span className={tile}><Cpu aria-hidden="true" className="h-3.5 w-3.5" /></span>}
                      // Zero-state noun (spec §133), not a repeat of the group title.
                      title={t.noWorkers}
                      control={!connected ? <Badge tone="warning">{t.offline}</Badge> : undefined}
                    />
                  )}
                </SettingsGroup>

                {(systemActivities.length > 0 || scheduleActivities.length > 0) && (
                  <SettingsGroup title={t.activities}>
                    {activityToggles.error && <p role="alert" className="px-4 py-2 text-[12px] text-[var(--status-danger)]">{activityToggles.error}</p>}
                    {systemActivities.map(renderActivity)}
                    {scheduleActivities.length > 0 && (
                      <SettingsDisclosureRow
                        icon={<span className={tile}><CalendarClock aria-hidden="true" className="h-3.5 w-3.5" /></span>}
                        title={t.schedulesTitle(scheduleActivities.length)}
                      >
                        {scheduleActivities.map(renderActivity)}
                      </SettingsDisclosureRow>
                    )}
                  </SettingsGroup>
                )}

                {skills.length > 0 && (
                  <SettingsGroup title={t.skills}>
                    <SettingsDisclosureRow
                      icon={<span className={tile}><Sparkles aria-hidden="true" className="h-3.5 w-3.5" /></span>}
                      title={t.skillsTitle(skills.length)}
                      defaultOpen={false}
                    >
                      <div className="-mx-4 -my-3 divide-y divide-[var(--border-hairline)]">
                        {skills.map((sk) => (
                          <SettingsRow
                            key={sk.id}
                            title={sk.name}
                            subtitle={sk.description || undefined}
                            control={sk.path && onOpenSkill ? (
                              <Button size="sm" variant="ghost" aria-label={t.viewSkill(sk.name)} onClick={() => onOpenSkill(sk.name)}>
                                {t.view}
                              </Button>
                            ) : undefined}
                          />
                        ))}
                      </div>
                    </SettingsDisclosureRow>
                  </SettingsGroup>
                )}

                <SettingsGroup title={t.modelAccess}>
                  <SettingsRow
                    icon={<span className={tile}><KeyRound aria-hidden="true" className="h-3.5 w-3.5" /></span>}
                    title={t.deepseekModel}
                    subtitle={
                      modelAuth?.ready
                        ? `${modelAuth.account.status === 'credential-stored' ? t.deepseekAccount : t.apiKey} · ${modelAuth.selection.model}`
                        : t.modelMissing
                    }
                    control={
                      <Button size="sm" variant={modelAuth?.ready ? 'secondary' : 'primary'} onClick={() => onOpenModelAuth?.()}>
                        {modelAuth?.ready ? t.replace : t.signIn}
                      </Button>
                    }
                  />
                  {hostUrl && (
                    <SettingsRow
                      icon={<span className={tile}><ExternalLink aria-hidden="true" className="h-3.5 w-3.5" /></span>}
                      title={t.dshConsole}
                      subtitle={t.dshConsoleSubtitle}
                      control={
                        <Button size="sm" variant="secondary" onClick={() => void openExternalTarget(hostUrl)}>
                          {t.open}
                        </Button>
                      }
                    />
                  )}
                </SettingsGroup>
              </>
            )}
          </div>
        </div>
    </div>
  )
}
