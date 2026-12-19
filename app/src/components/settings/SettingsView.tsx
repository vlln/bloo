import * as React from 'react'
import { ArrowUpRight, Camera, Globe, Key as KeyRound, Monitor, GearSix as Settings, Terminal } from '@phosphor-icons/react'
import {
  openExternalTarget,
  getPetWindowVisible,
  onPetWindowVisibility,
  togglePetWindow,
  updateModelAuth,
  workKey,
  type GatewayStatusSnapshot,
  type ModelAuthSnapshot,
} from '@/lib/gateway'
import { DARK_THEMES, LIGHT_THEMES, type DarkTheme, type LightTheme, type ThemeOption } from '@/lib/theme'
import { dispatchOpenFeedback } from '@/lib/feedback-api'
import { FeishuSetupPanel } from '@/components/work/FeishuSetupPanel'
import { Avatar } from '@/components/ui/avatar'
import { StatusDot } from '@/components/ui/status-dot'
import { IconTile } from '@/components/ui/icon-tile'
import { saveUserProfile, type UserProfileSnapshot } from '@/shared/api/profile'
import { BackButton, Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { PageShell } from '@/components/ui/page-shell'
import { KeepAliveSwitch } from '@/components/ui/keep-alive'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Select } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { TopSegmentedTabs } from '@/components/ui/view-top-bar'
import { SettingsGroup, SettingsRow } from './SettingsLayout'
import { VaultSettingsGroup } from './VaultSettingsGroup'
import { ManagedChannelsGroup, McpSettingsGroup, WorkerDriversGroup } from './ExtensionsSettings'
import { ModelProviderDetail } from './ModelProviderDetail'
import { cn } from '@/lib/utils'
import { useEscapeLayer } from '@/lib/escape-stack'
import {
  DEFAULT_QUICK_HOTKEY,
  getQuickHotkey,
  keyboardEventToHotkey,
  setQuickHotkey,
  type QuickHotkeyConfig,
} from '@/lib/quick-hotkey'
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
  userProfile?: UserProfileSnapshot | null
  onUserProfileChange?: (next: UserProfileSnapshot) => void
  onReturnView?: () => void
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
  userProfile = null,
  onUserProfileChange,
  onReturnView,
}: SettingsViewProps) {
  const locale = settingsLocale()
  const t = settingsMessages[locale]
  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
  const [gazeEnabled, setGazeEnabled] = React.useState(() => {
    try { return typeof window !== 'undefined' ? window.localStorage.getItem('whale.pet.gaze') !== 'off' : true } catch { return true }
  })
  const [keyConfigured, setKeyConfigured] = React.useState(() => Boolean(workKey()))
  const [keyDraft, setKeyDraft] = React.useState('')
  const [nameDraft, setNameDraft] = React.useState(userProfile?.name ?? '')
  const [savingProfile, setSavingProfile] = React.useState(false)
  const avatarInputRef = React.useRef<HTMLInputElement | null>(null)
  React.useEffect(() => {
    setNameDraft(userProfile?.name ?? '')
  }, [userProfile?.name])

  const commitProfileName = React.useCallback(async () => {
    const trimmed = nameDraft.trim()
    if (trimmed === (userProfile?.name ?? '') || savingProfile || !connected) return
    setSavingProfile(true)
    try {
      const updated = await saveUserProfile({ name: trimmed })
      onUserProfileChange?.(updated)
      onToast?.(t.profileSaved)
    } catch {
      onToast?.(t.profileSaveFailed)
    } finally {
      setSavingProfile(false)
    }
  }, [connected, nameDraft, onToast, onUserProfileChange, savingProfile, t.profileSaveFailed, t.profileSaved, userProfile?.name])

  const handleAvatarFile = React.useCallback(async (file: File | undefined) => {
    if (!file || !connected) return
    if (file.size > 2 * 1024 * 1024) {
      onToast?.(t.profileTooLarge)
      return
    }
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result || ''))
      reader.onerror = () => reject(new Error('read failed'))
      reader.readAsDataURL(file)
    }).catch(() => '')
    if (!dataUrl) {
      onToast?.(t.profileSaveFailed)
      return
    }
    setSavingProfile(true)
    try {
      const updated = await saveUserProfile({ avatarDataUrl: dataUrl })
      onUserProfileChange?.(updated)
      onToast?.(t.profileSaved)
    } catch {
      onToast?.(t.profileSaveFailed)
    } finally {
      setSavingProfile(false)
    }
  }, [connected, onToast, onUserProfileChange, t.profileSaveFailed, t.profileSaved, t.profileTooLarge])

  const [subView, setSubView] = React.useState<'root' | 'model-auth' | 'pet' | 'feishu'>('root')
  const [subViewCrossOrigin, setSubViewCrossOrigin] = React.useState(false)
  const [highlightedItem, setHighlightedItem] = React.useState<'vault' | 'mcp' | null>(null)
  const onReturnViewRef = React.useRef(onReturnView)
  onReturnViewRef.current = onReturnView

  const enterSubView = React.useCallback((next: 'model-auth' | 'pet' | 'feishu') => {
    setSubViewCrossOrigin(false)
    setSubView(next)
  }, [])

  const handleSubViewBack = React.useCallback(() => {
    setSubView('root')
    if (subViewCrossOrigin && onReturnViewRef.current) {
      setSubViewCrossOrigin(false)
      onReturnViewRef.current()
      return
    }
    setSubViewCrossOrigin(false)
  }, [subViewCrossOrigin])

  React.useEffect(() => {
    setSubView('root')
    setSubViewCrossOrigin(false)
  }, [category])

  React.useEffect(() => {
    if (!focusSubView) return
    setSubView(focusSubView.view)
    setSubViewCrossOrigin(focusSubView.view !== 'root' && Boolean(onReturnViewRef.current))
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

  const [quickHotkey, setQuickHotkeyState] = React.useState<QuickHotkeyConfig>(DEFAULT_QUICK_HOTKEY)
  const [recordingHotkey, setRecordingHotkey] = React.useState(false)
  React.useEffect(() => {
    if (!isTauri) return
    void getQuickHotkey().then((cfg) => setQuickHotkeyState(cfg))
  }, [isTauri])
  useEscapeLayer(recordingHotkey, () => setRecordingHotkey(false))
  React.useEffect(() => {
    if (!recordingHotkey) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return
      if (e.key === 'Meta' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Shift') return
      e.preventDefault()
      e.stopPropagation()
      const next = keyboardEventToHotkey(e, true)
      if (!next) {
        onToast?.(t.quickCaptureNeedMod)
        return
      }
      setRecordingHotkey(false)
      void setQuickHotkey(next)
        .then((applied) => {
          setQuickHotkeyState(applied)
          onToast?.(t.quickCaptureSaved)
        })
        .catch(() => {
          onToast?.(t.quickCaptureFailed)
        })
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [onToast, recordingHotkey, t.quickCaptureFailed, t.quickCaptureNeedMod, t.quickCaptureSaved])

  const handleToggleQuickHotkey = async (enabled: boolean) => {
    const prev = quickHotkey
    const next = { ...quickHotkey, enabled }
    setQuickHotkeyState(next)
    try {
      const applied = await setQuickHotkey(next)
      setQuickHotkeyState(applied)
    } catch {
      setQuickHotkeyState(prev)
      onToast?.(t.quickCaptureFailed)
    }
  }

  const [selectedProviderId, setSelectedProviderId] = React.useState<string | null>(null)
  const [switchingModel, setSwitchingModel] = React.useState(false)

  const openProviderDetail = (id: string | null) => {
    setSelectedProviderId(id)
    enterSubView('model-auth')
  }

  const subViewNode = subView === 'model-auth' ? (
    <ModelProviderDetail
      snapshot={modelAuth ?? null}
      providerId={selectedProviderId}
      onUpdated={(next) => onModelAuthUpdated?.(next)}
      onClose={handleSubViewBack}
      onToast={onToast}
    />
  ) : subView === 'pet' ? (
    <PageShell
      title={t.pet}
      icon={<Monitor className="h-[22px] w-[22px]" weight="duotone" />}
      iconColor="var(--accent-primary)"
      leading={<BackButton label={t.back} onClick={handleSubViewBack} />}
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
      leading={<BackButton label={t.back} onClick={handleSubViewBack} />}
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
                    <SettingsGroup>
                      <div className="px-4 py-3.5 flex items-center gap-3.5">
                        <input
                          ref={avatarInputRef}
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/gif"
                          className="hidden"
                          onChange={(e) => {
                            const file = e.target.files?.[0]
                            e.target.value = ''
                            void handleAvatarFile(file)
                          }}
                        />
                        <button
                          type="button"
                          aria-label={t.profileAvatar}
                          disabled={!connected || savingProfile}
                          onClick={() => avatarInputRef.current?.click()}
                          className="group relative rounded-full shrink-0 cursor-pointer focus:outline-none disabled:opacity-50"
                        >
                          <Avatar src={userProfile?.avatarDataUrl} size="lg" />
                          <span
                            aria-hidden="true"
                            className="absolute inset-0 rounded-full bg-black/35 opacity-0 group-hover:opacity-100 transition-opacity duration-150 flex items-center justify-center"
                          >
                            <Camera className="h-4 w-4 text-white" weight="fill" />
                          </span>
                        </button>
                        <div className="min-w-0 flex-1">
                          <Input
                            variant="inline"
                            type="text"
                            value={nameDraft}
                            maxLength={48}
                            disabled={!connected || savingProfile}
                            placeholder={t.profileNamePlaceholder}
                            aria-label={t.profileName}
                            onChange={(e) => setNameDraft(e.target.value)}
                            onBlur={() => void commitProfileName()}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault()
                                e.currentTarget.blur()
                              }
                            }}
                            className="h-7 text-left text-[15px] font-semibold tracking-[-0.01em]"
                          />
                        </div>
                      </div>
                    </SettingsGroup>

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
                            <div className="inline-flex items-center gap-3 pr-0.5" role="radiogroup" aria-label={t.lightTheme}>
                              {LIGHT_THEMES.map((item: ThemeOption<LightTheme>) => {
                                const selected = lightTheme === item.id
                                return (
                                  <button
                                    key={item.id}
                                    type="button"
                                    role="radio"
                                    aria-checked={selected}
                                    aria-label={item.label[locale]}
                                    data-tooltip={item.label[locale]}
                                    onClick={() => onSelectLightTheme(item.id)}
                                    className={cn(
                                      'h-[18px] w-[18px] rounded-full cursor-pointer press-icon',
                                      selected
                                        ? 'ring-2 ring-offset-2 ring-offset-[var(--bg-surface)]'
                                        : 'ring-1 ring-black/10',
                                    )}
                                    style={{
                                      backgroundColor: item.accent,
                                      ...(selected ? { '--tw-ring-color': item.accent } as React.CSSProperties : {}),
                                    }}
                                  />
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
                            <div className="inline-flex items-center gap-3 pr-0.5" role="radiogroup" aria-label={t.darkTheme}>
                              {DARK_THEMES.map((item: ThemeOption<DarkTheme>) => {
                                const selected = darkTheme === item.id
                                return (
                                  <button
                                    key={item.id}
                                    type="button"
                                    role="radio"
                                    aria-checked={selected}
                                    aria-label={item.label[locale]}
                                    data-tooltip={item.label[locale]}
                                    onClick={() => onSelectDarkTheme(item.id)}
                                    className={cn(
                                      'h-[18px] w-[18px] rounded-full cursor-pointer press-icon',
                                      selected
                                        ? 'ring-2 ring-offset-2 ring-offset-[var(--bg-surface)]'
                                        : 'ring-1 ring-white/15',
                                    )}
                                    style={{
                                      backgroundColor: item.accent,
                                      ...(selected ? { '--tw-ring-color': item.accent } as React.CSSProperties : {}),
                                    }}
                                  />
                                )
                              })}
                            </div>
                          }
                        />
                      )}
                    </SettingsGroup>

                    {isTauri && (
                      <SettingsGroup title={t.quickCaptureGroup}>
                        <SettingsRow
                          title={t.quickCaptureEnable}
                          control={
                            <Switch
                              checked={quickHotkey.enabled}
                              aria-label={t.quickCaptureEnable}
                              onCheckedChange={(checked) => void handleToggleQuickHotkey(checked)}
                            />
                          }
                        />
                        {quickHotkey.enabled && (
                          <SettingsRow
                            title={t.quickCaptureKey}
                            control={
                              <Button
                                type="button"
                                size="sm"
                                variant={recordingHotkey ? 'primary' : 'secondary'}
                                onClick={() => setRecordingHotkey((v) => !v)}
                                className="min-w-[84px] font-mono"
                              >
                                {recordingHotkey ? t.quickCaptureRecording : quickHotkey.label}
                              </Button>
                            }
                          />
                        )}
                      </SettingsGroup>
                    )}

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
                          <Input
                            variant="inline"
                            type="password"
                            autoComplete="off"
                            required
                            aria-label={t.gatewayKey}
                            placeholder={t.keyPlaceholder}
                            value={keyDraft}
                            onChange={(e) => setKeyDraft(e.target.value)}
                            className="flex-1 text-left"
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
                        onClick={() => enterSubView('pet')}
                      />
                    </SettingsGroup>

                    <SettingsGroup title={t.externalChannels}>
                      <SettingsRow
                        icon={<IconTile tone="teal"><Globe /></IconTile>}
                        title={t.feishu}
                        subtitle={<StatusDot tone={feishuOnline ? 'success' : 'neutral'}>{feishuOnline ? t.online : t.offline}</StatusDot>}
                        onClick={() => enterSubView('feishu')}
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
                    <WorkerDriversGroup connected={connected} />

                    <SettingsGroup title={t.modelAccess}>
                      <SettingsRow
                        icon={<IconTile tone="orange"><KeyRound /></IconTile>}
                        title={t.deepseekModel}
                        subtitle={
                          !modelAuth?.ready ? (
                            <span className="text-[var(--status-warning)]">
                              {modelAuth?.errors?.length
                                ? t.modelUnreadable(modelAuth.errors[0])
                                : t.modelMissing}
                            </span>
                          ) : undefined
                        }
                        control={
                          (modelAuth?.models?.length ?? 0) > 0 ? (
                            <Select
                              variant="inline"
                              aria-label={t.deepseekModel}
                              disabled={switchingModel}
                              value={
                                modelAuth?.selection?.provider && modelAuth?.selection?.model
                                  ? `${modelAuth.selection.provider}::${modelAuth.selection.model}`
                                  : ''
                              }
                              options={(modelAuth?.models ?? []).map((m) => ({
                                value: `${m.provider}::${m.id}`,
                                label: m.label || m.id,
                                description: m.providerName || m.provider,
                              }))}
                              onValueChange={(val) => {
                                const sep = val.indexOf('::')
                                if (sep <= 0) return
                                const provider = val.slice(0, sep)
                                const model = val.slice(sep + 2)
                                setSwitchingModel(true)
                                void updateModelAuth({ action: 'select_model', provider, model })
                                  .then((next) => {
                                    onModelAuthUpdated?.(next)
                                    onToast?.(t.authSaved)
                                  })
                                  .catch((err) => onToast?.(err instanceof Error ? err.message : String(err)))
                                  .finally(() => setSwitchingModel(false))
                              }}
                            />
                          ) : undefined
                        }
                      />

                      {(modelAuth?.providers ?? []).map((prov) => (
                        <SettingsRow
                          key={prov.id}
                          icon={<IconTile tone={prov.kind === 'account' ? 'blue' : 'orange'}><KeyRound /></IconTile>}
                          title={prov.kind === 'account' ? t.deepseekAccount : prov.displayName}
                          subtitle={
                            <StatusDot tone={prov.configured ? 'success' : 'neutral'}>
                              {prov.configured
                                ? (prov.models.length > 0 ? t.providerModelsCount(prov.models.length) : t.authSignedIn)
                                : (prov.kind === 'account' ? t.authNotSignedIn : t.providerNotConfigured)}
                            </StatusDot>
                          }
                          onClick={() => openProviderDetail(prov.id)}
                        />
                      ))}

                      <SettingsRow
                        title={t.providerAdd}
                        control={
                          <Button size="sm" variant="secondary" disabled={!connected} onClick={() => openProviderDetail(null)}>
                            {t.mcpAdd}
                          </Button>
                        }
                      />

                      {hostUrl && (
                        <SettingsRow
                          icon={<IconTile tone="neutral"><Terminal /></IconTile>}
                          title={t.dshConsole}
                          control={
                            <Button size="sm" variant="secondary" onClick={() => void openExternalTarget(hostUrl)}>
                              <span>{t.open}</span>
                              <ArrowUpRight className="h-3 w-3 text-[var(--text-muted)]" aria-hidden="true" />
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
