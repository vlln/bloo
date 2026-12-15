import * as React from 'react'
import { CaretLeft as ChevronLeft, ArrowSquareOut as ExternalLink, Globe, Key as KeyRound, Monitor, GearSix as Settings } from '@phosphor-icons/react'
import {
  openExternalTarget,
  getPetWindowVisible,
  onPetWindowVisibility,
  togglePetWindow,
  workKey,
  type GatewayStatusSnapshot,
  type ModelAuthSnapshot,
} from '@/lib/gateway'
import { DARK_THEMES, LIGHT_THEMES, type DarkTheme, type LightTheme, type ThemeOption } from '@/lib/theme'
import { dispatchOpenFeedback } from '@/lib/feedback-api'
import { FeishuSetupPanel } from '@/components/work/FeishuSetupPanel'
import { StatusDot } from '@/components/ui/status-dot'
import { IconTile } from '@/components/ui/icon-tile'
import { Button } from '@/components/ui/button'
import { PageShell } from '@/components/ui/page-shell'
import { KeepAliveSwitch } from '@/components/ui/keep-alive'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Switch } from '@/components/ui/switch'
import { TopSegmentedTabs } from '@/components/ui/view-top-bar'
import { SettingsGroup, SettingsRow } from './SettingsLayout'
import { VaultSettingsGroup } from './VaultSettingsGroup'
import { ManagedChannelsGroup, McpSettingsGroup } from './ExtensionsSettings'
import { DeepSeekAuthModal } from './DeepSeekAuthModal'
import { cn } from '@/lib/utils'
import { useOptimisticMap } from '@/lib/use-optimistic'
import { settingsLocale, settingsMessages } from './settings-text'


export type SettingsCategory = 'appearance' | 'channels' | 'capabilities'
export type ColorMode = 'light' | 'dark' | 'system'

interface SettingsViewProps {
  category: SettingsCategory
  onSelectCategory: (cat: SettingsCategory) => void
  connected: boolean
  gatewayStatus: GatewayStatusSnapshot | null
  modelAuth?: ModelAuthSnapshot | null
  focusSubView?: {
    view: 'root' | 'model-auth' | 'pet' | 'feishu'
    highlightItem?: 'vault' | 'mcp' | null
    nonce: number
  } | null
  onModelAuthUpdated?: (next: ModelAuthSnapshot) => void
  onToast?: (label: string) => void
  colorMode: ColorMode
  onChangeColorMode: (mode: ColorMode) => void
  lightTheme: LightTheme
  onSelectLightTheme: (theme: LightTheme) => void
  darkTheme: DarkTheme
  onSelectDarkTheme: (theme: DarkTheme) => void
  onSetWorkKey: (key: string) => void
  dnd?: boolean
  onToggleDnd?: () => void
  /** Open a loaded skill read-only. */
  onOpenSkill?: (name: string) => void
}

const CATEGORIES: Array<{ id: SettingsCategory; label: 'catAppearance' | 'catChannels' | 'catCapabilities' }> = [
  { id: 'appearance', label: 'catAppearance' },
  { id: 'channels', label: 'catChannels' },
  { id: 'capabilities', label: 'catCapabilities' },
]


