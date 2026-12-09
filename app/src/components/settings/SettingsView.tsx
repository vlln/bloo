import * as React from 'react'
import { ExternalLink, Globe, KeyRound, Monitor, Palette, Shield, Sparkles } from 'lucide-react'
import {
  openExternalTarget,
  getPetWindowVisible,
  onPetWindowVisibility,
  togglePetWindow,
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
import { VaultSettingsGroup } from './VaultSettingsGroup'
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
  onOpenModelAuth?: () => void
  colorMode: ColorMode
  onChangeColorMode: (mode: ColorMode) => void
  palette: ThemePalette
  onSelectPalette: (palette: ThemePalette) => void
  onSetWorkKey: (key: string) => void
  dnd?: boolean
  onToggleDnd?: () => void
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
  const [petShown, setPetShown] = React.useState<Record<'pet', boolean>>({ pet: true })
  React.useEffect(() => {
    void getPetWindowVisible().then((v) => { if (v !== null) setPetShown({ pet: v }) })
    return onPetWindowVisibility((v) => setPetShown({ pet: v }))
  }, [])
  const petToggle = useOptimisticMap<'pet', boolean>(petShown)
  const skills = gatewayStatus?.skills ?? []
  const hostUrl = gatewayStatus?.hostUrl

  return (
    <div className="elevated-panel flex-1 min-w-0 h-full flex flex-col overflow-hidden">
      {/* Layer 2: Top Floating Liquid Glass Category Segment (No redundant second gray sidebar!) */}
      <header
        data-tauri-drag-region="deep"
        className="h-14 shrink-0 px-6 flex items-center justify-center select-none"
      >
        <div role="tablist" aria-label={t.title} className="liquid-glass rounded-full p-1 inline-flex items-center gap-0.5">
          {CATEGORIES.map(({ id, label, icon: Icon }) => {
            const selected = category === id
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-current={selected ? 'page' : undefined}
                onClick={() => onSelectCategory(id)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full px-3.5 py-1 text-[13px] transition-all cursor-pointer focus:outline-none',
                  selected
                    ? 'bg-[var(--glass-pill-active)] text-[var(--text-primary)] font-semibold shadow-[var(--shadow-control)]'
                    : 'text-[var(--text-secondary)] font-medium hover:text-[var(--text-primary)]',
                )}
              >
                <Icon className={cn('h-3.5 w-3.5 shrink-0', selected && 'text-[var(--accent-primary)]')} />
                <span>{t[label]}</span>
              </button>
            )
          })}
        </div>
      </header>

      {/* 纯白纸面设置区（去框化 Things 3 分节） */}
      <div className="flex-1 min-w-0 overflow-y-auto scroll-none px-8 pb-10 pt-3">
        <div className="mx-auto max-w-[620px] space-y-7">
          <h1 className="text-[24px] font-bold tracking-tight text-[var(--text-primary)]">{t.title}</h1>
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
                          subtitle={t.petWindowSubtitle}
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
                <VaultSettingsGroup connected={connected} isTauri={isTauri} />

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
                        : modelAuth?.errors?.length
                          ? t.modelUnreadable(modelAuth.errors[0])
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