export function SettingsView({
  category,
  onSelectCategory,
  connected,
  gatewayStatus,
  modelAuth,
  focusSubView,
  onModelAuthUpdated,
  onToast,
  colorMode,
  onChangeColorMode,
  lightTheme,
  onSelectLightTheme,
  darkTheme,
  onSelectDarkTheme,
  onSetWorkKey,
  dnd = false,
  onToggleDnd,
}: SettingsViewProps) {
  const locale = settingsLocale()
  const t = settingsMessages[locale]
  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
  const [gazeEnabled, setGazeEnabled] = React.useState(() => {
    try { return typeof window !== 'undefined' ? window.localStorage.getItem('whale.pet.gaze') !== 'off' : true } catch { return true }
  })
  const [keyConfigured, setKeyConfigured] = React.useState(() => Boolean(workKey()))
  const [keyDraft, setKeyDraft] = React.useState('')
  const [subView, setSubView] = React.useState<'root' | 'model-auth' | 'pet' | 'feishu'>('root')
  const [highlightedItem, setHighlightedItem] = React.useState<'vault' | 'mcp' | null>(null)

  React.useEffect(() => {
    setSubView('root')
  }, [category])

  React.useEffect(() => {
    if (!focusSubView) return
    setSubView(focusSubView.view)
    if (focusSubView.highlightItem) {
      const target = focusSubView.highlightItem
      setHighlightedItem(target)
      const raf = window.requestAnimationFrame(() => {
        document
          .querySelector(`[data-settings-highlight="${target}"]`)
          ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      })
      const timer = window.setTimeout(() => setHighlightedItem(null), 1600)
      return () => {
        window.cancelAnimationFrame(raf)
        window.clearTimeout(timer)
      }
    }
    setHighlightedItem(null)
  }, [focusSubView])

  const petChannel = (gatewayStatus?.channels ?? []).find((c) => c.id === 'pet' || c.rawId === 'desktop:pet')
  const petOnline = petChannel?.status === 'online'
  const feishuChannel = (gatewayStatus?.channels ?? []).find((c) => c.id === 'feishu' || c.rawId === 'im:feishu')
  const feishuOnline = feishuChannel?.status === 'online'
  const [petShown, setPetShown] = React.useState<Record<'pet', boolean>>({ pet: true })
  React.useEffect(() => {
    void getPetWindowVisible().then((v) => { if (v !== null) setPetShown({ pet: v }) })
    return onPetWindowVisibility((v) => setPetShown({ pet: v }))
  }, [])
  const petToggle = useOptimisticMap<'pet', boolean>(petShown)
  const hostUrl = gatewayStatus?.hostUrl

  const subViewNode = subView === 'model-auth' ? (
    <DeepSeekAuthModal
      snapshot={modelAuth ?? null}
      onUpdated={(next) => onModelAuthUpdated?.(next)}
      onClose={() => setSubView('root')}
      onToast={onToast}
    />
  ) : subView === 'pet' ? (
    <PageShell
      title={t.pet}
      icon={<Monitor className="h-[22px] w-[22px]" weight="duotone" />}
      iconColor="var(--accent-primary)"
      leading={
        <Button variant="chrome" onClick={() => setSubView('root')} aria-label={t.back} tooltip={t.back}>
          <ChevronLeft className="h-4 w-4" />
        </Button>
      }
      contentClassName="space-y-6"
    >
      <SettingsGroup title={t.pet}>
        {isTauri && (
          <SettingsRow
            title={t.petWindow}
            control={
              <Switch
                checked={petToggle.values.pet}
                aria-label={t.petWindow}
                onCheckedChange={(checked) => void petToggle.commit('pet', checked, async (v) => ({ pet: await togglePetWindow(v) }))}
              />
            }
          />
        )}
        {onToggleDnd && (
          <SettingsRow
            title={t.dnd}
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
      </SettingsGroup>
    </PageShell>
  ) : subView === 'feishu' ? (
    <PageShell
      title={t.feishu}
      icon={<Globe className="h-[22px] w-[22px]" weight="duotone" />}
      iconColor="var(--accent-primary)"
      leading={
        <Button variant="chrome" onClick={() => setSubView('root')} aria-label={t.back} tooltip={t.back}>
          <ChevronLeft className="h-4 w-4" />
        </Button>
      }
      contentClassName="space-y-6"
    >
      <FeishuSetupPanel onSetWorkKey={onSetWorkKey} />
    </PageShell>
  ) : null

  const settingsRootRef = React.useRef<HTMLDivElement | null>(null)
  React.useEffect(() => {
    if (subView !== 'root') return
    const scroller = settingsRootRef.current?.querySelector<HTMLElement>('.scroll-none')
    if (scroller) scroller.scrollTop = 0
  }, [category, subView])

  return (
    <>
      {subViewNode}
      <div ref={settingsRootRef} className={subView === 'root' ? 'flex-1 min-w-0 h-full flex' : 'hidden'}>
        <PageShell
          title={t.title}
          icon={<Settings className="h-[22px] w-[22px]" weight="duotone" />}
          iconColor="var(--text-secondary)"
          center={
            <TopSegmentedTabs
              role="tablist"
              ariaLabel={t.title}
              value={category}
              onChange={onSelectCategory}
              options={CATEGORIES.map(({ id, label }) => ({
                value: id,
                label: t[label],
              }))}
            />
          }
        >
          <KeepAliveSwitch
            active={category}
            panelClassName="space-y-7"
            panels={[
              {
                id: 'appearance',
                render: () => (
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
                      {(colorMode === 'light' || colorMode === 'system') && (
                        <SettingsRow
                          title={t.lightTheme}
                          control={
                            <div className="inline-flex flex-wrap items-center gap-1 rounded-[9px] segmented-track p-0.5" role="radiogroup" aria-label={t.lightTheme}>
                              {LIGHT_THEMES.map((item: ThemeOption<LightTheme>) => {
                                const selected = lightTheme === item.id
                                return (
                                  <button
                                    key={item.id}
                                    type="button"
                                    role="radio"
                                    aria-checked={selected}
                                    onClick={() => onSelectLightTheme(item.id)}
                                    className={cn(
                                      'inline-flex h-6 items-center gap-1.5 rounded-[7px] px-2 text-[12px] font-medium whitespace-nowrap transition-colors duration-150 cursor-pointer border',
                                      selected
                                        ? 'segmented-thumb'
                                        : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                                    )}
                                  >
                                    <span
                                      aria-hidden="true"
                                      className="inline-flex h-3 w-3 shrink-0 items-center justify-center rounded-full border border-black/15"
                                      style={{ backgroundColor: item.bg }}
                                    >
                                      <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: item.accent }} />
                                    </span>
                                    <span>{item.label[locale]}</span>
                                  </button>
                                )
                              })}
                            </div>
                          }
                        />
                      )}
                      {(colorMode === 'dark' || colorMode === 'system') && (
                        <SettingsRow
                          title={t.darkTheme}
                          control={
                            <div className="inline-flex flex-wrap items-center gap-1 rounded-[9px] segmented-track p-0.5" role="radiogroup" aria-label={t.darkTheme}>
                              {DARK_THEMES.map((item: ThemeOption<DarkTheme>) => {
                                const selected = darkTheme === item.id
                                return (
                                  <button
                                    key={item.id}
                                    type="button"
                                    role="radio"
                                    aria-checked={selected}
                                    onClick={() => onSelectDarkTheme(item.id)}
                                    className={cn(
                                      'inline-flex h-6 items-center gap-1.5 rounded-[7px] px-2 text-[12px] font-medium whitespace-nowrap transition-colors duration-150 cursor-pointer border',
                                      selected
                                        ? 'segmented-thumb'
                                        : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                                    )}
                                  >
                                    <span
                                      aria-hidden="true"
                                      className="inline-flex h-3 w-3 shrink-0 items-center justify-center rounded-full border border-white/15"
                                      style={{ backgroundColor: item.bg }}
                                    >
                                      <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: item.accent }} />
                                    </span>
                                    <span>{item.label[locale]}</span>
                                  </button>
                                )
                              })}
                            </div>
                          }
                        />
                      )}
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

                    <SettingsGroup title={t.feedbackGroup}>
                      <SettingsRow
                        title={t.feedbackTitle}
                        control={
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => dispatchOpenFeedback({ route: 'whale://settings' })}
                          >
                            {t.feedbackOpen}
                          </Button>
                        }
                      />
                    </SettingsGroup>
                  </>
                ),
              },
              {
                id: 'channels',
                render: () => (
                  <>
                    <SettingsGroup title={t.desktopChannels}>
                      <SettingsRow
                        icon={<IconTile tone="blue"><Monitor /></IconTile>}
                        title={t.pet}
                        subtitle={<StatusDot tone={petOnline ? 'success' : 'neutral'}>{petOnline ? t.online : t.offline}</StatusDot>}
                        onClick={() => setSubView('pet')}
                      />
                    </SettingsGroup>

                    <SettingsGroup title={t.externalChannels}>
                      <SettingsRow
                        icon={<IconTile tone="teal"><Globe /></IconTile>}
                        title={t.feishu}
                        subtitle={<StatusDot tone={feishuOnline ? 'success' : 'neutral'}>{feishuOnline ? t.online : t.offline}</StatusDot>}
                        onClick={() => setSubView('feishu')}
                      />
                      <ManagedChannelsGroup connected={connected} />
                    </SettingsGroup>
                  </>
                ),
              },
              {
                id: 'capabilities',
                render: () => (
                  <>
                    <div
                      data-settings-highlight="vault"
                      className={cn('rounded-[14px]', highlightedItem === 'vault' && 'animate-card-pulse')}
                    >
                      <VaultSettingsGroup connected={connected} isTauri={isTauri} />
                    </div>
                    <div
                      data-settings-highlight="mcp"
                      className={cn('rounded-[14px]', highlightedItem === 'mcp' && 'animate-card-pulse')}
                    >
                      <McpSettingsGroup connected={connected} />
                    </div>

                    <SettingsGroup title={t.modelAccess}>
                      <SettingsRow
                        icon={<IconTile tone="orange"><KeyRound /></IconTile>}
                        title={t.deepseekModel}
                        subtitle={
                          <StatusDot tone={modelAuth?.ready ? 'success' : 'warning'}>
                            {modelAuth?.ready
                              ? modelAuth.selection.model
                              : modelAuth?.errors?.length
                                ? t.modelUnreadable(modelAuth.errors[0])
                                : t.modelMissing}
                          </StatusDot>
                        }
                        onClick={() => setSubView('model-auth')}
                      />
                      {hostUrl && (
                        <SettingsRow
                          icon={<IconTile tone="neutral"><ExternalLink /></IconTile>}
                          title={t.dshConsole}
                          control={
                            <Button size="sm" variant="secondary" onClick={() => void openExternalTarget(hostUrl)}>
                              {t.open}
                            </Button>
                          }
                        />
                      )}
                    </SettingsGroup>
                  </>
                ),
              },
            ]}
          />
        </PageShell>
      </div>
    </>
  )
}
